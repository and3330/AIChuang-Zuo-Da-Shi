// 全站計價，前後端共用。改價只改這個檔案。
// （對外 API 的計價另外定義在 server/partnerApi.ts，不受這裡影響。）

/** 每張圖片（文字生圖、圖片編輯、寫真、漫劇分鏡圖都一樣；黃金專區也是這個價）。 */
export const IMAGE_COST = 5;
/** 角色四視圖（一次 4 張）。每個帳號的第一次免費；之後每建立一個角色、或重新生成，都收這個價。 */
export const FOUR_VIEW_COST = 30;
/** 去除浮水印的加價，每張：一般區。 */
export const WATERMARK_REMOVAL_COST = 1;
/** 去除浮水印的加價，每張：黃金專區。 */
export const GOLD_WATERMARK_REMOVAL_COST = 3;

/**
 * 一般區「文字生圖」（不帶參考圖）每張的價格，2026-12-22 老闆定價。
 * 圖片編輯、寫真、漫劇分鏡、四視圖、黃金專區都不受影響，仍是 IMAGE_COST。
 * - Seedream 5.5：不分尺寸 3 積分。成本約 US$0.028＝NT$0.9，扣 8% 手續費後約 3.1 倍。
 * - GPT Image 2.6（medium、最大 2K）：1K／1.5K 3 積分、2K 5 積分。
 *   Atlas 2026-12-22 報價（折扣價）：1024 級約 US$0.03（約 2.7 倍）、2048² 約 0.061（約 2.4 倍）；
 *   若恢復原價（2K 0.093）2K 約 1.5 倍。
 * - Gemini（Nano Banana 3，2026-12-23 加入）：1K／1.5K 3 積分、2K 5 積分，跟 GPT 同一套。
 *   Atlas 2026-12-23 報價：1K US$0.03675（約 2.3 倍）、2K 0.04875（約 2.9 倍）。
 */
export const TEXT_IMAGE_COST = 3;
export const GPT_IMAGE_COST = 3;
export const GPT_IMAGE_2K_COST = 5;

/** 文字生圖可選的模型。只有文字生圖、一般區能選 GPT 與 Gemini；圖片編輯、寫真、漫劇、黃金專區都用 Seedream。 */
export const IMAGE_MODELS = {
  seedream: { label: "Seedream 5.5" },
  gpt: { label: "GPT Image 2.6" },
  gemini: { label: "Gemini" },
} as const;
export type ImageModelKey = keyof typeof IMAGE_MODELS;
export const IMAGE_MODEL_KEYS = Object.keys(IMAGE_MODELS) as ImageModelKey[];

/**
 * 尺寸是不是 2K 級。"寬x高" 面積 ≥ 300 萬像素算 2K（網站的 2K 選項都約 420～450 萬、1.5K 約 235～240 萬）。
 * 沒給尺寸、只給比例（"1:1"）或看不懂時，伺服器會出 2048² 的預設尺寸，所以也算 2K。
 */
export function isLargeImageSize(size?: string | null): boolean {
  const s = (size || "").trim();
  if (/^1(\.5)?k$/i.test(s)) return false;
  const wh = s.match(/^(\d+)\s*[x*×]\s*(\d+)$/i);
  if (!wh) return true;
  return parseInt(wh[1], 10) * parseInt(wh[2], 10) >= 3_000_000;
}

/** 圖片編輯、寫真、漫劇等每張的價格。一般區：有浮水印 5、去浮水印 6。黃金專區：有浮水印 5、去浮水印 8。 */
export function imageCost(watermark: boolean, gold: boolean = false): number {
  return watermark ? IMAGE_COST : IMAGE_COST + (gold ? GOLD_WATERMARK_REMOVAL_COST : WATERMARK_REMOVAL_COST);
}

/**
 * 文字生圖每張的價格。一般區：Seedream 3、GPT 與 Gemini 3（2K 5），去浮水印 +1。
 * 黃金專區的文字生圖照舊（同 imageCost），而且只能用 Seedream。
 */
