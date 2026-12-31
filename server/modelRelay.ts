/**
 * 模型中轉站（開發者 STUDIO）— /api/v1/relay/*、/api/developer/*、/api/admin/relay
 *
 * 讓開通了開發者 STUDIO 的帳號，用本站的金鑰（ptk_…，和對外 API、MCP 同一把）查詢並調用
 * AtlasCloud 上的圖片、影片、聲音模型。說明與查證見 docs/model-relay.md。
 *
 * 這個模組必須守住的規則：
 *   - 金鑰只比對 SHA-256（由 findToken 做），不記錄、不回傳。上游金鑰只在 createAtlasUpstream 裡使用。
 *   - 帶 Origin 的請求（瀏覽器）一律拒絕 /api/v1/relay/*。
 *   - 所有檢查都在扣款之前；報價失敗就不接單。
 *   - 先扣報價（估算價多扣一成多），完成照實際結算退差額，失敗、逾時、轉存失敗全額退。
 *   - 成品一律轉存到本站 CDN 再回傳，不回上游網址與上游任務代號。
 *   - 錯誤只回 { error, code }，不帶上游原文、堆疊或內部路徑。
 *   - 只收模型規格列出的參數。提示詞規則：網頁試用且帳號能進黃金專區（或管理員）時照黃金專區
 *     （只擋未成年、學生相關，成品先模糊）；其他帳號與所有金鑰呼叫照一般區（擋成人詞）。
 *
 * 需要的東西都由 RelayDeps 注入，scripts/test-model-relay.ts 用記憶體假資料測。
 */

import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { createHash } from "crypto";
import type { RelayAccount, RelayJob, RelayModelOverride } from "@shared/schema";
import { canUseNsfw, containsMinorTerms, containsNsfw } from "@shared/safety";
import {
  MILLI, RELAY_DEFAULTS, RELAY_EXCLUSION_LABEL, RELAY_TERMS, RELAY_TERMS_VERSION,
  relayExclusion, relayFeatures, relayKind, relayKindOf, relayMoney, relayPriceMilli, relayVendor, wholeCreditMilli, type RelayExclusion, type RelayKind,
} from "@shared/modelRelay";

/* ───────────────────────── settings ───────────────────────── */

export type RelaySettings = {
  enabled: boolean;
  markup: number;
  markupVolume: number;
  /** AI+ 對話裡，沒開通的帳號用的倍數（網站標準價）。 */
  siteMarkup: number;
  volumeThresholdCredits: number;
  usdTwd: number;
  creditTwd: number;
  dailyCapCredits: number;
  maxCreditsPerCall: number;
  maxConcurrent: number;
  globalDailyUsd: number;
  estimateBuffer: number;
  /** member＝信箱已認證＋正式會員；verified＝只要信箱已認證。 */
  activation: "member" | "verified";
  writesPerMinute: number;
  readsPerMinute: number;
  catalogTtlMs: number;
};

export function relaySettings(env: Record<string, string | undefined> = process.env): RelaySettings {
  const num = (name: string, fallback: number, min: number) => {
    const v = Number(env[name]);
    return env[name] !== undefined && env[name] !== "" && Number.isFinite(v) && v >= min ? v : fallback;
  };
  return {
    enabled: (env.MODEL_RELAY ?? "on").toLowerCase() !== "off",
    // 加價不能低於 1（不能賠本賣）。
    markup: num("RELAY_MARKUP", RELAY_DEFAULTS.markup, 1),
    markupVolume: num("RELAY_MARKUP_VOLUME", RELAY_DEFAULTS.markupVolume, 1),
    siteMarkup: num("RELAY_SITE_MARKUP", RELAY_DEFAULTS.siteMarkup, 1),
    volumeThresholdCredits: num("RELAY_VOLUME_THRESHOLD_CREDITS", RELAY_DEFAULTS.volumeThresholdCredits, 0),
    usdTwd: num("USD_TWD_RATE", RELAY_DEFAULTS.usdTwd, 1),
    creditTwd: num("CREDIT_PRICE_TWD", RELAY_DEFAULTS.creditTwd, 0.01),
    dailyCapCredits: num("RELAY_DAILY_CAP_CREDITS", RELAY_DEFAULTS.dailyCapCredits, 1),
    maxCreditsPerCall: num("RELAY_MAX_CREDITS_PER_CALL", RELAY_DEFAULTS.maxCreditsPerCall, 1),
    maxConcurrent: num("RELAY_MAX_CONCURRENT", RELAY_DEFAULTS.maxConcurrent, 1),
    globalDailyUsd: num("RELAY_GLOBAL_DAILY_USD", RELAY_DEFAULTS.globalDailyUsd, 0),
    estimateBuffer: RELAY_DEFAULTS.estimateBuffer,
    activation: env.RELAY_ACTIVATION === "verified" ? "verified" : "member",
    writesPerMinute: 30,
    readsPerMinute: 300,
    catalogTtlMs: 6 * 60 * 60 * 1000,
  };
}

/* ───────────────────────── types ───────────────────────── */

/** 上游目錄的一筆（含不開放的類型，由這裡過濾）。 */
export type CatalogModel = {
  id: string;
  name: string;
  type: string;
  vendor: string;
  description: string;
  categories: string[];
  tags: string[];
  schemaUrl: string | null;
  /** 目錄上的基本單價（美金）；實際價格以報價為準。 */
  baseUsd: number | null;
  unit: string | null;
  /** 封面圖（上游目錄的公開圖片）。 */
  coverUrl?: string | null;
};

export type UpstreamCheck =
  | { state: "running" }
  | { state: "done"; outputs: string[]; actualUsd?: number | null }
  | { state: "failed"; reason: string };

/** 上游拒絕這個請求（參數不對、素材讀不到…），訊息可以給使用者看。 */
export class UpstreamRejected extends Error {}

export interface RelayUpstream {
  fetchCatalog(): Promise<CatalogModel[]>;
  fetchSchema(url: string): Promise<any>;
  /** 這個請求上游要收多少美金。參數有問題時丟 UpstreamRejected。 */
  quote(payload: Record<string, unknown>): Promise<{ usd: number; estimated: boolean }>;
  /** 送出生成，回傳上游任務代號。 */
  submit(kind: RelayKind, payload: Record<string, unknown>): Promise<string>;
  check(predictionId: string): Promise<UpstreamCheck>;
}

export class RelayInsufficient extends Error {}
export class RelayIdempotencyRace extends Error {}

export type RelayJobCreate = {
  userId: string; tokenId: string | null; model: string; kind: RelayKind;
  costUsd: number; markup: number; usdTwd: number; idempotencyKey: string | null; requestHash: string;
};

export interface RelayStore {
  getAccount(userId: string): Promise<RelayAccount | undefined>;
  enableAccount(userId: string, termsVersion: string): Promise<RelayAccount>;
  updateAccount(userId: string, patch: Partial<Pick<RelayAccount, "markupOverride" | "dailyCapCredits" | "suspendedAt">>): Promise<RelayAccount | undefined>;
  listAccounts(): Promise<RelayAccount[]>;
  /** 扣毫積分：先用零頭，不夠才從主帳扣整數積分、找零留在零頭。餘額不足丟 RelayInsufficient。
   *  沒開通的帳號（AI+ 對話用）沒有零頭帳：金額一定是整數積分，直接從主帳扣。 */
  charge(userId: string, milli: number, description: string): Promise<void>;
  /** 退毫積分：先進零頭，滿 1000 就換成 1 積分退回主帳。沒開通的帳號直接退整數積分。 */
  refund(userId: string, milli: number, description: string): Promise<void>;
  /** (userId, idempotencyKey) 已存在時丟 RelayIdempotencyRace。 */
  createJob(data: RelayJobCreate): Promise<RelayJob>;
  getJob(id: string): Promise<RelayJob | undefined>;
  findJobByKey(userId: string, key: string): Promise<RelayJob | undefined>;
  updateJob(id: string, patch: Partial<RelayJob>): Promise<void>;
  deleteJob(id: string): Promise<void>;
  /** 只有任務還在 queued／processing 時才更新，回傳有沒有更新到（防重複結算）。 */
  finishJob(id: string, patch: Partial<RelayJob>): Promise<boolean>;
  listOpenJobs(limit: number): Promise<RelayJob[]>;
  listJobs(userId: string, limit: number): Promise<RelayJob[]>;
  countOpenJobs(userId: string): Promise<number>;
  /** 這個帳號從 since 起的淨花費（已扣 − 已退），毫積分。 */
  spentMilliSince(userId: string, since: Date): Promise<number>;
  /** 全站從 since 起沒有失敗的任務的上游成本合計（美金）。 */
  globalUsdSince(since: Date): Promise<number>;
  listOverrides(): Promise<RelayModelOverride[]>;
  setOverride(modelId: string, status: "blocked" | "allowed" | null, note: string | null): Promise<void>;
}

