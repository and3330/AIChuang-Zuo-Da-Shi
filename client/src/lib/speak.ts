// 把文字唸出來：用瀏覽器內建的朗讀（speechSynthesis），不經過我們的伺服器，也不用錢。
import { voiceLang } from "@/hooks/use-voice-input";

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/** 表情符號和項目符號唸出來很怪，先拿掉。 */
export function speakable(text: string): string {
  return text
    .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, "")
    .replace(/^[\s]*[-*•#>]+\s*/gm, "")
    .replace(/[*_`]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** 長文切成一句一句：有些瀏覽器一次唸太長會中途停掉。 */
export function speakChunks(text: string, max = 120): string[] {
  const out: string[] = [];
  // 不用 lookbehind：舊版 iPhone 的 Safari 不認得，整頁會壞。
  for (const sentence of speakable(text).match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) ?? []) {
    let s = sentence.trim();
    while (s.length > max) { out.push(s.slice(0, max)); s = s.slice(max); }
    if (s) out.push(s);
  }
  return out;
}

let token = 0;

export function stopSpeaking(): void {
  token += 1;
  if (canSpeak()) window.speechSynthesis.cancel();
}

/** 開始唸；唸完或被停掉時叫 onDone。 */
export function speak(text: string, lang: string, onDone?: () => void): void {
  if (!canSpeak()) { onDone?.(); return; }
  stopSpeaking();
  const mine = token;
  const chunks = speakChunks(text);
  if (chunks.length === 0) { onDone?.(); return; }
  const want = voiceLang(lang);
  const voices = window.speechSynthesis.getVoices();
  const voice = voices.find(v => v.lang.replace("_", "-") === want) ?? voices.find(v => v.lang.slice(0, 2) === want.slice(0, 2));
  chunks.forEach((chunk, i) => {
    const u = new SpeechSynthesisUtterance(chunk);
    u.lang = want;
    if (voice) u.voice = voice;
    u.rate = 0.95;
    if (i === chunks.length - 1) {
      u.onend = () => { if (mine === token) onDone?.(); };
      u.onerror = () => { if (mine === token) onDone?.(); };
    }
    window.speechSynthesis.speak(u);
  });
}