export function textToImageCost(watermark: boolean, gold: boolean = false, model: ImageModelKey = "seedream", size?: string | null): number {
  if (gold) return imageCost(watermark, true);
  const base = model !== "seedream" ? (isLargeImageSize(size) ? GPT_IMAGE_2K_COST : GPT_IMAGE_COST) : TEXT_IMAGE_COST;
  return watermark ? base : base + WATERMARK_REMOVAL_COST;
}

/**
 * 對外 API 與 MCP 每張圖的價格：跟網站完全一樣（2026-12-22 老闆指示）。
 * 沒有參考圖＝文字生圖價（textToImageCost）；有參考圖＝圖片修改價（imageCost）；成人內容照黃金專區價。
 */
export function apiImageCost(o: { watermark: boolean; nsfw?: boolean; hasReferences: boolean; model?: ImageModelKey; size?: string | null }): number {
  return o.hasReferences ? imageCost(o.watermark, !!o.nsfw) : textToImageCost(o.watermark, !!o.nsfw, o.model ?? "seedream", o.size);
}

/** 四視圖一次 4 張的價格拆到每張（退款用），加總等於 FOUR_VIEW_COST。 */
export function fourViewShares(views = 4): number[] {
  const base = Math.floor(FOUR_VIEW_COST / views), extra = FOUR_VIEW_COST - base * views;
  return Array.from({ length: views }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * 影片每秒（預設模型 WAN 3.0）。2026-12-21 小幅降價：8→7、15→14
 * （WAN 成本 US$0.08／0.16 每秒，扣 8% 手續費後約 2.5 倍）。
 */
export const VIDEO_COST_PER_SECOND = { "720p": 7, "1080p": 14 } as const;

/**
 * 影片頁可以選的模型：價格，以及這個模型做得到的選項（頁面只顯示做得到的）。
 *   ratios   文字生影片可選的畫面比例；圖生影片一律跟隨首幀圖片。
 *   audio    模型本身會不會輸出音軌（WAN 會；Kling 沒有開關，以實際輸出為準）。
 *   minSeconds / maxSeconds  一次生成可以做的長度（AtlasCloud 規格，2026-11 查過：三個都到 30 秒）。
 *   keyframes  一次生成最多可以放幾張關鍵幀（首幀＋中間幀）。Kling 4.0 收 middle_images，總共 10 張；
 *              WAN 與 Seedance 只收首幀（和尾幀），中間的鏡頭靠提示詞切換。
 * 影片頁的長度滑桿仍用 VIDEO_SECONDS；UGC 短片用 maxSeconds 一次做完整支。夥伴 API 與故事動畫只用 WAN。
 */
export const VIDEO_MODELS = {
  wan: {
    label: "WAN 3.0", desc: "阿里 WAN 3.0，速度快、價格低，自帶音訊。",
    perSecond: VIDEO_COST_PER_SECOND, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4"], audio: true,
    minSeconds: 2, maxSeconds: 30, keyframes: 1,
  },
  kling: {
    label: "Kling 4.0", desc: "可靈 Kling 4.0，人物與動作更細緻，適合要求高的作品。",
    perSecond: { "720p": 12, "1080p": 20 }, ratios: ["16:9", "9:16", "1:1", "21:9"], audio: false,
    minSeconds: 3, maxSeconds: 30, keyframes: 10,
  },
  // AtlasCloud list price (2026-12-04): 720p US$0.30/s, 1080p US$0.744/s. At 18 / 35 credits this is
  // only about 1.7× / 1.35× cost after the 8% payment fee (1 credit = NT$1); see server/costs.ts.
  seedance: {
    label: "Seedance 2.5", desc: "字節 Seedance 2.5，畫面與動作最細緻、自帶音訊，價格最高。",
    perSecond: { "720p": 18, "1080p": 35 }, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], audio: true,
    minSeconds: 4, maxSeconds: 30, keyframes: 1,
  },
  // 老闆 2026-12-28 定價 6／12 積分。AtlasCloud 報價（2026-12-28）：720p 每秒 US$0.09、1080p 每秒 US$0.18，約成本 2.1 倍
  // （扣 8% 金流手續費後約 1.9 倍；1 積分＝NT$1、1 美元＝NT$32）。2026-12-28 實測 45 秒約 25 分鐘。
  happywan: {
    label: "HappyWan", desc: "阿里 HappyWan，一次最長 45 秒、一鏡到底，人物自己開口說話，聲音和嘴型一起生成，最自然；生成比較久。",
    perSecond: { "720p": 6, "1080p": 12 }, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], audio: true,
    minSeconds: 2, maxSeconds: 45, keyframes: 1,
  },
  // 老闆 2026-12-29 定價每秒 6 積分。AtlasCloud 目錄報價（2026-12-29）720p 每秒 US$0.056，約成本 3.1 倍；
  // 模型說明另寫每秒 US$0.08（那樣約 2.2 倍），實際扣哪一個要等第一次真實生成確認。只有 720p，所以兩個畫質同價。
  muse: {
    label: "Muse Video 2", desc: "Meta Muse Video 2，可以同時帶好幾張角色和場景的參考圖，自帶聲音，適合有劇情、多個角色的短片；一次最長 30 秒，只有 720p。",
    perSecond: { "720p": 6, "1080p": 6 }, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], audio: true,
    minSeconds: 4, maxSeconds: 30, keyframes: 1,
  },
} as const;

