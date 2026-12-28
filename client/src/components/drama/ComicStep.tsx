import { tr, trServer } from "@/lib/i18n";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { IMAGE_COST } from "@shared/pricing";
import { DIALOGUE_MAX_CHARS } from "@shared/dramaMotion";
import type { DramaScene } from "@shared/schema";
import { drawQuote, sceneImage, sceneVideo } from "@shared/dramaSimple";
import { PromptLibraryButton } from "@/components/PromptLibraryButton";
import { errorText, ErrorNote, MainButton, SHEET, SoftButton, Working, type StepProps } from "./shared";

// 第三步「看漫畫」：往下滑看整集，點一格就能用白話改。改台詞免費；畫面有變才重畫。

const QUICK = [tr("表情更開心"), tr("表情更生氣"), tr("表情更難過"), tr("鏡頭拉近一點"), tr("鏡頭拉遠一點"), tr("換成晚上")];

function speaker(s: DramaScene): string {
  return (s.locks ?? []).find(l => /^S\d/.test(l.id))?.name ?? "";
}

export function ComicStep({ episode, project, scenes, refresh, go }: StepProps) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const drawing = scenes.filter(s => s.imageStatus === "generating").length;
  const filming = !!episode.animateAllInProgress || episode.compiledStatus === "compiling" || scenes.some(s => s.videoStatus === "generating");
  const quote = drawQuote(scenes);
  const ratio = project.sceneSize === "16:9" ? "aspect-video" : project.sceneSize === "1:1" ? "aspect-square" : "aspect-[9/16]";

  async function run(key: string, work: () => Promise<unknown>): Promise<boolean> {
    setError(null); setBusy(key);
    try { await work(); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally {
      await refresh().catch(() => undefined);
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      setBusy(null);
    }
  }
  const redraw = (idx: number) => apiRequest("POST", `/api/drama/episodes/${episode.id}/regenerate-scene/${idx}`, { newSeed: true, dropVideo: true });
  const revise = (idx: number, body: { instruction?: string; dialogue?: string }) => apiRequest("POST", `/api/drama/episodes/${episode.id}/scenes/${idx}/revise`, body);

  const current = open === null ? null : scenes[open];
  return (
    <div className="space-y-4">
      {drawing > 0
        ? <Working title={tr("正在畫漫畫，已畫好 {0}／{1} 格", { 0: scenes.length - quote.panels, 1: scenes.length })} done={scenes.length - quote.panels} total={scenes.length} />
        : filming
          ? <p className="text-base text-slate-700 bg-slate-100 rounded-2xl px-4 py-3">{tr("影片正在製作，做完才能再改漫畫。")}</p>
          : <p className="text-lg text-slate-700 text-center">{tr("往下滑看漫畫，想改哪一格就點哪一格。")}</p>}

      <ol className="max-w-md mx-auto space-y-5" data-testid="drama-comic">
        {scenes.map((s, i) => {
          const img = sceneImage(s);
          const waiting = s.imageStatus === "generating";
          const who = speaker(s);
          return (
            <li key={s.id ?? i}>
              <button type="button" onClick={() => { setError(null); setOpen(i); }} disabled={drawing > 0 || filming} aria-label={tr("改第 {0} 格", { 0: i + 1 })}
                className="block w-full text-left rounded-3xl overflow-hidden bg-white border border-slate-200 shadow-md disabled:cursor-default" data-testid={`drama-panel-${i}`}>
                <span className={`relative block ${ratio} bg-slate-100`}>
                  {img && <img src={img} alt={s.title ?? ""} loading="lazy" decoding="async" className={`absolute inset-0 w-full h-full object-cover ${waiting || s.imageStatus !== "completed" ? "opacity-50" : ""}`} />}
                  <span className="absolute top-3 left-3 min-w-[36px] min-h-9 px-2 rounded-full bg-slate-900/75 text-white text-base font-bold flex items-center justify-center">{i + 1}</span>
                  {waiting && <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-700 text-lg font-bold"><i className="fas fa-spinner fa-spin text-3xl" aria-hidden />{tr("正在畫…")}</span>}
                  {!waiting && s.imageStatus !== "completed" && <span className="absolute inset-x-4 bottom-4 rounded-2xl bg-white/95 text-slate-900 text-base font-bold text-center px-3 py-2">{s.imageStatus === "failed" ? tr("這一格沒畫成功，積分已退回") : tr("這一格要重畫")}</span>}
                  {!waiting && s.imageStatus === "completed" && !filming && drawing === 0 && <span className="absolute top-3 right-3 min-h-9 px-3 rounded-full bg-white/90 text-slate-900 text-base font-bold flex items-center gap-1.5"><i className="fas fa-pen text-sm" aria-hidden />{tr("改")}</span>}
                </span>
                {s.dialogue && (
                  <span className="block px-5 py-4 text-lg leading-relaxed text-slate-900">
                    {who && <strong className="text-indigo-700">{who}：</strong>}「{s.dialogue}」
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>

      {open === null && <ErrorNote text={error} />}
      {drawing === 0 && (quote.panels > 0
        ? <MainButton cost={quote.credits} busy={busy === "rest"} disabled={!!busy || filming} testId="drama-draw-rest"
            onClick={() => void run("rest", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/generate-images`, {}))}>{tr("畫好剩下的 {0} 格", { 0: quote.panels })}</MainButton>
        : <MainButton onClick={() => go("video")} testId="drama-to-video">{scenes.every(sceneVideo) ? tr("看影片") : tr("漫畫可以了，做成影片")}</MainButton>)}

      <Sheet open={!!current} onOpenChange={o => { if (!o && !busy) setOpen(null); }}>
        <SheetContent side="bottom" className={SHEET}>
          {current && open !== null && (
            <PanelEditor key={current.id ?? open} n={open + 1} scene={current} busy={busy} error={error}
              onDialogue={async dialogue => { if (await run("line", () => revise(open, { dialogue }))) setOpen(null); }}
              onChange={async (instruction, dialogue) => { if (await run("change", async () => { await revise(open, { instruction, dialogue }); await redraw(open); })) setOpen(null); }}
              onRedraw={async () => { if (await run("redraw", () => redraw(open))) setOpen(null); }} />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function PanelEditor({ n, scene, busy, error, onDialogue, onChange, onRedraw }: {
  n: number; scene: DramaScene; busy: string | null; error: string | null;
  onDialogue: (d: string) => void; onChange: (instruction: string, dialogue?: string) => void; onRedraw: () => void;
}) {
  const [line, setLine] = useState(scene.dialogue ?? "");
  const [wish, setWish] = useState("");
  const lineChanged = line.trim() !== (scene.dialogue ?? "").trim();
  const img = sceneImage(scene);
  return (
    <>
      <SheetHeader className="text-left">
        <SheetTitle className="text-2xl font-extrabold">{tr("改第 {0} 格", { 0: n })}</SheetTitle>
        <SheetDescription className="text-base">{sceneVideo(scene) ? tr("重畫之後，這一格的影片也要重做。") : tr("改台詞免費，重畫一格 {0} 積分。", { 0: IMAGE_COST })}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 mt-4">
        {img && <img src={img} alt="" className="max-h-[24dvh] rounded-2xl mx-auto" />}
        {scene.imageStatus === "failed" && scene.imageError && <p className="text-base text-red-700">{trServer(scene.imageError)}</p>}
        <label className="block"><span className="text-lg font-bold text-slate-900">{tr("台詞")}</span>
          <textarea value={line} onChange={e => setLine(e.target.value)} maxLength={DIALOGUE_MAX_CHARS} rows={2} disabled={!!busy} placeholder={tr("這一格沒有台詞")}
            className="mt-1 w-full rounded-2xl border border-slate-300 p-4 text-lg leading-relaxed placeholder:text-slate-500" data-testid="drama-line" /></label>
        {lineChanged && !wish.trim() && <SoftButton onClick={() => onDialogue(line.trim())} busy={busy === "line"} disabled={!!busy} testId="drama-line-save">{tr("只改台詞（免費）")}</SoftButton>}
        <div>
          <label className="text-lg font-bold text-slate-900" htmlFor="drama-wish">{tr("畫面想怎麼改？")}</label>
          <div className="flex flex-wrap gap-2 mt-2">
            {QUICK.map(q => <button key={q} type="button" disabled={!!busy} onClick={() => setWish(w => (w.trim() ? `${w.trim()}，${q}` : q))} className="min-h-[44px] px-4 rounded-full border border-slate-300 bg-white text-base font-semibold text-slate-800">{q}</button>)}
          </div>
          <textarea id="drama-wish" value={wish} onChange={e => setWish(e.target.value)} maxLength={300} rows={2} disabled={!!busy} placeholder={tr("例如：讓她穿紅色外套")}
            className="mt-2 w-full rounded-2xl border border-slate-300 p-4 text-lg leading-relaxed placeholder:text-slate-500" data-testid="drama-wish" />
          <div className="flex justify-end mt-2"><PromptLibraryButton value={wish} onChange={setWish} use="drama" max={300} disabled={!!busy} className="min-h-11 text-base" testId="library-drama-wish" /></div>
        </div>
        <div className="sticky bottom-0 -mx-6 px-6 pt-3 pb-4 bg-background/95 space-y-2">
        <ErrorNote text={error} />
        {wish.trim()
          ? <MainButton onClick={() => onChange(wish.trim(), lineChanged ? line.trim() : undefined)} busy={busy === "change"} disabled={!!busy} cost={IMAGE_COST} testId="drama-change">{busy === "change" ? tr("AI 正在改…") : tr("照這樣重畫")}</MainButton>
          : <MainButton onClick={onRedraw} busy={busy === "redraw"} disabled={!!busy || lineChanged} cost={IMAGE_COST} testId="drama-redraw">{tr("不改內容，重畫一張")}</MainButton>}
        </div>
      </div>
    </>
  );
}
