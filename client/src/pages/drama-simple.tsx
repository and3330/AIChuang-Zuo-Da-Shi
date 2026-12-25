import { tr } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NavigationHeader } from "@/components/AppNav";
import type { DramaEpisode, DramaProject } from "@shared/schema";
import { simpleStage, type SimpleStage } from "@shared/dramaSimple";
import { CastStep } from "@/components/drama/CastStep";
import { ComicStep } from "@/components/drama/ComicStep";
import { FilmStep } from "@/components/drama/FilmStep";
import { StoryStep } from "@/components/drama/StoryStep";
import { ErrorNote, parseScenes, stageLabel, StepBar, Working, type DramaWork, type StepId } from "@/components/drama/shared";

// AI 漫劇（簡單模式）：說故事 → 選演員 → 看漫畫 → 出影片，一頁做一件事。
//   /drama          我的漫劇＋開始拍
//   /drama/new      說故事
//   /drama/e/:id    這一集；停在哪一步由伺服器上的進度決定，離開再回來接得上
//   /drama/pro      進階模式（原本的節點編輯器，pages/drama.tsx），同一份作品

function Shell({ back, title, children }: { back?: string; title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <NavigationHeader />
      <main className="w-full max-w-2xl mx-auto px-4 pt-4 pb-32 flex-1">
        <div className="flex items-center gap-2 mb-4">
          {back && <Link href={back} aria-label={tr("回上一頁")} className="w-11 h-11 -ml-2 rounded-full flex items-center justify-center text-slate-700 hover:bg-slate-200 shrink-0"><i className="fas fa-chevron-left text-lg" aria-hidden /></Link>}
          <h1 className="text-2xl font-extrabold text-slate-900 min-w-0 break-words">{title}</h1>
        </div>
        {children}
      </main>
    </div>
  );
}

