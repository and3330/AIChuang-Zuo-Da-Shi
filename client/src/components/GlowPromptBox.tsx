import { useEffect, useState } from "react";
import { Textarea } from "@/components/ui/textarea";

// 會發光的描述輸入框：空白時用灰字「打字機」輪播範例句，後面跟一條閃爍的游標。
// 灰字只是提示，不會變成輸入內容；使用者一打字就消失。
// 系統設定「減少動態效果」時不打字，只顯示第一句。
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
  const empty = value.length === 0;
  const typed = useTypewriter(phrases, empty);
  return (
    <div className={`prompt-glow ${empty ? "prompt-glow-idle" : ""}`}>
      <Textarea
        rows={rows}
        aria-label={label}
        className="relative w-full min-h-[120px] px-4 py-3 text-lg leading-relaxed border-0 rounded-[14px] bg-white resize-none focus-visible:ring-0 focus-visible:ring-offset-0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      />
      {empty && (
        <div className="pointer-events-none absolute inset-[3px] px-4 py-3 text-lg leading-relaxed text-slate-400 overflow-hidden" aria-hidden="true">
          {typed}<span className="prompt-caret" />
        </div>
      )}
    </div>
  );
}
