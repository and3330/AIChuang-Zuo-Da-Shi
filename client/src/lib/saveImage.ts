// 把圖片存到手機。
//
// 圖片放在 CDN（別的網域），手機瀏覽器會忽略 <a download>，LINE／FB 這類
// App 內建瀏覽器更是完全不能下載。所以這裡依裝置走不同的路：
//   iPhone／iPad      → 系統分享選單（裡面有「儲存影像」，直接進相簿）
//   Android 一般瀏覽器 → 先抓成本站的檔案再下載（會進相簿的「下載」資料夾）
//   App 內建瀏覽器或上面失敗 → 開一個畫面，請使用者長按圖片儲存
//   電腦               → 一般下載

export type SaveItem = { url: string; name: string };
export type SheetItem = SaveItem & { file?: File };
export type SaveEvent =
  | { type: "sheet"; items: SheetItem[] }
  | { type: "busy"; on: boolean }
  | { type: "downloaded"; count: number };

let listener: ((e: SaveEvent) => void) | null = null;
export function onSaveEvent(fn: (e: SaveEvent) => void): () => void {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}

const ua = () => (typeof navigator === "undefined" ? "" : navigator.userAgent);
export const isIOS = (u = ua(), touch = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints) =>
  /iPhone|iPad|iPod/i.test(u) || (/Macintosh/i.test(u) && touch > 1);
export const isAndroid = (u = ua()) => /Android/i.test(u);
/** LINE、Facebook、Instagram、微信等 App 內建瀏覽器：不能下載檔案。 */
export const isInAppBrowser = (u = ua()) => /\bLine\/|FBAN|FBAV|FB_IAB|Instagram|MicroMessenger|; wv\)/i.test(u);

/** 決定要走哪一條路（獨立出來方便測試）。 */
export function savePlan(u: string, touch: number): "share" | "download" | "sheet" | "desktop" {
  if (isIOS(u, touch)) return "share";
  if (isAndroid(u)) return isInAppBrowser(u) ? "sheet" : "download";
  return "desktop";
}

function fileName(name: string, mime: string): string {
  const ext = mime.split("/")[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "jpg";
  return `${name.replace(/\.[a-z0-9]+$/i, "")}.${ext}`;
}

/** 把圖片抓成檔案。CDN 上的圖走本站的下載路徑（同網域），失敗再直接抓。 */
async function toFile(item: SaveItem): Promise<File | undefined> {
  const sameOrigin = item.url.startsWith("/") || item.url.startsWith(window.location.origin);
  const tries = sameOrigin ? [item.url] : [`/api/vault/download?url=${encodeURIComponent(item.url)}`, item.url];
  for (const t of tries) {
    try {
      const res = await fetch(t, t.startsWith("http") && !sameOrigin ? { mode: "cors" } : { credentials: "include" });
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob.type.startsWith("image/") || blob.size === 0) continue;
      return new File([blob], fileName(item.name, blob.type), { type: blob.type });
    } catch { /* 換下一條路 */ }
  }
  return undefined;
}

/** 叫出系統分享選單。回傳 ok／cancel（使用者自己關掉）／fail（這台不支援）。 */
export async function shareFiles(files: File[]): Promise<"ok" | "cancel" | "fail"> {
  try {
    if (!files.length || !navigator.canShare?.({ files })) return "fail";
    await navigator.share({ files });
    return "ok";
  } catch (e: any) {
    return e?.name === "AbortError" ? "cancel" : "fail";
  }
}

function blobDownload(file: File) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export async function saveImages(items: SaveItem[]): Promise<void> {
  const list = items.filter(i => !!i.url);
  if (!list.length) return;
  const plan = savePlan(ua(), navigator.maxTouchPoints);
  listener?.({ type: "busy", on: true });
  let files: (File | undefined)[];
  try { files = await Promise.all(list.map(toFile)); } finally { listener?.({ type: "busy", on: false }); }
  const got = files.filter((f): f is File => !!f);
  const all = got.length === list.length;
  const sheet = () => listener?.({ type: "sheet", items: list.map((it, i) => ({ ...it, file: files[i] })) });

  if (plan === "desktop") {
    list.forEach((it, i) => setTimeout(() => {
      const f = files[i];
      if (f) blobDownload(f); else window.open(it.url, "_blank", "noopener");
    }, i * 250));
    return;
  }
  if (plan === "share" && all) {
    const r = await shareFiles(got);
    if (r !== "fail") return;
    return sheet();
  }
  if (plan === "download" && all) {
    got.forEach((f, i) => setTimeout(() => blobDownload(f), i * 300));
    listener?.({ type: "downloaded", count: got.length });
    return;
  }
  sheet();
}

export const saveImage = (url: string, name: string) => saveImages([{ url, name }]);
