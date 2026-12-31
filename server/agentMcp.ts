/**
 * MCP server for AI agents — POST /api/mcp
 *
 * Lets an agent that runs a social account (Claude, Codex, …) pick the
 * account's own characters and scenes, the site's costume and portrait
 * library, poses and looks, then make a photo set or images and write the
 * post copy. Posting to social networks is the agent's own job: this server
 * only returns permanent CDN URLs and text.
 *
 * Protocol: MCP "Streamable HTTP" in its stateless form — every request is a
 * JSON-RPC 2.0 POST answered with application/json (no SSE, no session id).
 * Methods: initialize, ping, tools/list, tools/call; notifications get 202.
 *
 * Auth and money go through the partner API (server/partnerApi.ts):
 *   - The agent sends the same service token (Bearer ptk_…). Only its SHA-256
 *     is looked up; the token is passed on to the partner API in memory and is
 *     never logged or echoed.
 *   - Every generation is a loopback call to /api/v1/partner/*, so validation
 *     before charging, refunds on failure, idempotency, daily limits, rate
 *     limits, SSRF-guarded ingest and CDN-only result URLs all stay in one place.
 *   - Generation tools require max_credits (the agent's approved budget) and
 *     are capped per call by MCP_MAX_CREDITS_PER_CALL. NSFW is always off.
 *   - Characters and scenes are only the token account's own; library assets
 *     marked adult are never listed or usable here.
 *
 * UGC short videos and 漫劇 (server/agentMcpStudio.ts) call the website's own
 * routes as the token's account through a loopback bridge (server/agentSiteBridge.ts),
 * so the website's prices, refunds and checks apply. Paid steps ask the route's
 * price first (quoteOnly) and stop when it is over max_credits or the per-call cap.
 * Finished UGC films stay "awaiting review": nothing is posted or advertised.
 */

import type { Express, Request, Response } from "express";
import { randomUUID } from "crypto";
import { z } from "zod";
import { PARTNER_PRICING, PARTNER_TOKEN_PREFIX } from "./partnerApi";
import { apiImageCost, imageCost, GPT_IMAGE_COST, GPT_IMAGE_2K_COST, TEXT_IMAGE_COST, IMAGE_COST, WATERMARK_REMOVAL_COST, VIDEO_MODELS, videoCostPerSecond, UGC_FINISH_COST, soundFxCost } from "@shared/pricing";
import { PHOTO_LOOKS, POSES } from "@shared/photosetOptions";
import { IMAGE_RATIOS, IMAGE_TIERS } from "@shared/imageSizes";
import { STUDIO_INSTRUCTIONS, STUDIO_TOOLS, STUDIO_TOOL_NAMES, callStudioTool, waitWhilePending, MAX_WAIT_SECONDS, type StudioDeps } from "./agentMcpStudio";

/* ───────────────────────── types ───────────────────────── */

export type McpCharacter = { id: string; name: string; description: string; style: string; images: string[]; createdAt?: string | null; updatedAt?: string | null };
export type McpScene = { id: string; name: string; description: string; images: string[] };
export type McpAsset = { id: string; library: "costume" | "portrait"; category: string; name: string; usage: string; tags: string[]; imageUrl: string | null };
export type McpLibrary = McpAsset["library"];

export type AgentMcpDeps = {
  /** Looks a token up by its hash. Undefined when unknown. */
  findToken(rawToken: string): Promise<{ id: string; userId: string; revokedAt: Date | null; expiresAt?: Date | null; maxCreditsPerCall?: number | null } | undefined>;
  /** OAuth 授權連線的說明網址（401 回應的 WWW-Authenticate 會帶上，Agent 據此開授權頁）。 */
  resourceMetadataUrl?(req: Request): string;
  /** Calls /api/v1/partner{path} with this token. */
  partner(rawToken: string, req: { method: "GET" | "POST"; path: string; body?: unknown; idempotencyKey?: string }): Promise<{ status: number; body: any }>;
  /** Calls /api/v1/relay{path}（開發者 STUDIO／模型中轉）with this token. 沒接就不提供 relay_* 工具。 */
  relay?(rawToken: string, req: { method: "GET" | "POST"; path: string; body?: unknown; idempotencyKey?: string }): Promise<{ status: number; body: any }>;
  listCharacters(userId: string): Promise<McpCharacter[]>;
  listScenes(userId: string): Promise<McpScene[]>;
  /** Ready, non-adult assets only. */
  searchAssets(q: { library: McpLibrary; query?: string; category?: string; limit: number; offset: number }): Promise<{ items: McpAsset[]; total: number; categories: string[] }>;
  /** Ready, non-adult assets only; unknown ids are left out. */
  getAssets(ids: string[]): Promise<McpAsset[]>;
  /** True for URLs on our own CDN. */
  isCdnUrl(url: string): boolean;
  /** One LLM call (AtlasCloud Seed). Returns the model's text. */
  writeText(prompt: string, imageUrls: string[]): Promise<string>;
  maxCreditsPerCall: number;
  /** 測試用：wait_seconds 等待時用的計時器。 */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Calls a website route (allow-listed) as this account. Without it the UGC and drama tools are not offered. */
  site?(userId: string, req: { method: "GET" | "POST" | "PATCH"; path: string; body?: unknown }): Promise<{ status: number; body: any }>;
  /** Copies a public https image to our CDN (SSRF-guarded). Returns the CDN URL. */
  importImage?(userId: string, url: string): Promise<string>;
  /** server/dramaWriter scriptToScenes. */
  scriptToScenes?(script: any, episodeNumber: number): any[];
};

export const MCP_PATH = "/api/mcp";
/**
 * 工具清單或參數有變動就調高版本，並在 MCP_CHANGELOG 最前面加一行（initialize 的 instructions 會帶最近幾筆，
 * 串接端可以用 serverInfo.version 判斷要不要重新檢查白名單）。
 */
