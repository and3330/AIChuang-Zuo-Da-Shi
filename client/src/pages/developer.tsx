import { dateLocale, tr, trServer } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useSeo } from "@/hooks/use-seo";
import { useToast } from "@/hooks/use-toast";
import { NavigationHeader } from "@/components/AppNav";
import { AgentConnectionsPanel } from "@/components/AgentConnectionsPanel";

// 開發者 STUDIO（/developer）：開通後可以用自己的金鑰或 MCP 直接調用模型目錄裡的圖片、影片、聲音模型。
// 沒開通：說明、條件、條款、開通按鈕。已開通：用量、金鑰、模型目錄（可換幣別）、串接範例、最近任務。
// 後端在 server/modelRelay.ts，說明在 docs/model-relay.md。

type Money = { credits: number; twd: number; usd: number };
type Status = {
  available: boolean; enabled: boolean; suspended: boolean;
  requirements: { verified: boolean; member: boolean; needMember: boolean; ok: boolean };
  terms: string[]; rates: { usd_twd: number; credit_twd: number };
};
type Model = { id: string; name: string; type: "image" | "video" | "audio"; vendor: string; categories: string[]; description: string; from_price: Money | null; price_unit: string | null };
type Param = { name: string; type: string; required: boolean; description: string; default?: unknown; enum?: unknown[]; minimum?: number; maximum?: number };
type ModelList = { total: number; models: Model[] };
type Job = { id: string; model: string; type: string; status: string; outputs: string[]; charged: Money; refunded: Money; error: string | null; created_at: string | null };
type Usage = {
  balance: Money; spent_today: Money; spent_30_days: Money; daily_cap_credits: number; max_credits_per_call: number;
  max_concurrent: number; open_jobs: number; tier: "standard" | "volume" | "custom"; volume_threshold_credits: number; jobs: Job[];
};
type Currency = "credits" | "twd" | "usd";

const PAGE = 24;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) {
    let message = tr("讀取失敗，請稍後再試。");
    try { message = trServer((await res.json()).error) || message; } catch { /* keep default */ }
    throw new Error(message);
  }
  return res.json();
}

function money(m: Money | null | undefined, currency: Currency): string {
  if (!m) return "—";
  if (currency === "twd") return `NT$${m.twd}`;
  if (currency === "usd") return `US$${m.usd}`;
  return tr("{0} 積分", { 0: m.credits });
}

function Card({ title, icon, children, action }: { title: string; icon: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="bg-white border border-indigo-100 rounded-3xl p-5 md:p-6">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
          <span className="w-8 h-8 rounded-xl bg-brand-soft text-indigo-600 flex items-center justify-center text-sm"><i className={`fas ${icon}`} /></span>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Code({ text }: { text: string }) {
  const { toast } = useToast();
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast({ title: tr("已複製") }); }
    catch { toast({ title: tr("複製失敗"), variant: "destructive" }); }
  };
  return (
    <div className="relative">
      <pre className="bg-slate-900 text-slate-100 text-xs rounded-xl p-3 pr-16 overflow-x-auto whitespace-pre">{text}</pre>
      <button onClick={copy} className="absolute top-2 right-2 text-xs px-2 py-1 rounded-lg bg-white/10 text-white hover:bg-white/20">{tr("複製")}</button>
    </div>
  );
}

