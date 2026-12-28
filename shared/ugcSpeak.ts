/**
 * UGC「人物自己開口說」：把每個鏡頭的台詞接在影片提示詞後面，讓會出聲音的影片模型
 * （HappyWan、WAN、Seedance）把聲音和嘴型一起生成，不靠後製配音。
 * 台詞在送出影片的那一刻才接上去，所以使用者改了台詞，影片就照新的說。
 */
export type SpokenLine = { start: number; seconds: number; text?: string | null };

const clean = (s: string | null | undefined) => (s ?? "").replace(/[「」『』"\r\n]/g, " ").replace(/\s+/g, " ").trim();
const t = (n: number) => String(Math.round(n * 10) / 10);

/** 這一段影片裡真的有字的台詞（時間以這一段的起點為 0）。 */
export function spokenLines(lines: SpokenLine[]): { start: number; seconds: number; text: string }[] {
  return lines.map(l => ({ start: l.start, seconds: l.seconds, text: clean(l.text) })).filter(l => l.text.length > 0);
}

/** 台詞實際要唸的字數（不算標點與空白）。 */
export function spokenChars(text: string | null | undefined): number {
  return clean(text).replace(/[\s，。、！？!?,.…~～：:；;'（）()—\-]/g, "").length;
}

/** 人物說話的速度：每秒幾個字。腳本用它把鏡頭秒數配給台詞。 */
export const SPOKEN_CHARS_PER_SECOND = 3.5;

/**
 * 把影片提示詞裡每個「Shot N (起–迄秒」改成系統算好的秒數（依序、從這一段的 0 秒起算）。
 * AI 寫的秒數常和最後定下來的鏡頭長度不一樣，台詞的時間就會對不上畫面。
 * 找到的鏡頭數和實際不一樣時不動它。
 */
export function retimeMotion(motion: string, lengths: number[]): string {
  const re = /(Shot\s*\d+\s*\(\s*)(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:[–—\-~]|to)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?/gi;
  const found = motion.match(re);
  if (!found || found.length !== lengths.length) return motion;
  let i = 0;
  let at = 0;
  return motion.replace(re, (_m, head: string) => {
    const from = at;
    at += lengths[i++];
    return `${head}${t(from)}–${t(at)}s`;
  });
}

/** 影片提示詞加上台詞。沒有台詞就原樣回傳。 */
export function ugcSpokenMotion(motion: string, lines: SpokenLine[]): string {
  const base = motion.trim();
  const said = spokenLines(lines);
  if (said.length === 0) return base;
  // 腳本的結尾固定有「no speech」，人物要說話時拿掉。
  const body = base.replace(/,?\s*no speech\b/gi, "").replace(/\s+\./g, ".").trim();
  return [
    body,
    "Dialogue: the same person talks straight to the camera in natural, casual Taiwanese Mandarin, like chatting with a friend. One voice from start to finish, lips in sync with every word, small natural pauses between lines. While a line is being said the mouth stays clearly visible: the person does not eat or drink, and the product, cup or hand never covers the mouth. Each line fills its time slot at a relaxed pace, no long silent gaps. The person says only these lines, in this order:",
    ...said.map(l => `${t(l.start)}–${t(l.start + l.seconds)}s：「${l.text}」`),
    "No other speech, no narrator, no voice-over. No on-screen text or subtitles.",
  ].join("\n");
}
