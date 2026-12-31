// AI+ 對話框（老闆 2026-12-24：有些人喜歡按按鈕，有些人喜歡對話），前後端共用的規則。
//
// 對話本身不收費。AI 每次回覆可以附一個「動作」：
//   image / video / avatar  在對話裡直接做。先顯示一張卡片寫明內容與積分，使用者按「開始製作」才送出，
//                           送到網站原本的生成路由，所以驗證、扣款、退款、內容審查都和按按鈕做的一樣。
//   model                   直接用模型市集（開發者 STUDIO）裡的模型做圖或影片（老闆 2026-12-30）。積分由伺服器報價後寫在 cost：
//                           帳號開通了開發者 STUDIO 就和開發者專區同價，沒開通用網站標準價。見 server/aiChatModels.ts。
//   open                    帶到需要多個步驟的頁面（寫真、漫劇、UGC…），brief 是 AI 整理好的需求。
// AI 寫的東西一律當成不可信的輸入：parseChatAction 只留下看得懂、範圍內的欄位。

import { avatarHoldCost, cleanAvatarText, AVATAR_MAX_CHARS } from "./avatarVideo";
import { PICKABLE_VOICES } from "./dramaVoices";
import { IMAGE_RATIOS, imageSizeFor, type ImageRatioId } from "./imageSizes";
import {
  IMAGE_MODELS, VIDEO_MODELS, VIDEO_SECONDS, imageCost, textToImageCost, videoCostPerSecond,
  type ImageModelKey, type VideoModelKey,
} from "./pricing";
import { containsNsfw } from "./safety";

export const CHAT_MAX_CHARS = 1000;
/** 送給 AI 的最近幾則訊息。 */
export const CHAT_MAX_TURNS = 16;
export const CHAT_PROMPT_MAX = 1500;
/** 劇本（一到三集）要放得下；不超過漫劇頁「長篇小說」的門檻。 */
export const CHAT_BRIEF_MAX = 1800;

/** 可以帶過去的頁面。label 用 tr() 顯示；about 只給 AI 看。 */
export const CHAT_PAGES = {
  photoset: { href: "/photoset?mode=scene", label: "寫真工作室", icon: "fa-camera-retro", about: "用同一個人物做一組多張的寫真套圖" },
  product: { href: "/product", label: "商品帶貨", icon: "fa-bag-shopping", about: "上傳商品照，做一組商品情境圖或電商詳情圖" },
  ugc: { href: "/ugc", label: "UGC 實拍短片", icon: "fa-mobile-screen", about: "有人物拿著商品的帶貨短片，含分鏡、配音、字幕" },
  drama: { href: "/drama/new", label: "漫劇工作室", icon: "fa-film", about: "把劇本做成漫畫，或自己一格一格改分鏡的長篇短劇；一般的劇情直接在對話裡拍，見【劇情與劇本】" },
  finish: { href: "/finish", label: "成片", icon: "fa-scissors", about: "替做好的口播或數位人影片加標題、字幕、插圖" },
  library: { href: "/library", label: "素材圖庫", icon: "fa-images", about: "找現成的造型、姿勢、場景參考圖" },
  vault: { href: "/vault", label: "作品庫", icon: "fa-photo-film", about: "看自己做過的所有圖片與影片、下載" },
  store: { href: "/store", label: "儲值積分", icon: "fa-coins", about: "儲值積分或訂月費" },
  developer: { href: "/developer", label: "開發者 STUDIO", icon: "fa-code", about: "各廠牌 AI 模型的市集，可以搜尋、比價、自己調參數；他要自己逛模型、調細部設定，或要用 API 串接時帶他去。要先開通，限正式會員" },
} as const;
export type ChatPageId = keyof typeof CHAT_PAGES;

/** 圖片模型各自適合什麼：AI 照這個挑，卡片的「換模型」也顯示這句。影片用 VIDEO_MODELS 的 desc。 */
export const IMAGE_MODEL_NOTES: Record<ImageModelKey, string> = {
  seedream: "人物、風景、日常圖都適合，要改照片也用它。",
  gpt: "適合海報、卡片這類畫面裡有文字的圖。",
  gemini: "適合描述很長、細節很多的畫面。",
};

