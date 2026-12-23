// 成片：把一支已做好的影片（多半是數字人）加上標題、字幕、模糊背景與穿插畫面（B-roll），
// 輸出一支 1080x1920、可以直接傳給別人的直式影片。計價與切字幕的規則放這裡，前後端共用。

export const FINISH_VIDEO_TYPE = "finished-video";
/** 基本費：字幕、標題、直式版面與合成。 */
export const FINISH_BASE_COST = 5;
/** 每一張穿插畫面（AI 配圖）的費用，跟文字生圖同價。 */
export const FINISH_BROLL_COST = 3;
export const FINISH_BROLL_CHOICES = [0, 2, 3] as const;
export const FINISH_MAX_BROLL = 3;
export const FINISH_TITLE_MAX = 16;
export const FINISH_TEXT_MAX = 400;
/** 來源影片最長幾秒。 */
export const FINISH_MAX_SOURCE_SECONDS = 60;
/** 一行字幕最多幾個字。 */
export const FINISH_LINE_CHARS = 14;

/** 剪輯風格。variety＝公司「AI 大學」短影音的綜藝字卡樣式；clean＝乾淨口播。 */
export const FINISH_STYLES = [
  { id: "variety", label: "綜藝字卡", desc: "黃色大標題、粗黑邊字幕、進度條" },
  { id: "clean", label: "乾淨口播", desc: "簡單白字幕，畫面乾淨" },
] as const;
export type FinishStyle = typeof FINISH_STYLES[number]["id"];
export function isFinishStyle(v: unknown): v is FinishStyle { return FINISH_STYLES.some(s => s.id === v); }

export function finishCost(broll: number): number {
  return FINISH_BASE_COST + Math.max(0, Math.min(FINISH_MAX_BROLL, Math.floor(broll) || 0)) * FINISH_BROLL_COST;
}

/** 把講稿切成一行一行的字幕：先照句號切，太長再照逗號切，還是太長就硬切。 */
export function splitSubtitleLines(text: string, max = FINISH_LINE_CHARS): string[] {
  const out: string[] = [];
  const push = (s: string) => { const t = s.trim().replace(/^[，、,；;：:]+|[，、,；;：:。.]+$/g, ""); if (t) out.push(t); };
  for (const sentence of text.replace(/\s+/g, " ").split(/(?<=[。！？!?\n])/)) {
    const s = sentence.trim();
    if (!s) continue;
    if (Array.from(s).length <= max) { push(s); continue; }
    let buf = "";
    for (const part of s.split(/(?<=[，、,；;：:])/)) {
      if (buf && Array.from(buf + part).length > max) { push(buf); buf = ""; }
      buf += part;
      while (Array.from(buf).length > max) { const chars = Array.from(buf); push(chars.slice(0, max).join("")); buf = chars.slice(max).join(""); }
    }
    push(buf);
  }
  return out;
}

export type TimedLine = { text: string; start: number; end: number };

/** 沒有逐字時間，就照每行字數比例把字幕攤在整支影片上。 */
export function timeSubtitleLines(lines: string[], duration: number): TimedLine[] {
  const total = lines.reduce((n, l) => n + Array.from(l).length, 0);
  if (!total || duration <= 0.5) return [];
  const from = 0.15, span = Math.max(0.3, duration - from - 0.1);
  let cursor = from;
  return lines.map(text => {
    const len = (Array.from(text).length / total) * span;
    const line = { text, start: cursor, end: cursor + Math.max(0.25, len - 0.04) };
    cursor += len;
    return line;
  });
}

/** 穿插畫面出現的時段：開頭先看到人，之後人和畫面交替。太短的影片自動少放幾張。 */
export function brollWindows(count: number, duration: number): { start: number; end: number }[] {
  let n = Math.max(0, Math.min(FINISH_MAX_BROLL, Math.floor(count) || 0));
  while (n > 0 && duration / (2 * n + 1) < 1.2) n--;
  const seg = duration / (2 * n + 1);
  return Array.from({ length: n }, (_, i) => ({ start: (2 * i + 1) * seg, end: Math.min((2 * i + 2) * seg, (2 * i + 1) * seg + 4) }));
}

export function cleanFinishTitle(raw: unknown): string {
  return typeof raw === "string" ? Array.from(raw.replace(/[\r\n{}\\]/g, " ").trim()).slice(0, FINISH_TITLE_MAX).join("") : "";
}
