/**
 * AtlasCloud provider — the ONLY image AND video generation backend of the
 * app (Seedream 5.5 for images, Alibaba WAN 3.0 for video, see bottom of file).
 *
 * Models (ByteDance Seedream 5.5):
 *   bytedance/seedream-v5.5/edit           1–10 reference images + prompt
 *   bytedance/seedream-v5.5/text-to-image  prompt only (edit requires ≥1 image)
 *
 * Auth header:   Authorization: Bearer ATLASCLOUD_API_KEY
 * Submit job:    POST  {BASE}/api/v1/model/generateImage
 *                body { model, prompt, reference_images?, size, output_format }
 *                returns { code, data: { id, status } }
 * Poll job:      GET   {BASE}/api/v1/model/prediction/{id}
 *                returns { data: { status, outputs[], error } }
 *                status reaches "completed" / "succeeded" on done, "failed" on
 *                failure, otherwise "queued" / "processing".
 *
 * Notes for callers:
 *   - `size` is "W*H" and must be one of the official presets (see below).
 *   - No `seed` and no `watermark` params. The app's own brand watermark is
 *     still applied locally via addWatermark() where the caller asks for it.
 */

const ATLAS_BASE = "https://api.atlascloud.ai";

import { isLargeImageSize } from "@shared/pricing";

export const ATLAS_EDIT_MODEL = "bytedance/seedream-v5.5/edit";
export const ATLAS_T2I_MODEL = "bytedance/seedream-v5.5/text-to-image";
/** GPT Image 2.6 Sunburst text-to-image: optional model for 文字生圖 (ordinary zone only). */
export const ATLAS_GPT_T2I_MODEL = "openai/gpt-image-2.6-sunburst/text-to-image";
/** Gemini image (Nano Banana 3), text-to-image only on the website. 1k and 2k are native; larger tiers are not offered. */
export const ATLAS_GEMINI_T2I_MODEL = "google/nano-banana-3/text-to-image";
export const GPT_IMAGE_QUALITY = "medium";
/** Friendly name for logs / UI. */
export const ATLAS_IMAGE_MODEL_LABEL = "Seedream 5.5";
/** The edit model accepts at most 10 reference images. */
export const ATLAS_MAX_REFERENCE_IMAGES = 10;

export type AtlasUsage =
  | { kind: "image"; model: string; images: number; inputImages: number }
  | { kind: "video"; model: string; seconds: number; resolution: string }
  | { kind: "library"; model: string; images: number }
  | { kind: "audio"; model: string; lines: number }
  | { kind: "music"; model: string; seconds: number }
  | { kind: "sfx"; model: string; seconds: number };
let usageListener: ((u: AtlasUsage) => void) | null = null;
/** Called once per SUCCESSFUL generation (failed jobs are not billed by the provider). */
export function setAtlasUsageListener(fn: ((u: AtlasUsage) => void) | null): void { usageListener = fn; }
function reportUsage(u: AtlasUsage): void {
  try { usageListener?.(u); } catch { /* cost tracking must never break a generation */ }
}

function authHeader(): Record<string, string> {
  const key = process.env.ATLASCLOUD_API_KEY;
  if (!key) throw new Error("ATLASCLOUD_API_KEY 未設定，無法呼叫 AtlasCloud。");
  return { Authorization: `Bearer ${key}` };
}

/** True when the Atlas key is configured (for early 500s in route handlers). */
export function atlasIsConfigured(): boolean {
  return !!process.env.ATLASCLOUD_API_KEY;
}

/* ---------- size mapping ---------- */

/** Official Seedream 5.5 size presets (2k / 1.5k / 1k tiers). */
const ATLAS_SIZE_PRESETS: Array<[number, number]> = [
  [2048, 2048], [2368, 1776], [1776, 2368], [2816, 1584], [1584, 2816],
  [2496, 1664], [1664, 2496], [3136, 1344],
  [1536, 1536], [1792, 1344], [1344, 1792], [2048, 1152], [1152, 2048],
  [1872, 1248], [1248, 1872], [2352, 1008],
  [1024, 1024], [1152, 864], [864, 1152], [1424, 800], [800, 1424],
  [1248, 832], [832, 1248], [1568, 672],
];

const DEFAULT_AREA = 2048 * 2048;

/**
 * Map any app-level size ("2K", "4K", "1440x2560", "1024*1024", "16:9", …)
 * to the closest official preset: aspect ratio first, then pixel budget.
 */
