import { tr, trAsset } from "@/lib/i18n";
import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { NavigationHeader } from "./account";
import { REMIX_KEY } from "@/components/Showcase";
import { writeStored } from "@/lib/stored";
import {
  briefTopic, filterPromptFlows, filterPromptSnippets,
  type PromptCatalogItem, type PromptCategory, type PromptFlow, type PromptSnippet, type PromptUse,
} from "@shared/promptLibrary";

// 提示詞模板庫（/prompts）：所有會員都看得到有哪些分類與詞句（名稱＋開頭幾個字）；
// 全文、複製、「AI 幫我寫」和「拿去生成」要後台開通的帳號才能用（canUsePromptLibrary）。
// 詞句全文只在開通後才向伺服器拿（GET /api/prompt-library），沒開通的瀏覽器裡沒有全文。

type Catalog = {
  enabled: boolean;
  categories: PromptCategory[];
  items: PromptCatalogItem[];
  flows: { id: string; label: string; hint: string; uses: PromptUse[]; steps: number }[];
};
type Full = { snippets: PromptSnippet[]; flows?: PromptFlow[] };
type Written = { label: string; text: string };

const USES: { id: PromptUse; label: string; icon: string; hint: string }[] = [
  { id: "image", label: tr("做圖片"), icon: "fa-image", hint: tr("海報、商品圖、人像") },
  { id: "video", label: tr("做影片"), icon: "fa-clapperboard", hint: tr("短影片、廣告") },
  { id: "drama", label: tr("做 AI 劇"), icon: "fa-film", hint: tr("漫劇的分鏡畫面") },
];
// id 是送給 AI 的中文詞（不翻譯），label 是畫面上看到的字。
const FEELS = [
  { id: "清爽明亮", label: tr("清爽明亮") }, { id: "溫暖居家", label: tr("溫暖居家") }, { id: "高級質感", label: tr("高級質感") },
  { id: "可愛活潑", label: tr("可愛活潑") }, { id: "熱鬧喜氣", label: tr("熱鬧喜氣") }, { id: "復古懷舊", label: tr("復古懷舊") },
  { id: "專業可信", label: tr("專業可信") },
];
const FLOWS = "__flows";
const FIELD_MAX = 60;

