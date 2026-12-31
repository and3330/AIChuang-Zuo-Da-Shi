import { dateLocale, tr } from "@/lib/i18n";
import { saveImage } from "@/lib/saveImage";
import { SensitiveGate } from "@/components/SensitiveGate";
import { Model3D } from "@/components/Model3D";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { errorText } from "@/components/Showcase";
import { useToast } from "@/hooks/use-toast";
import { NavigationHeader } from "@/components/AppNav";
import { useSendBack } from "@/components/EmbedBar";

// 作品庫：所有完成的圖片與影片集中在這裡，不管是哪個功能做出來的。
// 從這裡可以放大、下載、複製提示詞、把圖片送到編輯器繼續修改，或公開到作品牆。
// 黃金專區做的作品（sensitive）不能公開；嵌入模式（客戶小鎮工作區）也沒有公開功能。

// 列表用縮圖（伺服器把原圖縮成 480px 的 WebP），點開才載原圖。
const thumbOf = (url: string) => (/^https:\/\//.test(url) ? `/api/vault/thumb?url=${encodeURIComponent(url)}` : url);

type VaultItem = {
  id: string; kind: "image" | "video" | "3d"; url: string; files?: string[]; poster?: string; prompt: string;
  source: "image" | "edit" | "photoset" | "video" | "avatar" | "finished" | "model3d"; generationId: string; createdAt: string | null; sensitive?: boolean;
};
// 影片縮圖：有封面圖（做影片時用的照片）就只載圖；沒有的才載影片第一格，而且捲到看得見才載，
// 不然一頁 60 支影片同時下載，手機會等很久（老闆 2026-12-23 回報）。#t=0.1 讓 iPhone 也顯示畫面。
function VideoThumb({ url }: { url: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setSeen(true); }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return (
    <div ref={ref} className="w-full h-full bg-slate-300">
      {seen && <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="w-full h-full object-cover" />}
    </div>
  );
}

type VaultJob = {
  id: string; kind: "image" | "video"; source: VaultItem["source"] | "ugc"; state: "running" | "failed";
  message?: string; prompt: string; createdAt: string | null;
};
type VaultJobs = { running: VaultJob[]; failed: VaultJob[] };

type VaultResponse = { items: VaultItem[]; total: number; counts: { image: number; video: number; model3d?: number }; page: number; pageSize: number };

type MyPost = { id: string; mediaUrl: string; status: string };

const PAGE_SIZE = 60;
const SOURCE_LABEL: Record<VaultItem["source"], string> = { image: tr("文字生圖"), edit: tr("圖片編輯"), photoset: tr("寫真套圖"), video: tr("影片"), avatar: tr("數位人"), finished: tr("成片"), model3d: tr("3D 模型") };

const JOB_LABEL: Record<VaultJob["source"], string> = { ...SOURCE_LABEL, ugc: tr("UGC 完片") };

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(dateLocale(), { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}

export default function VaultPage() {
  const sendBack = useSendBack();
  const { toast } = useToast();
  const [kind, setKind] = useState<"all" | "image" | "video" | "3d">("all");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<VaultItem | null>(null);
  const queryClient = useQueryClient();
  const [publishing, setPublishing] = useState<VaultItem | null>(null);
  const [title, setTitle] = useState("");
  const [showPrompt, setShowPrompt] = useState(true);
  const [sending, setSending] = useState(false);
  // Which of my works are already on (or waiting for) the wall.
  const { data: mine } = useQuery<{ items: MyPost[] }>({ queryKey: ["/api/showcase/mine"], enabled: !sendBack });
  const postOf = (url: string) => mine?.items.find(m => m.mediaUrl === url);

  const publish = async () => {
    if (!publishing) return;
    setSending(true);
    try {
      await apiRequest("POST", "/api/showcase/posts", { itemId: publishing.id, title: title.trim(), showPrompt });
      await queryClient.invalidateQueries({ queryKey: ["/api/showcase/mine"] });
      toast({ title: tr("已送出，審核通過後就會出現在作品牆") });
      setPublishing(null); setTitle(""); setShowPrompt(true);
    } catch (e) {
      toast({ title: tr("沒有公開"), description: errorText(e), variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  // 寫貼文：替打開的這件作品寫一則可以直接貼的社群貼文。只寫字，不會幫你發。
  const [postOpen, setPostOpen] = useState(false);
  const [postNote, setPostNote] = useState("");
  const [postGoal, setPostGoal] = useState<"share" | "follow" | "sell">("share");
  const [postBusy, setPostBusy] = useState(false);
  const [draft, setDraft] = useState<{ post: string; hooks: string[]; hashtags: string[] } | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  useEffect(() => { setPostOpen(false); setPostNote(""); setDraft(null); setPostError(null); }, [open?.id]);
  const writePost = async () => {
    if (!open || postBusy) return;
    setPostBusy(true); setPostError(null);
    try {
      const res = await apiRequest("POST", "/api/posts/draft", { about: open.prompt.slice(0, 600), note: postNote.trim(), kind: open.kind, goal: postGoal });
      setDraft(await res.json());
    } catch (e) { setPostError(errorText(e) || tr("寫貼文失敗，請稍後再試。")); }
    finally { setPostBusy(false); }
  };
  const draftText = draft ? `${draft.post}${draft.hashtags.length ? `\n\n${draft.hashtags.map(h => `#${h}`).join(" ")}` : ""}` : "";
  const copyText = async (text: string, done: string) => {
    try { await navigator.clipboard.writeText(text); toast({ title: done }); }
    catch { toast({ title: tr("無法自動複製"), description: tr("請手動選取文字。"), variant: "destructive" }); }
  };

  const [deleting, setDeleting] = useState<VaultItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true); setDeleteError(null);
    try {
      await apiRequest("DELETE", "/api/vault/items", { id: deleting.id, url: deleting.url });
      setDeleting(null); setOpen(null);
      await queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/vault") });
    } catch (e) {
      const m = e instanceof Error ? e.message.replace(/^\d+:\s*/, "") : "";
      let text = m; try { text = JSON.parse(m).error || m; } catch { /* 不是 JSON 就照原文 */ }
      setDeleteError(text || tr("刪除失敗，請稍後再試。"));
    } finally { setDeleteBusy(false); }
  };

  const { data, isLoading, error } = useQuery<VaultResponse>({
    queryKey: [`/api/vault?kind=${kind}&page=${page}&pageSize=${PAGE_SIZE}`],
    // 全站預設 staleTime 是 Infinity：不加這兩行，剛做好的作品要重新整理才看得到。
    staleTime: 0,
    refetchOnMount: "always",
  });

  // 正在做的、最近沒做成功的。有東西在做時每 8 秒看一次；做好一件就重新讀作品清單。
  const { data: jobs } = useQuery<VaultJobs>({
    queryKey: ["/api/vault/jobs"],
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: q => (q.state.data?.running.length ? 8000 : false),
  });
  const runningCount = jobs?.running.length ?? 0;
  const lastRunning = useRef(0);
  useEffect(() => {
    if (runningCount < lastRunning.current) {
      queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/vault?") });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    }
    lastRunning.current = runningCount;
  }, [runningCount, queryClient]);

  const items = data?.items ?? [];
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast({ title: tr("已複製提示詞") }); }
    catch { toast({ title: tr("無法自動複製"), description: tr("請手動選取文字。"), variant: "destructive" }); }
  };
  const tab = (id: typeof kind, label: string) => (
    <button key={id} onClick={() => { setKind(id); setPage(1); }}
      className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${kind === id ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200 hover:border-indigo-300"}`}
      data-testid={`tab-vault-${id}`}>
      {label}
    </button>
  );

  return (
    <div className="min-h-screen bg-slate-50">
      <NavigationHeader />
      <main className="max-w-6xl mx-auto px-4 py-5 md:py-8">
        <div className="mb-5">
          <h1 className="hidden md:block text-2xl font-bold text-slate-900">{tr("作品庫")}</h1>
          <p className="text-sm text-slate-500 md:mt-1">{tr("你做過的圖片與影片都在這裡。點開可以下載、複製提示詞，或送去編輯。")}</p>
        </div>

        {jobs && (jobs.running.length > 0 || jobs.failed.length > 0) && (
          <section className="mb-5 space-y-3" data-testid="vault-jobs">
            {jobs.running.length > 0 && (
              <div className="bg-white border border-indigo-200 rounded-2xl p-4" data-testid="vault-jobs-running">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <i className="fas fa-spinner fa-spin text-indigo-500" />{tr("正在做的（{0}）", { 0: jobs.running.length })}
                </h2>
                <p className="text-sm text-slate-500 mt-1">{tr("做好會自動出現在下面，可以先去做別的事。")}</p>
                <ul className="mt-2 divide-y divide-slate-100">
                  {jobs.running.map(j => (
                    <li key={j.id} className="py-2.5 flex items-center gap-3">
                      <span className="shrink-0 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 text-sm font-semibold">{JOB_LABEL[j.source]}</span>
                      <span className="flex-1 min-w-0 truncate text-sm text-slate-600">{j.prompt}</span>
                      <span className="shrink-0 text-xs text-slate-400">{formatDate(j.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {jobs.failed.length > 0 && (
              <div className="bg-white border border-amber-200 rounded-2xl p-4" data-testid="vault-jobs-failed">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <i className="fas fa-circle-exclamation text-amber-500" />{tr("最近沒做成功的（{0}）", { 0: jobs.failed.length })}
                </h2>
                <p className="text-sm text-slate-500 mt-1">{tr("積分退回的紀錄可以在積分明細看到。")}</p>
                <ul className="mt-2 divide-y divide-slate-100">
                  {jobs.failed.map(j => (
                    <li key={j.id} className="py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 text-sm font-semibold">{JOB_LABEL[j.source]}</span>
                        <span className="flex-1 min-w-0 truncate text-sm text-slate-600">{j.prompt}</span>
                        <span className="shrink-0 text-xs text-slate-400">{formatDate(j.createdAt)}</span>
                      </div>
                      <p className="mt-1.5 text-sm text-slate-700">{j.message ? tr(j.message) : tr("這一件沒有做成功。")}</p>
                    </li>
                  ))}
                </ul>
                <Link href="/transactions"><span className="inline-block mt-2 text-sm font-semibold text-indigo-600 cursor-pointer">{tr("看積分明細")}</span></Link>
              </div>
            )}
          </section>
        )}

        <div className="flex gap-2 mb-5 flex-wrap">
          {tab("all", `${tr("全部")}${data ? ` ${data.counts.image + data.counts.video + (data.counts.model3d ?? 0)}` : ""}`)}
          {tab("image", `${tr("圖片")}${data ? ` ${data.counts.image}` : ""}`)}
          {tab("video", `${tr("影片")}${data ? ` ${data.counts.video}` : ""}`)}
          {(kind === "3d" || (data?.counts.model3d ?? 0) > 0) && tab("3d", `${tr("3D 模型")}${data ? ` ${data.counts.model3d ?? 0}` : ""}`)}
        </div>

        {isLoading ? (
          <p className="text-sm text-slate-400 text-center py-16">{tr("載入中…")}</p>
        ) : error ? (
          <p className="text-sm text-red-500 text-center py-16">{tr("作品庫讀取失敗，請稍後再試。")}</p>
        ) : items.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
            <i className="fas fa-photo-film text-3xl text-slate-300 mb-3" />
            <p className="text-sm text-slate-500">{tr("這裡還沒有作品。")}</p>
            <Link href="/"><span className="inline-block mt-4 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium cursor-pointer hover:bg-indigo-700">{tr("開始創作")}</span></Link>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5 sm:gap-3">
              {items.map(it => (
                <button key={it.id} onClick={() => setOpen(it)} className="relative aspect-square rounded-lg sm:rounded-xl overflow-hidden bg-slate-200 group" data-testid={`vault-item-${it.id}`}>
                  {it.kind === "3d"
                    ? (it.poster
                      ? <img src={thumbOf(it.poster)} onError={e => { if (!e.currentTarget.dataset.full) { e.currentTarget.dataset.full = "1"; e.currentTarget.src = it.poster!; } }} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                      : <span className="absolute inset-0 flex items-center justify-center text-slate-500"><i className="fas fa-cube text-2xl" /></span>)
                    : it.kind === "image"
                    ? <SensitiveGate on={it.sensitive} compact><img src={thumbOf(it.url)} onError={e => { if (!e.currentTarget.dataset.full) { e.currentTarget.dataset.full = "1"; e.currentTarget.src = it.url; } }} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover group-hover:scale-105 transition-transform" /></SensitiveGate>
                    : it.poster
                      ? <img src={thumbOf(it.poster)} onError={e => { if (!e.currentTarget.dataset.full) { e.currentTarget.dataset.full = "1"; e.currentTarget.src = it.poster!; } }} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                      : <VideoThumb url={it.url} />}
                  {it.kind === "video" && (
                    <span className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center"><i className="fas fa-play text-[0.5625rem]" /></span>
                  )}
                  {it.kind === "3d" && (
                    <span className="absolute top-1.5 right-1.5 px-1.5 h-6 rounded-full bg-black/60 text-white text-[0.625rem] font-bold flex items-center justify-center gap-1"><i className="fas fa-cube text-[0.5625rem]" />3D</span>
                  )}
                </button>
              ))}
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-center gap-3 mt-6">
                <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm disabled:opacity-40">{tr("上一頁")}</button>
                <span className="text-sm text-slate-600">{page} / {pages}</span>
                <button onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page >= pages} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm disabled:opacity-40">{tr("下一頁")}</button>
              </div>
            )}
          </>
        )}
      </main>

      {open && open.kind === "3d" && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-end md:items-center justify-center md:p-4" onClick={() => setOpen(null)}>
          <div className="bg-white w-full md:max-w-xl max-h-[92vh] overflow-auto rounded-t-3xl md:rounded-2xl p-5 space-y-4 pb-[calc(20px+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()} data-testid="vault-3d-detail">
            <div className="flex items-center justify-between">
              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 text-xs font-medium">{SOURCE_LABEL[open.source]}</span>
              <span className="text-xs text-slate-400">{formatDate(open.createdAt)}</span>
            </div>
            <Model3D urls={open.files?.length ? open.files : [open.url]} />
            <button onClick={() => setOpen(null)} className="w-full h-11 rounded-xl border border-slate-200 text-slate-700 text-sm font-medium">{tr("關閉")}</button>
          </div>
        </div>
      )}

      {open && open.kind !== "3d" && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-end md:items-center justify-center md:p-4" onClick={() => setOpen(null)}>
          <div className="bg-white w-full md:max-w-4xl max-h-[92vh] overflow-auto rounded-t-3xl md:rounded-2xl grid md:grid-cols-[1fr_300px]" onClick={e => e.stopPropagation()}>
            <div className="bg-slate-900 flex items-center justify-center min-h-[240px]">
              {open.kind === "image"
                ? <div className="max-w-full"><SensitiveGate on={open.sensitive}><img src={open.url} alt="" className="max-w-full max-h-[60vh] md:max-h-[85vh] object-contain" /></SensitiveGate></div>
                : <video src={open.url} poster={open.poster} controls playsInline className="max-w-full max-h-[60vh] md:max-h-[85vh]" />}
            </div>
            <div className="p-5 space-y-4 pb-[calc(20px+env(safe-area-inset-bottom))]">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-xs font-medium">{SOURCE_LABEL[open.source]}</span>
                <span className="text-xs text-slate-400">{formatDate(open.createdAt)}</span>
              </div>
              {open.prompt && (
                <div>
                  <p className="text-xs font-semibold text-slate-600 mb-1">{tr("提示詞")}</p>
                  <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-3 max-h-40 overflow-auto">{open.prompt}</p>
                </div>
              )}
              {!sendBack && (
                <div data-testid="vault-next-steps">
                  <p className="text-xs font-semibold text-slate-600 mb-1.5">{tr("下一步可以做什麼")}</p>
                  <div className="grid grid-cols-2 gap-2">
                    {open.kind === "image" && (
                      <>
                        <Link href={`/edit?image=${encodeURIComponent(open.url)}`}>
                          <span className="flex items-center justify-center gap-2 h-12 rounded-xl bg-indigo-600 text-white text-sm font-semibold cursor-pointer hover:bg-indigo-700" data-testid="button-vault-edit">
                            <i className="fas fa-wand-magic-sparkles text-xs" />{tr("再改一下")}
                          </span>
                        </Link>
                        {!open.sensitive && (
                          <Link href={`/create/video?mode=photo&image=${encodeURIComponent(open.url)}`}>
                            <span className="flex items-center justify-center gap-2 h-12 rounded-xl bg-indigo-600 text-white text-sm font-semibold cursor-pointer hover:bg-indigo-700" data-testid="button-vault-animate">
                              <i className="fas fa-film text-xs" />{tr("讓它動起來")}
                            </span>
                          </Link>
                        )}
                        {!open.sensitive && (
                          <Link href={`/avatar?image=${encodeURIComponent(open.url)}`}>
                            <span className="flex items-center justify-center gap-2 h-12 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold cursor-pointer" data-testid="button-vault-avatar">
                              <i className="fas fa-comment-dots text-xs" />{tr("做成數位人")}
                            </span>
                          </Link>
                        )}
                      </>
                    )}
                    {open.kind === "video" && open.source !== "finished" && (
                      <Link href={`/finish?source=${encodeURIComponent(open.generationId)}`}>
                        <span className="flex items-center justify-center gap-2 h-12 rounded-xl bg-indigo-600 text-white text-sm font-semibold cursor-pointer hover:bg-indigo-700" data-testid="button-vault-finish">
                          <i className="fas fa-clapperboard text-xs" />{tr("做成成片")}
                        </span>
                      </Link>
                    )}
                    {!open.sensitive && (
                      <button onClick={() => setPostOpen(v => !v)} className="flex items-center justify-center gap-2 h-12 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold" data-testid="button-vault-post">
                        <i className="fas fa-pen text-xs" />{tr("寫貼文")}
                      </button>
                    )}
                  </div>
                  {postOpen && (
                    <div className="mt-3 rounded-xl border border-slate-200 p-3 space-y-2" data-testid="vault-post-box">
                      <p className="text-xs text-slate-500">{tr("寫一句你想說的事，貼文會照這句寫；不寫也可以，會寫得比較短。只會寫字，不會幫你發出去。")}</p>
                      <textarea value={postNote} onChange={e => setPostNote(e.target.value.slice(0, 600))} rows={2} disabled={postBusy}
                        placeholder={tr("例如：這是我們店裡新出的手沖咖啡，週末買一送一")} className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" data-testid="input-vault-post-note" />
                      <div className="flex flex-wrap gap-1.5">
                        {([["share", tr("想讓人轉發")], ["follow", tr("想讓人追蹤")], ["sell", tr("想讓人來問")]] as const).map(([id, label]) => (
                          <button key={id} onClick={() => setPostGoal(id)} disabled={postBusy}
                            className={`px-3 h-9 rounded-full text-xs font-medium border ${postGoal === id ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600 border-slate-200"}`}>{label}</button>
                        ))}
                      </div>
                      <button onClick={writePost} disabled={postBusy} className="w-full h-11 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-50" data-testid="button-vault-post-write">
                        {postBusy ? tr("正在寫…") : draft ? tr("重寫一則") : tr("幫我寫（免費）")}
                      </button>
                      {postError && <p className="text-xs text-red-600">{postError}</p>}
                      {draft && (
                        <div className="space-y-2">
                          <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap bg-slate-50 border border-slate-200 rounded-lg p-3 max-h-60 overflow-auto" data-testid="text-vault-post">{draftText}</p>
                          <button onClick={() => copyText(draftText, tr("已複製貼文"))} className="w-full h-11 rounded-xl bg-indigo-600 text-white text-sm font-semibold" data-testid="button-vault-post-copy">{tr("複製貼文")}</button>
                          {draft.hooks.length > 0 && (
                            <div>
                              <p className="text-xs font-semibold text-slate-600 mb-1">{tr("第一行也可以換成")}</p>
                              <ul className="space-y-1">
                                {draft.hooks.map((h, i) => (
                                  <li key={i}><button onClick={() => copyText(h, tr("已複製"))} className="w-full text-left text-sm text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2 hover:border-indigo-300">{h}</button></li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                {sendBack && open.kind === "image" && (
                  <Link href={`/edit?image=${encodeURIComponent(open.url)}`}>
                    <span className="flex items-center justify-center gap-2 h-11 rounded-xl bg-indigo-600 text-white text-sm font-medium cursor-pointer hover:bg-indigo-700" data-testid="button-vault-edit">
                      <i className="fas fa-wand-magic-sparkles text-xs" />{tr("編輯")}
                    </span>
                  </Link>
                )}
                {sendBack && (
                  <button onClick={() => sendBack(open.url)} className="flex items-center justify-center gap-2 h-11 rounded-xl bg-slate-900 text-white text-sm font-medium hover:bg-slate-800" data-testid="button-vault-send-back">
                    <i className="fas fa-reply text-xs" />{tr("送回小鎮")}
                  </button>
                )}
                {!sendBack && !open.sensitive && (() => {
                  const post = postOf(open.url);
                  return post ? (
                    <Link href={`/wall/${post.id}`}>
                      <span className="flex items-center justify-center gap-2 h-11 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-medium cursor-pointer" data-testid="button-vault-view-post">
                        <i className="fas fa-globe text-xs" />{post.status === "approved" ? tr("已在作品牆") : post.status === "pending" ? tr("審核中") : tr("未通過審核")}
                      </span>
                    </Link>
                  ) : (
                    <button onClick={() => setPublishing(open)} className="flex items-center justify-center gap-2 h-11 rounded-xl bg-slate-900 text-white text-sm font-medium hover:bg-slate-800" data-testid="button-vault-publish">
                      <i className="fas fa-globe text-xs" />{tr("公開到作品牆")}
                    </button>
                  );
                })()}
                <a href={`/api/vault/download?url=${encodeURIComponent(open.url)}`} download data-testid="button-vault-download"
                  onClick={e => { if (open.kind === "image") { e.preventDefault(); saveImage(open.url, `aichuang-${open.id}.jpg`); } }}
                  className="flex items-center justify-center gap-2 h-11 rounded-xl border border-slate-200 text-slate-700 text-sm font-medium hover:border-indigo-300">
                  <i className="fas fa-download text-xs" />{tr("下載")}
                </a>
                {open.prompt && (
                  <button onClick={() => copy(open.prompt)} className="h-11 rounded-xl border border-slate-200 text-slate-700 text-sm font-medium hover:border-indigo-300">{tr("複製提示詞")}</button>
                )}
                <button onClick={() => setOpen(null)} className="h-11 rounded-xl text-slate-400 text-sm hover:text-slate-600">{tr("關閉")}</button>
                {!sendBack && (
                  <button onClick={() => { setDeleteError(null); setDeleting(open); }} className="col-span-2 flex items-center justify-center gap-2 h-11 rounded-xl border border-red-200 text-red-600 text-sm font-medium hover:bg-red-50" data-testid="button-vault-delete">
                    <i className="fas fa-trash text-xs" />{tr("刪除這件作品")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {deleting && (
        <div className="fixed inset-0 z-[70] bg-slate-900/60 flex items-end md:items-center justify-center md:p-4" onClick={() => !deleteBusy && setDeleting(null)}>
          <div className="bg-white w-full md:max-w-md rounded-t-3xl md:rounded-3xl p-5 pb-[calc(20px+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()} role="alertdialog" aria-modal="true">
            <h3 className="text-lg font-bold text-slate-900"><i className="fas fa-trash text-red-500 mr-2" />{tr("確定要刪除嗎？")}</h3>
            <p className="text-base text-slate-600 mt-2">{tr("刪除後這件作品會從作品庫消失，沒辦法復原，用掉的積分也不會退回。")}</p>
            {deleteError && <p className="text-sm text-red-600 mt-3" role="alert">{deleteError}</p>}
            <div className="grid grid-cols-2 gap-3 mt-5">
              <button onClick={() => setDeleting(null)} disabled={deleteBusy} className="h-12 rounded-xl border border-slate-200 text-slate-700 text-base font-medium">{tr("先不要")}</button>
              <button onClick={confirmDelete} disabled={deleteBusy} className="h-12 rounded-xl bg-red-600 text-white text-base font-bold disabled:opacity-60" data-testid="button-vault-delete-confirm">
                {deleteBusy ? tr("刪除中…") : tr("刪除")}
              </button>
            </div>
          </div>
        </div>
      )}

      {publishing && (
        <div className="fixed inset-0 z-[70] bg-slate-900/60 flex items-end md:items-center justify-center md:p-4" onClick={() => setPublishing(null)}>
          <div className="bg-white w-full md:max-w-md rounded-t-3xl md:rounded-3xl p-5 pb-[calc(20px+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()} data-testid="dialog-publish">
            <h3 className="text-lg font-bold text-slate-900"><i className="fas fa-globe text-indigo-500 mr-2" />{tr("公開到作品牆")}</h3>
            <p className="text-sm text-slate-600 mt-2">{tr("公開後所有人都看得到這件作品和你的使用者名稱。送出後要先經過審核，通過才會上牆；之後可以隨時取消公開。")}</p>
            <label className="block text-xs font-semibold text-slate-600 mt-4 mb-1">{tr("標題（可不填，最多 40 字）")}</label>
            <input value={title} onChange={e => setTitle(e.target.value)} maxLength={40} placeholder={tr("幫作品取個名字")}
              className="w-full min-h-11 px-3 border border-slate-200 rounded-xl text-sm" data-testid="input-publish-title" />
            {publishing.prompt && (
              <label className="flex items-start gap-2 mt-4 text-sm text-slate-800 cursor-pointer">
                <input type="checkbox" checked={showPrompt} onChange={e => setShowPrompt(e.target.checked)} className="mt-1 accent-indigo-600" data-testid="checkbox-publish-prompt" />
                <span>{tr("一起公開提示詞，讓別人可以「做同款」")}</span>
              </label>
            )}
            <p className="text-[0.6875rem] text-slate-400 mt-3">{tr("請不要公開含有他人肖像、個人資料或不適合公開的內容。")}</p>
            <div className="grid grid-cols-2 gap-2 mt-5">
              <button onClick={() => setPublishing(null)} className="h-11 rounded-xl border border-slate-200 text-sm text-slate-600">{tr("取消")}</button>
              <button onClick={publish} disabled={sending} className="h-11 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-40" data-testid="button-publish-confirm">
                {sending ? tr("送出中…") : tr("送出審核")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