export function toAtlasSize(size: string | null | undefined): string {
  let ratio = 1;
  let area = DEFAULT_AREA;
  const s = (size || "").trim();
  const wh = s.match(/^(\d+)\s*[x*×]\s*(\d+)$/i);
  const ar = s.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (wh) {
    const w = parseInt(wh[1], 10);
    const h = parseInt(wh[2], 10);
    if (w > 0 && h > 0) { ratio = w / h; area = w * h; }
  } else if (ar) {
    const a = parseFloat(ar[1]);
    const b = parseFloat(ar[2]);
    if (a > 0 && b > 0) ratio = a / b;
  } else if (/^1k$/i.test(s)) {
    area = 1024 * 1024;
  }
  let best = ATLAS_SIZE_PRESETS[0];
  let bestScore = Infinity;
  for (const p of ATLAS_SIZE_PRESETS) {
    const score =
      Math.abs(Math.log((p[0] / p[1]) / ratio)) * 10 +
      Math.abs(Math.log((p[0] * p[1]) / area));
    if (score < bestScore) { bestScore = score; best = p; }
  }
  return `${best[0]}*${best[1]}`;
}

/** GPT Image 2.6 sizes up to 2K (larger ones cost much more and are not offered). */
const GPT_SIZE_PRESETS: Array<[number, number]> = [
  [1024, 1024], [1024, 768], [768, 1024], [1024, 1536], [1536, 1024],
  [2048, 2048], [2048, 1152], [1152, 2048], [2560, 1088], [1088, 2560],
];

/** Map an app-level size to the closest GPT Image preset: aspect ratio first, then pixel budget. */
export function toGptSize(size: string | null | undefined): string {
  const [w0, h0] = toAtlasSize(size).split("*").map(Number);
  const ratio = w0 / h0;
  const area = Math.min(w0 * h0, 2048 * 2048);
  let best = GPT_SIZE_PRESETS[0];
  let bestScore = Infinity;
  for (const p of GPT_SIZE_PRESETS) {
    const score = Math.abs(Math.log((p[0] / p[1]) / ratio)) * 10 + Math.abs(Math.log((p[0] * p[1]) / area));
    if (score < bestScore) { bestScore = score; best = p; }
  }
  return `${best[0]}x${best[1]}`;
}

const GEMINI_RATIOS: Array<[string, number]> = [
  ["1:1", 1], ["3:2", 3 / 2], ["2:3", 2 / 3], ["3:4", 3 / 4], ["4:3", 4 / 3], ["4:5", 4 / 5], ["5:4", 5 / 4], ["9:16", 9 / 16], ["16:9", 16 / 9], ["21:9", 21 / 9],
];

/** Map an app-level size to Gemini's two knobs: the closest aspect ratio, and 2k when the size is 2K-class (≥ 3 MP), else 1k. */
export function toGeminiShape(size: string | null | undefined): { aspect_ratio: string; resolution: "1k" | "2k" } {
  const [w, h] = toAtlasSize(size).split("*").map(Number);
  let best = GEMINI_RATIOS[0];
  for (const r of GEMINI_RATIOS) if (Math.abs(Math.log(r[1] / (w / h))) < Math.abs(Math.log(best[1] / (w / h)))) best = r;
  return { aspect_ratio: best[0], resolution: isLargeImageSize(size) ? "2k" : "1k" };
}

/** Width / height (px) an app-level size resolves to. */
export function atlasSizeDimensions(size: string | null | undefined): { width: number; height: number } {
  const [w, h] = toAtlasSize(size).split("*").map(Number);
  return { width: w, height: h };
}

/* ---------- HTTP helpers ---------- */