export function DramaHome() {
  const { data: works, isLoading, isError, refetch } = useQuery<DramaWork[]>({ queryKey: ["/api/drama/works"], refetchOnMount: "always" });
  return (
    <Shell title={tr("AI 漫劇")}>
      <Link href="/drama/new" className="block rounded-3xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white p-6 shadow-lg" data-testid="drama-start">
        <span className="block text-2xl font-extrabold">{tr("說一句話，拍成漫劇")}</span>
        <span className="block text-lg mt-1 text-indigo-50">{tr("AI 寫故事、畫漫畫、配音、出影片")}</span>
        <span className="mt-4 inline-flex min-h-[52px] items-center gap-2 rounded-full bg-white text-indigo-700 text-lg font-extrabold px-6">{tr("開始拍")}<i className="fas fa-arrow-right" aria-hidden /></span>
      </Link>
      <h2 className="text-xl font-extrabold text-slate-900 mt-8 mb-3">{tr("我的漫劇")}</h2>
      {isLoading && <p className="text-base text-slate-600">{tr("載入中…")}</p>}
      {isError && <button type="button" onClick={() => refetch()} className="text-base text-red-700 underline min-h-[44px]">{tr("載入失敗，點這裡再試一次")}</button>}
      {works && works.length === 0 && <p className="text-base text-slate-600 bg-white border border-slate-200 rounded-3xl p-5">{tr("還沒有作品。按上面的「開始拍」，第一部就會出現在這裡。")}</p>}
      <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {(works ?? []).map(w => (
          <li key={w.id}>
            <Link href={`/drama/e/${w.id}`} className="block rounded-3xl overflow-hidden bg-white border border-slate-200 shadow-sm" data-testid={`drama-work-${w.id}`}>
              <span className="relative block aspect-[3/4] bg-indigo-50">
                {w.cover ? <img src={w.cover} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" /> : <span className="absolute inset-0 flex items-center justify-center text-5xl text-indigo-300" aria-hidden><i className="fas fa-book-open" /></span>}
                <span className={`absolute top-2 left-2 rounded-full px-3 py-1 text-sm font-bold ${w.stage === "done" ? "bg-emerald-700 text-white" : "bg-white/95 text-slate-900"}`}>{stageLabel(w.stage)}</span>
              </span>
              <span className="block p-3">
                <span className="block text-base font-extrabold text-slate-900 line-clamp-2">{w.projectTitle}</span>
                <span className="block text-base text-slate-600 truncate">{w.title === w.projectTitle ? tr("第 {0} 集", { 0: w.episodeNumber }) : w.title}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-8 text-center"><Link href="/drama/pro" className="inline-flex min-h-[44px] items-center gap-2 text-base text-slate-600 underline" data-testid="drama-pro-link"><i className="fas fa-sliders" aria-hidden />{tr("進階模式（完整編輯器）")}</Link></p>
    </Shell>
  );
}

export function DramaNew() {
  return <Shell back="/drama" title={tr("拍新的漫劇")}><div className="space-y-4"><StepBar current={1} reached={1} /><StoryStep /></div></Shell>;
}

const STAGE_STEP: Record<SimpleStage, number> = { writing: 1, failed: 1, cast: 2, comic: 3, video: 4, done: 4 };
const STEP_IDS: StepId[] = ["cast", "comic", "video"];

function isActive(ep: DramaEpisode | undefined): boolean {
  if (!ep) return false;
  return ep.status === "scripting" || !!ep.animateAllInProgress || ep.compiledStatus === "compiling"
    || parseScenes(ep).some(s => s.imageStatus === "generating" || s.videoStatus === "generating");
}

export function DramaWorkPage({ episodeId }: { episodeId: string }) {
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const [picked, setPicked] = useState<StepId | null>(null);
  const episodeKey = [`/api/drama/episodes/${episodeId}`];
  const { data: episode, isLoading, isError } = useQuery<DramaEpisode>({
    queryKey: episodeKey, refetchOnMount: "always",
    refetchInterval: q => (isActive(q.state.data as DramaEpisode | undefined) ? 3000 : false),
  });
  const projectKey = [`/api/drama/projects/${episode?.projectId}`];
  const { data: project } = useQuery<DramaProject>({ queryKey: projectKey, enabled: !!episode, refetchOnMount: "always" });

  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: episodeKey }), queryClient.invalidateQueries({ queryKey: projectKey })]);
  const active = isActive(episode);
  // 做完（或失敗退款）後，更新右上角的積分；故事寫好會改角色名字，專案也重抓
  useEffect(() => {
    if (!episode || active) return;
    queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    queryClient.invalidateQueries({ queryKey: [`/api/drama/projects/${episode.projectId}`] });
  }, [active, episode?.projectId, queryClient]);
  useEffect(() => {
    const again = () => { void refresh(); };
    window.addEventListener("drama-refresh", again);
    return () => window.removeEventListener("drama-refresh", again);
  });

  if (isLoading || (episode && !project)) return <Shell back="/drama" title={tr("AI 漫劇")}><p className="text-base text-slate-600">{tr("載入中…")}</p></Shell>;
  if (isError || !episode || !project) return <Shell back="/drama" title={tr("AI 漫劇")}><ErrorNote text={tr("找不到這部作品，可能已經刪除了。")} /></Shell>;

  const scenes = parseScenes(episode);
  const stage = simpleStage(episode, scenes);
  const reached = Math.max(STAGE_STEP[stage], stage === "comic" && scenes.every(s => s.imageStatus === "completed") ? 4 : 0);
  const step = stage === "writing" || stage === "failed" ? 1 : picked ? STEP_IDS.indexOf(picked) + 2 : STAGE_STEP[stage];
  const go = (id: StepId) => { setPicked(id); window.scrollTo({ top: 0 }); };
  const props = { episode, project, scenes, refresh, go };

  return (
    <Shell back="/drama" title={project.title}>
      <div className="space-y-4">
        <StepBar current={step} reached={reached} onPick={n => go(STEP_IDS[n - 2])} />
        {stage === "writing" && <Working title={tr("AI 正在寫故事，約一分鐘")} />}
        {stage === "failed" && <StoryStep episode={{ id: episode.id, projectId: episode.projectId }} initialPitch={project.description ?? ""} note={episode.errorMessage ? tr("AI 這次沒有寫好，請再試一次。") : null} />}
        {step === 2 && <CastStep {...props} />}
        {step === 3 && <ComicStep {...props} />}
        {step === 4 && <FilmStep {...props} />}
        {stage !== "writing" && stage !== "failed" && (
          <p className="pt-4 text-center">
            <button type="button" onClick={() => navigate(`/drama/pro?project=${episode.projectId}&episode=${episode.id}`)} className="inline-flex min-h-[44px] items-center gap-2 text-base text-slate-600 underline" data-testid="drama-open-pro"><i className="fas fa-sliders" aria-hidden />{tr("用進階模式打開")}</button>
          </p>
        )}
      </div>
    </Shell>
  );
}
