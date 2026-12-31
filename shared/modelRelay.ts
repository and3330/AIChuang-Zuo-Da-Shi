// 模型中轉站（開發者 STUDIO）：前後端共用的計價與排除規則。
// 說明文件：docs/model-relay.md。伺服器：server/modelRelay.ts。

/** 積分記帳的最小單位：1 積分 = 1000 毫積分。中轉站的單價常常不到 1 積分，所以用毫積分算，零頭留在帳上。 */
export const MILLI = 1000;

/** 預設值；正式站可用環境變數改（見 server/modelRelay.ts 的 relaySettings）。 */
export const RELAY_DEFAULTS = {
  /** 一般開發者：Atlas 美金價 × 匯率 × 這個倍數。 */
  markup: 1.4,
  /** 大量使用者（近 30 天中轉站消費達門檻）。 */
  markupVolume: 1.3,
  /** 沒開通開發者 STUDIO 的帳號，在 AI+ 對話裡用這些模型的倍數（網站標準價：成本約 2 倍），並進位到整數積分。 */
  siteMarkup: 2,
  /** 近 30 天中轉站消費幾積分算大量。 */
  volumeThresholdCredits: 5000,
  usdTwd: 32,
  /** 1 積分賣多少新台幣。 */
  creditTwd: 1,
  paymentFeeRate: 0.08,
  /** 每位使用者每天最多花幾積分（UTC 日）。 */
  dailyCapCredits: 2000,
  /** 一次呼叫最多花幾積分。 */
  maxCreditsPerCall: 500,
  /** 每位使用者同時進行中的任務數。 */
  maxConcurrent: 5,
  /** 全站每天最多替開發者向 Atlas 花多少美金，超過就暫停接單。 */
  globalDailyUsd: 300,
  /** 報價是「估算」時（Atlas 無法給確定價）多扣的保留比例，完成後退差額。 */
  estimateBuffer: 0.2,
} as const;

/** 3d＝成品是 3D 模型檔（GLB 等）。上游把這類模型歸在 Image，所以要看模型本身，不能只看目錄的 type。 */
export type RelayKind = "image" | "video" | "audio" | "3d";

export type RelayMoney = {
  /** 積分（可有小數，最多 3 位）。 */
  credits: number;
  twd: number;
  usd: number;
};

/** Atlas 美金成本 → 要收的毫積分（無條件進位，最少 1）。 */
export function relayPriceMilli(costUsd: number, o: { usdTwd: number; markup: number; creditTwd?: number }): number {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return 0;
  const credits = (costUsd * o.usdTwd * o.markup) / (o.creditTwd ?? 1);
  return Math.max(1, Math.ceil(credits * MILLI - 1e-9));
}

/** 進位到整數積分（還是毫積分）。沒有零頭帳的帳號用這個，扣和退都是整數。 */
export function wholeCreditMilli(milli: number): number {
  return Math.ceil(milli / MILLI - 1e-9) * MILLI;
}

/** 毫積分 → 給人看的三種幣別。 */
export function relayMoney(milli: number, o: { usdTwd: number; creditTwd?: number }): RelayMoney {
  const credits = milli / MILLI;
  const twd = credits * (o.creditTwd ?? 1);
  return {
    credits: Number(credits.toFixed(3)),
    twd: Number(twd.toFixed(3)),
    usd: Number((twd / o.usdTwd).toFixed(5)),
  };
}

/**
 * 每 1 美金 Atlas 成本，平台扣掉金流手續費後實際賺多少。
 * creditValueTwd＝使用者實際為 1 積分付的錢（儲值包有加贈時會小於 1）。
 */
export function relayMargin(markup: number, o: { paymentFeeRate?: number; creditValueTwd?: number; creditTwd?: number } = {}) {
  const fee = o.paymentFeeRate ?? RELAY_DEFAULTS.paymentFeeRate;
  const value = (o.creditValueTwd ?? 1) / (o.creditTwd ?? 1);
  const netRevenue = markup * value * (1 - fee);
  return {
    /** 每 1 美金成本的淨收入（美金）。 */
    netRevenuePerUsd: Number(netRevenue.toFixed(4)),
    /** 每 1 美金成本的毛利（美金）。負數＝賠錢。 */
    profitPerUsd: Number((netRevenue - 1).toFixed(4)),
    /** 毛利佔淨收入的百分比。 */
    marginPct: Number((((netRevenue - 1) / netRevenue) * 100).toFixed(1)),
  };
}

/** 損益兩平的加價倍數。 */
export function relayBreakEven(o: { paymentFeeRate?: number; creditValueTwd?: number } = {}): number {
  return Number((1 / ((1 - (o.paymentFeeRate ?? RELAY_DEFAULTS.paymentFeeRate)) * (o.creditValueTwd ?? 1))).toFixed(3));
}