export const MCP_SERVER_INFO = { name: "aichuang-creative-studio", version: "1.5.0" };
export const MCP_CHANGELOG = [
  "1.5.0（2026-12-28）：影片模型新增 happywan（HappyWan：一次 2–45 秒、一鏡到底，人物自己開口說話，聲音和嘴型一起生成；720p 每秒 6、1080p 每秒 12 積分；生成較久，45 秒約 25 分鐘）。ugc_write_script、ugc_make_video、ugc_make_videos、quote 的 video_model 都可以填；ugc_finish 的 clips_have_dialogue=true 時配樂會自動壓低。",
  "1.4.0（2026-12-28）：drama_animate 新增 one_take（預設 true）：相連的幕合成一段一次拍完（一段最長 30 秒），拍好自動切回每一幕，積分不變；回傳多了 takes（分成幾段）。",
  "1.3.0（2026-12-28）：新增 search_prompt_library（提示詞模組庫：運鏡、景別、表情、動作、出場、真實感、光線、畫風、版型、圖片類型，可直接接在提示詞後面，另有十一個現成流程，用 flow_id 取步驟與範本；帳號要由管理員開通或是 AI 大學會員，沒開通回 prompt_library_not_enabled）；新增 design_character（用文字做角色定妝圖，動漫、3D、動物、吉祥物都可以）與 create_character（把圖片存成角色）；check_progress 新增 kind=image；模組庫共 525 條繁體詞句（含圖片範例 100 條、影片範例 108 條），另有 20 份本站的繁體完整範本（site- 開頭）與 34 份照授權收錄的第三方原文（27 個分類完整範本、7 份參考手冊），用 doc_id 讀全文；新增 admin_grant_prompt_library（只有網站管理員的連線能用，替帳號開通模組庫或標記 AI 大學會員）。",
  "1.2.0（2026-12-28）：積分不再有單次上限，max_credits 改成選填（不給就不設上限）；check_progress、get_job、relay_get_result 新增 wait_seconds（伺服器等到做完或時間到才回，最多 25 秒），還在跑時回 poll_after_seconds；新增 ugc_make_videos（一段一鏡一次送多段）；ugc_write_script 的 shots 新增 dialogue_suggestion，另回 single_shot_clips 與 dialogue_note；人物參考表改成淺灰棚拍平光、角度對齊，並新增 anchors（全程不變的特徵，參考表與每段影片都可帶）；新增 relay_usage（開發者 STUDIO 用量與最近任務）；relay 還沒開通時錯誤帶 next 說明去哪裡開通。",
  "1.1.0（2026-12-27）：ugc_write_script 修正語言並新增 language；quote 新增 ugc_keyframes、ugc_video、ugc_finish；ugc_finish 回傳 credits_held／credits_min，check_progress 回傳 progress 與實際 credits；新增 ugc_make_reference_sheet（人物參考表）；ugc_make_video 新增 reference_sheet_url 與 dialogue、自動補禁止詞，WAN／Seedance 給多張關鍵幀改回錯誤；ugc_finish 一次最多 8 支、新增 clips_have_dialogue（旁白與台詞二選一）；create_photoset 沒選服裝時回 note；錯誤一律帶 retryable；list_characters 新增 created_at／updated_at；search_library 比對標籤的部分字。",
  "1.0.0：新增 relay_*、list_works、edit_image、avatar_create、finish_video、drama_cast_ideas、drama_update_cast、drama_add_music。",
] as const;

/** 等一下再送同一個請求有機會成功的錯誤。 */
const RETRYABLE_CODES = new Set(["busy", "internal_error", "write_failed", "rate_limited", "catalog_unavailable", "http_429", "http_500", "http_502", "http_503", "http_504"]);
export function toolErrorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: message, code, retryable: RETRYABLE_CODES.has(code), ...(code === "busy" ? { retry_after_seconds: 30 } : {}), ...extra };
}
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Tool-level failure the agent can act on (shown with isError: true). */
export class McpToolError extends Error {
  constructor(public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/* ───────────────────────── tool input schemas ───────────────────────── */

const SIZE_VALUES = IMAGE_RATIOS.flatMap(r => IMAGE_TIERS.map(t => `${r.sizes[t.id][0]}x${r.sizes[t.id][1]}`));
const LOOK_IDS = PHOTO_LOOKS.map(l => l.id) as [string, ...string[]];
const POSE_IDS = new Set(POSES.map(p => p.id));
const PLATFORMS = ["instagram", "facebook", "threads", "x", "xiaohongshu", "tiktok"] as const;

const id = z.string().regex(/^[\w:.-]{1,120}$/, "代號格式不正確");
const requestId = z.string().regex(/^[\w-]{8,100}$/, "request_id 必須是 8–100 個英數、底線或連字號").optional();
/** 選填：呼叫端自己設的預算；不給就不設上限。 */
const maxCredits = z.number().int().min(1).max(10_000_000).optional();

const searchInput = z.object({
  library: z.enum(["costume", "portrait"]),
  query: z.string().trim().max(60).optional(),
  category: z.string().trim().max(60).optional(),
  limit: z.number().int().min(1).max(30).optional().default(12),
  offset: z.number().int().min(0).max(10000).optional().default(0),
}).strict();

const sources = {
  character_id: id.optional(),
  portrait_id: id.optional(),
  costume_ids: z.array(id).max(2, "costume_ids 最多 2 個").optional().default([]),
  watermark: z.boolean().optional().default(false),
  max_credits: maxCredits,
  request_id: requestId,
};

const photosetInput = z.object({
  ...sources,
  scene_id: id.optional(),
  poses: z.array(z.string().max(60)).max(PARTNER_PRICING.photosetCount.max).optional().default([]),
  look: z.enum(LOOK_IDS).optional().default("natural"),
  count: z.number().int().min(PARTNER_PRICING.photosetCount.min).max(PARTNER_PRICING.photosetCount.max).optional().default(6),
  size: z.string().refine(v => SIZE_VALUES.includes(v), "size 必須是 list_options 列出的尺寸之一").optional().default("1776x2368"),
  theme: z.string().trim().max(1000).optional(),
}).strict().superRefine((v, ctx) => {
  if (!v.character_id && !v.portrait_id && !v.scene_id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["character_id"], message: "至少要指定 character_id、portrait_id 或 scene_id 其中一個" });
  }
});

const imageInput = z.object({
  ...sources,
  scene_id: id.optional(),
  prompt: z.string().trim().min(1, "prompt 不可為空").max(3000),
  count: z.number().int().min(PARTNER_PRICING.imageCount.min).max(PARTNER_PRICING.imageCount.max).optional().default(1),
  size: z.string().refine(v => SIZE_VALUES.includes(v), "size 必須是 list_options 列出的尺寸之一").optional().default("2048x2048"),
  model: z.enum(["seedream", "gpt"]).optional().default("seedream"),
}).strict().superRefine((v, ctx) => {
  if (v.model === "gpt" && hasSources(v)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["model"], message: "model=gpt 只能純文字生圖，不能帶角色、人像、服裝或場景" });
  }
});

const QUOTE_KINDS = ["photoset", "image", "ugc_keyframes", "ugc_video", "ugc_finish"] as const;
const quoteInput = z.object({
  kind: z.enum(QUOTE_KINDS),
  count: z.number().int().min(1).max(PARTNER_PRICING.photosetCount.max).optional(),
  watermark: z.boolean().optional().default(false),
  text_only: z.boolean().optional().default(false),
  model: z.enum(["seedream", "gpt"]).optional().default("seedream"),
  size: z.string().refine(v => SIZE_VALUES.includes(v), "size 必須是 list_options 列出的尺寸之一").optional(),
  seconds: z.number().int().min(1).max(60).optional(),
  video_model: z.enum(["wan", "kling", "seedance", "happywan"]).optional().default("kling"),
  resolution: z.enum(["720p", "1080p"]).optional().default("720p"),
  narration_lines: z.number().int().min(0).max(8).optional().default(0),
  music: z.boolean().optional().default(true),
  sound_fx: z.boolean().optional().default(true),
}).strict();