export type RelayUser = {
  id: string; credits?: number | null; username?: string | null; email?: string | null;
  isAdmin?: boolean | null; isMember?: boolean | null;
  emailVerifiedAt?: Date | null; googleId?: string | null;
  stripeSubscriptionId?: string | null; subscriptionStatus?: string | null;
  isGold?: boolean | null; birthDate?: string | null; nsfwEnabled?: boolean | null;
};

export type RelayDeps = {
  store: RelayStore;
  upstream: RelayUpstream;
  settings: RelaySettings;
  /** 用明文權杖找紀錄（實作只比對雜湊）。 */
  findToken(rawToken: string): Promise<{ id: string; userId: string; revokedAt: Date | null; expiresAt?: Date | null; maxCreditsPerCall?: number | null } | undefined>;
  getUser(id: string): Promise<RelayUser | undefined>;
  /** 把上游成品轉存到本站 CDN，回傳 CDN 網址。 */
  rehost(sourceUrl: string, remotePath: string): Promise<string>;
  storageReady(): boolean;
  /** 網頁試用時上傳的參考圖：檢查、去掉拍攝資訊後存到本站 CDN。沒接就不開放上傳。 */
  storeImage?(userId: string, image: Buffer): Promise<{ url: string }>;
  /** 記一筆上游成本（後台「成本」分頁），失敗不影響任務。 */
  recordCost?(entry: { model: string; kind: RelayKind; usd: number }): void;
  /** 任務成功結算後通知一次（AI+ 用它把成品放進作品庫），失敗不影響任務。 */
  onJobDone?(job: RelayJob, outputs: string[], chargedCredits: number): void;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
  now?: () => number;
  /** 測試用：不啟動背景輪詢計時器。 */
  noTimer?: boolean;
};

export class RelayError extends Error {
  constructor(public status: number, public code: string, message: string, public headers: Record<string, string> = {}, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

function sendError(res: Response, e: unknown) {
  if (e instanceof RelayError) {
    for (const [k, v] of Object.entries(e.headers)) res.setHeader(k, v);
    return res.status(e.status).json({ error: e.message, code: e.code, ...e.extra });
  }
  console.error("[Relay] unexpected error:", e instanceof Error ? e.message.slice(0, 160) : "unknown");
  return res.status(500).json({ error: "伺服器發生錯誤，請稍後再試。", code: "internal_error" });
}

/* ───────────────────────── model parameters ───────────────────────── */

export type RelayParam = {
  name: string; type: string; required: boolean; description: string;
  default?: unknown; enum?: unknown[]; minimum?: number; maximum?: number; items?: string;
};

// 這些參數會改變成品的回傳方式（base64、同步、回呼），我們就收不到成品網址卻照樣被收費，所以不開放。
const HIDDEN_PARAMS = /^(enable_base64_output|enable_sync_mode|webhook.*|callback.*)$/i;

/** 上游規格檔（OpenAPI 片段）→ 參數清單。看不懂就回空陣列。 */
export function schemaParams(schema: any): RelayParam[] {
  const schemas = schema?.components?.schemas ?? {};
  const input = schemas.Input ?? schemas.input ?? Object.values(schemas).find((s: any) => s && typeof s === "object" && s.properties);
  const props = input?.properties;
  if (!props || typeof props !== "object") return [];
  const required = new Set<string>(Array.isArray(input.required) ? input.required : []);
  const out: RelayParam[] = [];
  for (const [name, raw] of Object.entries<any>(props)) {
    if (name === "model" || HIDDEN_PARAMS.test(name) || !raw || typeof raw !== "object") continue;
    const p: RelayParam = {
      name,
      type: typeof raw.type === "string" ? raw.type : "any",
      required: required.has(name),
      description: typeof raw.description === "string" ? raw.description.slice(0, 600) : "",
    };
    if (raw.default !== undefined) p.default = raw.default;
    if (Array.isArray(raw.enum)) p.enum = raw.enum.slice(0, 200);
    if (typeof raw.minimum === "number") p.minimum = raw.minimum;
    if (typeof raw.maximum === "number") p.maximum = raw.maximum;
    if (raw.type === "array" && typeof raw.items?.type === "string") p.items = raw.items.type;
    out.push(p);
  }
  return out;
}

const MAX_STRING = 20000;
const MAX_ARRAY = 20;

/** 依模型規格檢查使用者的參數。回傳整理後的參數，有問題丟 RelayError(400)。 */
export function validateInput(params: RelayParam[], input: unknown): Record<string, unknown> {
  const bad = (msg: string) => new RelayError(400, "invalid_request", `請求內容有誤：${msg}`);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("input 必須是物件。");
  const byName = new Map(params.map(p => [p.name, p]));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const p = byName.get(key);
    if (!p) throw bad(`這個模型沒有「${key}」這個參數。`);
    if (value === null || value === undefined) continue;
    const checkScalar = (v: unknown, type: string, where: string) => {
      if (typeof v === "string") {
        if (v.length > MAX_STRING) throw bad(`${where} 太長（最多 ${MAX_STRING} 字）。`);
        if (/^http:\/\//i.test(v)) throw bad(`${where} 的網址必須是 https。`);
        if (/^data:/i.test(v)) throw bad(`${where} 請給公開的 https 網址，不接受 base64。`);
      }
      if (type === "string" && typeof v !== "string") throw bad(`${where} 必須是文字。`);
      if ((type === "number" || type === "integer") && (typeof v !== "number" || !Number.isFinite(v))) throw bad(`${where} 必須是數字。`);
      if (type === "integer" && !Number.isInteger(v)) throw bad(`${where} 必須是整數。`);
      if (type === "boolean" && typeof v !== "boolean") throw bad(`${where} 必須是 true 或 false。`);
    };
    if (p.type === "array") {
      if (!Array.isArray(value)) throw bad(`${key} 必須是陣列。`);
      if (value.length > MAX_ARRAY) throw bad(`${key} 最多 ${MAX_ARRAY} 個。`);
      value.forEach((v, i) => {
        if (v !== null && typeof v === "object") { if (JSON.stringify(v).length > MAX_STRING) throw bad(`${key}[${i}] 太大。`); }
        else checkScalar(v, p.items ?? "any", `${key}[${i}]`);
      });
    } else if (value !== null && typeof value === "object") {
      if (p.type !== "object" && p.type !== "any") throw bad(`${key} 的格式不對。`);
      if (JSON.stringify(value).length > MAX_STRING) throw bad(`${key} 太大。`);
    } else {
      checkScalar(value, p.type, key);
      if (p.enum && !p.enum.some(e => e === value || String(e) === String(value))) {
        throw bad(`${key} 只能是：${p.enum.slice(0, 30).join("、")}。`);
      }
      if (typeof value === "number") {
        if (p.minimum !== undefined && value < p.minimum) throw bad(`${key} 最小是 ${p.minimum}。`);
        if (p.maximum !== undefined && value > p.maximum) throw bad(`${key} 最大是 ${p.maximum}。`);
      }
    }
    out[key] = value;
  }
  for (const p of params) {
    if (p.required && (out[p.name] === undefined || out[p.name] === "")) throw bad(`缺少必填參數「${p.name}」。`);
  }
  return out;
}

/** 參數裡所有的文字（提示詞、台詞、歌詞…），拿去做內容檢查。 */
function allText(value: unknown, depth = 0): string {
  if (typeof value === "string") return /^https:\/\//i.test(value) ? "" : value;
  if (depth > 3 || !value || typeof value !== "object") return "";
  return (Array.isArray(value) ? value : Object.values(value)).map(v => allText(v, depth + 1)).join("\n");
}

/** 上游失敗原因 → 給使用者看的說明（不帶原文）。 */
export function publicFailure(reason: string | null | undefined): { error: string; code: string } {
  const m = (reason ?? "").toLowerCase();
  if (/copyright|版權|著作權|trademark/.test(m)) return { error: "內容可能涉及名人或有版權的角色，被生成服務擋下，積分已退回。", code: "copyright_blocked" };
  if (/sensitive|moderat|policy|1039|safety|審查|敏感|nsfw/.test(m)) return { error: "內容未通過安全審查，積分已退回，請調整後再試。", code: "content_rejected" };
  if (/timeout|timed out|逾時|超時/.test(m)) return { error: "生成逾時，積分已退回，請稍後再試。", code: "generation_timeout" };
  return { error: "生成失敗，積分已退回，請稍後再試。", code: "generation_failed" };
}

const KIND_EXT: Record<RelayKind, string> = { image: "jpg", video: "mp4", audio: "mp3", "3d": "glb" };
const KNOWN_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "mp4", "mov", "webm", "mp3", "wav", "m4a", "ogg", "flac", "glb", "gltf", "obj", "fbx", "usdz", "usd", "stl", "ply", "3mf", "zip"]);
const KIND_TIMEOUT_MS: Record<RelayKind, number> = { image: 10 * 60_000, video: 30 * 60_000, audio: 10 * 60_000, "3d": 30 * 60_000 };
const MAX_OUTPUTS = 8;
const REHOST_ATTEMPTS = 5;