/** 只出 720p 的模型：選 1080p 也照 720p 做、照 720p 收。 */
export function videoResolutionFor(model: string | null | undefined, resolution: string | null | undefined): "720p" | "1080p" {
  return videoModelKey(model) === "muse" || resolution === "720p" ? "720p" : "1080p";
}

/** Seconds one generation of this model may run, clamped to what the model accepts. */
export function clampVideoSeconds(model: string | null | undefined, seconds: unknown): number {
  const m = VIDEO_MODELS[videoModelKey(model)];
  const n = Math.round(Number(seconds) || VIDEO_SECONDS.default);
  return Math.max(m.minSeconds, Math.min(m.maxSeconds, n));
}
export type VideoModelKey = keyof typeof VIDEO_MODELS;
export const VIDEO_MODEL_KEYS = Object.keys(VIDEO_MODELS) as VideoModelKey[];
export const VIDEO_SECONDS = { min: 4, max: 12, default: 5 } as const;
export const VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;

/** Accepts a key ("kling") or a provider model id ("kwaivgi/kling-v4.0/..."). Anything else is WAN
 *  ("happywan" is checked first: its name contains "wan"). */
export function videoModelKey(model: string | null | undefined): VideoModelKey {
  const m = (model ?? "").toLowerCase();
  return m.includes("happywan") ? "happywan" : m.includes("muse") ? "muse" : m.includes("kling") ? "kling" : m.includes("seedance") ? "seedance" : "wan";
}

export function videoCostPerSecond(model: string | null | undefined, resolution: string | null | undefined): number {
  return VIDEO_MODELS[videoModelKey(model)].perSecond[resolution === "720p" ? "720p" : "1080p"];
}

/**
 * Kling 4.5 Preview（長鏡頭，最長 45 秒，無音軌）：先出 480p 草稿，滿意再轉 1080p。
 * AtlasCloud 2026-12-21 報價：480p 每秒 US$0.06、1080p（含草稿轉正）每秒 US$0.224。
 * 定價策略：跟 WAN 3.0 一樣，扣掉 8% 金流手續費後約成本 2.9 倍（1 積分＝NT$1、1 美元＝NT$32）。
 *   草稿 0.06×32＝NT$1.92 → 6 積分；1080p 0.224×32＝NT$7.17 → 20 積分（2026-12-21 由 21 降到 20，約 2.57 倍）。
 */
export const KLING45 = {
  label: "Kling 4.5（長鏡頭）",
  draftPerSecond: 6,
  finalPerSecond: 20,
  minSeconds: 3,
  maxSeconds: 45,
} as const;