/** 有沒有帶參考圖（角色、人像、服裝、場景）。沒有＝文字生圖價，有＝圖片修改價，跟網站一樣。 */
function hasSources(v: { character_id?: string; portrait_id?: string; costume_ids?: string[]; scene_id?: string }) {
  return !!(v.character_id || v.portrait_id || (v.costume_ids?.length ?? 0) > 0 || v.scene_id);
}

const jobInput = z.object({ job_id: z.string().regex(/^[0-9a-fA-F-]{8,64}$/, "job_id 格式不正確"), wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional().default(0) }).strict();

const postInput = z.object({
  platform: z.enum(PLATFORMS),
  topic: z.string().trim().min(1).max(500),
  image_urls: z.array(z.string().max(2000)).max(4).optional().default([]),
  character_name: z.string().trim().max(60).optional(),
  tone: z.string().trim().max(100).optional(),
  language: z.enum(["zh-TW", "zh-CN", "en", "ja", "vi"]).optional().default("zh-TW"),
  variants: z.number().int().min(1).max(3).optional().default(1),
}).strict();

const empty = z.object({}).strict();

/* JSON Schemas shown to the agent (kept by hand next to the zod schemas above). */
const S = {
  str: (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra }),
  int: (description: string, min: number, max: number, extra: Record<string, unknown> = {}) => ({ type: "integer", description, minimum: min, maximum: max, ...extra }),
  bool: (description: string) => ({ type: "boolean", description }),
};
const sourceProps = {
  character_id: S.str("網站角色庫的角色 id（list_characters）。會用它的四視圖當參考圖，臉和造型才會一致。"),
  portrait_id: S.str("人像圖庫的 id（search_library library=portrait）。沒有自己的角色時，用它當人物。"),
  costume_ids: { type: "array", items: { type: "string" }, maxItems: 2, description: "服裝圖庫的 id（search_library library=costume），最多 2 套。" },
  scene_id: S.str("網站場景庫的 id（list_scenes）。指定時以這個場景為背景。"),
  watermark: S.bool(`要不要浮水印。不要浮水印每張多 ${WATERMARK_REMOVAL_COST} 積分。預設 false。`),
  max_credits: S.int("選填：這次最多願意花的積分，實際花費超過就不會送出。不給就不設上限（建議先用 quote 查價）。", 1, 10000000),
  request_id: S.str("自訂的請求代號（8–100 字元）。網路中斷重送時帶同一個，不會重複扣款。"),
};

