import { tr, trServer } from "@/lib/i18n";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { dramaSceneSeconds, dramaVideoCost } from "@shared/dramaMotion";
import { filmQuote, sceneImage, sceneVideo, trialScene } from "@shared/dramaSimple";
import { planTakes } from "@shared/dramaTake";
import { DRAMA_MUSIC_COST } from "@shared/pricing";
import { Card, errorText, ErrorNote, MainButton, SoftButton, Working, type StepProps } from "./shared";

// 第四步「出影片」：整集一次生成（相連的格子合成一段，最長 30 秒一段）；想先看效果也可以先試一格。
// 整集由伺服器一路做完（動畫 → 配音 → 接片加字幕），關掉頁面也不會停。

export function FilmStep({ episode, scenes, refresh, go }: StepProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 進階：一格一格各自生成（比較慢，但每一格可以單獨重做）
  const [byPanel, setByPanel] = useState(false);

  const trial = trialScene(scenes);
  const trialClip = sceneVideo(scenes[trial]);
  const trialCost = dramaVideoCost(dramaSceneSeconds(scenes[trial]), "720p");
  const quote = filmQuote(scenes);
  const clips = scenes.length - quote.clips;
  const batch = !!episode.animateAllInProgress;
  const joining = episode.compiledStatus === "compiling";
  const oneRunning = !batch && scenes.some(s => s.videoStatus === "generating");
  const failed = scenes.map((s, i) => (s.videoStatus === "failed" ? { n: i + 1, why: s.videoError } : null)).filter((x): x is { n: number; why: string | undefined } => !!x);
  const finished = quote.clips === 0 && episode.compiledStatus === "completed" && !!episode.compiledVideoUrl;

  async function run(key: string, work: () => Promise<unknown>) {
    setError(null); setBusy(key);
    try { await work(); } catch (e) { setError(errorText(e)); }
    finally {
      await refresh().catch(() => undefined);
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      setBusy(null);
    }
  }
  const tryOne = () => run("trial", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/animate-scene/${trial}`, { resolution: "720p", generateAudio: true }));
  const finish = () => run("finish", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/animate-all`, { resolution: "720p", generateAudio: true, thenFinish: true, oneTake: !byPanel }));
  const missing = scenes.map((s, i) => (sceneVideo(s) ? -1 : i)).filter(i => i >= 0);
  const takes = planTakes(scenes, missing, i => dramaSceneSeconds(scenes[i])).length;

  if (scenes.some(s => s.imageStatus !== "completed")) {
    return <Card title={tr("漫畫還沒畫完")} hint={tr("先把漫畫畫好，才能做成影片。")}><MainButton onClick={() => go("comic")}>{tr("回去看漫畫")}</MainButton></Card>;
  }

  if (batch || joining) {
    const title = scenes[0]?.bgmStatus === "generating" ? tr("正在做配樂，約一到兩分鐘") : joining ? tr("最後一步：接成一支影片、加上字幕") : quote.clips > 0 ? tr("正在讓漫畫動起來，做好 {0}／{1} 格", { 0: clips, 1: scenes.length }) : tr("正在配音");
    return (
      <div className="space-y-4">
        <Working title={title} done={clips} total={scenes.length + 1} />
        {batch && quote.clips > 1 && (episode.animateAllCancelRequested
          ? <p className="text-base text-slate-600 text-center">{tr("做完手上這一格就停，沒做的會退積分。")}</p>
          : <SoftButton onClick={() => void run("stop", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/cancel-animate-all`, {}))} busy={busy === "stop"} disabled={!!busy} testId="drama-stop">{tr("先停下來（沒做的退積分）")}</SoftButton>)}
      </div>
    );
  }

  if (finished) {
    return (
      <div className="space-y-4" data-testid="drama-done">
        <h2 className="text-2xl font-extrabold text-slate-900 text-center">{tr("你的漫劇完成了！")}</h2>
        <video src={episode.compiledVideoUrl!} poster={sceneImage(scenes[0]) ?? undefined} controls playsInline className="block max-w-full max-h-[56dvh] mx-auto rounded-3xl bg-black shadow-lg" />
        <a href={episode.compiledVideoUrl!} download target="_blank" rel="noreferrer" className="w-full min-h-[60px] rounded-2xl text-lg font-extrabold flex items-center justify-center gap-2 bg-indigo-600 text-white" data-testid="drama-download"><i className="fas fa-download" aria-hidden />{tr("下載影片")}</a>
        {scenes[0]?.bgmUrl
          ? <p className="text-base text-slate-600 text-center" data-testid="drama-music-done"><i className="fas fa-music text-indigo-500 mr-1.5" aria-hidden />{tr("已經加上配樂。")}</p>
          : <SoftButton onClick={() => void run("music", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/music`, {}))} busy={busy === "music"} disabled={!!busy} testId="drama-music">
              {busy !== "music" && <i className="fas fa-music" aria-hidden />}{tr("加上配樂（{0} 積分）", { 0: DRAMA_MUSIC_COST })}
            </SoftButton>}
        <ErrorNote text={error} />
        <SoftButton onClick={() => go("comic")}>{tr("想改哪一格，回去看漫畫")}</SoftButton>
      </div>
    );
  }

  const rest = quote.clips > 0
    ? tr("包含 {0} 格動畫（{1} 秒）、{2} 句配音，字幕和接片免費。整集約 {3} 秒。", { 0: quote.clips, 1: quote.seconds, 2: quote.lines, 3: quote.totalSeconds })
    : tr("動畫都做好了，剩下 {0} 句配音，字幕和接片免費。", { 0: quote.lines });
  const how = byPanel
    ? tr("一格一格各自生成，共 {0} 支。", { 0: quote.clips })
    : takes <= 1
      ? tr("整集一次生成，人物和畫面比較連貫。")
      : tr("分 {0} 段生成，每段最長 30 秒，人物和畫面比較連貫。", { 0: takes });

  return (
    <div className="space-y-4">
      {quote.clips > 0 && (
        <Card title={trialClip ? tr("喜歡這個效果嗎？") : tr("把漫畫做成影片")} hint={trialClip ? undefined : how}>
          <div className="max-w-[260px] mx-auto">
            {trialClip
              ? <video key={trialClip} src={trialClip} poster={sceneImage(scenes[trial]) ?? undefined} controls playsInline className="w-full rounded-2xl bg-black" data-testid="drama-trial-video" />
              : <img src={sceneImage(scenes[trial]) ?? ""} alt="" className="w-full rounded-2xl" />}
          </div>
          {trialClip && !oneRunning && <div className="mt-3"><SoftButton onClick={() => void tryOne()} busy={busy === "trial"} disabled={!!busy} testId="drama-trial-again">{tr("不喜歡，再試一次（{0} 積分）", { 0: trialCost })}</SoftButton></div>}
        </Card>
      )}

      {oneRunning && <Working title={tr("正在讓這一格動起來，約 2 到 5 分鐘")} />}
      {!oneRunning && failed.length > 0 && <ErrorNote text={`${tr("第 {0} 格沒做成功，積分已退回。", { 0: failed.map(f => f.n).join("、") })}${failed[0].why ? ` ${trServer(failed[0].why)}` : ""}`} />}
      {!oneRunning && episode.compiledStatus === "failed" && <ErrorNote text={tr("影片沒有接成功，再按一次就會重接，做好的格子不用再付積分。")} />}
      <ErrorNote text={error} />

      {!oneRunning && (
        <div className="space-y-2">
          <MainButton onClick={() => void finish()} busy={busy === "finish"} disabled={!!busy} cost={quote.credits} testId="drama-finish">{quote.credits ? tr("做完整集") : tr("接成影片（免費）")}</MainButton>
          <p className="text-base text-slate-600 text-center">{rest}</p>
        </div>)}
      {!oneRunning && !trialClip && quote.clips > 0 && <SoftButton onClick={() => void tryOne()} busy={busy === "trial"} disabled={!!busy} testId="drama-trial">{tr("想先看效果：先試第 {0} 格（{1} 積分）", { 0: trial + 1, 1: trialCost })}</SoftButton>}
      {!oneRunning && quote.clips > 1 && (
        <label className="flex items-start gap-3 rounded-2xl border border-slate-200 p-3 text-base text-slate-600 cursor-pointer" data-testid="drama-by-panel">
          <input type="checkbox" checked={byPanel} onChange={e => setByPanel(e.target.checked)} disabled={!!busy} className="mt-1 w-5 h-5" />
          <span>{tr("進階：一格一格各自生成（比較慢，格子之間比較不連貫）")}</span>
        </label>)}
    </div>
  );
}