/* ───────── 哪些模型不開放 ───────── */

export type RelayExclusion =
  | "text"          // 文字／對話模型：按 token 計費，第一版不做
  | "three_d"       // 3D 模型：2026-12-31 起開放，這個原因不再使用（保留給舊資料）
  | "speech_to_text"
  | "voice_clone"   // 聲音複製、自訂聲音
  | "likeness"      // 換臉、對嘴、數位人、照著別人的圖或影片仿做：需要肖像同意流程
  | "custom_weights"// LoRA 等可掛自訂權重的模型：內容無法把關
  | "adult"
  | "training";

export const RELAY_EXCLUSION_LABEL: Record<RelayExclusion, string> = {
  text: "文字對話模型（第一版不開放）",
  three_d: "3D 模型（第一版不開放）",
  speech_to_text: "語音轉文字（第一版不開放）",
  voice_clone: "聲音複製",
  likeness: "換臉、對嘴、數位人、仿做他人作品（需肖像同意）",
  custom_weights: "可掛自訂權重（LoRA）",
  adult: "成人內容",
  training: "模型訓練",
};

type CatalogLike = { id: string; name?: string; type?: string; categories?: string[]; tags?: string[] };

/** 這個模型做出來的是不是 3D 模型檔。 */
export function relayIs3d(m: CatalogLike): boolean {
  const cats = [...(m.categories ?? []), ...(m.tags ?? [])].map(c => c.trim().toUpperCase().replace(/_/g, "-"));
  return cats.some(c => c.endsWith("-TO-3D")) || /(^|[^a-z0-9])3d([^a-z0-9]|$)/.test(`${m.id} ${m.name ?? ""}`.toLowerCase());
}

/** 一個模型屬於哪一類；不是我們開放的類型回 null。 */
export function relayKindOf(m: CatalogLike): RelayKind | null {
  const kind = relayKind(m.type);
  return kind && kind !== "3d" && relayIs3d(m) ? "3d" : kind;
}

/** 成品網址是哪一種檔案。model＝可以在網頁上旋轉預覽的（GLB、glTF）；file＝其他 3D 檔或壓縮檔，只能下載。 */
export function relayFileKind(url: string): "image" | "video" | "audio" | "model" | "file" {
  let ext = "";
  try { ext = new URL(url, "https://x").pathname.split(".").pop()?.toLowerCase() ?? ""; } catch { /* 當成圖片 */ }
  if (ext === "glb" || ext === "gltf") return "model";
  if (["obj", "fbx", "usdz", "usd", "stl", "ply", "3mf", "zip"].includes(ext)) return "file";
  if (["mp4", "mov", "webm"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "ogg", "flac"].includes(ext)) return "audio";
  return "image";
}

/** 這個模型預設開不開放。回傳 null＝開放；否則是不開放的原因。管理員可以逐一覆寫。 */
export function relayExclusion(m: CatalogLike): RelayExclusion | null {
  const type = (m.type ?? "").toLowerCase();
  if (type !== "image" && type !== "video" && type !== "audio") return "text";
  const cats = (m.categories ?? []).map(c => c.trim().toUpperCase().replace(/_/g, "-"));
  const hay = [m.id, m.name ?? "", ...cats, ...(m.tags ?? [])].join(" ").toLowerCase();
  if (cats.includes("SPEECH-TO-TEXT") || /transcri|(^|[^a-z])(asr|stt)([^a-z]|$)/.test(hay)) return "speech_to_text";
  if (/nsfw|uncensor|adult|erotic|undress|nude/.test(hay)) return "adult";
  if (/voice[-_ ]?clon|custom[-_ ]?voice|instant[-_ ]?voice/.test(hay)) return "voice_clone";
  if (/face[-_ ]?swap|deepfake|lip[-_ ]?sync|avatar|talking|digital[-_ ]?human|omni[-_ ]?human|[-/ ]clone|trend[-_ ]?remix/.test(hay)) return "likeness";
  if (/lora/.test(hay)) return "custom_weights";
  if (/(^|[^a-z])(train|training|finetune|fine-tune)([^a-z]|$)/.test(hay)) return "training";
  return null;
}

/* ───────── 模型市集的分類 ───────── */

/** 模型功能，順序就是左側篩選的順序。 */
export const RELAY_FEATURES = ["t2i", "i2i", "t2v", "i2v", "r2v", "v2v", "a2v", "t2a", "v2a", "a2a", "t3d", "i3d", "tool"] as const;
export type RelayFeature = (typeof RELAY_FEATURES)[number];