function outputExt(url: string, kind: RelayKind): string {
  try {
    const ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
    return KNOWN_EXT.has(ext) ? ext : KIND_EXT[kind];
  } catch { return KIND_EXT[kind]; }
}

/* ───────────────────────── service ───────────────────────── */

/** chat＝從 AI+ 對話來的：不用先開通；開通的照開發者價，沒開通的照網站標準價（整數積分）。 */
export type RelayCaller = { userId: string; tokenId: string | null; tokenMaxCredits?: number | null; chat?: boolean };

export function createRelayService(deps: RelayDeps) {
  const { store, upstream, settings } = deps;
  const now = deps.now ?? (() => Date.now());
  const moneyOpts = { usdTwd: settings.usdTwd, creditTwd: settings.creditTwd };

  /* ── catalog (cached) ── */
  let cache: { at: number; models: CatalogModel[] } | null = null;
  let loading: Promise<CatalogModel[]> | null = null;
  const schemaCache = new Map<string, { at: number; params: RelayParam[] }>();
  let overrideCache: { at: number; map: Map<string, "blocked" | "allowed"> } | null = null;

  async function catalog(): Promise<CatalogModel[]> {
    if (cache && now() - cache.at < settings.catalogTtlMs) return cache.models;
    if (!loading) {
      loading = upstream.fetchCatalog()
        .then(models => { cache = { at: now(), models }; return models; })
        .catch((e) => {
          console.warn("[Relay] catalog sync failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
          // 同步失敗就繼續用上一份，並過 10 分鐘再試。
          if (cache) { cache = { at: now() - settings.catalogTtlMs + 10 * 60_000, models: cache.models }; return cache.models; }
          throw new RelayError(503, "catalog_unavailable", "模型目錄暫時讀不到，請稍後再試。");
        })
        .finally(() => { loading = null; });
    }
    return loading;
  }

  async function overrides(): Promise<Map<string, "blocked" | "allowed">> {
    if (overrideCache && now() - overrideCache.at < 60_000) return overrideCache.map;
    const rows = await store.listOverrides();
    overrideCache = { at: now(), map: new Map(rows.map(r => [r.modelId, r.status as "blocked" | "allowed"])) };
    return overrideCache.map;
  }

  /** 這個模型為什麼不開放；null＝開放。 */
  function blockedReason(m: CatalogModel, ov: Map<string, "blocked" | "allowed">): RelayExclusion | "blocked" | null {
    if (!relayKindOf(m)) return "text";
    const o = ov.get(m.id);
    if (o === "blocked") return "blocked";
    if (o === "allowed") return null;
    return relayExclusion(m);
  }

  async function openModels(): Promise<CatalogModel[]> {
    const [all, ov] = await Promise.all([catalog(), overrides()]);
    return all.filter(m => blockedReason(m, ov) === null);
  }

  async function findModel(id: string): Promise<CatalogModel> {
    const m = (await openModels()).find(x => x.id === id);
    if (!m) throw new RelayError(404, "model_not_found", "沒有這個模型，或這個模型沒有開放。請用模型列表查可用的模型。");
    return m;
  }

  async function paramsFor(m: CatalogModel): Promise<RelayParam[]> {
    if (!m.schemaUrl) return [];
    const hit = schemaCache.get(m.id);
    if (hit && now() - hit.at < settings.catalogTtlMs) return hit.params;
    try {
      const params = schemaParams(await upstream.fetchSchema(m.schemaUrl));
      schemaCache.set(m.id, { at: now(), params });
      if (schemaCache.size > 800) schemaCache.clear();
      return params;
    } catch {
      if (hit) return hit.params;
      throw new RelayError(503, "schema_unavailable", "這個模型的參數說明暫時讀不到，請稍後再試。");
    }
  }

  /* ── accounts ── */

  function requirements(user: RelayUser) {
    const verified = !!user.emailVerifiedAt || !!user.googleId;
    const member = !!user.isMember || (!!user.stripeSubscriptionId && ["active", "trialing", "past_due"].includes(user.subscriptionStatus ?? ""));
    const ok = !!user.isAdmin || (verified && (settings.activation === "verified" || member));
    return { verified, member, needMember: settings.activation === "member", ok };
  }

  async function activeAccount(userId: string): Promise<RelayAccount> {
    if (!settings.enabled) throw new RelayError(503, "relay_unavailable", "開發者 STUDIO 目前沒有開放。");
    const acc = await store.getAccount(userId);
    if (!acc) throw new RelayError(403, "relay_not_enabled", "這個帳號還沒開通開發者 STUDIO。請登入網站，到「開發者 STUDIO」按開通。");
    if (acc.suspendedAt) throw new RelayError(403, "relay_suspended", "這個帳號的開發者功能已被停用，請聯絡客服。");
    return acc;
  }

  /** AI+ 對話用：不用開通，但功能關閉或帳號被停用時一樣不能用。 */
  async function chatAccount(userId: string): Promise<RelayAccount | undefined> {
    if (!settings.enabled) throw new RelayError(503, "relay_unavailable", "這些模型目前沒有開放。");
    const acc = await store.getAccount(userId);
    if (acc?.suspendedAt) throw new RelayError(403, "relay_suspended", "這個帳號暫時不能使用這些模型，請聯絡客服。");
    return acc;
  }

  const utcMidnight = () => { const d = new Date(now()); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); };
  const secondsToMidnight = () => Math.max(1, Math.ceil((utcMidnight().getTime() + 86_400_000 - now()) / 1000));

  async function markupFor(acc: RelayAccount | undefined, userId: string, chat = false): Promise<{ markup: number; tier: "custom" | "volume" | "standard" | "site" }> {
    if (chat && !acc) return { markup: settings.siteMarkup, tier: "site" };
    if (acc?.markupOverride && acc.markupOverride >= 1) return { markup: acc.markupOverride, tier: "custom" };
    const spent = acc ? await store.spentMilliSince(userId, new Date(now() - 30 * 86_400_000)) : 0;
    return spent >= settings.volumeThresholdCredits * MILLI
      ? { markup: Math.min(settings.markup, settings.markupVolume), tier: "volume" }
      : { markup: settings.markup, tier: "standard" };
  }

  /* ── views ── */

  function modelView(m: CatalogModel, markup: number) {
    return {
      id: m.id, name: m.name, type: relayKindOf(m), vendor: m.vendor,
      categories: m.categories, description: m.description,
      // 目錄上的基本單價，只當參考；實際價格請用報價。
      from_price: m.baseUsd && m.baseUsd > 0 ? relayMoney(relayPriceMilli(m.baseUsd, { ...moneyOpts, markup }), moneyOpts) : null,
      price_unit: m.unit,
    };
  }

  /** 模型市集：所有開放的模型一次給，分類、搜尋、排序在瀏覽器做。順序照上游目錄（主打的在前）。 */
  async function browse(userId: string, chat = false) {
    const { markup } = await markupFor(await store.getAccount(userId), userId, chat);
    return {
      models: (await openModels()).map(m => {
        const tags = m.tags.map(t => t.toUpperCase());
        return {
          id: m.id, name: m.name, type: relayKindOf(m), vendor: relayVendor(m.vendor, m.id), features: relayFeatures(m),
          description: m.description.length > 180 ? `${m.description.slice(0, 180)}…` : m.description,
          cover: m.coverUrl ?? null, hot: tags.includes("HOT"),
          from_price: modelView(m, markup).from_price, price_unit: m.unit,
        };
      }),
    };
  }

  function jobView(job: RelayJob) {
    const o = { usdTwd: job.usdTwd || settings.usdTwd, creditTwd: settings.creditTwd };
    const done = job.status === "succeeded" || job.status === "failed";
    return {
      id: job.id, model: job.model, type: job.kind, status: job.status,
      outputs: job.status === "succeeded" ? (job.outputs ?? []) : [],
      charged: relayMoney(job.chargedMilli, o),
      refunded: relayMoney(job.refundedMilli, o),
      error: job.status === "failed" ? (job.error ?? "生成失敗，積分已退回。") : null,
      code: job.status === "failed" ? (job.errorCode ?? "generation_failed") : null,
      created_at: job.createdAt ? new Date(job.createdAt).toISOString() : null,
      finished_at: done && job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
    };
  }

  /* ── public operations ── */

  async function listModels(userId: string, q: { type?: string; query?: string; limit?: number; offset?: number }) {
    const { markup } = await markupFor(await store.getAccount(userId), userId);
    const kind = relayKind(q.type);
    if (q.type && !kind) throw new RelayError(400, "invalid_request", "請求內容有誤：type 只能是 image、video、audio、3d。");
    const words = (q.query ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    const all = (await openModels()).filter(m => {
      if (kind && relayKindOf(m) !== kind) return false;
      if (words.length === 0) return true;
      const hay = `${m.id} ${m.name} ${m.vendor} ${m.categories.join(" ")}`.toLowerCase();
      return words.every(w => hay.includes(w));
    });
    const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 30)));
    const offset = Math.max(0, Math.floor(q.offset ?? 0));
    return {
      total: all.length, offset, limit,
      currency_note: `1 積分 = NT$${settings.creditTwd}；US$1 = NT$${settings.usdTwd}。`,
      models: all.slice(offset, offset + limit).map(m => modelView(m, markup)),
    };
  }

  async function getModel(userId: string, id: string) {
    const m = await findModel(id);
    const { markup } = await markupFor(await store.getAccount(userId), userId);
    return { ...modelView(m, markup), vendor_name: relayVendor(m.vendor, m.id), features: relayFeatures(m), cover: m.coverUrl ?? null, params: await paramsFor(m) };
  }

  /** 檢查參數與內容，向上游報價，換成要扣的毫積分。不扣款。 */
  /** 和黃金專區同一個資格。只用在網頁登入的請求。 */
  const goldRules = (user: RelayUser | undefined) => !!user && (!!user.isAdmin || canUseNsfw(user));

  async function price(userId: string, modelId: string, rawInput: unknown, site: boolean, chat = false) {
    const m = await findModel(modelId);
    const kind = relayKindOf(m)!;
    const input = validateInput(await paramsFor(m), rawInput ?? {});
    const words = allText(input);
    // AI+ 對話一律用一般區的內容規則。
    if (site && !chat && goldRules(await deps.getUser(userId))) {
      if (containsMinorTerms(words)) throw new RelayError(400, "minor_content", "這裡不接受與未成年人或學生相關的內容，請修改提示詞。");
    } else if (containsNsfw(words)) {
      throw new RelayError(400, "content_not_allowed", "這段提示詞包含目前無法生成的內容，請修改後再試。");
    }
    const payload = { ...input, model: m.id };
    let quoted: { usd: number; estimated: boolean };
    try {
      quoted = await upstream.quote(payload);
    } catch (e) {
      if (e instanceof UpstreamRejected) throw new RelayError(400, "invalid_request", `請求內容有誤：${e.message.slice(0, 300)}`);
      throw new RelayError(503, "quote_unavailable", "暫時無法取得這個請求的價格，請稍後再試。");
    }
    if (!(quoted.usd > 0)) throw new RelayError(503, "quote_unavailable", "暫時無法取得這個請求的價格，請稍後再試。");
    const acc = await store.getAccount(userId);
    const { markup, tier } = await markupFor(acc, userId, chat);
    // 沒有零頭帳的帳號：一律整數積分。
    const round = tier === "site" ? wholeCreditMilli : (n: number) => n;
    const milli = round(relayPriceMilli(quoted.usd, { ...moneyOpts, markup }));
    const holdMilli = quoted.estimated ? round(Math.ceil(milli * (1 + settings.estimateBuffer))) : milli;
    return { model: m, kind, payload, usd: quoted.usd, estimated: quoted.estimated, markup, tier, milli, holdMilli, account: acc };
  }

  async function quote(userId: string, modelId: string, rawInput: unknown, site = false, chat = false) {
    if (chat) await chatAccount(userId);
    const p = await price(userId, modelId, rawInput, site, chat);
    const user = await deps.getUser(userId);
    const balanceMilli = (user?.credits ?? 0) * MILLI + (p.account?.carryMilli ?? 0);
    return {
      model: p.model.id,
      price: relayMoney(p.milli, moneyOpts),
      // 估算價會先多扣一些，完成後退回差額。
      hold: relayMoney(p.holdMilli, moneyOpts),
      estimated: p.estimated,
      tier: p.tier,
      balance: relayMoney(balanceMilli, moneyOpts),
      enough: balanceMilli >= p.holdMilli,
    };
  }

  async function generate(caller: RelayCaller, body: { model: string; input: unknown; maxCredits?: number | null; idempotencyKey?: string | null }) {
    if (caller.chat) await chatAccount(caller.userId); else await activeAccount(caller.userId);
    const hash = createHash("sha256").update(JSON.stringify([body.model, body.input ?? {}])).digest("hex");
    const key = body.idempotencyKey ?? null;
    if (key) {
      const existing = await store.findJobByKey(caller.userId, key);
      if (existing) {
        if (existing.requestHash && existing.requestHash !== hash) throw new RelayError(409, "idempotency_key_conflict", "這個 Idempotency-Key 已用於內容不同的請求。");
        return jobView(existing);
      }
    }
    if (!deps.storageReady()) throw new RelayError(503, "storage_unavailable", "儲存服務尚未就緒，暫時無法接受生成請求。");

    const p = await price(caller.userId, body.model, body.input, caller.tokenId === null, caller.chat === true);
    const need = p.holdMilli;
    const credits = (n: number) => Number((n / MILLI).toFixed(3));

    const callCap = Math.min(settings.maxCreditsPerCall, caller.tokenMaxCredits && caller.tokenMaxCredits > 0 ? caller.tokenMaxCredits : Infinity);
    if (need > callCap * MILLI) {
      throw new RelayError(400, "over_call_limit", `這次要 ${credits(need)} 積分，超過單次上限（${callCap} 積分）。`, {}, { credits: credits(need) });
    }
    if (body.maxCredits !== undefined && body.maxCredits !== null && need > body.maxCredits * MILLI) {
      throw new RelayError(400, "over_budget", `這次要 ${credits(need)} 積分，超過你設定的 max_credits（${body.maxCredits}）。`, {}, { credits: credits(need) });
    }
    const dailyCap = p.account?.dailyCapCredits ?? settings.dailyCapCredits;
    if ((await store.spentMilliSince(caller.userId, utcMidnight())) + need > dailyCap * MILLI) {
      throw new RelayError(429, "daily_limit_reached", `已達今天的花費上限（${dailyCap} 積分）。`, { "Retry-After": String(secondsToMidnight()) });
    }
    if ((await store.countOpenJobs(caller.userId)) >= settings.maxConcurrent) {
      throw new RelayError(429, "too_many_jobs", `同時最多 ${settings.maxConcurrent} 個任務在進行，請等前面的完成。`, { "Retry-After": "15" });
    }
    if (settings.globalDailyUsd > 0 && (await store.globalUsdSince(utcMidnight())) + p.usd > settings.globalDailyUsd) {
      throw new RelayError(503, "relay_busy", "今天的服務量已滿，請明天再試。", { "Retry-After": String(secondsToMidnight()) });
    }

    let job: RelayJob;
    try {
      job = await store.createJob({
        userId: caller.userId, tokenId: caller.tokenId, model: p.model.id, kind: p.kind,
        costUsd: p.usd, markup: p.markup, usdTwd: settings.usdTwd, idempotencyKey: key, requestHash: hash,
      });
    } catch (e) {
      if (e instanceof RelayIdempotencyRace && key) {
        const existing = await store.findJobByKey(caller.userId, key);
        if (existing) return jobView(existing);
      }
      throw e;
    }
    try {
      await store.charge(caller.userId, need, `${caller.chat ? "AI+ 模型" : "開發者 STUDIO"} ${p.model.id}，${credits(need)} 積分`);
    } catch (e) {
      await store.deleteJob(job.id);
      if (e instanceof RelayInsufficient) throw new RelayError(402, "insufficient_credits", `積分不足：這次需要 ${credits(need)} 積分。`);
      throw e;
    }
    await store.updateJob(job.id, { chargedMilli: need });
    job = { ...job, chargedMilli: need };

    try {
      const predictionId = await upstream.submit(p.kind, p.payload);
      await store.updateJob(job.id, { predictionId, status: "processing" });
      return jobView({ ...job, predictionId, status: "processing" });
    } catch (e) {
      const rejected = e instanceof UpstreamRejected;
      const failure = rejected ? publicFailure(e.message) : { error: "送出生成失敗，積分已退回，請稍後再試。", code: "upstream_unavailable" };
      if (!rejected) console.error("[Relay] submit failed:", p.model.id, e instanceof Error ? e.message.slice(0, 160) : "unknown");
      await settle(job, { status: "failed", error: failure.error, errorCode: failure.code }, need);
      throw new RelayError(rejected ? 422 : 502, failure.code, failure.error);
    }
  }

  /** 結束一個任務並退 refundMilli。只有第一個呼叫者會真的退（finishJob 是條件更新）。 */
  async function settle(job: RelayJob, patch: Partial<RelayJob>, refundMilli: number): Promise<boolean> {
    const refund = Math.max(0, Math.min(refundMilli, job.chargedMilli - job.refundedMilli));
    const won = await store.finishJob(job.id, { ...patch, refundedMilli: job.refundedMilli + refund, finishedAt: new Date(now()) });
    if (won && refund > 0) {
      await store.refund(job.userId, refund, patch.status === "failed"
        ? `開發者 STUDIO 任務失敗退還 ${Number((refund / MILLI).toFixed(3))} 積分`
        : `開發者 STUDIO 結算退還 ${Number((refund / MILLI).toFixed(3))} 積分`);
    }
    return won;
  }

  const rehostFailures = new Map<string, number>();

  /** 推進一個進行中的任務：查上游、轉存成品、結算或退款。 */
  async function advance(job: RelayJob): Promise<void> {
    const age = now() - (job.createdAt ? new Date(job.createdAt).getTime() : now());
    const kind = job.kind as RelayKind;
    if (!job.predictionId) {
      // 扣了款卻沒送出（伺服器在中途重啟）：兩分鐘後全額退。
      if (age > 2 * 60_000) await settle(job, { status: "failed", error: "任務沒有送出，積分已退回。", errorCode: "internal_error" }, job.chargedMilli);
      return;
    }
    let r: UpstreamCheck;
    try { r = await upstream.check(job.predictionId); } catch { r = { state: "running" }; }
    if (r.state === "running") {
      if (age > (KIND_TIMEOUT_MS[kind] ?? KIND_TIMEOUT_MS.video)) {
        const f = publicFailure("timeout");
        await settle(job, { status: "failed", error: f.error, errorCode: f.code }, job.chargedMilli);
      }
      return;
    }
    if (r.state === "failed") {
      const f = publicFailure(r.reason);
      await settle(job, { status: "failed", error: f.error, errorCode: f.code }, job.chargedMilli);
      return;
    }
    const sources = r.outputs.filter(u => /^https:\/\//i.test(u)).slice(0, MAX_OUTPUTS);
    const stored: string[] = [];
    try {
      if (sources.length === 0) throw new Error("no outputs");
      for (let i = 0; i < sources.length; i++) {
        stored.push(await deps.rehost(sources[i], `relay/u/${job.userId}/${job.id}_${i}.${outputExt(sources[i], kind)}`));
      }
    } catch (e) {
      const n = (rehostFailures.get(job.id) ?? 0) + 1;
      rehostFailures.set(job.id, n);
      console.error("[Relay] could not store outputs:", job.id, e instanceof Error ? e.message.slice(0, 120) : "unknown");
      if (n >= REHOST_ATTEMPTS || sources.length === 0) {
        rehostFailures.delete(job.id);
        await settle(job, { status: "failed", error: "成品已生成但轉存失敗，積分已退回。", errorCode: "storage_failed" }, job.chargedMilli);
      }
      return;
    }
    rehostFailures.delete(job.id);
    // 有實際金額就照實際算（不會比已扣的多）；沒有就照報價。多扣的保留款退回。
    const actualUsd = typeof r.actualUsd === "number" && r.actualUsd > 0 ? r.actualUsd : job.costUsd;
    const exact = relayPriceMilli(actualUsd, { usdTwd: job.usdTwd, creditTwd: settings.creditTwd, markup: job.markup });
    // 沒有零頭帳的帳號（AI+ 對話、沒開通）只能退整數積分，所以實收也進位到整數。
    const finalMilli = Math.min(job.chargedMilli, (await store.getAccount(job.userId)) ? exact : wholeCreditMilli(exact));
    const won = await settle(job, { status: "succeeded", outputs: stored, costUsd: actualUsd }, job.chargedMilli - finalMilli);
    if (won) {
      try { deps.recordCost?.({ model: job.model, kind, usd: actualUsd }); } catch { /* best effort */ }
      try { deps.onJobDone?.({ ...job, status: "succeeded", outputs: stored }, stored, finalMilli / MILLI); } catch { /* best effort */ }
    }
  }

  let ticking = false;
  /** 背景輪詢：推進所有進行中的任務。重啟後也會接著跑。 */
  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      const open = await store.listOpenJobs(100);
      for (const job of open) {
        try { await advance(job); } catch (e) { console.error("[Relay] advance failed:", job.id, e instanceof Error ? e.message.slice(0, 120) : "unknown"); }
      }
    } catch (e) {
      console.warn("[Relay] tick failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
    } finally { ticking = false; }
  }

  async function getJob(userId: string, id: string) {
    const job = /^[0-9a-fA-F-]{8,64}$/.test(id) ? await store.getJob(id) : undefined;
    // 別人的任務和不存在的任務回一樣的答案。
    if (!job || job.userId !== userId) throw new RelayError(404, "not_found", "找不到這個任務。");
    return jobView(job);
  }

  async function usage(userId: string) {
    const acc = await store.getAccount(userId);
    const [today, month, open, jobs, tier] = await Promise.all([
      store.spentMilliSince(userId, utcMidnight()),
      store.spentMilliSince(userId, new Date(now() - 30 * 86_400_000)),
      store.countOpenJobs(userId),
      store.listJobs(userId, 30),
      markupFor(acc, userId),
    ]);
    const user = await deps.getUser(userId);
    return {
      balance: relayMoney((user?.credits ?? 0) * MILLI + (acc?.carryMilli ?? 0), moneyOpts),
      spent_today: relayMoney(today, moneyOpts),
      spent_30_days: relayMoney(month, moneyOpts),
      daily_cap_credits: acc?.dailyCapCredits ?? settings.dailyCapCredits,
      max_credits_per_call: settings.maxCreditsPerCall,
      max_concurrent: settings.maxConcurrent,
      open_jobs: open,
      tier: tier.tier,
      volume_threshold_credits: settings.volumeThresholdCredits,
      jobs: jobs.map(jobView),
    };
  }

  async function status(userId: string) {
    const user = await deps.getUser(userId);
    if (!user) throw new RelayError(401, "unauthorized", "請先登入。");
    const acc = await store.getAccount(userId);
    const req = requirements(user);
    return {
      available: settings.enabled,
      enabled: !!acc && !acc.suspendedAt,
      suspended: !!acc?.suspendedAt,
      needs_terms_update: !!acc && acc.termsVersion !== RELAY_TERMS_VERSION,
      requirements: req,
      blur_outputs: goldRules(user),
      terms: RELAY_TERMS,
      terms_version: RELAY_TERMS_VERSION,
      rates: { usd_twd: settings.usdTwd, credit_twd: settings.creditTwd },
    };
  }

  async function enable(userId: string, accepted: boolean) {
    if (!settings.enabled) throw new RelayError(503, "relay_unavailable", "開發者 STUDIO 目前沒有開放。");
    const user = await deps.getUser(userId);
    if (!user) throw new RelayError(401, "unauthorized", "請先登入。");
    if (!accepted) throw new RelayError(400, "terms_required", "請先勾選同意開發者 STUDIO 使用條款。");
    const req = requirements(user);
    if (!req.verified && !user.isAdmin) throw new RelayError(403, "verification_required", "請先到帳戶設定完成 Email 認證。");
    if (!req.ok) throw new RelayError(403, "membership_required", "開發者 STUDIO 限正式會員開通，請先到會員商城加入會員。");
    const existing = await store.getAccount(userId);
    if (existing?.suspendedAt) throw new RelayError(403, "relay_suspended", "這個帳號的開發者功能已被停用，請聯絡客服。");
    await store.enableAccount(userId, RELAY_TERMS_VERSION);
    return status(userId);
  }

  /* ── admin ── */

  async function adminOverview() {
    const [all, ov, accounts, usd] = await Promise.all([catalog().catch(() => [] as CatalogModel[]), overrides(), store.listAccounts(), store.globalUsdSince(utcMidnight())]);
    const reasons: Record<string, number> = {};
    let open = 0;
    for (const m of all) { const r = blockedReason(m, ov); if (r) reasons[r] = (reasons[r] ?? 0) + 1; else open++; }
    const rows = [];
    for (const a of accounts.slice(0, 200)) {
      const u = await deps.getUser(a.userId);
      rows.push({
        userId: a.userId, username: u?.username ?? null, email: u?.email ?? null,
        enabledAt: a.enabledAt, suspended: !!a.suspendedAt, markupOverride: a.markupOverride, dailyCapCredits: a.dailyCapCredits,
        spentToday: Number(((await store.spentMilliSince(a.userId, utcMidnight())) / MILLI).toFixed(3)),
        spent30Days: Number(((await store.spentMilliSince(a.userId, new Date(now() - 30 * 86_400_000))) / MILLI).toFixed(3)),
      });
    }
    return {
      settings: { ...settings },
      catalog: { total: all.length, open, syncedAt: cache ? new Date(cache.at).toISOString() : null, excluded: reasons, labels: { ...RELAY_EXCLUSION_LABEL, blocked: "管理員關閉" } },
      globalUsdToday: Number(usd.toFixed(4)),
      accounts: rows,
      overrides: Array.from(ov.entries()).map(([modelId, s]) => ({ modelId, status: s })),
    };
  }

  async function adminSearchModels(query: string) {
    const [all, ov] = await Promise.all([catalog(), overrides()]);
    const w = query.toLowerCase().trim();
    return all.filter(m => relayKindOf(m) && (!w || `${m.id} ${m.name}`.toLowerCase().includes(w))).slice(0, 60)
      .map(m => ({ id: m.id, name: m.name, type: relayKindOf(m), reason: blockedReason(m, ov), override: ov.get(m.id) ?? null }));
  }

  async function adminSetOverride(modelId: string, s: "blocked" | "allowed" | null, note: string | null) {
    if (!(await catalog()).some(m => m.id === modelId)) throw new RelayError(404, "model_not_found", "目錄裡沒有這個模型。");
    await store.setOverride(modelId, s, note);
    overrideCache = null;
  }

  return { settings, browse, listModels, getModel, quote, generate, getJob, usage, status, enable, tick, activeAccount, chatAccount, adminOverview, adminSearchModels, adminSetOverride, refreshCatalog: () => { cache = null; return catalog(); } };
}

