// AI+ 對話框（老闆 2026-12-24：有些人喜歡按按鈕，有些人喜歡對話），前後端共用的規則。
//
// 對話本身不收費。AI 每次回覆可以附一個「動作」：
//   image / video / avatar  在對話裡直接做。先顯示一張卡片寫明內容與積分，使用者按「開始製作」才送出，
//                           送到網站原本的生成路由，所以驗證、扣款、退款、內容審查都和按按鈕做的一樣。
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
export const CHAT_BRIEF_MAX = 500;

/** 可以帶過去的頁面。label 用 tr() 顯示；about 只給 AI 看。 */
export const CHAT_PAGES = {
  photoset: { href: "/photoset?mode=scene", label: "寫真工作室", icon: "fa-camera-retro", about: "用同一個人物做一組多張的寫真套圖" },
  product: { href: "/product", label: "商品帶貨", icon: "fa-bag-shopping", about: "上傳商品照，做一組商品情境圖或電商詳情圖" },
  ugc: { href: "/ugc", label: "UGC 實拍短片", icon: "fa-mobile-screen", about: "有人物拿著商品的帶貨短片，含分鏡、配音、字幕" },
  drama: { href: "/drama", label: "漫劇工作室", icon: "fa-film", about: "有劇本、角色、多個分鏡的連續短劇" },
  finish: { href: "/finish", label: "成片", icon: "fa-scissors", about: "替做好的口播或數位人影片加標題、字幕、插圖" },
  library: { href: "/library", label: "素材圖庫", icon: "fa-images", about: "找現成的造型、姿勢、場景參考圖" },
  vault: { href: "/vault", label: "作品庫", icon: "fa-photo-film", about: "看自己做過的所有圖片與影片、下載" },
  store: { href: "/store", label: "儲值積分", icon: "fa-coins", about: "儲值積分或訂月費" },
} as const;
export type ChatPageId = keyof typeof CHAT_PAGES;

export type ChatAction =
  | { type: "image"; prompt: string; ratio: ImageRatioId; model: ImageModelKey; useImage: boolean }
  | { type: "video"; prompt: string; ratio: string; seconds: number; model: VideoModelKey; resolution: "720p" | "1080p"; useImage: boolean }
  | { type: "avatar"; text: string; voice: string }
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
    const ratio = typeof a.ratio === "string" && ratios.includes(a.ratio) ? a.ratio : "9:16";
    const asked = Math.round(Number(a.seconds)) || VIDEO_SECONDS.default;
    const seconds = Math.max(VIDEO_SECONDS.min, Math.min(VIDEO_SECONDS.max, asked));
    return { type: "video", prompt, ratio, seconds, model, resolution: a.resolution === "1080p" ? "1080p" : "720p", useImage };
  }
  if (a.type === "avatar") {
    const text = cleanAvatarText(a.text).slice(0, AVATAR_MAX_CHARS);
    if (!text || containsNsfw(text)) return null;
    return { type: "avatar", text, voice: PICKABLE_VOICES.find(v => v.id === a.voice)?.id ?? PICKABLE_VOICES[0].id };
  }
  if (a.type === "open" && has(CHAT_PAGES, a.page)) return { type: "open", page: a.page, brief: str(a.brief, CHAT_BRIEF_MAX) };
  return null;
}

/** 這個動作送出時會扣的積分（數位人是預扣，做好後照實際秒數多退）。和伺服器用同一套價格。 */
export function chatActionCost(a: ChatAction): number {
  switch (a.type) {
    case "image": return a.useImage ? imageCost(true) : textToImageCost(true, false, a.model, chatImageSize(a));
    case "video": return Math.round(a.seconds * videoCostPerSecond(a.model, a.resolution));
    case "avatar": return avatarHoldCost(a.text);
    case "open": return 0;
  }
}

/** Seedream 各尺寸同價，用 2K；GPT 與 Gemini 的 2K 比較貴，用 1.5K。 */
export function chatImageSize(a: { ratio: ImageRatioId; model: ImageModelKey }): string {
  return imageSizeFor(a.ratio, a.model === "seedream" ? "2k" : "1.5k");
}

/** 動作 → 要送的路由與內容。image 是對話裡目前那張圖。 */
export function chatActionRequest(a: Exclude<ChatAction, { type: "open" }>, image: string | null): { url: string; body: Record<string, unknown> } {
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