async function atlasSubmitJob(
  payload: Record<string, any>,
  endpoint: "generateImage" | "generateVideo" | "generateAudio" = "generateImage",
): Promise<string> {
  const resp = await fetch(`${ATLAS_BASE}/api/v1/model/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeader() },
    body: JSON.stringify(payload),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`AtlasCloud 任務建立失敗 (${resp.status}): ${text.slice(0, 400)}`);
  }
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`AtlasCloud 任務回傳不是合法 JSON: ${text.slice(0, 200)}`);
  }
  const id = j?.data?.id || j?.id;
  if (!id) {
    throw new Error(`AtlasCloud 任務回傳缺少 prediction id: ${text.slice(0, 200)}`);
  }
  return id;
}

const TERMINAL_OK = new Set(["completed", "succeeded", "success", "finished"]);
const TERMINAL_FAIL = new Set(["failed", "error", "cancelled", "canceled"]);

async function atlasPollUntilDone(
  predictionId: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<any> {
  const timeoutMs = opts.timeoutMs ?? 6 * 60 * 1000;
  const intervalMs = opts.intervalMs ?? 2000;
  const started = Date.now();
  let lastStatus = "(no response yet)";
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, intervalMs));
    let resp: Response;
    try {
      resp = await fetch(`${ATLAS_BASE}/api/v1/model/prediction/${predictionId}`, {
        headers: authHeader(),
      });
    } catch (e: any) {
      console.warn(`AtlasCloud poll network error: ${e?.message}`);
      continue;
    }
    if (!resp.ok) {
      console.warn(`AtlasCloud poll HTTP ${resp.status} for ${predictionId}`);
      continue;
    }
    let j: any;
    try {
      j = await resp.json();
    } catch {
      continue;
    }
    const data = j?.data ?? j;
    const status = data?.status;
    lastStatus = status || lastStatus;
    if (status && TERMINAL_OK.has(status)) return data;
    if (status && TERMINAL_FAIL.has(status)) {
      const detail = data?.error || data?.message || "(no detail)";
      throw new Error(`AtlasCloud 任務失敗：${detail}`);
    }
  }
  throw new Error(`AtlasCloud 任務輪詢逾時 (last status: ${lastStatus})`);
}

/** Pull the first output URL (image or video) out of a prediction `data` dict. */
function extractFirstImageUrl(data: any): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  for (const key of ["outputs", "output", "image_results", "images", "videos", "audios", "audio"]) {
    const arr = data[key];
    if (typeof arr === "string" && /^https?:\/\//.test(arr)) return arr;
    if (Array.isArray(arr) && arr.length > 0) {
      const first = arr[0];
      if (typeof first === "string" && /^https?:\/\//.test(first)) return first;
      if (first && typeof first === "object") {
        const nested = first.url || first.image_url || first.image || first.video_url || first.audio_url;
        if (typeof nested === "string" && /^https?:\/\//.test(nested)) return nested;
      }
    }
  }
  return undefined;
}

/* ---------- end-to-end helper ---------- */

/**
 * Generate one image with Seedream 5.5 on AtlasCloud and return its URL.
 *
 * `images` are reference images (public URL or base64 data URI). With at
 * least one image the edit model is used; with none, the text-to-image
 * sibling. Throws on any failure so callers can refund credits.
 */
export async function atlasGenerateImage(args: {
  prompt: string;
  images?: string | string[] | null;
  /** App-level size; mapped to the nearest official preset. */
  size?: string | null;
  /** ATLAS_GPT_T2I_MODEL or ATLAS_GEMINI_T2I_MODEL (both text only); anything else means Seedream. */
  model?: string | null;
}): Promise<string> {
  const refs = (Array.isArray(args.images) ? args.images : args.images ? [args.images] : [])
    .filter((x): x is string => typeof x === "string" && x.length > 0);
  if (refs.length > ATLAS_MAX_REFERENCE_IMAGES) {
    console.warn(`[Atlas] ${refs.length} reference images supplied, keeping the first ${ATLAS_MAX_REFERENCE_IMAGES}`);
  }
  const referenceImages = refs.slice(0, ATLAS_MAX_REFERENCE_IMAGES);

  const useGpt = args.model === ATLAS_GPT_T2I_MODEL;
  if (useGpt && referenceImages.length > 0) throw new Error("GPT Image 只支援文字生圖");
  const useGemini = args.model === ATLAS_GEMINI_T2I_MODEL;
  if (useGemini && referenceImages.length > 0) throw new Error("Gemini 只支援文字生圖");
  const payload: Record<string, any> = useGemini
    ? { model: ATLAS_GEMINI_T2I_MODEL, prompt: args.prompt, ...toGeminiShape(args.size), background: "opaque" }
    : useGpt
    ? {
        model: ATLAS_GPT_T2I_MODEL,
        prompt: args.prompt,
        size: toGptSize(args.size),
        quality: GPT_IMAGE_QUALITY,
        background: "opaque",
        output_format: "jpeg",
        n: 1,
      }
    : {
        model: referenceImages.length > 0 ? ATLAS_EDIT_MODEL : ATLAS_T2I_MODEL,
        prompt: args.prompt,
        size: toAtlasSize(args.size),
        // Results are re-hosted as .jpg and never need an alpha channel.
        output_format: "jpeg",
      };
  if (referenceImages.length > 0) payload.reference_images = referenceImages;

  const predictionId = await atlasSubmitJob(payload);
  console.log(`[Atlas] submitted ${payload.model} prediction ${predictionId} (size ${payload.size ?? `${payload.aspect_ratio} ${payload.resolution}`}, refs ${referenceImages.length})`);
  const done = await atlasPollUntilDone(predictionId);
  const url = extractFirstImageUrl(done);
  if (!url) {
    throw new Error(`AtlasCloud 完成但無法擷取圖片 URL：${JSON.stringify(done).slice(0, 400)}`);
  }
  reportUsage({ kind: "image", model: payload.model, images: 1, inputImages: referenceImages.length });
  return url.replace(/&amp;/g, "&");
}

/* ---------- asset-library previews (text-to-image only) ---------- */

/**
 * Model for bulk asset-library preview images. Default: Seedream 5.5
 * text-to-image (no reference images, so no per-reference surcharge).
 * Set LIBRARY_IMAGE_MODEL=openai/gpt-image-2.5-flare/text-to-image to go back
 * to GPT Image 2.5 Flare.
 */
export const ATLAS_LIBRARY_MODEL = process.env.LIBRARY_IMAGE_MODEL || ATLAS_T2I_MODEL;
const LIBRARY_IS_SEEDREAM = ATLAS_LIBRARY_MODEL.startsWith("bytedance/seedream");
/** List price per image when this was written (2026-11); shown as an estimate only. */
export const ATLAS_LIBRARY_PRICE_USD = LIBRARY_IS_SEEDREAM ? 0.016 : 0.003;
/** Only used by the GPT Image models; Seedream has no quality setting. */
const LIBRARY_IMAGE_QUALITY = process.env.LIBRARY_IMAGE_QUALITY || "medium";

/** The request body for one library image; the two model families take different fields. */
export function libraryImagePayload(args: { prompt: string; size: string; transparent?: boolean }, model = ATLAS_LIBRARY_MODEL): Record<string, any> {
  if (model.startsWith("bytedance/seedream")) {
    return {
      model,
      prompt: args.prompt,
      // Seedream only accepts its own presets, written "W*H".
      size: toAtlasSize(args.size),
      // A transparent background is only returned as PNG.
      output_format: args.transparent ? "png" : "jpeg",
      background: args.transparent ? "transparent" : "opaque",
    };
  }
  return {
    model,
    prompt: args.prompt,
    quality: LIBRARY_IMAGE_QUALITY,
    size: args.size,
    background: args.transparent ? "transparent" : "opaque",
    output_format: "png",
    n: 1,
  };
}

/** One preview image from a text prompt. Returns the provider URL. */
export async function atlasGenerateLibraryImage(args: {
  prompt: string;
  /** "WIDTHxHEIGHT", e.g. "1024x1536". */
  size: string;
  transparent?: boolean;
}): Promise<string> {
  const payload = libraryImagePayload(args);
  const predictionId = await atlasSubmitJob(payload);
  const done = await atlasPollUntilDone(predictionId, { timeoutMs: 5 * 60 * 1000, intervalMs: 3000 });
  const url = extractFirstImageUrl(done);
  if (!url) throw new Error("AtlasCloud 完成但無法擷取圖片 URL");
  reportUsage({ kind: "library", model: ATLAS_LIBRARY_MODEL, images: 1 });
  return url.replace(/&amp;/g, "&");
}

/* ---------- video (Alibaba WAN 3.0) ---------- */

export const ATLAS_I2V_MODEL = "alibaba/wan-3.0/image-to-video";
export const ATLAS_T2V_MODEL = "alibaba/wan-3.0/text-to-video";
/** Friendly name for logs / UI. */
export const ATLAS_VIDEO_MODEL_LABEL = "WAN 3.0";
/** Kling 4.0 (the website's optional model). Differences from WAN: 3–30 s, `aspect_ratio`
 *  instead of `ratio` (16:9 | 9:16 | 1:1 | 21:9), and no `audio` switch. */
export const ATLAS_KLING_I2V_MODEL = "kwaivgi/kling-v4.0/image-to-video";
export const ATLAS_KLING_T2V_MODEL = "kwaivgi/kling-v4.0/text-to-video";
/** Seedance 2.5: 4–30 s, `ratio` (text-to-video only; image-to-video is always "adaptive"),
 *  `generate_audio` for the native track, `watermark` off by default. */
export const ATLAS_SEEDANCE_I2V_MODEL = "bytedance/seedance-2.5/image-to-video";
export const ATLAS_SEEDANCE_T2V_MODEL = "bytedance/seedance-2.5/text-to-video";
/** Same price as image-to-video (AtlasCloud quote 2026-12-28: 4 s 720p US$1.138 vs US$1.146). Takes up to 30
 *  reference images; the prompt cites them in order as @Image1, @Image2 … */
export const ATLAS_SEEDANCE_R2V_MODEL = "bytedance/seedance-2.5/reference-to-video";
/** Reference images sent with a first frame (character sheet and the like). */
export const SEEDANCE_MAX_REFERENCES = 3;
/** Kling 4.5 Preview: 3–45 s, 480p draft or native 1080p, first + last frame, no audio switch,
 *  prompt up to ~52k characters (a whole multi-shot scene fits). A 480p draft can be finished
 *  to 1080p within 14 days with the draft-complete model, billed again per second at 1080p. */
export const ATLAS_KLING45_I2V_MODEL = "kwaivgi/kling-v4.5-preview/image-to-video";
export const ATLAS_KLING45_DRAFT_COMPLETE_MODEL = "kwaivgi/kling-v4.5-preview/draft-complete";
/** HappyWan: 2–45 s in one take, `generate_audio` for the native track (the person can speak, lip-synced),
 *  first frame (+ optional last frame), `aspect_ratio` for text-to-video ("auto" follows the first frame).
 *  Slow: a 45-second clip took about 25 minutes (2026-12-28), so it polls for longer than the others. */
export const ATLAS_HAPPYWAN_I2V_MODEL = "alibaba/happywan/image-to-video";
export const ATLAS_HAPPYWAN_T2V_MODEL = "alibaba/happywan/text-to-video";
const HAPPYWAN_TIMEOUT_MS = 50 * 60 * 1000;
/** Muse Video 2 (Meta): 4–30 s, 720p only (no resolution field), native audio. Reference-to-video takes up to
 *  20 reference images that the prompt names @Image1, @Image2 …; there is no first-frame input. */
export const ATLAS_MUSE_T2V_MODEL = "meta/muse-video-2/text-to-video";
export const ATLAS_MUSE_R2V_MODEL = "meta/muse-video-2/reference-to-video";
/** The first image plus this many more. Kept well under the model's 20 so the prompt stays readable. */
export const MUSE_MAX_REFERENCES = 8;
const MUSE_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
export type AtlasVideoEngine = "wan" | "kling" | "seedance" | "kling45" | "happywan" | "muse";

export type AtlasVideoResult = { videoUrl: string; predictionId: string; processingTime: number };

function wanResolution(r: string | null | undefined): string {
  return r === "720p" ? "720p" : r === "480p" ? "480p" : "1080p";
}

function wanDuration(d: number | null | undefined): number {
  return Math.max(2, Math.min(30, Math.round(d || 5)));
}

function klingDuration(d: number | null | undefined): number {
  return Math.max(3, Math.min(30, Math.round(d || 5)));
}

function seedanceDuration(d: number | null | undefined): number {
  return Math.max(4, Math.min(30, Math.round(d || 5)));
}

function museDuration(d: number | null | undefined): number {
  return Math.max(4, Math.min(30, Math.round(d || 5)));
}

/**
 * 老闆 2026-12-29：劇情片的字幕讓 Muse 直接畫。提示詞裡放在「」的台詞，照原字配音並畫成字幕；沒有台詞就不加。
 */
export function museSubtitlePrompt(prompt: string): string {
  const lines = (prompt.match(/「[^「」]{1,60}」/g) ?? []).map(l => l.slice(1, -1).trim()).filter(Boolean);
  if (!lines.length) return prompt;
  return `${prompt}\n\n拍攝要求：照編號依序拍完每一幕，幕與幕之間直接切換，秒數照括號裡寫的；每個角色的臉、髮型、服裝從頭到尾一致。「」裡的台詞由該角色開口說，用台灣口音的中文，一字不改。\n字幕：每句台詞說出口的同時，在畫面下方中央顯示同一句的繁體中文字幕，白字黑邊、字體清楚、一次一行，說完就消失。字幕只能是下面這些字，不可以多字、少字或改字，其他地方不要出現任何文字：\n${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}`;
}

/** Muse has no first frame: say what each reference is, unless the prompt already names them. */
export function museReferencePrompt(prompt: string, count: number): string {
  if (/@Image\d/i.test(prompt)) return prompt;
  const rest = count > 1 ? ` @Image2${count > 2 ? `–@Image${count}` : ""} are further references for the other characters, outfits or the scene.` : "";
  return `${prompt}\n\nThe video opens on the scene and the person shown in @Image1, keeping the same face, hair, outfit and art style throughout.${rest}`;
}

function happywanDuration(d: number | null | undefined): number {
  return Math.max(2, Math.min(45, Math.round(d || 5)));
}

/** Submit a WAN job, poll until done, return the video URL. */
async function runWanVideo(payload: Record<string, any>, timeoutMs = 20 * 60 * 1000): Promise<AtlasVideoResult> {
  const started = Date.now();
  const predictionId = await atlasSubmitJob(payload, "generateVideo");
  console.log(`[Atlas] submitted ${payload.model} prediction ${predictionId} (${payload.resolution}, ${payload.duration}s, ratio=${payload.ratio ?? payload.aspect_ratio ?? "first-frame"}, last_image=${!!payload.last_image}, audio=${payload.audio})`);
  // Videos take minutes; allow 20 min (HappyWan: 50) with a 5 s poll interval.
  const done = await atlasPollUntilDone(predictionId, { timeoutMs, intervalMs: 5000 });
  const url = extractFirstImageUrl(done);
  if (!url) {
    throw new Error(`AtlasCloud 完成但無法擷取影片 URL：${JSON.stringify(done).slice(0, 400)}`);
  }
  reportUsage({ kind: "video", model: String(payload.model), seconds: Number(payload.duration) || 0, resolution: String(payload.resolution || "") });
  return {
    videoUrl: url.replace(/&amp;/g, "&"),
    predictionId,
    processingTime: (Date.now() - started) / 1000,
  };
}

/**
 * Text-to-video with WAN 3.0 on AtlasCloud. Throws on any failure so callers
 * can refund credits.
 *
 *   POST {BASE}/api/v1/model/generateVideo
 *   body { model, prompt, resolution, duration, ratio, audio }
 *
 * WAN 3.0 takes no reference audio; `audio` only toggles the native track.
 */
export async function atlasGenerateTextVideo(args: {
  prompt: string;
  resolution?: string | null;
  /** Seconds, clamped to the model's 2–30 range. */
  duration?: number | null;
  /** "16:9" | "9:16" | "1:1" | "4:3" | "3:4"; anything else → "adaptive". */
  aspectRatio?: string | null;
  audio?: boolean;
  /** Defaults to WAN. */
  engine?: AtlasVideoEngine;
}): Promise<AtlasVideoResult> {
  if (args.engine === "kling") {
    return runWanVideo({
      model: ATLAS_KLING_T2V_MODEL,
      prompt: args.prompt,
      resolution: wanResolution(args.resolution === "480p" ? "720p" : args.resolution),
      duration: klingDuration(args.duration),
      aspect_ratio: ["16:9", "9:16", "1:1", "21:9"].includes(args.aspectRatio || "") ? args.aspectRatio : "16:9",
    });
  }
  if (args.engine === "seedance") {
    return runWanVideo({
      model: ATLAS_SEEDANCE_T2V_MODEL,
      prompt: args.prompt,
      resolution: wanResolution(args.resolution === "480p" ? "720p" : args.resolution),
      duration: seedanceDuration(args.duration),
      ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(args.aspectRatio || "") ? args.aspectRatio : "adaptive",
      generate_audio: args.audio ?? true,
      watermark: false,
    });
  }
  if (args.engine === "muse") {
    return runWanVideo({
      model: ATLAS_MUSE_T2V_MODEL,
      prompt: museSubtitlePrompt(args.prompt),
      duration: museDuration(args.duration),
      aspect_ratio: MUSE_RATIOS.includes(args.aspectRatio || "") ? args.aspectRatio : "16:9",
    });
  }
  if (args.engine === "happywan") {
    return runWanVideo({
      model: ATLAS_HAPPYWAN_T2V_MODEL,
      prompt: args.prompt,
      resolution: args.resolution === "720p" ? "720p" : "1080p",
      duration: happywanDuration(args.duration),
      aspect_ratio: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(args.aspectRatio || "") ? args.aspectRatio : "16:9",
      generate_audio: args.audio ?? true,
      watermark: false,
    }, HAPPYWAN_TIMEOUT_MS);
  }
  const ratio = ["16:9", "9:16", "1:1", "4:3", "3:4"].includes(args.aspectRatio || "")
    ? args.aspectRatio
    : "adaptive";
  return runWanVideo({
    model: ATLAS_T2V_MODEL,
    prompt: args.prompt,
    resolution: wanResolution(args.resolution),
    duration: wanDuration(args.duration),
    ratio,
    audio: args.audio ?? true,
  });
}

/**
 * Animate a first frame (optionally towards a last frame) with WAN 3.0 on
 * AtlasCloud and return the video URL. Throws on any failure so callers can
 * refund credits.
 *
 *   POST {BASE}/api/v1/model/generateVideo
 *   body { model, prompt, image, last_image?, resolution, duration, audio }
 *
 * `image` / `lastImage` must be PUBLIC URLs (the API does not document base64
 * input). There is no aspect-ratio parameter: the output follows the first
 * frame. WAN 3.0 takes no extra reference images and no reference audio.
 */
export async function atlasGenerateVideo(args: {
  prompt: string;
  image: string;
  lastImage?: string | null;
  /** Kling only: public keyframes between the first and last frame, in timeline order
   *  (the prompt refers to them as @image_2, @image_3 …). Kling takes 10 images in all. */
  middleImages?: string[];
  /** Seedance only: extra reference images (a character sheet). The first frame goes in as @Image1 and
   *  these follow as @Image2 …; the prompt must say which is which. */
  referenceImages?: string[];
  resolution?: string | null;
  /** Seconds, clamped to the model's 2–30 range. */
  duration?: number | null;
  /** Native audio track. Same price either way; defaults to true. */
  audio?: boolean;
  /** Muse only: the output ratio (the other models follow the first frame). */
  aspectRatio?: string | null;
  /** Defaults to WAN. */
  engine?: AtlasVideoEngine;
}): Promise<AtlasVideoResult> {
  if (!args.image) throw new Error("圖生影片需要首幀圖片");
  if (args.engine === "kling") {
    const klingPayload: Record<string, any> = {
      model: ATLAS_KLING_I2V_MODEL,
      prompt: args.prompt,
      image: args.image,
      resolution: wanResolution(args.resolution === "480p" ? "720p" : args.resolution),
      duration: klingDuration(args.duration),
    };
    const middle = (args.middleImages ?? []).filter(Boolean).slice(0, args.lastImage ? 8 : 9);
    if (middle.length > 0) klingPayload.middle_images = middle;
    if (args.lastImage) klingPayload.last_image = args.lastImage;
    return runWanVideo(klingPayload);
  }
  if (args.engine === "kling45") {
    const k45: Record<string, any> = {
      model: ATLAS_KLING45_I2V_MODEL,
      prompt: args.prompt,
      image: args.image,
      // 480p is the draft tier (cheap, can be finished to 1080p later); anything else is native 1080p.
      resolution: args.resolution === "480p" ? "480p" : "1080p",
      duration: Math.max(3, Math.min(45, Math.round(args.duration || 5))),
    };
    if (args.lastImage) k45.last_image = args.lastImage;
    return runWanVideo(k45);
  }
  if (args.engine === "muse") {
    const images = [args.image, ...(args.referenceImages ?? []).filter(Boolean).slice(0, MUSE_MAX_REFERENCES)];
    return runWanVideo({
      model: ATLAS_MUSE_R2V_MODEL,
      prompt: museReferencePrompt(museSubtitlePrompt(args.prompt), images.length),
      reference_images: images,
      duration: museDuration(args.duration),
      aspect_ratio: MUSE_RATIOS.includes(args.aspectRatio || "") ? args.aspectRatio : "9:16",
    });
  }
  if (args.engine === "happywan") {
    const hw: Record<string, any> = {
      model: ATLAS_HAPPYWAN_I2V_MODEL,
      prompt: args.prompt,
      image: args.image,
      resolution: args.resolution === "720p" ? "720p" : "1080p",
      duration: happywanDuration(args.duration),
      generate_audio: args.audio ?? true,
      watermark: false,
    };
    if (args.lastImage) hw.last_image = args.lastImage;
    return runWanVideo(hw, HAPPYWAN_TIMEOUT_MS);
  }
  const references = (args.referenceImages ?? []).filter(Boolean).slice(0, SEEDANCE_MAX_REFERENCES);
  if (args.engine === "seedance" && references.length > 0) {
    return runWanVideo({
      model: ATLAS_SEEDANCE_R2V_MODEL,
      prompt: args.prompt,
      reference_images: [args.image, ...references],
      resolution: wanResolution(args.resolution === "480p" ? "720p" : args.resolution),
      duration: seedanceDuration(args.duration),
      ratio: "adaptive", // follows @Image1, the first frame
      generate_audio: args.audio ?? true,
      watermark: false,
    });
  }
  if (args.engine === "seedance") {
    const seedancePayload: Record<string, any> = {
      model: ATLAS_SEEDANCE_I2V_MODEL,
      prompt: args.prompt,
      image: args.image,
      resolution: wanResolution(args.resolution === "480p" ? "720p" : args.resolution),
      duration: seedanceDuration(args.duration),
      ratio: "adaptive",
      generate_audio: args.audio ?? true,
      watermark: false,
    };
    if (args.lastImage) seedancePayload.last_image = args.lastImage;
    return runWanVideo(seedancePayload);
  }
  const payload: Record<string, any> = {
    model: ATLAS_I2V_MODEL,
    prompt: args.prompt,
    image: args.image,
    resolution: wanResolution(args.resolution),
    duration: wanDuration(args.duration),
    audio: args.audio ?? true,
  };
  if (args.lastImage) payload.last_image = args.lastImage;
  return runWanVideo(payload);
}

/* ---------- digital human (照片 + 語音 → 會說話的影片) ---------- */

/** HeyGen Avatar 6 Turbo on AtlasCloud: one portrait photo plus speech audio; the video runs the length of the audio. */
export const ATLAS_AVATAR_MODEL = "heygen/avatar-6-turbo/image-to-video";

/**
 * Animate a portrait so it speaks the given audio. `image` and `audio` must be PUBLIC https URLs.
 * `seconds` is the audio length, used only for cost tracking. Throws on failure so callers can refund.
 */
export async function atlasGenerateAvatarVideo(args: { image: string; audio: string; seconds: number; motionPrompt?: string }): Promise<AtlasVideoResult> {
  if (!args.image) throw new Error("數位人需要一張人像照片");
  if (!args.audio) throw new Error("數位人需要一段語音");
  const started = Date.now();
  const payload: Record<string, any> = { model: ATLAS_AVATAR_MODEL, image: args.image, audio: args.audio };
  if (args.motionPrompt?.trim()) payload.motion_prompt = args.motionPrompt.trim().slice(0, 1200);
  const predictionId = await atlasSubmitJob(payload, "generateVideo");
  console.log(`[Atlas] submitted ${ATLAS_AVATAR_MODEL} prediction ${predictionId} (${args.seconds}s of speech)`);
  const done = await atlasPollUntilDone(predictionId, { timeoutMs: 20 * 60 * 1000, intervalMs: 5000 });
  const url = extractFirstImageUrl(done);
  if (!url) throw new Error("AtlasCloud 數位人完成但沒有影片網址");
  reportUsage({ kind: "video", model: ATLAS_AVATAR_MODEL, seconds: args.seconds, resolution: "avatar" });
  return { videoUrl: url.replace(/&amp;/g, "&"), predictionId, processingTime: (Date.now() - started) / 1000 };
}

/* ---------- text-to-speech (漫劇台詞配音) ---------- */

/**
 * One line of dialogue spoken with an ElevenLabs v4 or Gemini TTS voice on AtlasCloud. Returns the
 * provider's audio URL (callers copy it to Bunny). Throws on failure so callers can refund.
 */
export async function atlasGenerateSpeech(args: { model: string; text: string; voice: string; extra?: Record<string, unknown> }): Promise<string> {
  const id = await atlasSubmitJob({ ...(args.extra ?? {}), model: args.model, text: args.text, voice: args.voice }, "generateAudio");
  const data = await atlasPollUntilDone(id, { timeoutMs: 2 * 60 * 1000, intervalMs: 1500 });
  const url = extractFirstImageUrl(data);
  if (!url) throw new Error("AtlasCloud 配音沒有回傳音檔網址");
  reportUsage({ kind: "audio", model: args.model, lines: 1 });
  return url;
}

/**
 * Finish a Kling 4.5 480p draft to native 1080p (same motion, higher resolution).
 * `seconds` is only for cost tracking; the length comes from the draft.
 */
export async function atlasFinishKlingDraft(draftId: string, seconds: number): Promise<AtlasVideoResult> {
  const started = Date.now();
  const predictionId = await atlasSubmitJob({ model: ATLAS_KLING45_DRAFT_COMPLETE_MODEL, draft_id: draftId, resolution: "1080p" }, "generateVideo");
  const done = await atlasPollUntilDone(predictionId, { timeoutMs: 20 * 60 * 1000, intervalMs: 5000 });
  const url = extractFirstImageUrl(done);
  if (!url) throw new Error("AtlasCloud 草稿轉 1080p 完成但沒有影片網址");
  reportUsage({ kind: "video", model: ATLAS_KLING45_DRAFT_COMPLETE_MODEL, seconds, resolution: "1080p" });
  return { videoUrl: url.replace(/&amp;/g, "&"), predictionId, processingTime: (Date.now() - started) / 1000 };
}

/**
 * Sound for a silent clip (Kling makes no audio): Mirelo SFX reads the picture and makes
 * matching ambience and effects, keeping any speech already in the clip. Returns the audio URL.
 */
export const ATLAS_SFX_MODEL = "mirelo/sfx-2.0/video-to-audio";
export async function atlasGenerateSoundFx(args: { videoUrl: string; seconds: number; prompt?: string }): Promise<string> {
  const seconds = Math.max(1, Math.min(60, Math.round(args.seconds)));
  const id = await atlasSubmitJob({
    model: ATLAS_SFX_MODEL, video: args.videoUrl, duration: seconds, num_samples: 1, output_format: "mp3",
    negative_prompt: "music, singing, speech, voice, narration",
    ...(args.prompt?.trim() ? { prompt: args.prompt.trim().slice(0, 800) } : {}),
  }, "generateAudio");
  const data = await atlasPollUntilDone(id, { timeoutMs: 5 * 60 * 1000, intervalMs: 3000 });
  const url = extractFirstImageUrl(data);
  if (!url) throw new Error("AtlasCloud 音效沒有回傳音檔網址");
  reportUsage({ kind: "sfx", model: ATLAS_SFX_MODEL, seconds });
  return url;
}

/** Background music (instrumental) for a finished UGC film. Returns the provider's audio URL. */
export const ATLAS_MUSIC_MODEL = "elevenlabs/music-v2.5/text-to-music";
export async function atlasGenerateMusic(args: { prompt: string; seconds: number }): Promise<string> {
  const seconds = Math.max(3, Math.min(120, Math.ceil(args.seconds)));
  const id = await atlasSubmitJob({ model: ATLAS_MUSIC_MODEL, prompt: args.prompt.slice(0, 1500), duration: seconds, force_instrumental: true }, "generateAudio");
  const data = await atlasPollUntilDone(id, { timeoutMs: 4 * 60 * 1000, intervalMs: 3000 });
  const url = extractFirstImageUrl(data);
  if (!url) throw new Error("AtlasCloud 配樂沒有回傳音檔網址");
  reportUsage({ kind: "music", model: ATLAS_MUSIC_MODEL, seconds });
  return url;
}