export type RelayService = ReturnType<typeof createRelayService>;

/* ───────────────────────── express ───────────────────────── */

class SlidingWindow {
  private hits = new Map<string, number[]>();
  constructor(private windowMs: number) {}
  take(key: string, limit: number, now: number): number {
    const arr = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (arr.length >= limit) { this.hits.set(key, arr); return Math.max(1, Math.ceil((arr[0] + this.windowMs - now) / 1000)); }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) this.hits.clear();
    return 0;
  }
}

export const RELAY_BASE = "/api/v1/relay";
const TOKEN_PREFIX = "ptk_";

type Authed = Request & { relayCaller?: RelayCaller };

export function registerRelayRoutes(app: Express, deps: RelayDeps): RelayService {
  const service = createRelayService(deps);
  const now = deps.now ?? (() => Date.now());
  const writes = new SlidingWindow(60_000);
  const reads = new SlidingWindow(60_000);
  const failedAuth = new SlidingWindow(60_000);

  const authenticate = async (req: Authed, res: Response, next: NextFunction) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      if (req.headers.origin) throw new RelayError(403, "browser_requests_not_allowed", "這組 API 僅供伺服器端呼叫，不接受瀏覽器請求。");
      const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "")?.[1];
      const record = token && token.startsWith(TOKEN_PREFIX) ? await deps.findToken(token) : undefined;
      if (!record || record.revokedAt || (record.expiresAt && record.expiresAt.getTime() <= now())) {
        const wait = failedAuth.take(req.ip || "unknown", 20, now());
        if (wait > 0) throw new RelayError(429, "rate_limited", "驗證失敗次數過多，請稍後再試。", { "Retry-After": String(wait) });
        throw new RelayError(401, "unauthorized", "權杖無效、已過期或已撤銷。", { "WWW-Authenticate": "Bearer" });
      }
      const isRead = req.method === "GET";
      const wait = (isRead ? reads : writes).take(record.userId, isRead ? deps.settings.readsPerMinute : deps.settings.writesPerMinute, now());
      if (wait > 0) throw new RelayError(429, "rate_limited", "請求過於頻繁，請稍後再試。", { "Retry-After": String(wait) });
      await service.activeAccount(record.userId);
      req.relayCaller = { userId: record.userId, tokenId: record.id, tokenMaxCredits: record.maxCreditsPerCall ?? null };
      next();
    } catch (e) { sendError(res, e); }
  };

  const wrap = (fn: (req: Authed, res: Response) => Promise<unknown>) => async (req: Authed, res: Response) => {
    try { await fn(req, res); } catch (e) { sendError(res, e); }
  };
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const int = (v: unknown) => { const n = Number(v); return typeof v === "string" && Number.isFinite(n) ? n : undefined; };

  function readIdempotencyKey(req: Request, fallback?: unknown): string | null {
    const raw = req.headers["idempotency-key"];
    const key = (Array.isArray(raw) ? raw[0] : raw) ?? (typeof fallback === "string" ? fallback : undefined);
    if (key === undefined) return null;
    if (!/^[\x21-\x7e]{1,128}$/.test(key)) throw new RelayError(400, "invalid_request", "Idempotency-Key 必須是 1–128 個可見 ASCII 字元。");
    return key;
  }
  function readMaxCredits(v: unknown): number | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new RelayError(400, "invalid_request", "請求內容有誤：max_credits 必須是大於 0 的數字。");
    return v;
  }
  function readModel(v: unknown): string {
    if (typeof v !== "string" || !/^[\w.:/-]{2,160}$/.test(v)) throw new RelayError(400, "invalid_request", "請求內容有誤：model 必填，請用模型列表裡的 id。");
    return v;
  }

  /* ── 金鑰端點 ── */
  app.get(`${RELAY_BASE}/models`, authenticate, wrap(async (req, res) => {
    const id = str(req.query.id);
    if (id) return res.json(await service.getModel(req.relayCaller!.userId, readModel(id)));
    res.json(await service.listModels(req.relayCaller!.userId, { type: str(req.query.type), query: str(req.query.q), limit: int(req.query.limit), offset: int(req.query.offset) }));
  }));
  app.get(`${RELAY_BASE}/models/*`, authenticate, wrap(async (req, res) => {
    res.json(await service.getModel(req.relayCaller!.userId, readModel((req.params as any)[0])));
  }));
  app.post(`${RELAY_BASE}/quote`, authenticate, wrap(async (req, res) => {
    res.json(await service.quote(req.relayCaller!.userId, readModel(req.body?.model), req.body?.input));
  }));
  app.post(`${RELAY_BASE}/generations`, authenticate, wrap(async (req, res) => {
    const job = await service.generate(req.relayCaller!, {
      model: readModel(req.body?.model), input: req.body?.input,
      maxCredits: readMaxCredits(req.body?.max_credits), idempotencyKey: readIdempotencyKey(req, req.body?.request_id),
    });
    res.status(202).json(job);
  }));
  app.get(`${RELAY_BASE}/generations/:id`, authenticate, wrap(async (req, res) => {
    res.json(await service.getJob(req.relayCaller!.userId, req.params.id));
  }));
  app.get(`${RELAY_BASE}/usage`, authenticate, wrap(async (req, res) => {
    res.json(await service.usage(req.relayCaller!.userId));
  }));

  /* ── 網站（登入後）的開發者 STUDIO 頁面 ── */
  const uid = (req: Request) => (req.session as any).userId as string;
  const noEmbed = (req: Request) => {
    if ((req.session as any).embed) throw new RelayError(403, "embed_not_allowed", "這個功能在嵌入模式中無法使用。");
  };
  app.get("/api/developer/status", deps.requireAuth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await service.status(uid(req)));
  }));
  app.post("/api/developer/enable", deps.requireAuth, wrap(async (req, res) => {
    noEmbed(req);
    res.json(await service.enable(uid(req), req.body?.accept === true));
  }));
  app.get("/api/developer/models", deps.requireAuth, wrap(async (req, res) => {
    if (!deps.settings.enabled) throw new RelayError(503, "relay_unavailable", "開發者 STUDIO 目前沒有開放。");
    const id = str(req.query.id);
    if (id) return res.json(await service.getModel(uid(req), readModel(id)));
    res.json(await service.listModels(uid(req), { type: str(req.query.type), query: str(req.query.q), limit: int(req.query.limit), offset: int(req.query.offset) }));
  }));
  app.get("/api/developer/catalog", deps.requireAuth, wrap(async (req, res) => {
    if (!deps.settings.enabled) throw new RelayError(503, "relay_unavailable", "開發者 STUDIO 目前沒有開放。");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.json(await service.browse(uid(req)));
  }));

  /* 網頁上直接試用：和金鑰端點走同一套報價、上限、扣退款。 */
  const siteCaller = async (req: Request): Promise<RelayCaller> => {
    noEmbed(req);
    const userId = uid(req);
    const wait = (req.method === "GET" ? reads : writes).take(userId, req.method === "GET" ? deps.settings.readsPerMinute : deps.settings.writesPerMinute, now());
    if (wait > 0) throw new RelayError(429, "rate_limited", "請求過於頻繁，請稍後再試。", { "Retry-After": String(wait) });
    await service.activeAccount(userId);
    return { userId, tokenId: null };
  };
  app.post("/api/developer/quote", deps.requireAuth, wrap(async (req, res) => {
    const caller = await siteCaller(req);
    res.json(await service.quote(caller.userId, readModel(req.body?.model), req.body?.input, true));
  }));
  app.post("/api/developer/generations", deps.requireAuth, wrap(async (req, res) => {
    const caller = await siteCaller(req);
    // 網頁一定要帶這兩個：連點不會重複扣款、扣的不會比畫面上顯示的多。
    const idempotencyKey = readIdempotencyKey(req, req.body?.request_id);
    const maxCredits = readMaxCredits(req.body?.max_credits);
    if (!idempotencyKey || maxCredits === null) throw new RelayError(400, "invalid_request", "請求內容有誤：request_id 與 max_credits 必填。");
    res.status(202).json(await service.generate(caller, { model: readModel(req.body?.model), input: req.body?.input, maxCredits, idempotencyKey }));
  }));
  app.get("/api/developer/generations/:id", deps.requireAuth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const caller = await siteCaller(req);
    res.json(await service.getJob(caller.userId, req.params.id));
  }));
  const rawImage = express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "10mb" });
  app.post("/api/developer/uploads", deps.requireAuth, wrap(async (req, res) => {
    const caller = await siteCaller(req);
    if (!deps.storeImage || !deps.storageReady()) throw new RelayError(503, "storage_unavailable", "儲存服務尚未就緒，暫時無法上傳。");
    await new Promise<void>((resolve, reject) => rawImage(req, res, (e?: unknown) => (e ? reject(new RelayError(413, "file_too_large", "圖片太大：單檔上限 10 MB。")) : resolve())));
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new RelayError(415, "unsupported_file_type", "只接受 JPG、PNG、WEBP 圖片。");
    res.status(201).json({ url: (await deps.storeImage(caller.userId, req.body)).url });
  }));
  app.get("/api/developer/usage", deps.requireAuth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await service.usage(uid(req)));
  }));

  /* ── 後台 ── */
  app.get("/api/admin/relay", deps.requireAuth, deps.requireAdmin, wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await service.adminOverview());
  }));
  app.get("/api/admin/relay/models", deps.requireAuth, deps.requireAdmin, wrap(async (req, res) => {
    res.json({ models: await service.adminSearchModels(str(req.query.q) ?? "") });
  }));
  app.post("/api/admin/relay/models", deps.requireAuth, deps.requireAdmin, wrap(async (req, res) => {
    const s = req.body?.status;
    if (s !== "blocked" && s !== "allowed" && s !== null) throw new RelayError(400, "invalid_request", "status 只能是 blocked、allowed 或 null。");
    await service.adminSetOverride(readModel(req.body?.modelId), s, typeof req.body?.note === "string" ? req.body.note.slice(0, 200) : null);
    res.json({ success: true });
  }));
  app.post("/api/admin/relay/accounts/:userId", deps.requireAuth, deps.requireAdmin, wrap(async (req, res) => {
    const b = req.body ?? {};
    const patch: Parameters<RelayStore["updateAccount"]>[1] = {};
    if (typeof b.suspended === "boolean") patch.suspendedAt = b.suspended ? new Date(now()) : null;
    if (b.markupOverride === null || (typeof b.markupOverride === "number" && b.markupOverride >= 1 && b.markupOverride <= 10)) patch.markupOverride = b.markupOverride;
    else if (b.markupOverride !== undefined) throw new RelayError(400, "invalid_request", "加價倍數要在 1 到 10 之間。");
    if (b.dailyCapCredits === null || (Number.isInteger(b.dailyCapCredits) && b.dailyCapCredits >= 1 && b.dailyCapCredits <= 1_000_000)) patch.dailyCapCredits = b.dailyCapCredits;
    else if (b.dailyCapCredits !== undefined) throw new RelayError(400, "invalid_request", "每日上限要是 1 到 1,000,000 的整數。");
    const updated = await deps.store.updateAccount(req.params.userId, patch);
    if (!updated) throw new RelayError(404, "not_found", "這個帳號還沒開通開發者 STUDIO。");
    res.json({ success: true });
  }));

  if (!deps.noTimer && deps.settings.enabled) {
    const timer = setInterval(() => { service.tick().catch(() => { /* logged inside */ }); }, 5000);
    timer.unref?.();
  }
  return service;
}

