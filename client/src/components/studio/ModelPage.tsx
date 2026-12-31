import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { dateLocale, tr, trServer } from "@/lib/i18n";
import { SensitiveGate } from "@/components/SensitiveGate";
import { Model3D } from "@/components/Model3D";
import {
  Code, Cover, FeatureBadge, JobStatus, money, netCharge, postJson, studioFetch, unitLabel, useCopy,
  type Currency, type Job, type ModelDetail, type Param, type Quote, type Status, type Usage,
} from "./shared";
import { buildInput, fieldKind, formOrder, initialForm, isMain, paramLabel, visibleParams, type FormState, type FormValue } from "./params";

// 開發者 STUDIO 的單一模型頁：試用（左邊填、右邊看成品）、API 範例、這個模型的紀錄。

type Tab = "try" | "api" | "history";
const isOpen = (j: Job) => j.status === "queued" || j.status === "processing";
const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const inputCls = "w-full text-base md:text-sm px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-900";

/* ───────── 表單 ───────── */

function ImageField({ id, multi, value, onChange }: { id: string; multi: boolean; value: string[]; onChange: (v: string[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const latest = useRef(value);
  latest.current = value;
  const add = (u: string) => { const next = multi ? [...latest.current, u] : [u]; latest.current = next; onChange(next); };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true); setError(null);
    try {
      for (const file of Array.from(files).slice(0, multi ? 10 : 1)) {
        if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error(tr("只接受 JPG、PNG、WEBP 圖片。"));
        if (file.size > 10 * 1024 * 1024) throw new Error(tr("圖片太大：單檔上限 10 MB。"));
        add((await studioFetch<{ url: string }>("/api/developer/uploads", { method: "POST", headers: { "Content-Type": file.type }, body: file })).url);
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const addUrl = () => {
    const u = url.trim();
    if (!/^https:\/\/\S+$/i.test(u)) { setError(tr("請填 https 開頭的網址。")); return; }
    setError(null); setUrl(""); add(u);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {value.map((u, i) => (
          <div key={`${u}-${i}`} className="relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
            <img src={u} alt={tr("參考圖 {0}", { 0: i + 1 })} className="w-full h-full object-cover" />
            <button type="button" onClick={() => onChange(value.filter((_, n) => n !== i))} aria-label={tr("移除")} className="absolute top-0 right-0 w-8 h-8 bg-slate-950/70 text-white text-xs rounded-bl-xl"><i className="fas fa-xmark" /></button>
          </div>
        ))}
        {(multi || value.length === 0) && (
          <label className="w-20 h-20 rounded-xl border-2 border-dashed border-slate-300 text-slate-600 flex flex-col items-center justify-center gap-1 text-xs cursor-pointer hover:border-indigo-400 focus-within:border-indigo-500">
            <i className={`fas ${busy ? "fa-spinner fa-spin" : "fa-arrow-up-from-bracket"}`} />{busy ? tr("上傳中") : tr("上傳")}
            <input id={id} type="file" accept="image/jpeg,image/png,image/webp" multiple={multi} disabled={busy} className="sr-only" onChange={e => { void upload(e.target.files); e.target.value = ""; }} />
          </label>
        )}
      </div>
      {(multi || value.length === 0) && (
        <div className="flex gap-2">
          <input value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addUrl(); } }} placeholder={tr("或貼上圖片網址")} aria-label={tr("或貼上圖片網址")} className={inputCls} />
          <button type="button" onClick={addUrl} disabled={!url.trim()} className="px-3 rounded-xl border border-slate-200 text-sm text-slate-800 disabled:opacity-40 whitespace-nowrap">{tr("加入")}</button>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

function Field({ p, value, onChange }: { p: Param; value: FormValue; onChange: (v: FormValue) => void }) {
  const kind = fieldKind(p);
  const id = `param-${p.name}`;
  const text = typeof value === "string" ? value : "";
  const list = Array.isArray(value) ? value : [];
  const label = (
    <label htmlFor={id} className="block text-sm font-medium text-slate-900">
      {paramLabel(p.name) ?? p.name}{p.required && <span className="ml-1 text-red-600" aria-label={tr("必填")}>*</span>}
      {paramLabel(p.name) && <code className="ml-2 text-xs font-normal text-slate-500">{p.name}</code>}
    </label>
  );
  const help = p.description ? <p className="text-xs text-slate-500 leading-relaxed line-clamp-3" title={p.description}>{p.description}</p> : null;
  if (kind === "toggle") {
    return (
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">{label}{help}</div>
        <button id={id} type="button" role="switch" aria-checked={value === true} aria-label={paramLabel(p.name) ?? p.name} onClick={() => onChange(value !== true)}
          className={`relative w-12 h-7 rounded-full shrink-0 transition-colors ${value === true ? "bg-indigo-600" : "bg-slate-300"}`}>
          <span className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${value === true ? "translate-x-5" : ""}`} />
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {label}
      {kind === "textarea" ? <textarea id={id} rows={4} value={text} onChange={e => onChange(e.target.value)} className={inputCls} />
        : kind === "json" || kind === "list" ? <textarea id={id} rows={3} value={text} onChange={e => onChange(e.target.value)} placeholder={kind === "json" ? tr("JSON 格式") : tr("一行一個")} className={`${inputCls} font-mono`} />
        : kind === "select" ? (
          <select id={id} value={text} onChange={e => onChange(e.target.value)} className={inputCls}>
            {!p.required && p.default === undefined && <option value="">{tr("不指定")}</option>}
            {p.enum!.map(e => <option key={String(e)} value={String(e)}>{String(e)}</option>)}
          </select>
        )
        : kind === "number" ? <input id={id} type="number" inputMode="decimal" step={p.type === "integer" ? 1 : "any"} min={p.minimum} max={p.maximum} value={text} onChange={e => onChange(e.target.value)} className={inputCls} />
        : kind === "image" ? <ImageField id={id} multi={false} value={text ? [text] : []} onChange={v => onChange(v[0] ?? "")} />
        : kind === "images" ? <ImageField id={id} multi value={list} onChange={onChange} />
        : kind === "urls" ? <textarea id={id} rows={2} value={list.join("\n")} onChange={e => onChange(e.target.value.split("\n"))} placeholder={tr("https 網址，一行一個")} className={inputCls} />
        : <input id={id} value={text} onChange={e => onChange(e.target.value)} placeholder={kind === "url" ? "https://" : ""} className={inputCls} />}
      {help}
    </div>
  );
}

/* ───────── 成品 ───────── */

/** 能用黃金專區規則的帳號，成品和黃金專區一樣先模糊。狀態還沒回來前也先模糊。 */
function useBlurOutputs() {
  const { data } = useQuery<Status>({ queryKey: ["/api/developer/status"], queryFn: () => studioFetch<Status>("/api/developer/status") });
  return data?.blur_outputs ?? true;
}

function Outputs({ job, currency }: { job: Job | null; currency: Currency }) {
  const blur = useBlurOutputs();
  if (!job) {
    return (
      <div className="h-full min-h-[18rem] flex flex-col items-center justify-center text-center px-6">
        <i className="fas fa-photo-film text-5xl text-slate-300" />
        <p className="text-base font-semibold text-slate-800 mt-5">{tr("成品會出現在這裡")}</p>
        <p className="text-sm text-slate-500 mt-1.5">{tr("填好左邊的內容，看過價格再按生成。")}</p>
      </div>
    );
  }
  if (isOpen(job)) {
    return (
      <div className="h-full min-h-[18rem] flex flex-col items-center justify-center text-center px-6" role="status" data-testid="studio-running">
        <i className="fas fa-spinner fa-spin text-4xl text-indigo-500 motion-reduce:animate-none" />
        <p className="text-base font-semibold text-slate-800 mt-5">{tr("生成中")}</p>
        <p className="text-sm text-slate-500 mt-1.5">{job.type === "video" ? tr("影片通常要幾分鐘。離開這一頁也會繼續做，回來就看得到。") : job.type === "3d" ? tr("3D 模型通常要幾分鐘。離開這一頁也會繼續做，回來就看得到。") : tr("離開這一頁也會繼續做，回來就看得到。")}</p>
      </div>
    );
  }
  if (job.status === "failed") {
    return (
      <div className="h-full min-h-[18rem] flex flex-col items-center justify-center text-center px-6" role="alert" data-testid="studio-failed">
        <i className="fas fa-circle-exclamation text-4xl text-red-500" />
        <p className="text-base font-semibold text-slate-800 mt-5">{tr("這次沒有成功")}</p>
        <p className="text-sm text-slate-600 mt-1.5">{trServer(job.error ?? "")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-4" data-testid="studio-outputs">
      {job.type === "3d" && <Model3D urls={job.outputs} />}
      {job.type !== "3d" && job.outputs.map((u, i) => (
        <figure key={u} className="space-y-2">
          {job.type === "audio" ? <audio src={u} controls className="w-full" /> : (
            <div className="rounded-2xl overflow-hidden"><SensitiveGate on={blur}>
              {job.type === "video" ? <video src={u} controls playsInline className="w-full max-h-[70vh] rounded-2xl bg-slate-950" />
                : <img src={u} alt={tr("成品 {0}", { 0: i + 1 })} className="w-full max-h-[70vh] object-contain rounded-2xl bg-slate-100" />}
            </SensitiveGate></div>
          )}
          <a href={u} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-sm font-medium px-4 py-2 rounded-xl border border-slate-200 text-slate-800"><i className="fas fa-up-right-from-square text-xs" />{tr("開啟原檔")}</a>
        </figure>
      ))}
      <p className="text-sm text-slate-600">{tr("這次花了 {0}", { 0: money(netCharge(job), currency) })}</p>
    </div>
  );
}

/* ───────── 試用 ───────── */

function TryPanel({ model, currency, enabled, enablePanel }: { model: ModelDetail; currency: Currency; enabled: boolean; enablePanel: React.ReactNode }) {
  const queryClient = useQueryClient();
  const params = useMemo(() => formOrder(visibleParams(model.params)), [model.params]);
  const [form, setForm] = useState<FormState>(() => initialForm(model.params));
  const [more, setMore] = useState(false);
  const [showEnable, setShowEnable] = useState(false);
  const { input, missing, problem } = useMemo(() => buildInput(model.params, form), [model.params, form]);
  const key = JSON.stringify(input);
  const complete = missing.length === 0 && !problem;

  // 報價：停手 0.9 秒後自動算一次；內容改了，舊價格就作廢。
  const [quote, setQuote] = useState<{ key: string; value: Quote } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setQuoteError(null);
    if (!enabled || !complete) return;
    let live = true;
    const t = setTimeout(() => {
      postJson<Quote>("/api/developer/quote", { model: model.id, input: JSON.parse(key) })
        .then(value => { if (live) setQuote({ key, value }); })
        .catch(e => { if (live) setQuoteError((e as Error).message); });
    }, 900);
    return () => { live = false; clearTimeout(t); };
  }, [key, complete, enabled, model.id, attempt]);
  const current = complete && quote?.key === key ? quote.value : null;

  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const started = useRef(false);
  const request = useRef<{ key: string; id: string } | null>(null);

  // 上次離開時還在做的，回來接著看。
  const { data: usage } = useQuery<Usage>({ queryKey: ["/api/developer/usage"], queryFn: () => studioFetch<Usage>("/api/developer/usage"), enabled });
  useEffect(() => {
    if (job || started.current) return;
    const open = usage?.jobs.find(j => j.model === model.id && isOpen(j));
    if (open) setJob(open);
  }, [usage, job, model.id]);

  // 用量、紀錄和右上角的積分餘額。
  const refresh = () => { for (const k of ["/api/developer/usage", "/api/auth/me"]) void queryClient.invalidateQueries({ queryKey: [k] }); };

  const jobId = job && isOpen(job) ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    let live = true;
    const t = setInterval(() => {
      studioFetch<Job>(`/api/developer/generations/${jobId}`).then(next => {
        if (!live) return;
        setJob(next);
        if (!isOpen(next)) { refresh(); setAttempt(n => n + 1); }
      }).catch(() => { /* 斷線就等下一次 */ });
    }, 4000);
    return () => { live = false; clearInterval(t); };
  }, [jobId, queryClient]);

  const run = async () => {
    if (!enabled) { setShowEnable(true); return; }
    if (!current || started.current) return;
    started.current = true;
    setStarting(true); setStartError(null);
    // 同一份內容沒送成功再按一次，用同一個代號，伺服器不會重複扣款。
    if (request.current?.key !== key) request.current = { key, id: newId() };
    try {
      const next = await postJson<Job>("/api/developer/generations", { model: model.id, input, max_credits: current.hold.credits, request_id: request.current.id });
      request.current = null;
      setJob(next);
      refresh();
      if (window.innerWidth < 1024) document.getElementById("studio-output")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      // 伺服器有回答（例如生成被擋、價格變了）就換新代號；連不上才保留。
      if (!(e instanceof TypeError)) { request.current = null; setAttempt(n => n + 1); }
      setStartError(e instanceof TypeError ? tr("連線中斷，請再按一次，不會重複扣款。") : (e as Error).message);
    } finally { started.current = false; setStarting(false); }
  };

  const main = params.filter(isMain); const rest = params.filter(p => !isMain(p));
  const set = (name: string) => (v: FormValue) => setForm(f => ({ ...f, [name]: v }));
  const running = !!jobId;
  const hint = !enabled ? tr("開通開發者 STUDIO 後就能在這裡生成。")
    : missing.length ? tr("還沒填：{0}", { 0: missing.join("、") })
    : problem ?? quoteError
    ?? (!current ? tr("正在計算這次的價格…")
      : !current.enough ? tr("積分不足：這次需要 {0}，目前有 {1}。", { 0: money(current.hold, currency), 1: money(current.balance, currency) })
      : current.estimated ? tr("預估 {0}，會先保留 {1}，完成後多退。", { 0: money(current.price, currency), 1: money(current.hold, currency) })
      : tr("這次 {0}，餘額 {1}。失敗全額退回。", { 0: money(current.price, currency), 1: money(current.balance, currency) }));

  return (
    <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 items-start">
      <section className="bg-white border border-slate-200 rounded-2xl" aria-label={tr("輸入")}>
        <div className="flex items-center justify-between px-5 pt-4">
          <h2 className="text-base font-bold text-slate-900">{tr("輸入")}</h2>
          <button onClick={() => { setForm(initialForm(model.params)); setStartError(null); }} className="text-sm text-slate-600 py-2 px-1">{tr("重設")}</button>
        </div>
        <div className="p-5 pt-3 space-y-5" data-testid="studio-form">
          {main.map(p => <Field key={p.name} p={p} value={form[p.name]} onChange={set(p.name)} />)}
          {rest.length > 0 && (
            <div className="border-t border-slate-100 pt-3">
              <button onClick={() => setMore(m => !m)} aria-expanded={more} className="w-full flex items-center justify-between text-sm font-medium text-slate-800 py-2">
                {tr("更多設定（{0}）", { 0: rest.length })}<i className={`fas fa-chevron-${more ? "up" : "down"} text-xs text-slate-500`} />
              </button>
              {more && <div className="space-y-5 pt-3">{rest.map(p => <Field key={p.name} p={p} value={form[p.name]} onChange={set(p.name)} />)}</div>}
            </div>
          )}
          {params.length === 0 && <p className="text-sm text-slate-500">{tr("這個模型沒有參數說明。")}</p>}
        </div>
        <div className="sticky bottom-[4.5rem] md:bottom-0 border-t border-slate-200 bg-white rounded-b-2xl p-4 pr-20 md:pr-4 space-y-3">
          <p className={`text-sm ${quoteError || problem || (current && !current.enough) ? "text-red-600" : "text-slate-600"}`} data-testid="studio-price" aria-live="polite">{hint}</p>
          {startError && <p className="text-sm text-red-600" role="alert">{startError}</p>}
          {quoteError && <button onClick={() => setAttempt(n => n + 1)} className="text-sm font-medium text-indigo-700 py-1">{tr("再算一次")}</button>}
          {current && !current.enough
            ? <Link href="/store" className="block text-center py-3 rounded-xl bg-indigo-600 text-white text-sm font-semibold">{tr("去儲值")}</Link>
            : <button onClick={run} disabled={enabled && (!current || starting || running)} data-testid="studio-run" className="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-40">
                {!enabled ? tr("開通後生成") : starting ? tr("送出中...") : running ? tr("生成中") : current ? tr("生成（{0}）", { 0: money(current.price, currency) }) : tr("生成")}
              </button>}
        </div>
      </section>
      <section id="studio-output" className="bg-white border border-slate-200 rounded-2xl p-5 scroll-mt-20" aria-label={tr("輸出")}>
        <h2 className="text-base font-bold text-slate-900 mb-4">{tr("輸出")}</h2>
        {!enabled && showEnable ? <div className="space-y-4" data-testid="studio-enable">{enablePanel}</div> : <Outputs job={job} currency={currency} />}
      </section>
    </div>
  );
}

/* ───────── API、紀錄 ───────── */

function sampleInput(params: Param[]): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const p of params.filter(x => x.required)) {
    const kind = fieldKind(p);
    if (kind === "image" || kind === "url") input[p.name] = "https://example.com/your-file";
    else if (kind === "images" || kind === "urls") input[p.name] = ["https://example.com/your-file"];
    else if (p.default !== undefined) input[p.name] = p.default;
    else if (p.enum?.length) input[p.name] = p.enum[0];
    else if (kind === "number") input[p.name] = p.minimum ?? 1;
    else if (kind === "toggle") input[p.name] = false;
    else if (kind === "json" || kind === "list") input[p.name] = [];
    else input[p.name] = "a cat on the beach";
  }
  return input;
}

function ApiPanel({ model }: { model: ModelDetail }) {
  const body = JSON.stringify({ model: model.id, input: sampleInput(model.params), max_credits: 50 }, null, 2);
  const curl = `curl -X POST ${window.location.origin}/api/v1/relay/generations \\\n  -H "Authorization: Bearer $AICZ_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-5" data-testid="model-detail">
      <div className="space-y-2">
        <h2 className="text-base font-bold text-slate-900">{tr("用 API 呼叫這個模型")}</h2>
        <p className="text-sm text-slate-600">{tr("max_credits 是這次最多願意花的積分，超過就不會生成。")} <Link href="/developer/docs" className="text-indigo-700 font-medium">{tr("看完整 API 文件")}</Link></p>
        <Code text={curl} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-slate-600 border-b border-slate-200">
              <th className="py-2 pr-4 font-medium">{tr("參數")}</th>
              <th className="py-2 pr-4 font-medium">{tr("型別")}</th>
              <th className="py-2 font-medium">{tr("說明")}</th>
            </tr>
          </thead>
          <tbody>
            {model.params.map(p => (
              <tr key={p.name} className="border-b border-slate-100 align-top">
                <td className="py-2 pr-4 whitespace-nowrap"><code className="text-slate-900">{p.name}</code>{p.required && <span className="ml-1 text-red-600">*</span>}</td>
                <td className="py-2 pr-4 whitespace-nowrap text-slate-600">{p.type}</td>
                <td className="py-2 text-slate-600 min-w-[16rem]">
                  {p.description}
                  {p.enum && <span className="block text-slate-500">{tr("可選")}：{p.enum.slice(0, 12).join("、")}{p.enum.length > 12 ? "…" : ""}</span>}
                  {p.default !== undefined && p.default !== null && p.default !== "" && <span className="block text-slate-500 break-words">{tr("預設")}：{typeof p.default === "object" ? JSON.stringify(p.default) : String(p.default)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function HistoryPanel({ model, currency }: { model: ModelDetail; currency: Currency }) {
  const blur = useBlurOutputs();
  const { data, error } = useQuery<Usage>({ queryKey: ["/api/developer/usage"], queryFn: () => studioFetch<Usage>("/api/developer/usage"), refetchInterval: 15000 });
  const jobs = data?.jobs.filter(j => j.model === model.id) ?? [];
  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5">
      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !data ? <p className="text-sm text-slate-500">{tr("載入中...")}</p>
        : jobs.length === 0 ? <p className="text-sm text-slate-600 py-8 text-center">{tr("最近的任務裡沒有這個模型。")}</p>
        : (
          <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {jobs.map(j => (
              <li key={j.id} className="border border-slate-200 rounded-2xl p-3 space-y-2">
                {j.outputs[0] && (j.type === "3d" ? <Model3D urls={j.outputs} compact /> : j.type === "audio" ? <audio src={j.outputs[0]} controls preload="none" className="w-full" /> : (
                  <div className="rounded-xl overflow-hidden"><SensitiveGate on={blur} compact>
                    {j.type === "video" ? <video src={j.outputs[0]} controls playsInline preload="metadata" className="w-full aspect-video rounded-xl bg-slate-950" />
                      : <a href={j.outputs[0]} target="_blank" rel="noreferrer"><img src={j.outputs[0]} alt="" loading="lazy" className="w-full aspect-video object-cover rounded-xl bg-slate-100" /></a>}
                  </SensitiveGate></div>
                ))}
                <div className="flex items-center justify-between gap-2"><JobStatus status={j.status} /><span className="text-sm text-slate-700">{money(netCharge(j), currency)}</span></div>
                {j.error && <p className="text-xs text-red-600">{trServer(j.error)}</p>}
                <p className="text-xs text-slate-500">{j.created_at ? new Date(j.created_at).toLocaleString(dateLocale()) : ""}</p>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

/* ───────── 頁面 ───────── */

export function ModelPage({ id, currency, enabled, enablePanel }: { id: string; currency: Currency; enabled: boolean; enablePanel: React.ReactNode }) {
  const { data: model, error } = useQuery<ModelDetail>({ queryKey: ["/api/developer/models", "detail", id], queryFn: () => studioFetch(`/api/developer/models?id=${encodeURIComponent(id)}`), staleTime: 5 * 60_000, retry: false });
  const [tab, setTab] = useState<Tab>("try");
  const copy = useCopy();
  useEffect(() => { window.scrollTo(0, 0); }, [id]);

  const crumb = (
    <nav className="flex items-center gap-2 text-sm text-slate-600 min-w-0" aria-label={tr("目前位置")}>
      <Link href="/developer" className="inline-flex items-center gap-2 py-2 font-medium text-indigo-700 whitespace-nowrap" data-testid="studio-back"><i className="fas fa-arrow-left text-xs" />{tr("所有模型")}</Link>
      {model && <><i className="fas fa-chevron-right text-[0.5625rem] text-slate-400" /><span className="truncate">{model.name}</span></>}
    </nav>
  );
  if (error) return <div className="space-y-4">{crumb}<p className="text-sm text-red-600">{(error as Error).message}</p></div>;
  if (!model) return <div className="space-y-4" aria-busy="true">{crumb}<div className="h-40 rounded-2xl bg-slate-200 animate-pulse" /><div className="h-96 rounded-2xl bg-slate-200 animate-pulse" /></div>;

  const tabs: [Tab, string, string][] = [["try", tr("試用"), "fa-play"], ["api", "API", "fa-code"], ...(enabled ? [["history", tr("紀錄"), "fa-clock-rotate-left"] as [Tab, string, string]] : [])];
  return (
    <div className="space-y-4">
      {crumb}
      <section className="bg-white border border-slate-200 rounded-2xl p-3 md:p-4 flex flex-col sm:flex-row gap-4">
        <Cover src={model.cover} type={model.type} eager className="w-full sm:w-52 aspect-[16/9] sm:aspect-[4/3] rounded-xl shrink-0" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap gap-1.5">{model.features.map(f => <FeatureBadge key={f} type={model.type} feature={f} />)}</div>
          <h1 className="text-xl md:text-2xl font-bold text-slate-900 break-words">{model.name}</h1>
          <button onClick={() => copy(model.id)} className="inline-flex items-center gap-2 text-sm text-slate-600 text-left py-1 max-w-full"><code className="break-all">{model.id}</code><i className="far fa-copy" aria-label={tr("複製")} /></button>
          <p className="text-sm text-slate-600 leading-relaxed">{model.description}</p>
          <p className="text-sm text-slate-900">{tr("參考價")} <strong>{money(model.from_price, currency)}</strong>{unitLabel(model.price_unit)}{model.vendor_name !== "Other" && <span className="text-slate-500">・{model.vendor_name}</span>}</p>
        </div>
      </section>
      <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 gap-1" role="tablist">
        {tabs.map(([k, label, icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`model-tab-${k}`}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium ${tab === k ? "bg-slate-900 text-white" : "text-slate-700"}`}><i className={`fas ${icon} text-xs`} />{label}</button>
        ))}
      </div>
      {/* 換分頁時保留填到一半的內容。 */}
      <div hidden={tab !== "try"}><TryPanel key={model.id} model={model} currency={currency} enabled={enabled} enablePanel={enablePanel} /></div>
      {tab === "api" && <ApiPanel model={model} />}
      {tab === "history" && <HistoryPanel model={model} currency={currency} />}
    </div>
  );
}
