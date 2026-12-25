import { dateLocale, tr, trServer } from "@/lib/i18n";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { useSeo } from "@/hooks/use-seo";
import { useToast } from "@/hooks/use-toast";
import { NavigationHeader } from "@/components/AppNav";
import { AgentConnectionsPanel } from "@/components/AgentConnectionsPanel";
import { Market } from "@/components/studio/Market";
import { ModelPage } from "@/components/studio/ModelPage";
import {
  Card, Code, CurrencyToggle, JobStatus, modelHref, money, netCharge, studioFetch,
  type Currency, type Status, type Usage,
} from "@/components/studio/shared";

// 開發者 STUDIO（/developer）：模型市集、單一模型試用、用量、API 文件、金鑰。
// 登入就能逛模型；生成、用量、金鑰要先開通。後端在 server/modelRelay.ts，說明在 docs/model-relay.md。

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
  const { data, error } = useQuery<Usage>({ queryKey: ["/api/developer/usage"], queryFn: () => studioFetch<Usage>("/api/developer/usage"), refetchInterval: 15000 });
  if (error) return <p className="text-sm text-red-600">{(error as Error).message}</p>;
  if (!data) return <p className="text-sm text-slate-500">{tr("載入中...")}</p>;
  const tiles: [string, string][] = [
    [tr("可用餘額"), money(data.balance, currency)],
    [tr("今天已用"), `${money(data.spent_today, currency)} / ${tr("上限 {0} 積分", { 0: data.daily_cap_credits })}`],
    [tr("近 30 天"), money(data.spent_30_days, currency)],
    [tr("進行中的任務"), `${data.open_jobs} / ${data.max_concurrent}`],
  ];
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
                <JobStatus status={j.status} />
                <div className="flex-1 min-w-0">
                  <Link href={modelHref(j.model)} className="block text-slate-800 truncate hover:text-indigo-700">{j.model}</Link>
                  <p className="text-xs text-slate-400">{j.created_at ? new Date(j.created_at).toLocaleString(dateLocale()) : ""}</p>
                </div>
                <span className="text-xs text-slate-600 whitespace-nowrap">
                  {money(netCharge(j), currency)}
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
      <p className="text-xs text-slate-500">{tr("用 AI Agent 的話，接上「金鑰」頁的 MCP 網址，就會多出 relay_list_models、relay_get_model、relay_quote、relay_generate、relay_get_result 五個工具。")}</p>
    </div>
  );
}

type Section = "models" | "usage" | "docs" | "keys";

export default function DeveloperPage() {
  useSeo({ title: tr("開發者 STUDIO | AI 創意工坊"), description: tr("幾百個圖片、影片、聲音模型，線上試用，也能用 API 或 MCP 調用，以積分計價。") });
  const [location] = useLocation();
  const [currency, setCurrency] = useState<Currency>(() => {
    try { const v = localStorage.getItem("developerCurrency"); return v === "twd" || v === "usd" ? v : "credits"; } catch { return "credits"; }
  });
  const pick = (c: Currency) => { setCurrency(c); try { localStorage.setItem("developerCurrency", c); } catch { /* private mode */ } };
  const { data: status, error, isLoading } = useQuery<Status>({ queryKey: ["/api/developer/status"], queryFn: () => studioFetch<Status>("/api/developer/status") });

  const path = location.replace(/^\/developer\/?/, "");
  const modelId = path.startsWith("model/") ? decodeURIComponent(path.slice("model/".length)) : null;
  const section: Section = path === "usage" || path === "docs" || path === "keys" ? path : "models";
  const tabs: [Section, string, string, string][] = [
    ["models", "/developer", tr("模型"), "fa-layer-group"], ["usage", "/developer/usage", tr("用量"), "fa-gauge-high"],
    ["docs", "/developer/docs", tr("API 文件"), "fa-terminal"], ["keys", "/developer/keys", tr("金鑰"), "fa-key"],
  ];
  const enablePanel = status ? <EnablePanel status={status} /> : null;
  const narrow = (children: React.ReactNode) => <div className="max-w-4xl mx-auto space-y-5">{children}</div>;

  return (
    <div className="min-h-screen pb-10">
      <NavigationHeader />
      <div className="max-w-7xl mx-auto px-4 py-5 md:py-7 space-y-5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <p className="hidden md:block text-2xl font-bold text-slate-900 whitespace-nowrap">{tr("開發者 STUDIO")}</p>
          {status?.enabled && (
            <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200" data-testid="developer-enabled"><i className="fas fa-circle-check mr-1.5" />{tr("已開通")}</span>
          )}
          <div className="ml-auto"><CurrencyToggle value={currency} onChange={pick} /></div>
          <nav className="w-full lg:w-auto lg:order-none order-last flex gap-1 overflow-x-auto rounded-xl bg-white border border-slate-200 p-1" aria-label={tr("開發者 STUDIO")}>
            {tabs.map(([key, href, label, icon]) => (
              <Link key={key} href={href} data-testid={`studio-tab-${key}`} aria-current={section === key ? "page" : undefined}
                className={`flex-1 lg:flex-none inline-flex items-center justify-center gap-2 px-3 md:px-4 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap ${section === key ? "bg-indigo-600 text-white" : "text-slate-700 hover:bg-slate-50"}`}>
                <i className={`fas ${icon} text-xs hidden sm:inline`} />{label}
              </Link>
            ))}
          </nav>
        </div>

        {isLoading ? <p className="text-sm text-slate-500">{tr("載入中...")}</p>
          : error || !status ? <p className="text-sm text-red-600">{(error as Error)?.message ?? tr("讀取失敗，請稍後再試。")}</p>
          : !status.available ? narrow(<Card title={tr("暫未開放")} icon="fa-clock"><p className="text-sm text-slate-700">{tr("開發者 STUDIO 目前沒有開放，請稍後再來。")}</p></Card>)
          : modelId ? <ModelPage id={modelId} currency={currency} enabled={status.enabled} enablePanel={enablePanel} />
          : section === "models" ? <Market currency={currency} />
          : section === "docs" ? narrow(<Card title={tr("快速開始")} icon="fa-terminal"><QuickStart /></Card>)
          : !status.enabled ? narrow(enablePanel)
          : section === "usage" ? narrow(
            <Card title={tr("用量")} icon="fa-gauge-high">
              <UsagePanel currency={currency} />
              <p className="text-xs text-slate-500 mt-3">{tr("換算：1 積分 = NT${0}，US$1 = NT${1}。", { 0: status.rates.credit_twd, 1: status.rates.usd_twd })}</p>
            </Card>)
          : narrow(<Card title={tr("金鑰與 MCP 連線")} icon="fa-key"><AgentConnectionsPanel /></Card>)}
      </div>
    </div>
  );
}