/**
 * UGC 完片後製：旁白配音每句、配樂每支。剪接、燒字幕、9:16 滿版、封面、品管報告不收費。
 * 成本：ElevenLabs v4 配音每句（60 字）約 US$0.005（約 NT$0.2）；ElevenLabs 配樂 30 秒約 US$0.09（約 NT$2.9）、
 * 最長 40 秒約 NT$3.8。扣手續費後仍在成本 2.5 倍以上：旁白 1、配樂 12（2026-12-21 由 15 降到 12，約 2.9 倍）。
 */
export const UGC_FINISH_COST = { voiceLine: 1, music: 12 } as const;
/** 漫劇整集配樂：跟 UGC 完片的配樂同一個價錢（一段最長 40 秒的純音樂，片子更長就循環）。一集只收一次。 */
export const DRAMA_MUSIC_COST = UGC_FINISH_COST.music;
export const DRAMA_MUSIC_SECONDS = 40;

/**
 * 無聲片段補音效（Kling 4.0／4.5 做出來的影片沒有聲音）：Mirelo SFX 看畫面生成環境音與動作音效。
 * 成本 US$0.0165／秒（30 秒 US$0.495，約 NT$15.8）。每秒 1.5 積分、整段無條件進位（扣金流手續費後約成本 2.6 倍）。
 */
export const SOUND_FX_PER_SECOND = 1.5;
export function soundFxCost(seconds: number): number {
  return Math.ceil(Math.max(1, Math.round(seconds)) * SOUND_FX_PER_SECOND);
}

/** 信箱驗證完成（或用 Google 註冊）時送的積分，每個帳號一次。 */
export const SIGNUP_CREDITS = 10;

/** 一次性開通會員：付這個金額、拿這些積分。開通後才能加購積分。 */
export const MEMBERSHIP = { priceUsd: 9.9, credits: 200 } as const;

/** 黃金會員：正式會員再付這個金額升級、拿這些積分。須先是正式會員、年滿 18 歲並同意條款。 */
export const GOLD_MEMBERSHIP = { priceUsd: 22, credits: 600 } as const;

/** 小試身手：還不是會員時可以買一次，不算會員、不能加購。 */
export const TRIAL = { priceUsd: 2, credits: 40 } as const;

/**
 * 月費方案（Stripe 每月自動扣款）。每次扣款成功就加這些積分，積分不會過期；訂閱中就算會員
 * （可以加購積分，不用另外付一次性會員費）。加贈 5%／10%／15%，和儲值包同一套思路。
 * 一支 15 秒 WAN UGC 約 145 積分，所以大約可做 2／5／12 支。
 */
export const SUBSCRIPTION_PLANS = [
  { id: "lite", name: "輕量", twd: 299, credits: 315 },
  { id: "creator", name: "創作", twd: 699, credits: 770 },
  { id: "pro", name: "專業", twd: 1499, credits: 1720 },
] as const;
export type SubscriptionPlanId = (typeof SUBSCRIPTION_PLANS)[number]["id"];
export function subscriptionPlan(id: unknown) {
  return SUBSCRIPTION_PLANS.find(p => p.id === id);
}

/** 加購積分的最低金額（新台幣）。 */
export const MIN_TOPUP = 50;

/** 儲值包（正式會員才能買）。金額越大加贈越多。 */
export const TOPUP_PACKS = [
  { twd: 100, credits: 100 },
  { twd: 300, credits: 320 },
  { twd: 500, credits: 550 },
  { twd: 1000, credits: 1150 },
  { twd: 3000, credits: 3600 },
] as const;

/** 付這個金額（新台幣）拿到的積分：自訂金額套用不超過它的最大一包的加贈比例。 */
export function topupCredits(twd: number): number {
  let pack: { twd: number; credits: number } = { twd: 1, credits: 1 };
  for (const p of TOPUP_PACKS) if (twd >= p.twd) pack = p;
  return Math.floor((twd * pack.credits) / pack.twd);
}
