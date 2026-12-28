import { tr } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useUser } from "@/hooks/use-user";
import { useStoredString } from "@/lib/stored";
import { NavigationHeader } from "@/components/AppNav";
import {
  FINISH_BASE_COST, FINISH_BROLL_CHOICES, FINISH_BROLL_COST, FINISH_NAME_MAX, FINISH_ROLE_MAX, FINISH_STYLES, FINISH_TEXT_MAX, FINISH_TITLE_MAX, finishCost, type FinishStyle,
} from "@shared/finishedVideo";

// 成片：把一支做好的影片（多半是數位人）變成可以直接傳給別人的直式影片。
//   1 選影片（從數位人頁帶 ?source=<id> 進來時已選好）
//   2 選範本（一張大卡片整套配好）、填標題與人名條、確認字幕、選要穿插幾張 AI 配圖
//   3 按下去，每 4 秒問一次進度（GET /api/finished-videos/:id），做好就在頁面上播放
// 使用者多是小朋友與長輩：一步一個大區塊、字大、按鈕大。

type VaultItem = { id: string; kind: "image" | "video"; url: string; poster?: string; prompt: string; source: string; generationId: string; createdAt: string | null };
type Finished = { id: string; status: string; title: string; videoUrl: string | null; seconds: number | null; creditsUsed: number | null; error: string | null };