function CurrencyToggle({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  const options: [Currency, string][] = [["credits", tr("積分")], ["twd", tr("台幣")], ["usd", tr("美金")]];
  return (
    <div className="inline-flex rounded-xl border border-slate-200 overflow-hidden text-xs" data-testid="currency-toggle">
      {options.map(([key, label]) => (
        <button key={key} onClick={() => onChange(key)} data-testid={`currency-${key}`}
          className={`px-3 py-1.5 ${value === key ? "bg-indigo-600 text-white" : "bg-white text-slate-600"}`}>{label}</button>
      ))}
    </div>
  );
}

/* ───────── 還沒開通 ───────── */

function EnablePanel({ status }: { status: Status }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const req = status.requirements;

  const enable = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/developer/enable", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accept: true }),
      });
      if (!res.ok) {
        let message = tr("開通失敗，請稍後再試。");
        try { message = trServer((await res.json()).error) || message; } catch { /* keep default */ }
        toast({ title: message, variant: "destructive" });
        return;
      }
      toast({ title: tr("開發者 STUDIO 已開通") });
      await queryClient.invalidateQueries({ queryKey: ["/api/developer/status"] });
    } finally { setBusy(false); }
  };

  const Row = ({ ok, label, href, cta }: { ok: boolean; label: string; href: string; cta: string }) => (
    <li className="flex items-center gap-3 py-2.5 text-sm">
      <i className={`fas ${ok ? "fa-circle-check text-emerald-500" : "fa-circle-xmark text-slate-300"}`} />
      <span className="flex-1 text-slate-800">{label}</span>
      {!ok && <Link href={href} className="text-xs px-2.5 py-1 rounded-lg border border-indigo-200 text-indigo-700">{cta}</Link>}
    </li>
  );

  return (
    <>
      <Card title={tr("這是什麼")} icon="fa-circle-info">
        <ul className="text-sm text-slate-700 space-y-2 list-disc pl-5">
          <li>{tr("用你在本站的金鑰或 MCP，直接調用幾百個圖片、影片、聲音模型，不用另外申請各家帳號。")}</li>
          <li>{tr("每次生成前可以先查價；費用從你的積分扣，失敗全額退回。")}</li>
          <li>{tr("價格可以用積分、台幣或美金顯示。")}</li>
        </ul>
      </Card>

      <Card title={tr("開通條件")} icon="fa-list-check">
        <ul className="divide-y divide-slate-100" data-testid="developer-requirements">
          <Row ok={req.verified} label={tr("Email 已認證")} href="/account" cta={tr("去認證")} />
          {req.needMember && <Row ok={req.member} label={tr("正式會員")} href="/store" cta={tr("加入會員")} />}
        </ul>
      </Card>

      <Card title={tr("使用條款")} icon="fa-file-contract">
        <ol className="text-sm text-slate-700 space-y-2 list-decimal pl-5">
          {status.terms.map((t, i) => <li key={i}>{trServer(t)}</li>)}
        </ol>
        <label className="flex items-start gap-2.5 mt-4 text-sm text-slate-800 cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-4 h-4" checked={accept} onChange={e => setAccept(e.target.checked)} data-testid="developer-accept" />
          <span>{tr("我已閱讀並同意以上條款")}</span>
        </label>
        <button onClick={enable} disabled={!accept || !req.ok || busy || status.suspended} data-testid="developer-enable"
          className="mt-4 w-full md:w-auto px-6 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-40">
          {busy ? tr("開通中...") : tr("開通開發者 STUDIO")}
        </button>
        {!req.ok && <p className="mt-2 text-xs text-slate-500">{tr("請先完成上面的開通條件。")}</p>}
        {status.suspended && <p className="mt-2 text-xs text-red-600">{tr("這個帳號的開發者功能已被停用，請聯絡客服。")}</p>}
      </Card>
    </>
  );
}

/* ───────── 已開通 ───────── */