/* ───────────────────────── AtlasCloud upstream ───────────────────────── */

const ATLAS_BASE = "https://api.atlascloud.ai";
// 3D 模型在上游也是走 generateImage（2026-12-31 讀過每個 3D 模型的規格）。
const SUBMIT_PATH: Record<RelayKind, string> = { image: "generateImage", video: "generateVideo", audio: "generateAudio", "3d": "generateImage" };
const DONE = new Set(["completed", "succeeded", "success", "finished"]);
const FAILED = new Set(["failed", "error", "cancelled", "canceled"]);

/** 從上游任務結果找出所有成品網址。 */
export function extractOutputs(data: any): string[] {
  const urls: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && /^https?:\/\//.test(v)) urls.push(v.replace(/&amp;/g, "&"));
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const nested = o.url ?? o.image_url ?? o.video_url ?? o.audio_url ?? o.image ?? o.video ?? o.audio;
      if (typeof nested === "string" && /^https?:\/\//.test(nested)) urls.push(nested.replace(/&amp;/g, "&"));
    }
  };
  if (!data || typeof data !== "object") return urls;
  for (const key of ["outputs", "output", "videos", "images", "audios", "audio"]) {
    const v = data[key];
    if (Array.isArray(v)) v.forEach(push); else push(v);
    if (urls.length > 0) break;
  }
  return Array.from(new Set(urls));
}