export type ChatAction =
  | { type: "image"; prompt: string; ratio: ImageRatioId; model: ImageModelKey; useImage: boolean }
  | { type: "video"; prompt: string; ratio: string; seconds: number; model: VideoModelKey; resolution: "720p" | "1080p"; useImage: boolean }
  | { type: "avatar"; text: string; voice: string }
  /** name、kind、cost 由伺服器填（AI 只給代號）；cost 是這個帳號按下去最多會扣的積分。 */
  | { type: "model"; model: string; name: string; kind: "image" | "video" | "3d"; prompt: string; ratio: string; seconds: number; useImage: boolean; cost: number }
  | { type: "open"; page: ChatPageId; brief: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const has = <T extends object>(o: T, k: unknown): k is keyof T => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);

/** AI（或存在瀏覽器裡的紀錄）給的動作 → 乾淨的動作；看不懂就回 null。 */
export function parseChatAction(raw: unknown, hasImage: boolean): ChatAction | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  const useImage = a.useImage === true && hasImage;
  if (a.type === "image") {
    const prompt = str(a.prompt, CHAT_PROMPT_MAX);
    if (!prompt || containsNsfw(prompt)) return null;
    const ratio = IMAGE_RATIOS.find(r => r.id === a.ratio)?.id ?? "1:1";
    // 改圖只有 Seedream 能做。
    const model = !useImage && has(IMAGE_MODELS, a.model) ? a.model : "seedream";
    return { type: "image", prompt, ratio, model, useImage };
  }
  if (a.type === "video") {
    const prompt = str(a.prompt, CHAT_PROMPT_MAX);
    if (!prompt || containsNsfw(prompt)) return null;
    const model = has(VIDEO_MODELS, a.model) ? a.model : "wan";
    const ratios = VIDEO_MODELS[model].ratios as readonly string[];
    // 這個模型沒有的比例：橫的換 16:9，其他換 9:16。
    const [w, h] = typeof a.ratio === "string" ? a.ratio.split(":").map(Number) : [];
    const ratio = typeof a.ratio === "string" && ratios.includes(a.ratio) ? a.ratio : w > h ? "16:9" : "9:16";
    const asked = Math.round(Number(a.seconds)) || VIDEO_SECONDS.default;
    // 劇本（Muse）一次拍完一整集，可以到模型的上限；其他影片維持短片長度。
    const longest = model === "muse" ? VIDEO_MODELS.muse.maxSeconds : VIDEO_SECONDS.max;
    const seconds = Math.max(VIDEO_SECONDS.min, Math.min(longest, asked));
    return { type: "video", prompt, ratio, seconds, model, resolution: a.resolution === "1080p" ? "1080p" : "720p", useImage };
  }
  if (a.type === "avatar") {
    const text = cleanAvatarText(a.text).slice(0, AVATAR_MAX_CHARS);
    if (!text || containsNsfw(text)) return null;
    return { type: "avatar", text, voice: PICKABLE_VOICES.find(v => v.id === a.voice)?.id ?? PICKABLE_VOICES[0].id };
  }
  if (a.type === "model") {
    const model = typeof a.model === "string" && /^[\w.:/-]{2,160}$/.test(a.model) ? a.model : "";
    const prompt = str(a.prompt, CHAT_PROMPT_MAX);
    if (!model || !prompt || containsNsfw(prompt)) return null;
    const kind = a.kind === "video" ? "video" : a.kind === "3d" ? "3d" : "image";
    const ratio = typeof a.ratio === "string" && /^\d{1,2}:\d{1,2}$/.test(a.ratio) ? a.ratio : kind === "video" ? "9:16" : "1:1";
    const seconds = Math.max(1, Math.min(60, Math.round(Number(a.seconds)) || VIDEO_SECONDS.default));
    const cost = Number(a.cost) > 0 && Number.isFinite(Number(a.cost)) ? Math.min(100000, Number(Number(a.cost).toFixed(3))) : 0;
    return { type: "model", model, name: str(a.name, 60) || model, kind, prompt, ratio, seconds, useImage, cost };
  }
  if (a.type === "open" && has(CHAT_PAGES, a.page)) return { type: "open", page: a.page, brief: str(a.brief, CHAT_BRIEF_MAX) };
  return null;
}