const IN_FLIGHT = ["pending", "processing"];

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) { try { const j = JSON.parse(m[0]); if (j.error) return String(j.error); } catch { /* 不是 JSON 就照原文 */ } }
  return msg.replace(/^\d+:\s*/, "") || tr("出了一點問題，請稍後再試。");
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm">
      <h2 className="flex items-center gap-3 text-xl font-extrabold text-slate-900 mb-4">
        <span className="shrink-0 w-10 h-10 rounded-full bg-gradient-to-br from-rose-500 to-fuchsia-500 text-white text-lg flex items-center justify-center">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function FinishPage() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const preset = new URLSearchParams(window.location.search).get("source") ?? "";
  const [sourceId, setSourceId] = useState(preset);
  const [style, setStyle] = useState<FinishStyle>("variety");
  const [title, setTitle] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const [subtitles, setSubtitles] = useState(true);
  const [broll, setBroll] = useState<number>(2);
  // 製作中的成片編號留在這台裝置上：頁面跳掉再回來，接著顯示進度與結果。
  const [storedId, setStoredId] = useStoredString("job-finish");
  const activeId = storedId || null;
  const setActiveId = (v: string | null) => setStoredId(v ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: vault, isLoading } = useQuery<{ items: VaultItem[] }>({
    queryKey: ["/api/vault?kind=video&page=1&pageSize=60"], enabled: !!user, staleTime: 0, refetchOnMount: "always",
  });
  // 已經是成片的不能再做一次。
  const videos = (vault?.items ?? []).filter(v => v.source !== "finished");
  const source = videos.find(v => v.generationId === sourceId) ?? null;
  // 先列 9 支（選好的那支一定在裡面），要看更多再按。
  const [more, setMore] = useState(false);
  const firstPage = videos.slice(0, 9);
  const shown = more ? videos : source && !firstPage.includes(source) ? [source, ...firstPage.slice(0, 8)] : firstPage;

  // 選了數位人影片：字幕先帶入當時說的話（使用者改過就不再覆蓋）。
  useEffect(() => {
    if (source && !touched) setText(source.source === "avatar" ? source.prompt.slice(0, FINISH_TEXT_MAX) : "");
  }, [source, touched]);

  const { data: active, isError: activeGone } = useQuery<Finished>({
    queryKey: ["/api/finished-videos", activeId],
    queryFn: async () => (await apiRequest("GET", `/api/finished-videos/${activeId}`)).json(),
    enabled: !!activeId,
    staleTime: 0,
    refetchInterval: q => (q.state.data && !IN_FLIGHT.includes(q.state.data.status) ? false : 4000),
  });
  useEffect(() => { if (activeGone) setStoredId(""); }, [activeGone]); // eslint-disable-line react-hooks/exhaustive-deps
  const working = !!activeId && (!active || IN_FLIGHT.includes(active.status));
  const done = !!active && !IN_FLIGHT.includes(active.status);
  useEffect(() => {
    if (done) queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
  }, [done, queryClient]);

  const cost = finishCost(broll);
  const credits = user?.credits ?? 0;
  const needText = subtitles && !text.trim();
  const missing = !source ? tr("請先選一支影片。") : needText ? tr("要上字幕的話，請填影片裡說的話。") : credits < cost ? tr("積分不足，這支成片需要 {n} 積分。", { n: cost }) : null;

  async function submit() {
    if (missing || submitting || working || !source) return;
    setError(null); setSubmitting(true);
    try {
      const res = await apiRequest("POST", "/api/finished-videos", { sourceId: source.generationId, style, title: title.trim(), name: name.trim(), role: role.trim(), text: text.trim(), subtitles, broll });
      setActiveId(((await res.json()) as Finished).id);
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) { setError(errorText(e)); }
    finally { setSubmitting(false); }
  }

  const chip = (on: boolean) => `min-h-[3.25rem] px-4 rounded-2xl border-2 text-base font-bold text-left transition-colors ${on ? "border-fuchsia-500 bg-fuchsia-50 text-fuchsia-800" : "border-slate-200 bg-white text-slate-700 hover:border-fuchsia-200"}`;

  return (
    <div className="min-h-screen">
      <NavigationHeader />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-5 md:py-8 space-y-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 flex items-center gap-3">
            <i className="fas fa-film text-fuchsia-500" aria-hidden="true" />{tr("成片")}
          </h1>
          <p className="text-base text-slate-600 mt-2">{tr("把做好的影片加上標題、字幕和穿插畫面，變成可以直接傳給別人的直式影片。")}</p>
        </div>

        {activeId && (
          <section className="bg-white border-2 border-fuchsia-200 rounded-3xl p-4 sm:p-6" data-testid="finish-result" aria-live="polite">
            {working && (
              <div className="text-center py-6">
                <i className="fas fa-spinner fa-spin text-4xl text-fuchsia-500" aria-hidden="true" />
                <p className="text-lg font-bold text-slate-900 mt-3">{tr("成片正在製作中")}</p>
                <p className="text-sm text-slate-500 mt-1">{tr("大約需要 1 到 3 分鐘，做好會出現在這裡，也會收進「作品庫」。")}</p>
              </div>
            )}
            {active?.status === "completed" && active.videoUrl && (
              <div>
                <h2 className="text-xl font-extrabold text-slate-900 mb-3">{tr("成片做好了！")}</h2>
                <video src={active.videoUrl} controls playsInline className="w-full max-h-[70vh] rounded-2xl bg-black" data-testid="finish-video" />
                <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-sm text-slate-600">{tr("共使用 {c} 積分。", { c: active.creditsUsed ?? 0 })}</p>
                  <a href={active.videoUrl} download target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 min-h-12 px-5 rounded-full bg-fuchsia-600 text-white text-base font-bold" data-testid="finish-download">
                    <i className="fas fa-download" aria-hidden="true" />{tr("下載")}
                  </a>
                </div>
                <button type="button" onClick={() => setActiveId(null)} className="mt-3 text-base font-semibold text-fuchsia-700 underline">{tr("再做一支")}</button>
              </div>
            )}
            {active?.status === "failed" && (
              <div>
                <p className="text-base font-bold text-red-600" role="alert">{active.error}</p>
                <button type="button" onClick={() => setActiveId(null)} className="mt-3 text-base font-semibold text-fuchsia-700 underline">{tr("再試一次")}</button>
              </div>
            )}
          </section>
        )}

        <Step n={1} title={tr("選一支影片")}>
          {isLoading ? <p className="text-base text-slate-500">{tr("載入中…")}</p>
            : videos.length === 0 ? (
              <div className="text-center py-6">
                <p className="text-base text-slate-600">{tr("你還沒有做好的影片。先去做一支數位人吧。")}</p>
                <Link href="/avatar"><span className="inline-flex items-center gap-2 mt-4 min-h-12 px-6 rounded-full bg-amber-500 text-white text-base font-bold cursor-pointer">{tr("去數位人區")}</span></Link>
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2" data-testid="finish-sources">
                {shown.map(v => {
                  const on = v.generationId === sourceId;
                  return (
                    <button key={v.id} type="button" onClick={() => { setSourceId(v.generationId); setTouched(false); }} aria-pressed={on}
                      className={`relative aspect-[3/4] rounded-2xl overflow-hidden bg-slate-200 ${on ? "ring-4 ring-fuchsia-500" : ""}`} data-testid={`finish-source-${v.generationId}`}>
                      {/* 有封面圖就只載圖；沒有才載影片的第一格（#t=0.1 讓 iPhone 也顯示畫面）。一次只列 9 支，不然手機要等很久。 */}
                      {v.poster
                        ? <img src={v.poster} alt="" loading="lazy" className="w-full h-full object-cover" />
                        : <video src={`${v.url}#t=0.1`} muted playsInline preload="metadata" className="w-full h-full object-cover" />}
                      {!v.poster && v.prompt && <span className="absolute inset-x-0 top-0 p-1.5 text-[0.6875rem] leading-tight text-white bg-gradient-to-b from-black/70 to-transparent line-clamp-2 text-left">{v.prompt}</span>}
                      {v.source === "avatar" && <span className="absolute left-1.5 bottom-1.5 px-2 py-0.5 rounded-full bg-black/60 text-white text-xs font-semibold">{tr("數位人")}</span>}
                      {on && <i className="fas fa-circle-check absolute top-1.5 right-1.5 text-2xl text-fuchsia-500 bg-white rounded-full" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          {!more && videos.length > shown.length && (
            <button type="button" onClick={() => setMore(true)} className="mt-3 w-full h-12 rounded-2xl border-2 border-slate-200 bg-white text-base font-bold text-slate-700" data-testid="finish-more">
              {tr("看更多影片（還有 {n} 支）", { n: videos.length - shown.length })}
            </button>
          )}
        </Step>

        <Step n={2} title={tr("想要什麼樣子？")}>
          <p className="text-base font-bold text-slate-800 mb-1">{tr("範本")}</p>
          <p className="text-sm text-slate-500 mb-2">{tr("選一個就好，字幕、標題動畫和顏色都會整套配好。")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="finish-styles">
            {FINISH_STYLES.map(s => {
              const on = style === s.id;
              return (
                <button key={s.id} type="button" onClick={() => setStyle(s.id)} aria-pressed={on} data-testid={`finish-style-${s.id}`}
                  className={`flex items-center gap-3 min-h-[5rem] p-3 rounded-2xl border-2 text-left transition-colors ${on ? "border-fuchsia-500 bg-fuchsia-50" : "border-slate-200 bg-white hover:border-fuchsia-200"}`}>
                  {/* 小小的示意畫面：深色直式畫面上放這個範本的重點色。 */}
                  <span className="shrink-0 w-11 h-[4.25rem] rounded-lg bg-slate-800 flex flex-col items-center justify-between py-1.5" aria-hidden="true">
                    <span className="w-7 h-1.5 rounded-full" style={{ background: s.accent }} />
                    <span className="w-8 h-1 rounded-full bg-white/80" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-lg font-extrabold ${on ? "text-fuchsia-800" : "text-slate-900"}`}>{tr(s.label)}</span>
                    <span className="block text-sm text-slate-600 leading-snug">{tr(s.desc)}</span>
                  </span>
                  {on && <i className="fas fa-circle-check shrink-0 text-2xl text-fuchsia-500" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          <label className="block text-base font-bold text-slate-800 mt-5 mb-2" htmlFor="finish-title">{tr("大標題（可不填）")}</label>
          <input id="finish-title" value={title} onChange={e => setTitle(e.target.value.slice(0, FINISH_TITLE_MAX))} placeholder={tr("例如：招牌牛肉麵開賣")}
            className="w-full min-h-14 px-4 border-2 border-slate-200 rounded-2xl text-lg" data-testid="finish-title" />

          <p className="text-base font-bold text-slate-800 mt-5 mb-1">{tr("下方人名條（可不填）")}</p>
          <p className="text-sm text-slate-500 mb-2">{tr("影片開頭會在畫面左下方顯示幾秒，讓人知道是誰在說話。")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input value={name} onChange={e => setName(e.target.value.slice(0, FINISH_NAME_MAX))} placeholder={tr("名字，例如：王小美")} aria-label={tr("名字")}
              className="w-full h-14 px-4 border-2 border-slate-200 rounded-2xl text-lg" data-testid="finish-name" />
            <input value={role} onChange={e => setRole(e.target.value.slice(0, FINISH_ROLE_MAX))} placeholder={tr("頭銜，例如：牛肉麵店老闆")} aria-label={tr("頭銜")}
              className="w-full h-14 px-4 border-2 border-slate-200 rounded-2xl text-lg" data-testid="finish-role" />
          </div>

          <label className="flex items-center gap-3 mt-5 text-base font-bold text-slate-800">
            <input type="checkbox" checked={subtitles} onChange={e => setSubtitles(e.target.checked)} className="w-6 h-6" data-testid="finish-subtitles" />{tr("上字幕")}
          </label>
          {subtitles && (
            <>
              <p className="text-sm text-slate-500 mt-2">{tr("字幕會照這段文字顯示，請確認跟影片裡說的一樣。")}</p>
              <textarea value={text} onChange={e => { setText(e.target.value.slice(0, FINISH_TEXT_MAX)); setTouched(true); }} rows={4} placeholder={tr("把影片裡說的話打在這裡")}
                className="w-full mt-2 p-4 border-2 border-slate-200 rounded-2xl text-lg leading-relaxed" data-testid="finish-text" />
            </>
          )}

          <p className="text-base font-bold text-slate-800 mt-5 mb-2">{tr("穿插畫面（AI 依內容配圖）")}</p>
          <div className="grid grid-cols-3 gap-2">
            {FINISH_BROLL_CHOICES.map(n => (
              <button key={n} type="button" onClick={() => setBroll(n)} aria-pressed={broll === n} className={chip(broll === n)} data-testid={`finish-broll-${n}`}>
                {n === 0 ? tr("不要") : tr("{n} 張", { n })}<span className="block text-sm font-normal text-slate-500">{n === 0 ? tr("只有人") : tr("+{c} 積分", { c: n * FINISH_BROLL_COST })}</span>
              </button>
            ))}
          </div>
        </Step>

        <Step n={3} title={tr("按下去，開始製作")}>
          <p className="text-base text-slate-700">{tr("這支成片需要 {n} 積分（基本 {b}，每張配圖 {c}）。你現在有 {m} 積分。", { n: cost, b: FINISH_BASE_COST, c: FINISH_BROLL_COST, m: credits })}</p>
          {(error || missing) && <p className={`text-base mt-2 ${error ? "text-red-600 font-bold" : "text-slate-500"}`} role={error ? "alert" : undefined}>{error || missing}</p>}
          <button type="button" onClick={submit} disabled={!!missing || submitting || working}
            className="mt-4 w-full h-16 rounded-full bg-gradient-to-r from-rose-500 to-fuchsia-600 text-white text-xl font-extrabold shadow-lg disabled:opacity-50" data-testid="finish-submit">
            {submitting || working ? tr("製作中…") : tr("做成成片（{n} 積分）", { n: cost })}
          </button>
        </Step>
      </main>
    </div>
  );
}