const FEATURE_OF: Record<string, RelayFeature> = {
  "TEXT-TO-IMAGE": "t2i", "IMAGE-TO-IMAGE": "i2i", "TEXT-TO-VIDEO": "t2v", "IMAGE-TO-VIDEO": "i2v", "REFERENCE-TO-VIDEO": "r2v",
  "VIDEO-TO-VIDEO": "v2v", "VIDEO-EDIT": "v2v", "VIDEO-EXTEND": "v2v", "AUDIO-TO-VIDEO": "a2v",
  "TEXT-TO-AUDIO": "t2a", "TEXT-TO-SPEECH": "t2a", "TEXT-TO-MUSIC": "t2a", "VIDEO-TO-AUDIO": "v2a", "AUDIO-TO-AUDIO": "a2a",
  "IMAGE-TOOLS": "tool", "TOOLS": "tool", "UPSCALE": "tool", "TEXT-TO-3D": "t3d", "IMAGE-TO-3D": "i3d",
};

/** 一個模型的功能（可能不只一種）。目錄的 categories 有時是空的，所以連 tags 和 id 一起看。 */
export function relayFeatures(m: CatalogLike): RelayFeature[] {
  const found = new Set<RelayFeature>();
  for (const c of [...(m.categories ?? []), ...(m.tags ?? [])]) {
    const f = FEATURE_OF[c.trim().toUpperCase().replace(/_/g, "-")];
    if (f) found.add(f);
  }
  if (/reference-to-video/i.test(m.id)) { found.add("r2v"); found.delete("i2v"); }
  if (relayIs3d(m)) {
    // 3D 模型只留 3D 的功能，免得被當成一般圖片模型。
    const threeD = RELAY_FEATURES.filter(f => (f === "t3d" || f === "i3d") && found.has(f));
    return threeD.length ? threeD : ["i3d"];
  }
  if (found.size === 0) {
    const kind = relayKind(m.type);
    found.add(/upscal|cleanup|relight|reframe|analysis/i.test(m.id) ? "tool" : kind === "image" ? "t2i" : kind === "video" ? "t2v" : "t2a");
  }
  return RELAY_FEATURES.filter(f => found.has(f));
}

const VENDOR_NAMES: Record<string, string> = {
  openai: "OpenAI", google: "Google", xai: "Grok", qwen: "Qwen & Wan", alibaba: "Qwen & Wan", tongyimai: "Qwen & Wan", bytedance: "ByteDance", byteplus: "ByteDance",
  "black-forest-labs": "FLUX", kuaishou: "Kling", kwaivgi: "Kling", minimax: "MiniMax", vidu: "Vidu", pixverse: "PixVerse", tencent: "Tencent",
  meta: "Meta", ltx: "LTX", lightricks: "LTX", luma: "Luma", elevenlabs: "ElevenLabs", mureka: "Mureka", sonilo: "Sonilo", topazlabs: "Topaz", mirelo: "Mirelo",
  "sand-ai": "Sand AI", "rebirth-video": "Video Rebirth", "video-rebirth": "Video Rebirth", ideogram: "Ideogram", bria: "Bria", "krea-2": "Krea", heygen: "HeyGen", veed: "VEED",
};

/** 模型系列的顯示名稱；認不出來的一律歸在「Other」。 */
export function relayVendor(vendor: string, id: string): string {
  return VENDOR_NAMES[vendor.trim().toLowerCase()] ?? VENDOR_NAMES[id.split("/")[0].toLowerCase()] ?? "Other";
}

/** Atlas 目錄的 type → 我們的三種類別；其他回傳 null。 */
export function relayKind(type: string | null | undefined): RelayKind | null {
  const t = (type ?? "").toLowerCase();
  return t === "image" || t === "video" || t === "audio" || t === "3d" ? t : null;
}

/** 開發者 STUDIO 的使用條款（開通時要勾選同意）。改內容時要改版本號，舊帳號會被要求重新同意。 */
export const RELAY_TERMS_VERSION = "2026-12-23";
export const RELAY_TERMS: string[] = [
  "中轉站是把你的請求轉給上游模型供應商（AtlasCloud），你送出的提示詞與素材會傳給對方處理。",
  "每次生成依「上游美金報價 × 匯率 × 加價」換算成積分，從你的帳戶扣除；失敗全額退回，價格可能隨上游調整。",
  "不得生成未成年人相關內容、未經同意的真人肖像或聲音、仇恨與違法內容，或你的帳號目前無法生成的內容；被上游擋下的請求不另外補償。",
  "金鑰只能自己使用，不得轉售、公開或提供給第三人；外洩請立刻到帳戶頁撤銷。因金鑰外洩產生的用量由帳戶持有人負擔。",
  "你用成品做什麼、是否侵害他人權利，由你自己負責；平台可以在發現濫用時暫停開發者功能並保留紀錄。",
  "成品保存在本站 CDN，平台不保證永久保存，請自行下載備份。",
];