/** 這張卡片是不是「一整集劇本」：用 Muse、比一般短片長。卡片會把劇本完整列出來。 */
export function isChatScript(a: ChatAction): boolean {
  return a.type === "video" && a.model === "muse" && a.seconds > VIDEO_SECONDS.max;
}

export type ChatModelOption = { key: string; label: string; note: string; action: ChatAction; cost: number };

/** 卡片上可以換的模型與各自的積分；只有一種能用時（改圖、數位人）回空陣列。 */
export function chatModelOptions(a: ChatAction): ChatModelOption[] {
  if (a.type !== "video" && (a.type !== "image" || a.useImage)) return [];
  if (isChatScript(a)) return []; // 整集劇本只有 Muse 拍得完
  const models: [string, string, string][] = a.type === "image"
    ? Object.entries(IMAGE_MODELS).map(([k, m]) => [k, m.label, IMAGE_MODEL_NOTES[k as ImageModelKey]])
    : Object.entries(VIDEO_MODELS).map(([k, m]) => [k, m.label, m.desc]);
  return models.flatMap(([key, label, note]) => {
    const action = parseChatAction({ ...a, model: key }, a.useImage);
    return action ? [{ key, label, note, action, cost: chatActionCost(action) }] : [];
  });
}

/** 這個動作送出時會扣的積分（數位人是預扣，做好後照實際秒數多退）。和伺服器用同一套價格。 */
export function chatActionCost(a: ChatAction): number {
  switch (a.type) {
    case "image": return a.useImage ? imageCost(true) : textToImageCost(true, false, a.model, chatImageSize(a));
    case "video": return Math.round(a.seconds * videoCostPerSecond(a.model, a.resolution));
    case "avatar": return avatarHoldCost(a.text);
    case "model": return a.cost;
    case "open": return 0;
  }
}

/** Seedream 各尺寸同價，用 2K；GPT 與 Gemini 的 2K 比較貴，用 1.5K。 */
export function chatImageSize(a: { ratio: ImageRatioId; model: ImageModelKey }): string {
  return imageSizeFor(a.ratio, a.model === "seedream" ? "2k" : "1.5k");
}

/** 動作 → 要送的路由與內容。image 是對話裡目前那張圖；requestId 是這張卡片的代號（連點只會做一次）。 */
export function chatActionRequest(a: Exclude<ChatAction, { type: "open" }>, image: string | null, requestId = ""): { url: string; body: Record<string, unknown> } {
  if (a.type === "model") {
    return { url: "/api/ai-chat/model", body: {
      model: a.model, kind: a.kind, prompt: a.prompt, ratio: a.ratio, seconds: a.seconds, useImage: a.useImage,
      image: a.useImage ? image : null, max_credits: a.cost, request_id: requestId,
    } };
  }
  if (a.type === "avatar") return { url: "/api/avatar-videos", body: { image, text: a.text, voice: a.voice, consent: true } };
  const source = a.useImage && image ? { originalImageUrl: image } : {};
  if (a.type === "image") {
    return { url: "/api/image-generations", body: {
      type: a.useImage ? "image-to-image" : "text-to-image", prompt: a.prompt, size: chatImageSize(a), watermark: true, ...source,
      ...(a.useImage ? {} : { imageModel: a.model }),
    } };
  }
  return { url: "/api/video-generations", body: {
    type: a.useImage ? "image-to-video" : "text-to-video", prompt: a.prompt, duration: a.seconds, aspectRatio: a.ratio,
    resolution: a.resolution, videoModel: a.model, ...source,
  } };
}
