// 語音輸入：用瀏覽器內建的語音辨識（Chrome、Safari 都有），不經過我們的伺服器。
// 不支援的瀏覽器（例如部分 App 內建瀏覽器）supported 會是 false。
// 一直聽到使用者按停止，或安靜一陣子為止：講話慢、中間停頓也不會被切斷。
import { useCallback, useEffect, useRef, useState } from "react";

export type VoiceError = "denied" | "silent" | "failed";
/** 這次語音是怎麼結束的：使用者按停止、安靜太久自己停、或出錯。 */
export type VoiceEnd = "stopped" | "quiet" | "error";

/** 安靜這麼久就自己停（毫秒）。長輩講話慢，給寬一點。 */
export const VOICE_QUIET_MS = 6000;
/** 最多連續聽這麼久（毫秒），免得忘了關一直開著麥克風。 */
export const VOICE_MAX_MS = 120000;

/** 網站語言 → 語音辨識要聽的語言。 */
export function voiceLang(lang: string): string {
  return ({ "zh-CN": "zh-CN", en: "en-US", ja: "ja-JP", vi: "vi-VN" } as Record<string, string>)[lang] ?? "zh-TW";
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
const ENDS_WITH_MARK = /[，。！？、；：,.!?;:\s]$/;

/** 辨識出的字接在原本的字後面。中文和中文之間用逗號接（停頓一下再說的那種），其他用空格。 */
export function joinSpoken(base: string, spoken: string, max: number): string {
  const b = base.trimEnd();
  const s = spoken.trim();
  if (!b || !s) return (b || s).slice(0, max);
  const last = b[b.length - 1];
  if (ENDS_WITH_MARK.test(base)) return `${base.endsWith(" ") ? `${b} ` : b}${s}`.slice(0, max);
  const glue = CJK.test(last) && CJK.test(s[0]) ? "，" : " ";
  return `${b}${glue}${s}`.slice(0, max);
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

/** Android 的 Chrome 開 continuous 會重複出字，所以用「講完一句就接著再聽」的方式。 */
const restartsPerSentence = () => typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

export function useVoiceInput(opts: {
  lang: string; max: number; getBase: () => string; onText: (text: string) => void;
  /** 整段語音結束時叫一次。heard：這次有沒有聽到字。 */
  onEnd?: (info: { heard: boolean; reason: VoiceEnd }) => void;
}) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<VoiceError | null>(null);
  const recRef = useRef<any>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  /** 一整段語音（可能分成好幾次辨識）的狀態。 */
  const runRef = useRef<{ wanted: boolean; heard: boolean; reason: VoiceEnd; startedAt: number; quiet: number; text: string } | null>(null);
  const supported = !!recognitionCtor();

  const clearQuiet = () => { if (runRef.current?.quiet) { window.clearTimeout(runRef.current.quiet); runRef.current.quiet = 0; } };

  const finish = useCallback((reason: VoiceEnd) => {
    const run = runRef.current;
    if (!run) return;
    run.wanted = false;
    run.reason = reason;
    clearQuiet();
    try { recRef.current?.stop(); } catch { /* 已經停了 */ }
  }, []);

  const stop = useCallback(() => finish("stopped"), [finish]);

  const armQuiet = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    clearQuiet();
    run.quiet = window.setTimeout(() => finish("quiet"), VOICE_QUIET_MS);
  }, [finish]);

  const listen = useCallback(() => {
    const Ctor = recognitionCtor();
    const run = runRef.current;
    if (!Ctor || !run) return;
    // 每一次辨識都從輸入框現在的字接下去：上一句已經在裡面，使用者中途改過的字也算。
    const base = optsRef.current.getBase();
    const rec = new Ctor();
    rec.lang = voiceLang(optsRef.current.lang);
    rec.interimResults = true;
    rec.continuous = !restartsPerSentence();
    rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      let spoken = "";
      for (let i = 0; i < e.results.length; i++) spoken += e.results[i][0]?.transcript ?? "";
      if (spoken.trim()) run.heard = true;
      run.text = joinSpoken(base, spoken, optsRef.current.max);
      optsRef.current.onText(run.text);
      armQuiet();
    };
    rec.onerror = (e: any) => {
      const kind = voiceErrorKind(String(e?.error ?? ""));
      if (!kind) return;
      // 已經聽到字之後的「沒聲音」只是講完了，不算錯。
      if (kind === "silent" && run.heard) { run.wanted = false; run.reason = "quiet"; return; }
      run.wanted = false;
      run.reason = "error";
      setError(kind);
    };
    rec.onend = () => {
      recRef.current = null;
      if (run.wanted && Date.now() - run.startedAt < VOICE_MAX_MS) {
        try { listen(); return; } catch { recRef.current = null; run.wanted = false; run.reason = "error"; }
      }
      clearQuiet();
      runRef.current = null;
      setListening(false);
      optsRef.current.onEnd?.({ heard: run.heard, reason: run.wanted ? "quiet" : run.reason });
    };
    recRef.current = rec;
    rec.start();
  }, [armQuiet]);

  const start = useCallback(() => {
    if (!recognitionCtor() || runRef.current) return;
    setError(null);
    runRef.current = { wanted: true, heard: false, reason: "stopped", startedAt: Date.now(), quiet: 0, text: "" };
    try { listen(); setListening(true); armQuiet(); }
    catch { clearQuiet(); runRef.current = null; recRef.current = null; setListening(false); setError("failed"); }
  }, [listen, armQuiet]);

  const toggle = useCallback(() => { if (runRef.current) stop(); else start(); }, [start, stop]);

  useEffect(() => () => {
    if (runRef.current) { runRef.current.wanted = false; clearQuiet(); }
    try { recRef.current?.abort(); } catch { /* 離開畫面 */ }
  }, []);

  return { supported, listening, error, toggle, start, stop };
}
