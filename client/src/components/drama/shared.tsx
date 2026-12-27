import { tr, trServer } from "@/lib/i18n";
import { Link } from "wouter";
import { useEmbed } from "@/components/EmbedBar";
import { useUser } from "@/hooks/use-user";
import type { DramaEpisode, DramaProject, DramaScene } from "@shared/schema";
import type { SimpleStage } from "@shared/dramaSimple";

// 漫劇四步驟共用的小零件。使用者多是第一次拍片的人與長輩：
// 字大、按鈕大、一頁只有一個主要按鈕；要花積分的按鈕，積分直接寫在按鈕上。

export type DramaWork = {
  id: string; projectId: string; projectTitle: string; title: string; episodeNumber: number;
  panels: number; cover: string | null; stage: SimpleStage;
};
export type StepId = "cast" | "comic" | "video";
export type StepProps = {
  episode: DramaEpisode; project: DramaProject; scenes: DramaScene[];
  /** 送出一個動作後，把最新的作品抓回來。 */
  refresh: () => Promise<unknown>;
  go: (step: StepId) => void;
};

export function parseScenes(ep: { scenes: string | null } | null | undefined): DramaScene[] {
  try { return JSON.parse(ep?.scenes || "[]"); } catch { return []; }
}

export function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) {
    try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return trServer(j.error); } catch { /* 不是 JSON */ }
  }
  return trServer(msg);
}

export function stageLabel(stage: SimpleStage): string {
  switch (stage) {
    case "writing": return tr("正在寫故事");
    case "failed": return tr("還沒有故事");
    case "cast": return tr("選演員");
    case "comic": return tr("看漫畫");
    case "video": return tr("出影片");
    case "done": return tr("完成了");
  }
}

export function StepBar({ current, reached, onPick }: { current: number; reached: number; onPick?: (n: number) => void }) {
  const labels = [tr("說故事"), tr("選演員"), tr("看漫畫"), tr("出影片")];
  return (
    <ol className="grid grid-cols-4 gap-1.5" aria-label={tr("製作步驟")} data-testid="drama-steps">
      {labels.map((label, i) => {
        const n = i + 1;
        const on = n === current;
        const open = !!onPick && n <= reached && n > 1 && !on;
        return (
          <li key={n}>
            <button type="button" disabled={!open} onClick={() => onPick?.(n)} aria-current={on ? "step" : undefined}
              className={`w-full min-h-[52px] rounded-2xl px-1 py-1.5 flex flex-col items-center justify-center gap-0.5 border ${on ? "bg-indigo-600 border-indigo-600 text-white" : n < current || open ? "bg-indigo-50 border-indigo-200 text-indigo-700" : "bg-white border-slate-200 text-slate-500"}`}
              data-testid={`drama-step-${n}`}>
              <span className="text-sm font-bold leading-none">{n < current ? <i className="fas fa-check" aria-hidden /> : n}</span>
              <span className="text-[0.9375rem] font-bold leading-tight">{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function Card({ title, hint, children }: { title?: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm">
      {title && <h2 className="text-xl font-extrabold text-slate-900">{title}</h2>}
      {hint && <p className="text-base text-slate-600 mt-1">{hint}</p>}
      <div className={title || hint ? "mt-4" : ""}>{children}</div>
    </section>
  );
}

/** 從底下滑上來的修改視窗；關閉鈕放大到好按。 */
export const SHEET = "max-h-[92dvh] overflow-y-auto rounded-t-3xl pb-0 sm:max-w-2xl sm:mx-auto [&>button]:w-11 [&>button]:h-11 [&>button]:top-3 [&>button]:right-3 [&>button]:flex [&>button]:items-center [&>button]:justify-center [&>button_svg]:w-6 [&>button_svg]:h-6";

const BIG = "w-full min-h-[60px] rounded-2xl px-4 py-3 text-lg font-extrabold flex items-center justify-center gap-2 transition disabled:opacity-60";

/** 一頁只放一個的主要按鈕。有 cost 時把積分寫在按鈕上；積分不夠就變成「去儲值」。 */
export function MainButton({ onClick, busy, disabled, cost, children, testId }: {
  onClick: () => void; busy?: boolean; disabled?: boolean; cost?: number; children: React.ReactNode; testId?: string;
}) {
  const { user } = useUser();
  const embed = useEmbed();
  const short = !!cost && !!user && (user.credits ?? 0) < cost;
  if (short) {
    return (
      <div className="space-y-2">
        <p className="text-base text-center text-amber-800" role="status">{tr("這一步要 {0} 積分，你現在有 {1} 積分。", { 0: cost, 1: user?.credits ?? 0 })}</p>
        {embed
          ? <p className="text-base text-center text-slate-600">{tr("積分不夠，請回小鎮儲值。")}</p>
          : <Link href="/store" className={`${BIG} bg-amber-500 text-slate-950`} data-testid="drama-topup"><i className="fas fa-coins" aria-hidden />{tr("積分不夠，去儲值")}</Link>}
      </div>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={busy || disabled} className={`${BIG} bg-indigo-600 hover:bg-indigo-700 text-white shadow-lg shadow-indigo-600/20`} data-testid={testId}>
      {busy && <i className="fas fa-spinner fa-spin" aria-hidden />}
      <span>{children}{cost ? <span className="font-bold opacity-90">{tr("（{0} 積分）", { 0: cost })}</span> : null}</span>
    </button>
  );
}

export function SoftButton({ onClick, busy, disabled, children, testId }: { onClick: () => void; busy?: boolean; disabled?: boolean; children: React.ReactNode; testId?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={busy || disabled} data-testid={testId}
      className="w-full min-h-[52px] rounded-2xl px-4 py-2.5 text-base font-bold flex items-center justify-center gap-2 border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-60">
      {busy && <i className="fas fa-spinner fa-spin" aria-hidden />}{children}
    </button>
  );
}

export function ErrorNote({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return <p role="alert" className="text-base text-red-800 bg-red-50 border border-red-200 rounded-2xl px-4 py-3" data-testid="drama-error">{text}</p>;
}

/** 正在做事：大字說明＋進度，並說清楚可以先離開。 */
export function Working({ title, done, total }: { title: string; done?: number; total?: number }) {
  const known = total !== undefined && total > 0;
  return (
    <div className="bg-indigo-50 border border-indigo-200 rounded-3xl p-5 text-center" role="status" data-testid="drama-working">
      <i className="fas fa-spinner fa-spin text-3xl text-indigo-600" aria-hidden />
      <p className="text-lg font-extrabold text-slate-900 mt-3">{title}</p>
      {known && (
        <div className="mt-3 h-3 rounded-full bg-white overflow-hidden" aria-hidden>
          <div className="h-full bg-indigo-600 rounded-full transition-all" style={{ width: `${Math.max(4, Math.round(((done ?? 0) / total) * 100))}%` }} />
        </div>
      )}
      <p className="text-base text-slate-600 mt-3">{tr("可以先離開去做別的事，做好的都會留在「我的漫劇」。")}</p>
    </div>
  );
}