function Locked({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-semibold text-amber-800 ${className}`}>
      <i className="fas fa-lock text-xs" aria-hidden="true" />{tr("開通後可用")}
    </span>
  );
}

export default function PromptLibraryPage() {
  const [, navigate] = useLocation();
  const [use, setUse] = useState<PromptUse>("image");
  const [cat, setCat] = useState("");
  const [q, setQ] = useState("");
  const [subject, setSubject] = useState("");
  const [place, setPlace] = useState("");
  const [action, setAction] = useState("");
  const [feel, setFeel] = useState("");
  const [extra, setExtra] = useState("");
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [written, setWritten] = useState<Written[]>([]);
  const [copied, setCopied] = useState("");

  const catalog = useQuery<Catalog>({
    queryKey: ["/api/prompt-library/catalog"],
    queryFn: async () => (await apiRequest("GET", "/api/prompt-library/catalog")).json(),
    staleTime: 10 * 60 * 1000,
  });
  const enabled = !!catalog.data?.enabled;
  const full = useQuery<Full>({
    queryKey: ["/api/prompt-library"],
    queryFn: async () => (await apiRequest("GET", "/api/prompt-library")).json(),
    enabled,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });

  const cats = useMemo(() => (catalog.data?.categories ?? []).filter(c => c.uses.includes(use)), [catalog.data, use]);
  const activeCat = cat === FLOWS || cats.some(c => c.id === cat) ? cat : cats[0]?.id ?? "";
  // 沒開通的人看目錄（preview 當 text）；開通的人看全文。
  const source: PromptSnippet[] = useMemo(
    () => (enabled && full.data ? full.data.snippets : (catalog.data?.items ?? []).map(i => ({ id: i.id, cat: i.cat, label: i.label, text: i.preview }))),
    [enabled, full.data, catalog.data],
  );
  const list = useMemo(
    () => (activeCat === FLOWS && !q.trim() ? [] : filterPromptSnippets(source, q.trim() ? { q, use } : { cat: activeCat, use })),
    [source, q, activeCat, use],
  );
  const flows = useMemo(() => filterPromptFlows(full.data?.flows ?? [], { use }), [full.data, use]);
  const flowTitles = useMemo(() => (catalog.data?.flows ?? []).filter(f => f.uses.includes(use)), [catalog.data, use]);
  const showFlows = activeCat === FLOWS && !q.trim();

  const topic = briefTopic(use, { subject, place, action, feel, extra });
  const canWrite = enabled && subject.trim().length >= 2 && !writing;

  const write = async () => {
    if (!canWrite) return;
    setWriting(true); setWriteError("");
    try {
      const body = await (await apiRequest("POST", "/api/prompt-library/compose", { topic, use })).json();
      setWritten(Array.isArray(body?.prompts) ? body.prompts : []);
    } catch {
      setWriteError(tr("這次沒有寫成功，請稍後再試。"));
    } finally {
      setWriting(false);
    }
  };
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); } catch { setCopied(""); }
  };
  // 帶著提示詞到生成頁：圖片走「做同款」的那把鑰匙，影片寫進影片草稿；AI 劇先複製，到那邊再貼。
  const send = async (id: string, text: string) => {
    if (use === "image") {
      try { window.sessionStorage.setItem(REMIX_KEY, text); } catch { /* 存不了就算了，還可以複製 */ }
      navigate("/create/image");
    } else if (use === "video") {
      writeStored("draft-video", text);
      navigate("/create/video");
    } else {
      await copy(id, text);
      navigate("/drama/new");
    }
  };
  const sendLabel = use === "image" ? tr("拿去做圖片") : use === "video" ? tr("拿去做影片") : tr("複製並去做 AI 劇");

  const actions = (id: string, text: string) => (
    <span className="mt-3 flex flex-wrap gap-2">
      <button type="button" onClick={() => send(id, text)}
        className="min-h-12 px-4 rounded-xl bg-indigo-600 text-white text-base font-semibold hover:bg-indigo-700" data-testid={`prompts-send-${id}`}>
        <i className="fas fa-arrow-right mr-2 text-sm" aria-hidden="true" />{sendLabel}
      </button>
      <button type="button" onClick={() => copy(id, text)}
        className="min-h-12 px-4 rounded-xl border border-slate-300 bg-white text-slate-800 text-base font-semibold hover:border-indigo-500" data-testid={`prompts-copy-${id}`}>
        <i className="fas fa-copy mr-2 text-sm" aria-hidden="true" />{copied === id ? tr("已複製") : tr("複製")}
      </button>
    </span>
  );
  const field = (id: string, label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <div>
      <label htmlFor={id} className="block text-base font-semibold text-slate-900 mb-1.5">{label}</label>
      <input id={id} value={value} onChange={e => set(e.target.value.slice(0, FIELD_MAX))} placeholder={placeholder}
        className="w-full min-h-12 rounded-xl border border-slate-300 px-3 text-lg" data-testid={id} />
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f8fafc]">
      <NavigationHeader />
      <div className="max-w-3xl mx-auto px-4 py-6 sm:py-8 space-y-6">
        <header>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">{tr("提示詞模板庫")}</h1>
          <p className="text-base text-slate-600 mt-2 leading-relaxed">{tr("不會寫提示詞沒關係。填幾個空格讓 AI 幫你寫，或直接挑一條現成的，按一下就帶去生成。")}</p>
        </header>

        {catalog.isLoading && <p className="text-base text-slate-600 py-10 text-center" role="status">{tr("載入中…")}</p>}
        {catalog.isError && <p className="text-base text-red-600 py-10 text-center" role="alert">{tr("模組庫暫時讀不到，請稍後再試。")}</p>}

        {catalog.data && !enabled && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4" role="note" data-testid="prompts-locked-note">
            <p className="text-lg font-bold text-amber-900"><i className="fas fa-lock mr-2 text-base" aria-hidden="true" />{tr("目前可以先逛逛")}</p>
            <p className="text-base text-amber-900 mt-1 leading-relaxed">{tr("你看得到這裡有哪些模板。開通之後，就能看全文、一鍵複製、請 AI 幫你寫，還能直接帶去生成。要開通請聯絡客服。")}</p>
          </div>
        )}

        {catalog.data && (
          <>
            <section aria-labelledby="prompts-step1">
              <h2 id="prompts-step1" className="text-xl font-bold text-slate-900 mb-3">{tr("第一步：你想做什麼？")}</h2>
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {USES.map(u => (
                  <button key={u.id} type="button" onClick={() => { setUse(u.id); setCat(""); setWritten([]); }} aria-pressed={use === u.id}
                    className={`min-h-24 rounded-2xl border-2 px-2 py-3 text-center ${use === u.id ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-200 bg-white text-slate-800"}`}
                    data-testid={`prompts-use-${u.id}`}>
                    <i className={`fas ${u.icon} text-2xl`} aria-hidden="true" />
                    <span className="block text-lg font-bold mt-1.5">{u.label}</span>
                    <span className="block text-sm text-slate-600 mt-0.5">{u.hint}</span>
                  </button>
                ))}
              </div>
            </section>

            <section aria-labelledby="prompts-step2" className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <h2 id="prompts-step2" className="text-xl font-bold text-slate-900">{tr("第二步：填空，AI 幫你寫")}</h2>
                {!enabled && <Locked />}
              </div>
              <p className="text-base text-slate-600 mb-4">{tr("只有第一格一定要填，其他想到再填。免費。")}</p>
              <div className="space-y-4">
                {field("prompts-subject", tr("主角或商品是什麼？"), subject, setSubject, tr("例如：手工皂、我家的柴犬、穿旗袍的阿姨"))}
                {field("prompts-place", tr("在哪裡？"), place, setPlace, tr("例如：廚房、公園、夜市"))}
                {field("prompts-action", tr("在做什麼？"), action, setAction, tr("例如：拿在手上給鏡頭看、慢慢走過來"))}
                <div>
                  <p className="text-base font-semibold text-slate-900 mb-1.5">{tr("想要什麼感覺？")}</p>
                  <div className="flex flex-wrap gap-2">
                    {FEELS.map(f => (
                      <button key={f.id} type="button" onClick={() => setFeel(feel === f.id ? "" : f.id)} aria-pressed={feel === f.id}
                        className={`min-h-12 px-4 rounded-full border text-base font-semibold ${feel === f.id ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-300 text-slate-800"}`}
                        data-testid={`prompts-feel-${f.id}`}>{f.label}</button>
                    ))}
                  </div>
                </div>
                {field("prompts-extra", tr("還有什麼要求？"), extra, setExtra, tr("例如：要留空位放標題、不要有人"))}
                <button type="button" onClick={write} disabled={!canWrite}
                  className="w-full min-h-14 rounded-xl bg-indigo-600 text-white text-lg font-bold disabled:opacity-50" data-testid="prompts-write">
                  <i className="fas fa-wand-magic-sparkles mr-2" aria-hidden="true" />
                  {writing ? tr("正在寫，大約十秒…") : written.length ? tr("再寫三條") : tr("幫我寫三條")}
                </button>
                {!enabled && <p className="text-base text-amber-900">{tr("這個功能開通後才能用。")}</p>}
                {writeError && <p className="text-base text-red-600" role="alert">{writeError}</p>}
                {written.map((w, i) => (
                  <div key={`${i}-${w.label}`} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4" data-testid={`prompts-written-${i}`}>
                    <p className="text-lg font-bold text-slate-900">{w.label}</p>
                    <p className="text-base text-slate-800 mt-1.5 leading-relaxed">{w.text}</p>
                    {actions(`w${i}`, w.text)}
                  </div>
                ))}
              </div>
            </section>

            <section aria-labelledby="prompts-step3">
              <h2 id="prompts-step3" className="text-xl font-bold text-slate-900 mb-1">{tr("或是：直接挑現成的")}</h2>
              <p className="text-base text-slate-600 mb-3">{tr("共 {0} 條，照分類找，或用搜尋。", { 0: (catalog.data.items ?? []).length })}</p>
              <label htmlFor="prompts-search" className="sr-only">{tr("搜尋詞句")}</label>
              <input id="prompts-search" value={q} onChange={e => setQ(e.target.value)} placeholder={tr("搜尋詞句，例如：推近、微笑、九宮格")}
                className="w-full min-h-12 rounded-xl border border-slate-300 px-3 text-lg mb-3" data-testid="prompts-search" />
              {!q.trim() && (
                <div className="flex flex-wrap gap-2 mb-3">
                  {cats.map(c => (
                    <button key={c.id} type="button" onClick={() => setCat(c.id)} aria-pressed={activeCat === c.id}
                      className={`min-h-12 px-4 rounded-full border text-base font-semibold ${activeCat === c.id ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-300 text-slate-800"}`}
                      data-testid={`prompts-cat-${c.id}`}>{tr(c.label)}</button>
                  ))}
                  {flowTitles.length > 0 && (
                    <button type="button" onClick={() => setCat(FLOWS)} aria-pressed={activeCat === FLOWS}
                      className={`min-h-12 px-4 rounded-full border text-base font-semibold ${activeCat === FLOWS ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-indigo-300 text-indigo-700"}`}
                      data-testid="prompts-cat-flows"><i className="fas fa-list-ol mr-1.5 text-sm" aria-hidden="true" />{tr("現成流程")}</button>
                  )}
                </div>
              )}
              {!q.trim() && !showFlows && cats.find(c => c.id === activeCat)?.hint && <p className="text-base text-slate-600 mb-3">{tr(cats.find(c => c.id === activeCat)!.hint)}</p>}
              {enabled && full.isLoading && <p className="text-base text-slate-600 py-6 text-center" role="status">{tr("載入中…")}</p>}
              <div className="space-y-3">
                {showFlows && (enabled ? flows : []).map(f => (
                  <div key={f.id} className="rounded-xl border border-slate-200 bg-white p-4" data-testid={`prompts-flow-${f.id}`}>
                    <p className="text-lg font-bold text-slate-900">{trAsset(f.label)}</p>
                    <p className="text-base text-slate-600 mt-0.5">{f.hint}</p>
                    <ol className="mt-2 space-y-1.5 list-decimal pl-6 text-base text-slate-800 leading-relaxed">
                      {f.steps.map(st => <li key={st.title}><span className="font-semibold">{st.title}</span>：{st.how}</li>)}
                    </ol>
                    {f.template && actions(f.id, f.template)}
                  </div>
                ))}
                {showFlows && !enabled && flowTitles.map(f => (
                  <div key={f.id} className="rounded-xl border border-slate-200 bg-white p-4" data-testid={`prompts-flow-${f.id}`}>
                    <p className="text-lg font-bold text-slate-900">{trAsset(f.label)}</p>
                    <p className="text-base text-slate-600 mt-0.5">{f.hint}</p>
                    <p className="text-base text-slate-600 mt-2">{tr("共 {0} 個步驟", { 0: f.steps })}　<Locked /></p>
                  </div>
                ))}
                {!showFlows && list.length === 0 && !full.isLoading && <p className="text-base text-slate-500 py-6 text-center">{tr("找不到符合的詞句，換個關鍵字試試。")}</p>}
                {!showFlows && list.map(p => (
                  <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-4" data-testid={`prompts-item-${p.id}`}>
                    <p className="text-lg font-bold text-slate-900">{trAsset(p.label)}</p>
                    <p className="text-base text-slate-700 mt-1.5 leading-relaxed">{p.text}</p>
                    {enabled ? actions(p.id, p.text) : <Locked className="mt-2" />}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
