// 語音輸入：用瀏覽器內建的語音辨識（Chrome、Safari 都有），不經過我們的伺服器。
// 不支援的瀏覽器（例如部分 App 內建瀏覽器）supported 會是 false，畫面就不顯示麥克風。
import { useCallback, useEffect, useRef, useState } from "react";

export type VoiceError = "denied" | "silent" | "failed";

/** 網站語言 → 語音辨識要聽的語言。 */
export function voiceLang(lang: string): string {
  return ({ "zh-CN": "zh-CN", en: "en-US", ja: "ja-JP", vi: "vi-VN" } as Record<string, string>)[lang] ?? "zh-TW";
}

/** 辨識出的字接在原本已經打的字後面。 */
export function joinSpoken(base: string, spoken: string, max: number): string {
  const b = base.trimEnd();
  const s = spoken.trim();
  return (b && s ? `${b} ${s}` : b || s).slice(0, max);
}

export function voiceErrorKind(code: string): VoiceError | null {
  if (code === "not-allowed" || code === "service-not-allowed") return "denied";
  if (code === "no-speech") return "silent";
  if (code === "aborted") return null;
  return "failed";
}

function recognitionCtor(): any {
  if (typeof window === "undefined") return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

export function useVoiceInput(opts: { lang: string; max: number; getBase: () => string; onText: (text: string) => void }) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<VoiceError | null>(null);
  const recRef = useRef<any>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const supported = !!recognitionCtor();

  const stop = useCallback(() => { try { recRef.current?.stop(); } catch { /* 已經停了 */ } }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recRef.current) return;
    setError(null);
    const base = optsRef.current.getBase();
    const rec = new Ctor();
    rec.lang = voiceLang(optsRef.current.lang);
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      let spoken = "";
      for (let i = 0; i < e.results.length; i++) spoken += e.results[i][0]?.transcript ?? "";
      optsRef.current.onText(joinSpoken(base, spoken, optsRef.current.max));
    };
    rec.onerror = (e: any) => { const kind = voiceErrorKind(String(e?.error ?? "")); if (kind) setError(kind); };
    rec.onend = () => { recRef.current = null; setListening(false); };
    recRef.current = rec;
    try { rec.start(); setListening(true); } catch { recRef.current = null; setListening(false); setError("failed"); }
  }, []);

  const toggle = useCallback(() => { if (recRef.current) stop(); else start(); }, [start, stop]);

  useEffect(() => () => { try { recRef.current?.abort(); } catch { /* 離開畫面 */ } }, []);

  return { supported, listening, error, toggle, stop };
}
