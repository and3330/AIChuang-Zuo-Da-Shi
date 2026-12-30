import { useEffect, useState } from "react";
import { useRef } from "react";
import { Textarea } from "@/components/ui/textarea";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { getLang, tr } from "@/lib/i18n";

// 會發光的描述輸入框：空白時用灰字「打字機」輪播範例句，後面跟一條閃爍的游標。
// 灰字只是提示，不會變成輸入內容；使用者一打字就消失。
// 系統設定「減少動態效果」時不打字，只顯示第一句。
// 右下角有麥克風：按一下用說的，字會填進框裡（瀏覽器不支援時不顯示）。
const VOICE_MAX_CHARS = 2000;
function useTypewriter(phrases: readonly string[], active: boolean) {
  const [text, setText] = useState("");
  const key = phrases.join("\n");
  useEffect(() => {
    if (!active || phrases.length === 0) { setText(""); return; }
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setText(phrases[0]);
      return;
    }
    let phrase = 0, pos = 0, deleting = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const chars = Array.from(phrases[phrase]);
      if (!deleting) {
        pos += 1;
        setText(chars.slice(0, pos).join(""));
        if (pos >= chars.length) { deleting = true; timer = setTimeout(tick, 1800); return; }
        timer = setTimeout(tick, 95);
      } else {
        pos -= 2;
        if (pos <= 0) {
          pos = 0; deleting = false; phrase = (phrase + 1) % phrases.length;
          setText("");
          timer = setTimeout(tick, 450);
          return;
        }
        setText(chars.slice(0, pos).join(""));
        timer = setTimeout(tick, 28);
      }
    };
    timer = setTimeout(tick, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, active]);
  return text;
}

export function GlowPromptBox({ value, onChange, phrases, label, rows = 4, testId }: {
  value: string;
  onChange: (v: string) => void;
  phrases: readonly string[];
  label: string;
  rows?: number;
  testId?: string;
}) {
  const valueRef = useRef(value);
  valueRef.current = value;
  const voice = useVoiceInput({ lang: getLang(), max: VOICE_MAX_CHARS, getBase: () => valueRef.current, onText: onChange });
  const empty = value.length === 0;
  const typed = useTypewriter(phrases, empty && !voice.listening);
  return (
    <div className={`prompt-glow ${empty ? "prompt-glow-idle" : ""}`}>
      <Textarea
        rows={rows}
        aria-label={label}
        className={`relative w-full min-h-[120px] px-4 py-3 ${voice.supported ? "pb-14" : ""} text-lg leading-relaxed border-0 rounded-[14px] bg-white resize-none focus-visible:ring-0 focus-visible:ring-offset-0`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      />
      {empty && (
        <div className="pointer-events-none absolute inset-[3px] px-4 py-3 text-lg leading-relaxed text-slate-400 overflow-hidden" aria-hidden="true">
          {voice.listening ? tr("正在聽，請說話…") : typed}<span className="prompt-caret" />
        </div>
      )}
      {voice.supported && (
        <button type="button" onClick={voice.toggle} aria-pressed={voice.listening} aria-label={voice.listening ? tr("停止語音輸入") : tr("語音輸入")}
          className={`absolute right-3 bottom-3 h-11 px-4 rounded-full flex items-center gap-2 text-[0.9375rem] font-bold shadow ${voice.listening ? "bg-red-500 text-white" : "bg-indigo-50 text-indigo-700 border border-indigo-200"}`}
          data-testid={testId ? `${testId}-mic` : undefined}>
          {voice.listening ? <span className="voice-bars voice-bars-light" aria-hidden="true"><i /><i /><i /><i /><i /></span> : <i className="fas fa-microphone text-base" />}
          {voice.listening ? tr("說完了，按這裡") : tr("用說的")}
        </button>
      )}
      {voice.error && !voice.listening && (
        <p className="absolute left-3 right-3 -bottom-2 translate-y-full px-3 py-2 rounded-xl bg-amber-50 text-[0.9375rem] text-amber-800 z-10 shadow" role="status">
          {voice.error === "denied" ? tr("麥克風沒有開。請在手機設定裡允許這個網站使用麥克風，再按一次。") : voice.error === "silent" ? tr("沒有聽到聲音，請再按一次麥克風，靠近一點說。") : tr("這裡不能直接聽你說話。請點輸入框，再按手機鍵盤上的麥克風說話，或改用打字。")}
        </p>
      )}
    </div>
  );
}
