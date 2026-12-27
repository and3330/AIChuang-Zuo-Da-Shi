// 成片：把一支已做好的影片（多半是數位人）加上標題、字幕、模糊背景與穿插畫面（B-roll），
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

export type SpeechSpan = { start: number; end: number };

/** 從 ffmpeg silencedetect 的輸出找出「有人在說話」的時段（安靜時段以外的部分）。太短的碎片併掉。 */
export function speechSpansFromSilence(log: string, duration: number): SpeechSpan[] {
  if (!(duration > 0)) return [];
  const silences: SpeechSpan[] = [];
  let open: number | null = null;
  for (const m of Array.from(log.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g))) {
    const t = Math.max(0, Math.min(duration, Number(m[2])));
    if (!Number.isFinite(t)) continue;
    if (m[1] === "start") open = t;
    else { silences.push({ start: open ?? 0, end: t }); open = null; }
  }
  if (open !== null) silences.push({ start: open, end: duration }); // 一路安靜到結尾
  const spans: SpeechSpan[] = [];
  let cursor = 0;
  for (const s of silences.sort((a, b) => a.start - b.start)) {
    if (s.start - cursor >= 0.12) spans.push({ start: cursor, end: s.start });
    cursor = Math.max(cursor, s.end);
  }
  if (duration - cursor >= 0.12) spans.push({ start: cursor, end: duration });
  return spans;
}

/**
 * 字幕只攤在「有人在說話」的時間上：開頭的空白、句子之間的停頓都跳過，字幕才不會越走越偏。
 * 每一行還是照字數比例分時間（沒有逐字時間），但比例是對說話時間算，不是對整支影片算。
 * 偵測不到、或說話時間少得不合理（例如整支都有配樂，偵測不出停頓）時，退回整支平均攤。
 */
export function timeSubtitleLinesOnSpeech(lines: string[], duration: number, spans: SpeechSpan[]): TimedLine[] {
  const speech = spans.filter(s => s.end - s.start > 0.05 && s.start < duration).map(s => ({ start: Math.max(0, s.start), end: Math.min(duration, s.end) }));
  const spoken = speech.reduce((n, s) => n + (s.end - s.start), 0);
  const total = lines.reduce((n, l) => n + Array.from(l).length, 0);
  if (!total || duration <= 0.5) return [];
  if (!speech.length || spoken < duration * 0.3 || spoken < 0.6) return timeSubtitleLines(lines, duration);
  // 說話時間軸上的位置 → 影片上的時間
  const at = (offset: number): number => {
    let left = offset;
    for (const s of speech) {
      const len = s.end - s.start;
      if (left <= len + 1e-6) return s.start + Math.max(0, left);
      left -= len;
    }
    return speech[speech.length - 1].end;
  };
  let cursor = 0;
  return lines.map((text, i) => {
    const len = (Array.from(text).length / total) * spoken;
    const start = at(cursor + (i === 0 ? 0 : 1e-3)); // 剛好落在停頓邊界時，從下一段說話開始
    const end = Math.max(start + 0.25, at(cursor + len) - 0.04);
    cursor += len;
    return { text, start, end: Math.min(duration, end) };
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