const BASE_MCP_TOOLS = [
  {
    name: "list_characters",
    title: "列出角色",
    description: "列出這個帳號在網站角色庫裡的角色（名字、描述、參考圖、建立與修改時間），最近修改的在前。同名的角色用 created_at、description 與 preview 分辨。生成時用 character_id 指定，臉和造型會保持一致。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_scenes",
    title: "列出場景",
    description: "列出這個帳號在網站場景庫裡的場景（名字、描述、參考圖）。生成時用 scene_id 指定背景。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "search_library",
    title: "搜尋服裝／人像圖庫",
    description: "搜尋網站的素材圖庫：costume＝服裝（約 3,400 套），portrait＝人像（約 1,500 張）。回傳 id、名稱、分類、套用描述、標籤與預覽圖，以及 categories（可用的分類）。關鍵字比對名稱、套用描述與標籤；用具體的款式詞（西裝、襯衫、風衣）比用「男士」「女性」這類詞準。找不到時先不帶 query 看 categories 再用 category 篩。",
    inputSchema: {
      type: "object",
      properties: {
        library: { type: "string", enum: ["costume", "portrait"], description: "costume 服裝；portrait 人像" },
        query: S.str("關鍵字，例如「風衣」「針織」「短髮」。比對名稱與標籤。"),
        category: S.str("分類名稱（回傳結果的 categories 會列出可用分類）。"),
        limit: S.int("一次幾筆，預設 12。", 1, 30),
        offset: S.int("從第幾筆開始，翻頁用。", 0, 10000),
      },
      required: ["library"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_options",
    title: "列出姿勢、風格、尺寸",
    description: "列出套圖可用的姿勢 id、拍攝風格（look）與圖片尺寸。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_balance",
    title: "查積分餘額",
    description: "查這個帳號目前的積分。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "quote",
    title: "報價",
    description: "生成前先查要花多少積分、餘額夠不夠。不會扣款。photoset／image 給 count；ugc_keyframes 給 count（幾張關鍵幀）；ugc_video 給 seconds、video_model、resolution（一段影片）；ugc_finish 給 seconds（整支片長）、narration_lines（要配音的旁白句數）、music、sound_fx，回傳 credits（預收上限）與 credits_min（已有聲音的段落退回音效後最少會收的）。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: QUOTE_KINDS, description: "photoset 套圖；image 單張或少量圖片；ugc_keyframes UGC 關鍵幀；ugc_video UGC 一段影片；ugc_finish UGC 完片後製" },
        count: S.int("張數。套圖 2–10，圖片 1–4，關鍵幀 1–8。", 1, PARTNER_PRICING.photosetCount.max),
        seconds: S.int("ugc_video：這一段幾秒。ugc_finish：整支片長幾秒。", 1, 60),
        video_model: { type: "string", enum: ["wan", "kling", "seedance", "happywan"], description: "ugc_video 用的模型，預設 kling。" },
        resolution: { type: "string", enum: ["720p", "1080p"], description: "ugc_video 的畫質，預設 720p。" },
        narration_lines: S.int("ugc_finish：要配音的旁白句數（有給 voice 時，narration 不是空的鏡頭數），預設 0。", 0, 8),
        music: S.bool("ugc_finish：加配樂，預設 true。"),
        sound_fx: S.bool("ugc_finish：無聲片段補音效，預設 true。"),
        watermark: S.bool("要不要浮水印，預設 false。"),
        text_only: S.bool("image 且不帶任何角色、人像、服裝、場景時填 true（文字生圖價較便宜）。"),
        model: { type: "string", enum: ["seedream", "gpt"], description: "text_only 時可選 gpt（GPT Image，擅長圖中文字與海報），2K 較貴。" },
        size: S.str("尺寸（list_options）。GPT 的 2K 和 1K／1.5K 價格不同。"),
      },
      required: ["kind"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_photoset",
    title: "生成一系列套圖",
    description: "用角色（或人像）、服裝、場景、姿勢與風格生成一組 2–10 張風格一致的套圖，適合社群貼文的多圖輪播。沒帶 costume_ids 會沿用角色原本的穿著（回傳的 note 會提醒），要換裝請先用 search_library 選服裝。會扣積分，失敗自動退回。回傳 job_id，再用 get_job 取圖。",
    inputSchema: {
      type: "object",
      properties: {
        ...sourceProps,
        poses: { type: "array", items: { type: "string" }, maxItems: PARTNER_PRICING.photosetCount.max, description: "姿勢 id（list_options）。給 2 個以上時，張數就是姿勢數量。" },
        look: { type: "string", enum: LOOK_IDS, description: "拍攝風格（list_options），預設 natural。" },
        count: S.int("張數，預設 6。", PARTNER_PRICING.photosetCount.min, PARTNER_PRICING.photosetCount.max),
        size: S.str("尺寸（list_options），預設 1776x2368（3:4 直式）。"),
        theme: S.str("這組圖的主題與要求，例如「秋天街拍、咖啡廳、溫暖色調」。"),
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "create_image",
    title: "生成圖片",
    description: `依提示詞生成 1–4 張圖，可帶入角色、人像、服裝與場景當參考圖。價格跟網站一樣：純文字每張 ${TEXT_IMAGE_COST} 積分（GPT 1K／1.5K ${GPT_IMAGE_COST}、2K ${GPT_IMAGE_2K_COST}），帶參考圖每張 ${IMAGE_COST}，不要浮水印各加 ${WATERMARK_REMOVAL_COST}。會扣積分，失敗自動退回。回傳 job_id，再用 get_job 取圖。`,
    inputSchema: {
      type: "object",
      properties: {
        ...sourceProps,
        prompt: S.str("畫面描述（繁體中文或英文皆可）。"),
        count: S.int("張數，預設 1。", PARTNER_PRICING.imageCount.min, PARTNER_PRICING.imageCount.max),
        size: S.str("尺寸（list_options），預設 2048x2048。"),
        model: { type: "string", enum: ["seedream", "gpt"], description: `預設 seedream。gpt＝GPT Image，擅長圖中文字、海報排版，只能純文字生圖（不能帶角色、人像、服裝、場景）。` },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_job",
    title: "查任務進度",
    description: "查 create_photoset／create_image 的進度。完成後回傳每張圖的永久網址（可直接拿去發文）。生成通常要 30 秒到幾分鐘；帶 wait_seconds 可以讓伺服器等到做完或時間到才回覆，不用一直問。",
    inputSchema: {
      type: "object",
      properties: { job_id: S.str("create_photoset 或 create_image 回傳的 job_id。"), wait_seconds: S.int("最多等幾秒再回覆（0–25，預設 0）。", 0, MAX_WAIT_SECONDS) },
      required: ["job_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "write_post",
    title: "寫社群貼文",
    description: "依平台、主題與圖片寫貼文文案與 hashtag（不扣積分）。只回傳文字，發文請用你自己的社群工具。",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", enum: [...PLATFORMS], description: "要發的平台" },
        topic: S.str("這篇的主題或要傳達的事。"),
        image_urls: { type: "array", items: { type: "string" }, maxItems: 4, description: "get_job 拿到的圖片網址，AI 會看圖寫（最多 4 張，只接受本站網址）。" },
        character_name: S.str("角色名稱（帳號人設），選填。"),
        tone: S.str("語氣，例如「輕鬆可愛」「專業簡潔」。"),
        language: { type: "string", enum: ["zh-TW", "zh-CN", "en", "ja", "vi"], description: "語言，預設 zh-TW。" },
        variants: S.int("寫幾個版本，預設 1。", 1, 3),
      },
      required: ["platform", "topic"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
] as const;

export const MCP_TOOLS = [...BASE_MCP_TOOLS, ...STUDIO_TOOLS];

/** 開發者 STUDIO（模型中轉）：直接調用模型目錄裡的模型。帳號要先在網站「開發者 STUDIO」開通。 */
export const RELAY_TOOLS = [
  {
    name: "relay_list_models",
    title: "開發者 STUDIO：列出模型",
    description: "列出可直接調用的圖片、影片、聲音模型與參考價（不扣積分）。帳號需先在網站的「開發者 STUDIO」開通。",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["image", "video", "audio", "3d"], description: "只看某一類。3d＝做 3D 模型檔的模型（成品是 GLB 等檔案的網址，最後一個通常是預覽圖）。" },
        query: S.str("關鍵字（模型名稱或廠商），空白分隔表示都要符合。"),
        limit: S.int("一頁幾筆，預設 30。", 1, 100),
        offset: S.int("從第幾筆開始，預設 0。", 0, 5000),
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "relay_get_model",
    title: "開發者 STUDIO：模型參數",
    description: "看一個模型的參數（名稱、型別、必填、可選值、預設）與參考價（不扣積分）。",
    inputSchema: {
      type: "object",
      properties: { model: S.str("relay_list_models 回傳的模型 id。") },
      required: ["model"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "relay_quote",
    title: "開發者 STUDIO：報價",
    description: "用實際的參數算這次生成要多少積分（不扣積分、不生成）。價格以積分、台幣、美金三種顯示。",
    inputSchema: {
      type: "object",
      properties: {
        model: S.str("模型 id。"),
        input: { type: "object", description: "模型參數，照 relay_get_model 的 params 填。素材請給公開的 https 網址。" },
      },
      required: ["model", "input"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "relay_generate",
    title: "開發者 STUDIO：生成",
    description: "調用模型生成，會扣積分；失敗全額退回。回傳任務 id，之後用 relay_get_result 取結果。",
    inputSchema: {
      type: "object",
      properties: {
        model: S.str("模型 id。"),
        input: { type: "object", description: "模型參數，照 relay_get_model 的 params 填。" },
        max_credits: { type: "number", exclusiveMinimum: 0, description: "選填：這次最多願意花多少積分，超過就不生成。不給就不設上限。" },
        request_id: S.str("你自己取的唯一代號；重送同一個代號不會重複扣款。"),
      },
      required: ["model", "input"],
      additionalProperties: false,
    },
  },
  {
    name: "relay_get_result",
    title: "開發者 STUDIO：取結果",
    description: "查 relay_generate 的任務狀態；成功時回傳成品網址與實際扣的積分。帶 wait_seconds 可以讓伺服器等到做完或時間到才回覆。",
    inputSchema: {
      type: "object",
      properties: { job_id: S.str("relay_generate 回傳的 id。"), wait_seconds: S.int("最多等幾秒再回覆（0–25，預設 0）。", 0, MAX_WAIT_SECONDS) },
      required: ["job_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "relay_usage",
    title: "開發者 STUDIO：用量",
    description: "看開發者 STUDIO 今天與近 30 天花了多少、每日上限、進行中的任務數，以及最近的任務（不扣積分）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
] as const;
const RELAY_TOOL_NAMES = new Set<string>(RELAY_TOOLS.map(t => t.name));

const studioReady = (deps: AgentMcpDeps) => !!(deps.site && deps.importImage && deps.scriptToScenes);
/** Tools this server offers (UGC and drama only when the site bridge is wired; relay only when wired). */
export function toolsFor(deps: AgentMcpDeps) {
  const base = studioReady(deps) ? MCP_TOOLS : [...BASE_MCP_TOOLS];
  return deps.relay ? [...base, ...RELAY_TOOLS] : base;
}

const SERVER_INSTRUCTIONS = `AI 創意工坊的生成工具。一般流程：
1. list_characters／search_library 找人物，search_library library=costume 找服裝，list_scenes 找背景，list_options 看姿勢與風格。
2. quote 報價，確認在預算內。
3. create_photoset（多張套圖）或 create_image，帶 request_id（max_credits 選填：想限制這次最多花多少才給）。
4. 每 10–20 秒 get_job，直到 status 為 succeeded（或 failed），拿到圖片網址。
5. write_post 寫文案，再用你自己的社群工具發文。
規則：不生成成人或性暗示內容；不生成未成年人；真人樣貌只能用已取得同意的角色。
relay_* 工具是開發者 STUDIO：直接調用模型目錄裡的模型（relay_list_models → relay_get_model → relay_quote → relay_generate → relay_get_result），帳號要先在網站的「開發者 STUDIO」開通。模型目錄每 6 小時和上游同步一次，新模型會自動出現在 relay_list_models，所以每次用之前先查目錄與參數，不要寫死模型清單；relay_usage 看用量與最近任務。
查進度的工具（check_progress、get_job、relay_get_result）都可以帶 wait_seconds 讓伺服器等到做完再回，比一直問省事。`;

/* ───────────────────────── tools ───────────────────────── */

type Ctx = { token: string; tokenId: string; userId: string };

function parse<T>(schema: z.ZodType<T, any, any>, args: unknown): T {
  const r = schema.safeParse(args ?? {});
  if (!r.success) {
    const first = r.error.issues[0];
    throw new McpToolError("invalid_arguments", `${first.path.join(".") || "參數"}：${first.message}`);
  }
  return r.data;
}

/** 套圖與帶參考圖的圖片：跟網站的圖片修改同價。 */
function perImage(watermark: boolean) {
  return imageCost(watermark);
}

async function partnerOrThrow(deps: AgentMcpDeps, ctx: Ctx, req: Parameters<AgentMcpDeps["partner"]>[1]) {
  const r = await deps.partner(ctx.token, req);
  if (r.status >= 400) {
    const body = r.body && typeof r.body === "object" ? r.body : {};
    throw new McpToolError(typeof body.code === "string" ? body.code : `http_${r.status}`,
      typeof body.error === "string" ? body.error : "伺服器發生錯誤，請稍後再試。");
  }
  return r.body;
}

/** Reference images and notes from the chosen character / portrait / costumes / scene. */
async function gatherSources(deps: AgentMcpDeps, ctx: Ctx, v: { character_id?: string; portrait_id?: string; costume_ids: string[]; scene_id?: string }) {
  const refs: string[] = [];
  const notes: string[] = [];
  let character: McpCharacter | undefined;
  let scene: McpScene | undefined;
  if (v.character_id) {
    character = (await deps.listCharacters(ctx.userId)).find(c => c.id === v.character_id);
    if (!character) throw new McpToolError("not_found", "找不到這個角色（只能用這個帳號自己的角色）。");
    const imgs = character.images.slice(0, 4);
    if (imgs.length === 0) throw new McpToolError("character_not_ready", "這個角色還沒有參考圖，請先在網站上完成角色。");
    notes.push(`參考圖第 ${refs.length + 1}–${refs.length + imgs.length} 張是角色「${character.name}」：臉、髮型、體型都要和參考圖一致。`);
    refs.push(...imgs);
  }
  const assetIds = [...(v.portrait_id ? [v.portrait_id] : []), ...v.costume_ids];
  const assets = assetIds.length ? await deps.getAssets(assetIds) : [];
  const byId = new Map(assets.map(a => [a.id, a]));
  if (v.portrait_id) {
    const p = byId.get(v.portrait_id);
    if (!p || p.library !== "portrait") throw new McpToolError("not_found", "找不到這張人像（portrait_id）。");
    if (p.imageUrl) { refs.push(p.imageUrl); notes.push(`參考圖第 ${refs.length} 張是人物的長相：臉和髮型要和它一致。`); }
    if (p.usage) notes.push(`人物：${p.usage}`);
  }
  for (const cid of v.costume_ids) {
    const c = byId.get(cid);
    if (!c || c.library !== "costume") throw new McpToolError("not_found", `找不到這套服裝：${cid}`);
    if (c.imageUrl) { refs.push(c.imageUrl); notes.push(`參考圖第 ${refs.length} 張是服裝「${c.name}」：照它的款式、顏色與材質穿上，只取衣服，不取裡面的人。`); }
    notes.push(`服裝：${c.usage || c.name}`);
  }
  if (v.scene_id) {
    scene = (await deps.listScenes(ctx.userId)).find(s => s.id === v.scene_id);
    if (!scene) throw new McpToolError("not_found", "找不到這個場景（只能用這個帳號自己的場景）。");
    if (scene.images.length === 0) throw new McpToolError("scene_not_ready", "這個場景還沒有參考圖。");
  }
  return { refs, notes, character, scene };
}

/** The partner API answers 202 { job_id, status, credits_charged }. */
function accepted(job: any, cost: number, images: number, note?: string) {
  return {
    job_id: job?.job_id ?? null,
    status: job?.status ?? "queued",
    credits: typeof job?.credits_charged === "number" ? job.credits_charged : cost,
    images,
    note,
    next: "每 10–20 秒呼叫 get_job，直到 status 為 succeeded（或 failed）。",
  };
}

function checkBudget(deps: AgentMcpDeps, cost: number, max: number | undefined) {
  if (max !== undefined && cost > max) {
    throw new McpToolError("over_budget", `這次要 ${cost} 積分，超過 max_credits（${max}）。請調整張數或提高預算後再試。`, { credits: cost });
  }
  if (cost > deps.maxCreditsPerCall) {
    throw new McpToolError("over_call_limit", `一次最多 ${deps.maxCreditsPerCall} 積分，這次要 ${cost}。請分成幾次生成。`, { credits: cost });
  }
}

const relayModelId = z.string().regex(/^[\w.:/-]{2,160}$/, "模型 id 格式不對");
const relayListInput = z.object({
  type: z.enum(["image", "video", "audio", "3d"]).optional(), query: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).max(5000).optional(),
}).strict();
const relayModelInput = z.object({ model: relayModelId }).strict();
const relayQuoteInput = z.object({ model: relayModelId, input: z.record(z.unknown()) }).strict();
const relayGenerateInput = z.object({
  model: relayModelId, input: z.record(z.unknown()),
  max_credits: z.number().positive().optional(), request_id: z.string().regex(/^[\x21-\x7e]{1,128}$/).optional(),
}).strict();
const waitSeconds = z.number().int().min(0).max(MAX_WAIT_SECONDS).optional().default(0);
const relayResultInput = z.object({ job_id: z.string().regex(/^[0-9a-fA-F-]{8,64}$/), wait_seconds: waitSeconds }).strict();
/** 這些錯誤要使用者本人到網站處理，重送沒有用。 */
const RELAY_NEXT: Record<string, string> = {
  relay_not_enabled: "請帳號本人登入網站，到「開發者 STUDIO」閱讀條款並按開通；開通後這些工具就能用，不用換權杖。",
  relay_suspended: "這個帳號的開發者功能被停用了，請聯絡客服；其他工具（套圖、UGC、漫劇）不受影響。",
  relay_unavailable: "開發者 STUDIO 目前整站沒有開放；請改用 create_image、ugc_* 等固定功能。",
};

async function callRelayTool(deps: AgentMcpDeps, ctx: Ctx, name: string, args: unknown): Promise<unknown> {
  if (!deps.relay) throw new McpToolError("unavailable", "這個伺服器沒有開放開發者 STUDIO 工具。");
  const send = async (req: Parameters<NonNullable<AgentMcpDeps["relay"]>>[1]) => {
    const r = await deps.relay!(ctx.token, req);
    if (r.status >= 400) {
      const body = r.body && typeof r.body === "object" ? r.body : {};
      const code = typeof body.code === "string" ? body.code : `http_${r.status}`;
      throw new McpToolError(code, typeof body.error === "string" ? body.error : "伺服器發生錯誤，請稍後再試。",
        RELAY_NEXT[code] ? { next: RELAY_NEXT[code] } : {});
    }
    return r.body;
  };
  switch (name) {
    case "relay_list_models": {
      const v = parse(relayListInput, args);
      const q = new URLSearchParams();
      if (v.type) q.set("type", v.type);
      if (v.query) q.set("q", v.query);
      if (v.limit !== undefined) q.set("limit", String(v.limit));
      if (v.offset !== undefined) q.set("offset", String(v.offset));
      return send({ method: "GET", path: `/models${q.size ? `?${q}` : ""}` });
    }
    case "relay_get_model": {
      const v = parse(relayModelInput, args);
      return send({ method: "GET", path: `/models?id=${encodeURIComponent(v.model)}` });
    }
    case "relay_quote": {
      const v = parse(relayQuoteInput, args);
      return send({ method: "POST", path: "/quote", body: { model: v.model, input: v.input } });
    }
    case "relay_generate": {
      const v = parse(relayGenerateInput, args);
      return send({
        method: "POST", path: "/generations",
        body: { model: v.model, input: v.input, ...(v.max_credits !== undefined ? { max_credits: v.max_credits } : {}) },
        idempotencyKey: v.request_id ?? randomUUID(),
      });
    }
    case "relay_get_result": {
      const v = parse(relayResultInput, args);
      return waitWhilePending(() => send({ method: "GET", path: `/generations/${v.job_id}` }), v.wait_seconds, 15, deps.sleep);
    }
    case "relay_usage": {
      parse(empty, args);
      return send({ method: "GET", path: "/usage" });
    }
    default:
      throw new McpToolError("unknown_tool", `沒有這個工具：${name}`);
  }
}

export async function callTool(deps: AgentMcpDeps, ctx: Ctx, name: string, args: unknown): Promise<unknown> {
  if (RELAY_TOOL_NAMES.has(name)) return callRelayTool(deps, ctx, name, args);
  if (STUDIO_TOOL_NAMES.has(name)) {
    if (!studioReady(deps)) throw new McpToolError("unavailable", "這個伺服器沒有開放 UGC 與漫劇工具。");
    return callStudioTool(deps as StudioDeps, ctx, name, args, McpToolError);
  }
  switch (name) {
    case "list_characters": {
      parse(empty, args);
      const items = await deps.listCharacters(ctx.userId);
      return { characters: items.map(c => ({ id: c.id, name: c.name, description: c.description, style: c.style, preview: c.images[0] ?? null, ready: c.images.length > 0, created_at: c.createdAt ?? null, updated_at: c.updatedAt ?? null })) };
    }
    case "list_scenes": {
      parse(empty, args);
      const items = await deps.listScenes(ctx.userId);
      return { scenes: items.map(s => ({ id: s.id, name: s.name, description: s.description, preview: s.images[0] ?? null, ready: s.images.length > 0 })) };
    }
    case "search_library": {
      const v = parse(searchInput, args);
      const r = await deps.searchAssets({ library: v.library, query: v.query, category: v.category, limit: v.limit, offset: v.offset });
      return {
        total: r.total, offset: v.offset, categories: r.categories,
        items: r.items.map(a => ({ id: a.id, name: a.name, category: a.category, usage: a.usage, tags: a.tags, preview: a.imageUrl })),
      };
    }
    case "list_options": {
      parse(empty, args);
      return {
        looks: PHOTO_LOOKS.map(l => ({ id: l.id, label: l.label, hint: l.hint })),
        poses: POSES.map(p => ({ id: p.id, category: p.category, name: p.name, framing: p.framing })),
        sizes: IMAGE_RATIOS.map(r => ({ ratio: r.id, sizes: IMAGE_TIERS.map(t => `${r.sizes[t.id][0]}x${r.sizes[t.id][1]}`) })),
        photoset_count: PARTNER_PRICING.photosetCount,
        image_count: PARTNER_PRICING.imageCount,
      };
    }
    case "get_balance": {
      parse(empty, args);
      return await partnerOrThrow(deps, ctx, { method: "GET", path: "/balance" });
    }
    case "quote": {
      const v = parse(quoteInput, args);
      const need = (field: "count" | "seconds") => {
        const n = v[field];
        if (n === undefined) throw new McpToolError("invalid_arguments", `${field}：${v.kind} 要給 ${field}`);
        return n;
      };
      const balanceOf = async () => Number((await partnerOrThrow(deps, ctx, { method: "GET", path: "/balance" }))?.credits) || 0;
      const answer = async (credits: number, more: Record<string, unknown>) => {
        const balance = await balanceOf();
        return { credits, ...more, balance, enough: balance >= credits, max_credits_per_call: Number.isFinite(deps.maxCreditsPerCall) ? deps.maxCreditsPerCall : null };
      };
      if (v.kind === "ugc_keyframes") {
        const count = need("count");
        if (count > 8) throw new McpToolError("invalid_arguments", "count：關鍵幀一次 1–8 張");
        return answer(count * imageCost(false), { per_image: imageCost(false) });
      }
      if (v.kind === "ugc_video") {
        const seconds = need("seconds");
        const spec = VIDEO_MODELS[v.video_model];
        if (seconds < spec.minSeconds || seconds > spec.maxSeconds) throw new McpToolError("invalid_arguments", `seconds：${spec.label} 一次 ${spec.minSeconds}–${spec.maxSeconds} 秒。`);
        const per = videoCostPerSecond(v.video_model, v.resolution);
        return answer(Math.round(seconds * per), { per_second: per, video_model: v.video_model, resolution: v.resolution });
      }
      if (v.kind === "ugc_finish") {
        const seconds = need("seconds");
        const voice = v.narration_lines * UGC_FINISH_COST.voiceLine;
        const music = v.music ? UGC_FINISH_COST.music : 0;
        const soundFxMax = v.sound_fx ? soundFxCost(seconds) : 0;
        return answer(voice + music + soundFxMax, {
          credits_min: voice + music, breakdown: { narration: voice, music, sound_fx_max: soundFxMax },
          note: "credits 是預收上限（ugc_finish 的 max_credits 要不小於它）。音效只收沒有聲音的段落：WAN、Seedance 做的片本來有聲音，做完會退回；沒成功的旁白與配樂也會退。",
        });
      }
      const count = need("count");
      const range = v.kind === "photoset" ? PARTNER_PRICING.photosetCount : PARTNER_PRICING.imageCount;
      if (count < range.min || count > range.max) throw new McpToolError("invalid_arguments", `count：${v.kind} 的張數是 ${range.min}–${range.max}`);
      const each = v.kind === "image" && v.text_only
        ? apiImageCost({ watermark: v.watermark, hasReferences: false, model: v.model, size: v.size ?? "2048x2048" })
        : perImage(v.watermark);
      return answer(each * count, { per_image: each });
    }
    case "create_photoset": {
      const v = parse(photosetInput, args);
      const badPose = v.poses.find(p => !POSE_IDS.has(p));
      if (badPose) throw new McpToolError("invalid_arguments", `poses：沒有這個姿勢 id「${badPose}」，請用 list_options 查。`);
      const count = v.poses.length >= 2 ? v.poses.length : v.count;
      const cost = perImage(v.watermark) * count;
      checkBudget(deps, cost, v.max_credits);
      const src = await gatherSources(deps, ctx, v);
      const refs = src.refs.slice(0, PARTNER_PRICING.photosetMaxReferenceImages);
      const direction = [v.theme ? `主題：${v.theme}` : "", ...src.notes].filter(Boolean).join("\n").slice(0, 2000);
      const body = {
        mode: src.scene ? "scene" : "character",
        ...(src.scene ? { scene_image_url: src.scene.images[0] } : {}),
        reference_image_urls: refs,
        quality_style: v.look,
        poses: v.poses,
        count,
        size: v.size,
        ...(src.scene ? {} : { planner: "ai" }),
        ...(direction ? { direction } : {}),
        watermark: v.watermark,
        nsfw: false,
        external_ref: "mcp",
      };
      const job = await partnerOrThrow(deps, ctx, { method: "POST", path: "/photosets", body, idempotencyKey: v.request_id ?? randomUUID() });
      return accepted(job, cost, count, v.costume_ids.length === 0 && !src.scene
        ? "這次沒有指定服裝（costume_ids），會沿用角色或人像原本的穿著。要換裝請先 search_library library=costume 選好再送。" : undefined);
    }
    case "create_image": {
      const v = parse(imageInput, args);
      const cost = apiImageCost({ watermark: v.watermark, hasReferences: hasSources(v), model: v.model, size: v.size }) * v.count;
      checkBudget(deps, cost, v.max_credits);
      const src = await gatherSources(deps, ctx, v);
      const refs = [...src.refs];
      if (src.scene) { refs.push(src.scene.images[0]); src.notes.push(`參考圖第 ${refs.length} 張是場景「${src.scene.name}」：用它當背景。`); }
      const prompt = [v.prompt, ...src.notes].join("\n").slice(0, 4000);
      const body = {
        prompt, size: v.size, reference_image_urls: refs.slice(0, PARTNER_PRICING.maxReferenceImages),
        count: v.count, watermark: v.watermark, nsfw: false, external_ref: "mcp",
        ...(v.model === "gpt" ? { model: "gpt" } : {}),
      };
      const job = await partnerOrThrow(deps, ctx, { method: "POST", path: "/images", body, idempotencyKey: v.request_id ?? randomUUID() });
      return accepted(job, cost, v.count);
    }
    case "get_job": {
      const v = parse(jobInput, args);
      return waitWhilePending(() => partnerOrThrow(deps, ctx, { method: "GET", path: `/jobs/${v.job_id}` }) as Promise<Record<string, any>>, v.wait_seconds, 10, deps.sleep);
    }
    case "write_post": {
      const v = parse(postInput, args);
      const urls = v.image_urls.filter(u => { try { return new URL(u).protocol === "https:" && deps.isCdnUrl(u); } catch { return false; } });
      if (urls.length !== v.image_urls.length) throw new McpToolError("invalid_arguments", "image_urls 只接受本站生成的圖片網址（get_job 回傳的）。");
      const raw = await deps.writeText(postPrompt(v), urls);
      return { posts: parsePosts(raw, v.variants) };
    }
    default:
      throw new McpToolError("unknown_tool", `沒有這個工具：${name}`);
  }
}

const PLATFORM_NOTE: Record<(typeof PLATFORMS)[number], string> = {
  instagram: "Instagram：第一行就要抓住目光，150–300 字，段落短，適量 emoji，hashtag 8–15 個放最後。",
  facebook: "Facebook：像跟朋友說話，100–250 字，結尾一個互動問題，hashtag 2–5 個。",
  threads: "Threads：口語、短，80–200 字，像隨手分享，hashtag 0–3 個。",
  x: "X：一則 120 字以內（英文 260 字元以內），hashtag 1–3 個。",
  xiaohongshu: "小紅書：標題 20 字以內加 emoji，內文分點、實用感，300–600 字，hashtag 5–10 個。",
  tiktok: "TikTok：說明文字 50–150 字，口語、有梗，hashtag 3–6 個。",
};
const LANGUAGE_NOTE: Record<string, string> = {
  "zh-TW": "繁體中文（台灣用語）", "zh-CN": "簡體中文（中國大陸用語）", en: "English", ja: "日本語", vi: "Tiếng Việt",
};

export function postPrompt(v: z.infer<typeof postInput>): string {
  return `你是社群小編。替一個 AI 角色帳號寫一篇貼文。
【平台】${PLATFORM_NOTE[v.platform]}
【主題】${v.topic}
${v.character_name ? `【帳號角色】${v.character_name}（用這個角色的第一人稱寫）\n` : ""}${v.tone ? `【語氣】${v.tone}\n` : ""}【語言】${LANGUAGE_NOTE[v.language]}
${v.image_urls.length ? "附上的圖片就是這篇要發的圖，文案要和畫面對得上，但不要逐張描述。\n" : ""}規則：不寫性暗示或成人內容；不寫醫療、療效或保證收益的說法；不冒充真人或品牌；不捏造價格、數據或活動。
請寫 ${v.variants} 個不同的版本，只回傳 JSON，不要其他說明：
{"posts":[{"caption":"貼文內文","hashtags":["#標籤"]}]}`;
}

export function parsePosts(raw: string, variants: number): { caption: string; hashtags: string[] }[] {
  const tryParse = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  const obj = (fenced && tryParse(fenced.trim())) || tryParse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "");
  const list = Array.isArray(obj?.posts) ? obj.posts : [];
  const posts = list.slice(0, variants).map((p: any) => ({
    caption: String(p?.caption ?? "").trim().slice(0, 3000),
    hashtags: (Array.isArray(p?.hashtags) ? p.hashtags : [])
      .map((h: unknown) => String(h).trim().replace(/^#?/, "#").replace(/\s+/g, ""))
      .filter((h: string) => h.length > 1).slice(0, 30),
  })).filter((p: { caption: string }) => p.caption);
  if (posts.length === 0) throw new McpToolError("write_failed", "AI 這次沒有寫出可用的文案，請再試一次。");
  return posts;
}

/* ───────────────────────── JSON-RPC over HTTP ───────────────────────── */

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: RpcMessage["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });

export function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    ...(value && typeof value === "object" && !Array.isArray(value) ? { structuredContent: value } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

export async function handleRpc(deps: AgentMcpDeps, ctx: Ctx, msg: RpcMessage): Promise<object | null> {
  const isNotification = msg.id === undefined;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return isNotification ? null : rpcError(msg.id, -32600, "Invalid Request");
  }
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, …
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS + (studioReady(deps) ? STUDIO_INSTRUCTIONS : "") + `\n工具失敗時回 { error, code, retryable }；retryable=true 才值得等一下重送，價格相關的錯誤另帶 credits。\n版本 ${MCP_SERVER_INFO.version}。最近變更：\n${MCP_CHANGELOG.slice(0, 3).join("\n")}`,
      });
    }
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, { tools: toolsFor(deps) });
    case "tools/call": {
      const name = msg.params?.name;
      if (typeof name !== "string") return rpcError(msg.id, -32602, "Invalid params: name is required");
      if (!toolsFor(deps).some(t => t.name === name)) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      try {
        return rpcResult(msg.id, toolResult(await callTool(deps, ctx, name, msg.params?.arguments)));
      } catch (e) {
        if (e instanceof McpToolError) return rpcResult(msg.id, toolResult(toolErrorBody(e.code, e.message, e.extra), true));
        // Never echo unexpected error text: it may contain provider or path details.
        console.error("[MCP] tool failed:", name, e instanceof Error ? e.message.slice(0, 120) : "unknown");
        return rpcResult(msg.id, toolResult(toolErrorBody("internal_error", "伺服器發生錯誤，請稍後再試。"), true));
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/* ───────────────────────── express ───────────────────────── */

const FAILED_AUTH_PER_MINUTE = 20;

export function registerAgentMcp(app: Express, deps: AgentMcpDeps) {
  const now = deps.now ?? Date.now;
  const failed = new Map<string, number[]>();

  const unauthorized = (req: Request, res: Response, status: number, message: string, hadToken: boolean) => {
    const meta = deps.resourceMetadataUrl ? `, resource_metadata="${deps.resourceMetadataUrl(req)}"` : "";
    res.setHeader("WWW-Authenticate", `Bearer realm="aichuang-mcp"${hadToken ? ', error="invalid_token"' : ""}${meta}`);
    return res.status(status).json(rpcError(null, -32001, message));
  };

  app.post(MCP_PATH, async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      // Server-to-server only, like the partner API: refuse browser requests (DNS-rebinding guard).
      if (req.headers.origin) return res.status(403).json(rpcError(null, -32001, "這個 MCP 端點只接受伺服器端連線。"));

      const ip = req.ip || "unknown";
      const recent = (failed.get(ip) ?? []).filter(t => now() - t < 60_000);
      if (recent.length >= FAILED_AUTH_PER_MINUTE) {
        res.setHeader("Retry-After", "60");
        return res.status(429).json(rpcError(null, -32001, "驗證失敗次數過多，請稍後再試。"));
      }
      const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "")?.[1];
      const record = token && token.startsWith(PARTNER_TOKEN_PREFIX) ? await deps.findToken(token) : undefined;
      if (!token || !record || record.revokedAt || (record.expiresAt && record.expiresAt.getTime() <= now())) {
        if (token) {
          recent.push(now());
          failed.set(ip, recent);
          if (failed.size > 5000) failed.clear();
        }
        return unauthorized(req, res, 401, token ? "權杖無效、已過期或已撤銷。" : "需要授權：請在 Agent 裡完成登入授權，或帶 Bearer 權杖。", !!token);
      }
      const ctx: Ctx = { token, tokenId: record.id, userId: record.userId };
      // 使用者授權時選的「每次最多花多少積分」比全站上限小時，用使用者選的。
      const callDeps = record.maxCreditsPerCall && record.maxCreditsPerCall < deps.maxCreditsPerCall
        ? { ...deps, maxCreditsPerCall: record.maxCreditsPerCall } : deps;

      const body = req.body;
      const batch = Array.isArray(body);
      const messages: RpcMessage[] = batch ? body : [body];
      if (messages.length === 0 || messages.length > 20 || messages.some(m => !m || typeof m !== "object")) {
        return res.status(400).json(rpcError(null, -32600, "Invalid Request"));
      }
      const replies: object[] = [];
      for (const m of messages) {
        const r = await handleRpc(callDeps, ctx, m);
        if (r) replies.push(r);
      }
      if (replies.length === 0) return res.status(202).end();
      return res.json(batch ? replies : replies[0]);
    } catch (e) {
      console.error("[MCP] request failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
      return res.status(500).json(rpcError(null, -32603, "伺服器發生錯誤，請稍後再試。"));
    }
  });

  // Stateless server: no SSE stream to open and no session to delete.
  app.all(MCP_PATH, (_req, res) => {
    res.setHeader("Allow", "POST");
    res.status(405).json(rpcError(null, -32000, "Method not allowed: use POST."));
  });
}
