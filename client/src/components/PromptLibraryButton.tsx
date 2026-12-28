import { tr, trAsset } from "@/lib/i18n";
import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useUser } from "@/hooks/use-user";
import { PROMPT_CATEGORIES, appendSnippet, filterPromptFlows, filterPromptSnippets, type PromptDoc, type PromptDocInfo, type PromptFlow, type PromptSnippet, type PromptUse } from "@shared/promptLibrary";

// 「加詞句」按鈕：打開提示詞模組庫，點一條就接在旁邊輸入框的內容後面（免費）。
// 只有後台開通的帳號（或 AI 大學會員、管理員）看得到；詞句打開時才向伺服器拿，沒開通的拿不到。
//   use  這個輸入框是做圖（image）、做影片（video）還是漫劇（drama），只列出用得上的分類。
//   max  輸入框的字數上限；加了會超過就不加，並提示。
const FLOWS = "__flows";
const DOCS = "__docs";
const AI = "__ai";
const TOPIC_MAX = 300;

export function PromptLibraryButton({ value, onChange, use, max, disabled, className = "", testId }: {
  value: string;
  onChange: (next: string) => void;
  use: PromptUse;
  max?: number;
  disabled?: boolean;
  className?: string;
  testId?: string;
}) {
  const cats = useMemo(() => PROMPT_CATEGORIES.filter(c => c.uses.includes(use)), [use]);
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState(AI);
  const [topic, setTopic] = useState("");
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [written, setWritten] = useState<{ label: string; text: string }[]>([]);
  const [q, setQ] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const [full, setFull] = useState(false);

  const { user } = useUser();
  const allowed = !!user?.promptLibrary;
  const { data, isLoading, isError } = useQuery<{ snippets: PromptSnippet[]; flows?: PromptFlow[]; docs?: PromptDocInfo[] }>({
    queryKey: ["/api/prompt-library"],
    queryFn: async () => (await apiRequest("GET", "/api/prompt-library")).json(),
    enabled: allowed && open,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const list = useMemo(() => filterPromptSnippets(data?.snippets ?? [], q.trim() ? { q, use } : { cat, use }), [data, q, cat, use]);
  const flows = useMemo(() => filterPromptFlows(data?.flows ?? [], { q: q.trim() || undefined, use }), [data, q, use]);
  const showAi = cat === AI && !q.trim();
  const showFlows = cat === FLOWS && !q.trim();
  const showDocs = cat === DOCS && !q.trim();
  const [docId, setDocId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { data: doc, isLoading: docLoading } = useQuery<PromptDoc>({
    queryKey: ["/api/prompt-library/docs", docId],
    queryFn: async () => (await apiRequest("GET", `/api/prompt-library/docs/${docId}`)).json(),
    enabled: allowed && open && !!docId,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const copyDoc = async () => {
    if (!doc) return;
    try { await navigator.clipboard.writeText(doc.text); setCopied(true); } catch { setCopied(false); }
  };
  const write = async () => {
    const t = topic.trim();
    if (t.length < 2 || writing) return;
    setWriting(true); setWriteError("");
    try {
      const body = await (await apiRequest("POST", "/api/prompt-library/compose", { topic: t, use })).json();
      setWritten(Array.isArray(body?.prompts) ? body.prompts : []);
    } catch {
      setWriteError(tr("這次沒有寫成功，請稍後再試。"));
    } finally {
      setWriting(false);
    }
  };
  const catHint = cats.find(c => c.id === cat)?.hint ?? "";
  const hint = showAi ? tr("寫一句你想做什麼，AI 會照模組庫的寫法幫你寫三條提示詞，挑一條放進輸入框。免費。") : showDocs ? tr("複製後貼給 AI，把【】換成自己的內容，它會照範本幫你寫。前面是本站的繁體範本，後面是公開來源的原文（多為簡體中文）。") : showFlows ? tr("照步驟做；有範本的可以直接放進輸入框，再把【】換成自己的內容。") : catHint ? tr(catHint) : "";

  const pick = (id: string, text: string) => {
    const next = appendSnippet(value, text, max);
    if (next === value) { setFull(true); return; }
    setFull(false);
    onChange(next);
    setAdded(a => [...a, id]);
  };

  if (!allowed) return null;

  return (
    <>
      <button type="button" disabled={disabled} onClick={() => { setOpen(true); setAdded([]); setFull(false); }}
        className={`inline-flex items-center gap-1.5 min-h-9 px-3 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:border-indigo-500 hover:text-indigo-700 disabled:opacity-50 ${className}`}
        data-testid={testId ?? "button-prompt-library"}>
        <i className="fas fa-book-open text-xs" aria-hidden="true" />{tr("加詞句")}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col gap-3 p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>{tr("提示詞模組庫")}</DialogTitle>
          </DialogHeader>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={tr("搜尋詞句，例如：推近、微笑、九宮格")}
            className="w-full min-h-11 rounded-xl border border-slate-300 px-3 text-base" data-testid="prompt-library-search" />
          {!q.trim() && (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setCat(AI)} aria-pressed={cat === AI}
                className={`min-h-10 px-3 rounded-full border text-sm font-semibold ${cat === AI ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-indigo-300 text-indigo-700"}`}
                data-testid="prompt-library-cat-ai"><i className="fas fa-wand-magic-sparkles mr-1.5 text-xs" aria-hidden="true" />{tr("AI 幫我寫")}</button>
              {cats.map(c => (
                <button key={c.id} type="button" onClick={() => setCat(c.id)} aria-pressed={cat === c.id}
                  className={`min-h-10 px-3 rounded-full border text-sm font-medium ${cat === c.id ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-300 text-slate-700"}`}
                  data-testid={`prompt-library-cat-${c.id}`}>{tr(c.label)}</button>
              ))}
              <button type="button" onClick={() => setCat(FLOWS)} aria-pressed={cat === FLOWS}
                className={`min-h-10 px-3 rounded-full border text-sm font-medium ${cat === FLOWS ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-indigo-300 text-indigo-700"}`}
                data-testid="prompt-library-cat-flows"><i className="fas fa-list-ol mr-1.5 text-xs" aria-hidden="true" />{tr("現成流程")}</button>
              {use !== "image" && (
                <button type="button" onClick={() => { setCat(DOCS); setDocId(null); }} aria-pressed={cat === DOCS}
                  className={`min-h-10 px-3 rounded-full border text-sm font-medium ${cat === DOCS ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-indigo-300 text-indigo-700"}`}
                  data-testid="prompt-library-cat-docs"><i className="fas fa-file-lines mr-1.5 text-xs" aria-hidden="true" />{tr("完整範本")}</button>
              )}
            </div>
          )}
          {!q.trim() && hint && <p className="text-sm text-slate-600">{hint}</p>}
          {full && <p className="text-sm text-red-600" role="alert">{tr("字數已經到上限，這一條加不進去。")}</p>}
          <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 space-y-2">
            {isLoading && <p className="text-sm text-slate-600 py-6 text-center" role="status">{tr("載入中…")}</p>}
            {isError && <p className="text-sm text-red-600 py-6 text-center" role="alert">{tr("模組庫暫時讀不到，請稍後再試。")}</p>}
            {showAi && (
              <div className="space-y-2" data-testid="prompt-library-ai">
                <label htmlFor="prompt-library-topic" className="block text-sm font-semibold text-slate-900">{tr("你想做什麼？")}</label>
                <textarea id="prompt-library-topic" value={topic} onChange={e => setTopic(e.target.value.slice(0, TOPIC_MAX))} rows={3}
                  placeholder={use === "image" ? tr("例如：我賣手工皂，要一張清爽的商品主圖") : tr("例如：我賣手工皂，要一支 10 秒的廣告")}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-base" data-testid="prompt-library-topic" />
                <button type="button" onClick={write} disabled={writing || topic.trim().length < 2}
                  className="w-full min-h-11 rounded-xl bg-indigo-600 text-white text-base font-semibold disabled:opacity-50" data-testid="prompt-library-write">
                  {writing ? tr("正在寫，大約十秒…") : written.length ? tr("再寫三條") : tr("幫我寫三條")}
                </button>
                {writeError && <p className="text-sm text-red-600" role="alert">{writeError}</p>}
                {written.map((w, i) => (
                  <button key={`${i}-${w.label}`} type="button" onClick={() => pick(`ai-${i}-${w.text.length}`, w.text)}
                    className="w-full text-left rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
                    data-testid={`prompt-library-written-${i}`}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-base font-semibold text-slate-900">{w.label}</span>
                      <span className="text-xs font-semibold text-indigo-700 whitespace-nowrap">{added.includes(`ai-${i}-${w.text.length}`) ? tr("已加入") : tr("放進輸入框")}</span>
                    </span>
                    <span className="block text-sm text-slate-600 mt-1 leading-relaxed">{w.text}</span>
                  </button>
                ))}
              </div>
            )}
            {showDocs && !docId && (data?.docs ?? []).map(d => (
              <button key={d.id} type="button" onClick={() => { setDocId(d.id); setCopied(false); }}
                className="w-full text-left rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
                data-testid={`prompt-library-doc-${d.id}`}>
                <span className="block text-base font-semibold text-slate-900">{d.title}</span>
                <span className="block text-sm text-slate-600 mt-1 leading-relaxed">{d.summary}</span>
                <span className="block text-xs text-slate-500 mt-1.5">{tr("來源：{0}（{1}）", { 0: d.source, 1: d.license })}</span>
              </button>
            ))}
            {showDocs && docId && (
              <div data-testid="prompt-library-doc-view">
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <button type="button" onClick={() => setDocId(null)} className="min-h-10 px-3 rounded-lg border border-slate-300 text-sm font-medium text-slate-700">
                    <i className="fas fa-arrow-left mr-1.5 text-xs" aria-hidden="true" />{tr("回清單")}
                  </button>
                  <button type="button" onClick={copyDoc} disabled={!doc} className="min-h-10 px-3 rounded-lg bg-indigo-600 text-white text-sm font-semibold disabled:opacity-50" data-testid="prompt-library-doc-copy">
                    <i className="fas fa-copy mr-1.5 text-xs" aria-hidden="true" />{copied ? tr("已複製") : tr("複製全文")}
                  </button>
                </div>
                {docLoading && <p className="text-sm text-slate-600 py-6 text-center" role="status">{tr("載入中…")}</p>}
                {doc && (
                  <>
                    <p className="text-base font-semibold text-slate-900">{doc.title}</p>
                    <p className="text-xs text-slate-500 mt-1 mb-2">
                      {tr("來源：{0}（{1}）", { 0: doc.source, 1: doc.license })}{" "}
                      {doc.url && <a href={doc.url} target="_blank" rel="noopener noreferrer" className="underline text-indigo-700">{tr("原始頁面")}</a>}
                    </p>
                    <pre className="whitespace-pre-wrap break-words text-sm text-slate-800 leading-relaxed bg-slate-50 border border-slate-200 rounded-xl p-3 font-sans">{doc.text}</pre>
                  </>
                )}
              </div>
            )}
            {showFlows && flows.map(f => (
              <div key={f.id} className="rounded-xl border border-slate-200 bg-white p-3" data-testid={`prompt-library-flow-${f.id}`}>
                <p className="text-base font-semibold text-slate-900">{trAsset(f.label)}</p>
                <p className="text-sm text-slate-600 mt-0.5">{f.hint}</p>
                <ol className="mt-2 space-y-1.5 list-decimal pl-5 text-sm text-slate-700 leading-relaxed">
                  {f.steps.map(st => <li key={st.title}><span className="font-semibold text-slate-900">{st.title}</span>：{st.how}</li>)}
                </ol>
                {f.template && (
                  <button type="button" onClick={() => pick(f.id, f.template!)}
                    className="mt-3 min-h-10 px-3 rounded-lg border border-indigo-600 text-indigo-700 text-sm font-semibold"
                    data-testid={`prompt-library-flow-use-${f.id}`}>
                    {added.includes(f.id) ? tr("已加入") : tr("把範本放進輸入框")}
                  </button>
                )}
              </div>
            ))}
            {!showAi && !showFlows && !showDocs && !isLoading && !isError && list.length === 0 && <p className="text-sm text-slate-500 py-6 text-center">{tr("找不到符合的詞句，換個關鍵字試試。")}</p>}
            {!showAi && !showFlows && !showDocs && list.map(p => (
              <button key={p.id} type="button" onClick={() => pick(p.id, p.text)}
                className="w-full text-left rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
                data-testid={`prompt-library-item-${p.id}`}>
                <span className="flex items-center justify-between gap-2">
                  <span className="text-base font-semibold text-slate-900">{trAsset(p.label)}</span>
                  {added.includes(p.id) && <span className="text-xs font-semibold text-emerald-700 whitespace-nowrap"><i className="fas fa-check mr-1" aria-hidden="true" />{tr("已加入")}</span>}
                </span>
                <span className="block text-sm text-slate-600 mt-1 leading-relaxed">{p.text}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setOpen(false)} className="min-h-11 rounded-xl bg-indigo-600 text-white text-base font-semibold" data-testid="prompt-library-done">
            {added.length ? tr("完成（已加入 {0} 條）", { 0: added.length }) : tr("關閉")}
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}