function UsagePanel({ currency }: { currency: Currency }) {
  const { data, error } = useQuery<Usage>({ queryKey: ["/api/developer/usage"], queryFn: () => getJson<Usage>("/api/developer/usage"), refetchInterval: 15000 });
  if (error) return <p className="text-sm text-red-600">{(error as Error).message}</p>;
  if (!data) return <p className="text-sm text-slate-500">{tr("載入中...")}</p>;
  const tiles: [string, string][] = [
    [tr("可用餘額"), money(data.balance, currency)],
    [tr("今天已用"), `${money(data.spent_today, currency)} / ${tr("上限 {0} 積分", { 0: data.daily_cap_credits })}`],
    [tr("近 30 天"), money(data.spent_30_days, currency)],
    [tr("進行中的任務"), `${data.open_jobs} / ${data.max_concurrent}`],
  ];
  const statusLabel: Record<string, string> = { queued: tr("排隊中"), processing: tr("生成中"), succeeded: tr("完成"), failed: tr("失敗") };
  return (
    <div className="space-y-4" data-testid="developer-usage">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-2xl bg-slate-50 px-3 py-3">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="text-sm font-semibold text-slate-900 mt-1 break-words">{value}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500">
        {data.tier === "standard"
          ? tr("近 30 天用量超過 {0} 積分，之後的生成自動套用大量優惠價。", { 0: data.volume_threshold_credits })
          : data.tier === "volume" ? tr("你目前適用大量優惠價。") : tr("你目前適用專屬價格。")}
        {" "}{tr("單次最多 {0} 積分。", { 0: data.max_credits_per_call })}
      </p>
      <div>
        <h3 className="text-sm font-semibold text-slate-900 mb-2">{tr("最近的任務")}</h3>
        {data.jobs.length === 0 ? <p className="text-sm text-slate-500">{tr("還沒有任務。")}</p> : (
          <ul className="divide-y divide-slate-100">
            {data.jobs.slice(0, 10).map(j => (
              <li key={j.id} className="py-2.5 flex items-center gap-3 text-sm">
                <span className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${j.status === "succeeded" ? "bg-emerald-50 text-emerald-700" : j.status === "failed" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>{statusLabel[j.status] ?? j.status}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-slate-800 truncate">{j.model}</p>
                  <p className="text-xs text-slate-400">{j.created_at ? new Date(j.created_at).toLocaleString(dateLocale()) : ""}</p>
                </div>
                <span className="text-xs text-slate-600 whitespace-nowrap">
                  {money({ credits: +(j.charged.credits - j.refunded.credits).toFixed(3), twd: +(j.charged.twd - j.refunded.twd).toFixed(2), usd: +(j.charged.usd - j.refunded.usd).toFixed(4) }, currency)}
                </span>
                {j.outputs[0] && <a href={j.outputs[0]} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 whitespace-nowrap">{tr("開啟")}</a>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function sampleInput(params: Param[]): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const p of params) {
    if (!p.required) continue;
    if (p.default !== undefined) input[p.name] = p.default;
    else if (p.enum?.length) input[p.name] = p.enum[0];
    else if (p.type === "array") input[p.name] = ["https://example.com/your-file.png"];
    else if (p.type === "integer" || p.type === "number") input[p.name] = p.minimum ?? 1;
    else if (p.type === "boolean") input[p.name] = false;
    else input[p.name] = /url|image|video|audio/i.test(p.name) ? "https://example.com/your-file.png" : "a cat on the beach";
  }
  return input;
}

function ModelDetail({ id, currency }: { id: string; currency: Currency }) {
  const { data, error } = useQuery<Model & { params: Param[] }>({
    queryKey: ["/api/developer/models", "detail", id],
    queryFn: () => getJson(`/api/developer/models?id=${encodeURIComponent(id)}`),
  });
  if (error) return <p className="text-sm text-red-600 py-2">{(error as Error).message}</p>;
  if (!data) return <p className="text-sm text-slate-500 py-2">{tr("載入中...")}</p>;
  const body = JSON.stringify({ model: data.id, input: sampleInput(data.params), max_credits: 50 }, null, 2);
  const curl = `curl -X POST ${window.location.origin}/api/v1/relay/generations \\\n  -H "Authorization: Bearer $AICZ_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
  return (
    <div className="mt-3 space-y-3" data-testid="model-detail">
      {data.description && <p className="text-sm text-slate-600">{data.description}</p>}
      <p className="text-xs text-slate-500">{tr("參考價")}：{money(data.from_price, currency)}{data.price_unit ? ` / ${data.price_unit}` : ""}・{tr("實際價格依參數而定，請用報價查詢。")}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-slate-500 border-b border-slate-100">
              <th className="py-1.5 pr-3 font-medium">{tr("參數")}</th>
              <th className="py-1.5 pr-3 font-medium">{tr("型別")}</th>
              <th className="py-1.5 font-medium">{tr("說明")}</th>
            </tr>
          </thead>
          <tbody>
            {data.params.map(p => (
              <tr key={p.name} className="border-b border-slate-50 align-top">
                <td className="py-1.5 pr-3 whitespace-nowrap"><code className="text-slate-900">{p.name}</code>{p.required && <span className="ml-1 text-red-500">*</span>}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{p.type}</td>
                <td className="py-1.5 text-slate-600">
                  {p.description}
                  {p.enum && <span className="block text-slate-400">{tr("可選")}：{p.enum.slice(0, 12).join("、")}{p.enum.length > 12 ? "…" : ""}</span>}
                  {p.default !== undefined && <span className="block text-slate-400">{tr("預設")}：{String(p.default)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Code text={curl} />
    </div>
  );
}

function Catalog({ currency }: { currency: Currency }) {
  const [type, setType] = useState<"" | "image" | "video" | "audio">("");
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { setQ(input.trim()); setLimit(PAGE); }, 300); return () => clearTimeout(t); }, [input]);

  const { data, error, isFetching } = useQuery<ModelList>({
    queryKey: ["/api/developer/models", type, q, limit],
    queryFn: () => getJson(`/api/developer/models?limit=${limit}${type ? `&type=${type}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
    placeholderData: prev => prev,
  });
  const tabs: ["" | "image" | "video" | "audio", string][] = [["", tr("全部")], ["image", tr("圖片")], ["video", tr("影片")], ["audio", tr("聲音")]];
  const icon: Record<string, string> = { image: "fa-image", video: "fa-clapperboard", audio: "fa-music" };

  return (
    <div className="space-y-3" data-testid="developer-catalog">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 overflow-hidden text-xs">
          {tabs.map(([key, label]) => (
            <button key={key || "all"} onClick={() => { setType(key); setLimit(PAGE); }}
              className={`px-3 py-1.5 ${type === key ? "bg-slate-900 text-white" : "bg-white text-slate-600"}`}>{label}</button>
          ))}
        </div>
        <input value={input} onChange={e => setInput(e.target.value)} placeholder={tr("搜尋模型或廠商")} data-testid="model-search"
          className="flex-1 min-w-[10rem] text-sm px-3 py-1.5 rounded-xl border border-slate-200" />
      </div>
      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !data ? <p className="text-sm text-slate-500">{tr("載入中...")}</p> : (
        <>
          <p className="text-xs text-slate-500">{tr("共 {0} 個模型，目錄每 6 小時自動更新。", { 0: data.total })}</p>
          <ul className="divide-y divide-slate-100">
            {data.models.map(m => (
              <li key={m.id} className="py-3">
                <button className="w-full flex items-center gap-3 text-left" onClick={() => setOpen(open === m.id ? null : m.id)} data-testid={`model-${m.id}`}>
                  <span className="w-8 h-8 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center text-xs shrink-0"><i className={`fas ${icon[m.type] ?? "fa-cube"}`} /></span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{m.name}</p>
                    <p className="text-xs text-slate-500 truncate"><code>{m.id}</code></p>
                  </div>
                  <span className="text-xs text-slate-700 whitespace-nowrap">{m.from_price ? tr("{0} 起", { 0: money(m.from_price, currency) }) : "—"}</span>
                  <i className={`fas fa-chevron-${open === m.id ? "up" : "down"} text-xs text-slate-400`} />
                </button>
                {open === m.id && <ModelDetail id={m.id} currency={currency} />}
              </li>
            ))}
          </ul>
          {data.models.length === 0 && <p className="text-sm text-slate-500">{tr("找不到符合的模型。")}</p>}
          {data.models.length < data.total && (
            <button onClick={() => setLimit(l => Math.min(100, l + PAGE))} disabled={isFetching || limit >= 100}
              className="w-full text-sm py-2 rounded-xl border border-slate-200 text-slate-700 disabled:opacity-40">
              {limit >= 100 ? tr("請用搜尋縮小範圍") : tr("載入更多")}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function QuickStart() {
  const origin = window.location.origin;
  const steps: [string, string][] = [
    [tr("1. 查有哪些模型"), `curl "${origin}/api/v1/relay/models?type=image&q=seedream" \\\n  -H "Authorization: Bearer $AICZ_TOKEN"`],
    [tr("2. 先問價格（不扣積分）"), `curl -X POST ${origin}/api/v1/relay/quote \\\n  -H "Authorization: Bearer $AICZ_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"<model id>","input":{"prompt":"a cat on the beach"}}'`],
    [tr("3. 生成（會扣積分，失敗全額退）"), `curl -X POST ${origin}/api/v1/relay/generations \\\n  -H "Authorization: Bearer $AICZ_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: my-order-001" \\\n  -d '{"model":"<model id>","input":{"prompt":"a cat on the beach"},"max_credits":20}'`],
    [tr("4. 每 10 秒查一次結果"), `curl ${origin}/api/v1/relay/generations/<id> \\\n  -H "Authorization: Bearer $AICZ_TOKEN"`],
  ];
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-700">{tr("把金鑰放在環境變數 AICZ_TOKEN，從你的伺服器呼叫。這組 API 不接受瀏覽器直接呼叫，金鑰不要放在前端。")}</p>
      {steps.map(([label, code]) => (
        <div key={label} className="space-y-1.5">
          <p className="text-sm font-medium text-slate-900">{label}</p>
          <Code text={code} />
        </div>
      ))}
      <p className="text-xs text-slate-500">{tr("用 AI Agent 的話，接上下面的 MCP 網址，就會多出 relay_list_models、relay_get_model、relay_quote、relay_generate、relay_get_result 五個工具。")}</p>
    </div>
  );
}

export default function DeveloperPage() {
  useSeo({ title: tr("開發者 STUDIO | AI 創意工坊"), description: tr("用 API 金鑰或 MCP 直接調用圖片、影片、聲音模型，以積分計價。") });
  const [currency, setCurrency] = useState<Currency>(() => {
    try { const v = localStorage.getItem("developerCurrency"); return v === "twd" || v === "usd" ? v : "credits"; } catch { return "credits"; }
  });
  const pick = (c: Currency) => { setCurrency(c); try { localStorage.setItem("developerCurrency", c); } catch { /* private mode */ } };
  const { data: status, error, isLoading } = useQuery<Status>({ queryKey: ["/api/developer/status"], queryFn: () => getJson<Status>("/api/developer/status") });

  return (
    <div className="min-h-screen pb-10">
      <NavigationHeader />
      <div className="max-w-4xl mx-auto px-4 py-5 md:py-8 space-y-5">
        <section className="relative overflow-hidden bg-brand-night text-white rounded-3xl">
          <div className="absolute inset-0 tech-grid" />
          <div className="absolute -top-20 -right-10 w-64 h-64 rounded-full bg-sky-400/30 blur-3xl" />
          <div className="relative p-5 md:p-7 flex items-end justify-between gap-4 flex-wrap">
            <div>
              <p className="text-xs text-white/70">{tr("API・MCP")}</p>
              <h1 className="text-2xl font-bold mt-1">{tr("開發者 STUDIO")}</h1>
              <p className="text-sm text-white/80 mt-1.5">{tr("用一把金鑰調用幾百個圖片、影片、聲音模型，以積分計價。")}</p>
            </div>
            {status?.enabled && (
              <span className="text-xs px-3 py-1.5 rounded-full bg-emerald-400/20 text-emerald-100 border border-emerald-300/30" data-testid="developer-enabled">
                <i className="fas fa-circle-check mr-1.5" />{tr("已開通")}
              </span>
            )}
          </div>
        </section>

        {isLoading ? <p className="text-sm text-slate-500">{tr("載入中...")}</p>
          : error || !status ? <p className="text-sm text-red-600">{(error as Error)?.message ?? tr("讀取失敗，請稍後再試。")}</p>
          : !status.available ? <Card title={tr("暫未開放")} icon="fa-clock"><p className="text-sm text-slate-700">{tr("開發者 STUDIO 目前沒有開放，請稍後再來。")}</p></Card>
          : !status.enabled ? <EnablePanel status={status} />
          : (
            <>
              <Card title={tr("用量")} icon="fa-gauge-high" action={<CurrencyToggle value={currency} onChange={pick} />}>
                <UsagePanel currency={currency} />
                <p className="text-xs text-slate-400 mt-3">{tr("換算：1 積分 = NT${0}，US$1 = NT${1}。", { 0: status.rates.credit_twd, 1: status.rates.usd_twd })}</p>
              </Card>
              <Card title={tr("模型目錄")} icon="fa-layer-group" action={<CurrencyToggle value={currency} onChange={pick} />}>
                <Catalog currency={currency} />
              </Card>
              <Card title={tr("快速開始")} icon="fa-terminal"><QuickStart /></Card>
              <Card title={tr("金鑰與 MCP 連線")} icon="fa-key"><AgentConnectionsPanel /></Card>
            </>
          )}
      </div>
    </div>
  );
}
