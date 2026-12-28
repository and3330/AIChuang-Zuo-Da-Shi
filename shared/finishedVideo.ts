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

/**
 * 成片範本：選一個就整套配好（字幕樣子、標題動畫、重點標示、調色、鏡頭動態），使用者不用逐項調。
 * variety＝公司「AI 大學」短影音的綜藝字卡樣式；clean＝乾淨口播；其餘是 2026-12-27 加的六種。
 *   caption  字幕樣子：variety 粗黑邊＋重點字變色；clean 簡單白字
 *   title    標題動畫：pop 彈出、plain 不動、hook 開頭兩秒超大字、words 一個詞一個詞跳出來
 *   extras   AI 從講稿挑出來標在畫面上的東西：tags 賣點標籤、steps 步驟、numbers 右上角編號、quote 金句
 *   grade    調色：bright 明亮乾淨、warm 暖色柔和、film 底片顆粒
 *   motion   鏡頭動態：floatIn 浮空入場、push 緩推鏡頭、frame 浮動影片框
 *   lower    下方人名條的配色
 */
export type FinishTemplate = {
  id: string; label: string; desc: string; accent: string;
  caption: "variety" | "clean"; title: "pop" | "plain" | "hook" | "words";
  extras: "none" | "tags" | "steps" | "numbers" | "quote";
  grade: "none" | "bright" | "warm" | "film";
  motion: "none" | "floatIn" | "push" | "frame";
  lower: "blue" | "white" | "accent";
  progress: boolean;
};
export const FINISH_STYLES = [
  { id: "variety", label: "綜藝字卡", desc: "黃色大標題、粗黑邊字幕、進度條", accent: "#FFE600", caption: "variety", title: "pop", extras: "none", grade: "none", motion: "none", lower: "accent", progress: true },
  { id: "clean", label: "乾淨口播", desc: "簡單白字幕，畫面乾淨", accent: "#FFFFFF", caption: "clean", title: "plain", extras: "none", grade: "none", motion: "none", lower: "white", progress: false },
  { id: "hook", label: "首秒大標題", desc: "一開始跳出超大標題，適合觀點、揭秘", accent: "#FFE600", caption: "variety", title: "hook", extras: "none", grade: "none", motion: "floatIn", lower: "accent", progress: true },
  { id: "product", label: "產品展示", desc: "畫面明亮，自動標出賣點，適合開箱、商品", accent: "#FBBF24", caption: "clean", title: "words", extras: "tags", grade: "bright", motion: "push", lower: "blue", progress: false },
  { id: "review", label: "真實心得", desc: "暖色調、浮動的影片框，像朋友在推薦", accent: "#F9A8D4", caption: "clean", title: "plain", extras: "tags", grade: "warm", motion: "frame", lower: "white", progress: false },
  { id: "tutorial", label: "一步一操作", desc: "自動標出第幾步，適合教學", accent: "#38BDF8", caption: "clean", title: "plain", extras: "steps", grade: "bright", motion: "none", lower: "blue", progress: true },
  { id: "list", label: "清單連發", desc: "右上角編號跟著重點跳，適合重點整理", accent: "#A3E635", caption: "variety", title: "words", extras: "numbers", grade: "none", motion: "floatIn", lower: "accent", progress: true },
  { id: "interview", label: "訪談精華", desc: "底片質感，把最值得分享的一句做成字卡", accent: "#C4B5FD", caption: "clean", title: "plain", extras: "quote", grade: "film", motion: "push", lower: "white", progress: false },
] as const satisfies readonly FinishTemplate[];
export type FinishStyle = typeof FINISH_STYLES[number]["id"];
export function isFinishStyle(v: unknown): v is FinishStyle { return FINISH_STYLES.some(s => s.id === v); }
export function finishTemplate(id: FinishStyle | undefined): FinishTemplate { return FINISH_STYLES.find(s => s.id === id) ?? FINISH_STYLES[0]; }