export function createAtlasUpstream(env: Record<string, string | undefined> = process.env): RelayUpstream {
  const auth = (): Record<string, string> => {
    const key = env.ATLASCLOUD_API_KEY;
    if (!key) throw new Error("ATLASCLOUD_API_KEY 未設定");
    return { Authorization: `Bearer ${key}` };
  };
  async function http(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; body: any }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 30_000);
    try {
      const resp = await fetch(url, { ...init, signal: ctrl.signal });
      const text = await resp.text();
      let body: any = null;
      try { body = JSON.parse(text); } catch { body = null; }
      return { status: resp.status, body };
    } finally { clearTimeout(timer); }
  }
  const post = (path: string, payload: unknown, headers: Record<string, string> = {}) =>
    http(`${ATLAS_BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload) });

  return {
    async fetchCatalog() {
      // 公開目錄，不需要金鑰。
      const r = await http(`${ATLAS_BASE}/api/v1/models`, { timeoutMs: 60_000 });
      const list = r.body?.data;
      if (r.status !== 200 || !Array.isArray(list)) throw new Error(`catalog HTTP ${r.status}`);
      const models: CatalogModel[] = [];
      for (const m of list) {
        if (!m || typeof m.model !== "string" || m.display_console === false) continue;
        const base = Number(m.price?.actual?.base_price);
        models.push({
          id: m.model,
          name: typeof m.displayName === "string" ? m.displayName : m.model,
          type: String(m.type ?? ""),
          vendor: String(m.organization ?? "").trim(),
          description: typeof m.profile === "string" ? m.profile.slice(0, 400) : "",
          categories: Array.isArray(m.categories) ? m.categories.map((c: unknown) => String(c).trim()).filter(Boolean) : [],
          tags: Array.isArray(m.tags) ? m.tags.map((c: unknown) => String(c).trim()).filter(Boolean) : [],
          schemaUrl: typeof m.schema === "string" && m.schema.startsWith("https://static.atlascloud.ai/") ? m.schema : null,
          baseUsd: Number.isFinite(base) && base > 0 ? base : null,
          unit: typeof m.price?.actual?.unit === "string" ? m.price.actual.unit : null,
          coverUrl: typeof m.coverUrl === "string" && m.coverUrl.startsWith("https://static.atlascloud.ai/") ? m.coverUrl : null,
        });
      }
      return models;
    },
    async fetchSchema(url) {
      if (!url.startsWith("https://static.atlascloud.ai/")) throw new Error("unexpected schema host");
      const r = await http(url);
      if (r.status !== 200 || !r.body) throw new Error(`schema HTTP ${r.status}`);
      return r.body;
    },
    async quote(payload) {
      // 帶上金鑰，拿到的是這個帳號實際適用的價格。
      let r = await post("/api/v1/pricing/calculate", payload, auth());
      // 試算介面本身是公開的；萬一不收金鑰就改用公開價。
      if (r.status === 401 || r.status === 403) r = await post("/api/v1/pricing/calculate", payload);
      if (r.status === 400 || r.status === 404 || r.status === 422) throw new UpstreamRejected(typeof r.body?.msg === "string" ? r.body.msg : "upstream rejected the request");
      const usd = Number(r.body?.data?.price);
      if (r.status !== 200 || !Number.isFinite(usd)) throw new Error(`quote HTTP ${r.status}`);
      return { usd, estimated: r.body.data.estimated === true };
    },
    async submit(kind, payload) {
      const r = await post(`/api/v1/model/${SUBMIT_PATH[kind]}`, payload, auth());
      const id = r.body?.data?.id ?? r.body?.id;
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403 && r.status !== 429) {
        throw new UpstreamRejected(typeof r.body?.msg === "string" ? r.body.msg : typeof r.body?.message === "string" ? r.body.message : "rejected");
      }
      if (r.status >= 400 || typeof id !== "string" || !id) throw new Error(`submit HTTP ${r.status}`);
      return id;
    },
    async check(predictionId) {
      const r = await http(`${ATLAS_BASE}/api/v1/model/prediction/${encodeURIComponent(predictionId)}`, { headers: auth() });
      if (r.status !== 200) return { state: "running" };
      const data = r.body?.data ?? r.body;
      const s = String(data?.status ?? "").toLowerCase();
      if (DONE.has(s)) {
        const amount = Number(data?.billing?.amount);
        return { state: "done", outputs: extractOutputs(data), actualUsd: Number.isFinite(amount) && amount > 0 ? amount : null };
      }
      if (FAILED.has(s)) return { state: "failed", reason: String(data?.error ?? data?.message ?? "failed").slice(0, 300) };
      return { state: "running" };
    },
  };
}
