// 主機上有沒有 ffmpeg／ffprobe。成片、漫劇接片、帶貨影片後製都靠它。
// 2026-12-23 正式站的成片一按就失敗，就是正式主機上這兩個工具跑不起來；
// 所以收積分之前先查，沒有就直接回「暫時無法使用」。要在 .replit 的 [nix] packages 裡有 "ffmpeg"。
import { execFileSync } from "child_process";

export const MEDIA_TOOLS_MISSING = "成片功能暫時無法使用，請稍後再試。";

let ready: boolean | undefined;

/** 兩個工具都跑得起來才是 true。只查一次；結果寫進伺服器紀錄。 */
export function mediaToolsReady(): boolean {
  if (ready === undefined) {
    ready = ["ffmpeg", "ffprobe"].map(tool => {
      try { execFileSync(tool, ["-version"], { stdio: "ignore", timeout: 15_000 }); return true; }
      catch (e: any) { console.error(`❌ [MediaTools] ${tool} 無法執行（${e?.code ?? e?.message}）：成片與接片會停用`); return false; }
    }).every(Boolean);
    if (ready) console.log("[MediaTools] ffmpeg / ffprobe ready");
  }
  return ready;
}
