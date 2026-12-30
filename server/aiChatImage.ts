// AI+ 要「看」的那張圖：讀進來、縮小成 JPEG，再交給對話模型。
// 只讀兩種來源：本站上傳的 /objects/… 路徑，或我們自己 CDN 上的 https 網址。
import sharp from "sharp";
import { assertAllowedRemoteUrl, fetchImageWithLimits } from "./ssrfGuard";
import type { ChatImage } from "./aiChat";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SIDE = 1024;

/** 把原圖縮到長邊 1024、轉成 JPEG（手機照片常常好幾 MB，直接送會太大也太慢）。 */
export async function shrinkForChat(buf: Buffer): Promise<ChatImage> {
  const out = await sharp(buf).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  return { mediaType: "image/jpeg", data: out.toString("base64") };
}

export function createChatImageLoader(readObject: (path: string) => Promise<Buffer>) {
  return async (url: string): Promise<ChatImage | null> => {
    let buf: Buffer;
    if (url.startsWith("/objects/")) {
      buf = await readObject(url);
      if (buf.byteLength > MAX_BYTES) return null;
    } else {
      buf = await fetchImageWithLimits(assertAllowedRemoteUrl(url).toString(), { maxBytes: MAX_BYTES, timeoutMs: 15_000 });
    }
    return shrinkForChat(buf);
  };
}