/** 下方人名條：名字與頭銜的長度上限。 */
export const FINISH_NAME_MAX = 10;
export const FINISH_ROLE_MAX = 16;
/** 畫面上的重點（標籤、步驟、編號）最多幾個、每個幾個字；金句最多幾個字。 */
export const FINISH_POINT_MAX = 5;
export const FINISH_POINT_CHARS = 10;
export const FINISH_QUOTE_CHARS = 24;

/** 會燒進影片的短字（名字、頭銜、重點、金句）：去掉換行與字幕控制符號，截到上限。 */
export function cleanFinishLabel(raw: unknown, max: number): string {
  return typeof raw === "string" ? Array.from(raw.replace(/[\r\n{}\\]/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("") : "";
}

export type FinishPick = { line: number; text: string };
export type FinishPoint = { text: string; start: number; end: number };

/**
 * AI 挑的重點 → 畫面上出現的時間。line 是字幕的第幾行（從 1 算），重點就從那一行開口時出現。
 * 行號不對、重複、倒退的都丟掉；hold＝"next" 表示留到下一個重點出現，數字表示最多留幾秒。
 */
export function placeFinishPoints(picks: unknown, lines: TimedLine[], duration: number, hold: "next" | number, chars = FINISH_POINT_CHARS, limit = FINISH_POINT_MAX): FinishPoint[] {
  if (!Array.isArray(picks) || !lines.length) return [];
  const rows: { text: string; start: number }[] = [];
  let last = 0;
  for (const p of picks) {
    const line = Number((p as any)?.line);
    const text = cleanFinishLabel((p as any)?.text, chars);
    if (!Number.isInteger(line) || line <= last || line > lines.length || !text) continue;
    last = line;
    rows.push({ text, start: lines[line - 1].start });
    if (rows.length >= limit) break;
  }
  return rows.map((r, i) => {
    const next = rows[i + 1]?.start ?? duration;
    const end = hold === "next" ? next : Math.min(next, r.start + hold);
    return { text: r.text, start: r.start, end: Math.max(r.start + 0.4, end - 0.05) };
  }).filter(r => r.start < duration - 0.3);
}

/** 金句：一定要是講稿裡原本就有的話（不讓 AI 自己編一句放到畫面上）。從說到那一行開始，多留一下。 */
export function placeFinishQuote(pick: unknown, lines: TimedLine[], duration: number, script: string): FinishPoint | null {
  const bare = (s: string) => s.replace(/[\s，。、！？!?,.；;：:「」『』"'“”]/g, "");
  const text = cleanFinishLabel((pick as any)?.text, FINISH_QUOTE_CHARS).replace(/^[「『"“]+|[」』"”]+$/g, "");
  const line = Number((pick as any)?.line);
  if (!text || bare(text).length < 4 || !bare(script).includes(bare(text))) return null;
  if (!Number.isInteger(line) || line < 1 || line > lines.length) return null;
  if (duration < 3) return null;
  // 那句話在片尾才說：提早一點出現，至少讓人看得到兩秒多。
  const start = Math.max(0, Math.min(lines[line - 1].start, duration - 2.8));
  return { text, start, end: Math.min(duration - 0.05, Math.max(start + 2.6, lines[line - 1].end + 1.2)) };
}

/** 標題一個詞一個詞跳出來：有空白就照空白切，沒有（中文）就平均切成幾段。 */
export function titleChunks(title: string): string[] {
  const t = title.trim();
  if (!t) return [];
  const words = t.split(/\s+/);
  if (words.length > 1) return words.map((w, i) => (i ? " " : "") + w);
  const chars = Array.from(t);
  const n = Math.min(5, Math.ceil(chars.length / 3));
  const size = Math.ceil(chars.length / n);
  return Array.from({ length: n }, (_, i) => chars.slice(i * size, (i + 1) * size).join("")).filter(Boolean);
}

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
