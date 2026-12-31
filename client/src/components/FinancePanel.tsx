import { tr, trServer } from "@/lib/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

// 後台「財務」分頁最上面的報表：實收、成本、毛利、積分負債，全部換成新台幣。
// 資料來自 /api/admin/finance（server/finance.ts）。

type Finance = {
  days: number;
  settings: { usdTwd: number; paymentFeeRate: number; creditPriceTwd: number };
  revenue: { grossTwd: number; feeTwd: number; netTwd: number; orders: number; payers: number; averageOrderTwd: number; estimatedOrders: number; channels: { id: string; orders: number; grossTwd: number; credits: number }[] };
  cost: {
    usd: number; twd: number; since: string | null; byKind: { kind: string; calls: number; costTwd: number }[];
    basis: "actual" | "estimate"; usedTwd: number;
    actual: { available: boolean; error: string | null; usd: number; twd: number; estimateDiffPct: number | null; models: number; byModel: { model: string; usd: number; twd: number }[]; byDay: { day: string; twd: number }[] };
  };
  profit: { twd: number; marginPct: number | null; basis: "actual" | "estimate" };
  usage: { consumed: number; refunded: number; netConsumed: number; valueTwd: number; profitTwd: number };
  credits: { sold: number; free: number; outstanding: number; outstandingTwd: number };
  byDay: { day: string; orders: number; revenueTwd: number; costTwd: number; profitTwd: number; consumed: number }[];
  byMonth: { month: string; orders: number; revenueTwd: number; costTwd: number; profitTwd: number }[];
};

const nt = (n: number) => `${n < 0 ? "-" : ""}NT$${Math.abs(Math.round(n || 0)).toLocaleString("en-US")}`;
const num = (n: number) => Math.round(n || 0).toLocaleString("en-US");
const RANGES = [7, 30, 90, 365];

export function FinancePanel() {
  const [days, setDays] = useState(30);
  const { data, isLoading, isError, refetch, isFetching } = useQuery<Finance>({ queryKey: [`/api/admin/finance?days=${days}`] });

  const CHANNEL: Record<string, string> = { stripe: tr("信用卡（Stripe）"), subscription: tr("月費訂閱（Stripe）"), airwallex: "Airwallex", newebpay: tr("藍新（ATM／超商／信用卡）") };
  const KIND: Record<string, string> = { image: tr("圖片"), video: tr("影片"), library: tr("素材圖庫"), audio: tr("配音"), music: tr("配樂"), sfx: tr("音效") };

  if (isLoading) return <p className="text-sm text-gray-400 p-5">{tr("讀取中…")}</p>;
  if (isError || !data) return <p className="text-sm text-red-500 p-5">{tr("讀取財務報表失敗，請稍後再試。")}</p>;

  const card = "bg-white border border-gray-200 rounded-xl p-5";
  const th = "text-left px-3 py-2 font-medium whitespace-nowrap";
  const td = "px-3 py-2 whitespace-nowrap";
  const chart = [...data.byDay].slice(0, 30).reverse();
  const partial = !!data.cost.since && data.byDay.some(d => d.day < data.cost.since!);
  // 有 AtlasCloud 實際帳單時，圖表和每月小計的成本都用實際的。
  const real = data.cost.actual.available;
  const realDay = new Map(data.cost.actual.byDay.map(d => [d.day, d.twd]));
  const dayCost = (d: { day: string; costTwd: number }) => (real ? realDay.get(d.day) ?? 0 : d.costTwd);
  const monthCost = (m: { month: string; costTwd: number }) => (real ? data.cost.actual.byDay.filter(d => d.day.startsWith(m.month)).reduce((n, d) => n + d.twd, 0) : m.costTwd);
  const fee = data.settings.paymentFeeRate;
  const peak = Math.max(1, ...chart.map(d => Math.max(d.revenueTwd, dayCost(d))));

  return (
    <div className="space-y-6 mb-8" data-testid="finance-panel">
      <div className="flex items-center gap-2 flex-wrap">
        <h3 className="text-lg font-semibold text-gray-900 mr-auto"><i className="fas fa-chart-line text-purple-500 mr-2"></i>{tr("財務報表")}</h3>
        {RANGES.map(d => (
          <button key={d} onClick={() => setDays(d)} className={`min-h-9 px-3 rounded-lg text-xs font-medium ${days === d ? "bg-purple-600 text-white" : "bg-white border border-gray-200 text-gray-600"}`} data-testid={`finance-days-${d}`}>{tr("近 {0} 天", { 0: d })}</button>
        ))}
        <button onClick={() => refetch()} disabled={isFetching} className="min-h-9 px-3 rounded-lg text-xs border border-gray-200 bg-white text-gray-600">{isFetching ? tr("更新中…") : tr("重新整理")}</button>
        <a href={`/api/admin/finance?days=${days}&format=csv`} className="min-h-9 px-3 rounded-lg text-xs border border-gray-200 bg-white text-gray-600 inline-flex items-center" data-testid="finance-csv"><i className="fas fa-download mr-1.5"></i>{tr("下載 CSV")}</a>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={card}>
          <p className="text-xs text-gray-500">{tr("實收（已扣手續費）")}</p>
          <p className="text-2xl font-bold text-gray-900 mt-1" data-testid="finance-net">{nt(data.revenue.netTwd)}</p>
          <p className="text-[0.6875rem] text-gray-400 mt-1">{tr("收款 {0}，手續費 {1}", { 0: nt(data.revenue.grossTwd), 1: nt(data.revenue.feeTwd) })}</p>
        </div>
        <div className={card}>
          <p className="text-xs text-gray-500">{real ? tr("實際成本（AtlasCloud 帳單）") : tr("生成成本（估算）")}</p>
          <p className="text-2xl font-bold text-gray-900 mt-1" data-testid="finance-cost">{nt(data.cost.usedTwd)}</p>
          {real
            ? <p className="text-[0.6875rem] text-gray-400 mt-1" data-testid="finance-cost-basis">{tr("實扣 US${0}，匯率 {1}", { 0: data.cost.actual.usd.toFixed(2), 1: data.settings.usdTwd })}</p>
            : <p className="text-[0.6875rem] text-amber-600 mt-1" data-testid="finance-cost-basis">{tr("讀不到實際帳單，先用估算。")}</p>}
        </div>
        <div className={card}>
          <p className="text-xs text-gray-500">{tr("毛利")}</p>
          <p className={`text-2xl font-bold mt-1 ${data.profit.twd < 0 ? "text-red-600" : "text-emerald-600"}`} data-testid="finance-profit">{nt(data.profit.twd)}</p>
          <p className="text-[0.6875rem] text-gray-400 mt-1">{data.profit.marginPct === null ? tr("這段期間沒有收款") : tr("毛利率 {0}%", { 0: data.profit.marginPct })}・{real ? tr("用實際成本算") : tr("用估算成本算")}</p>
        </div>
        <div className={card}>
          <p className="text-xs text-gray-500">{tr("使用者手上的積分")}</p>
          <p className="text-2xl font-bold text-gray-900 mt-1" data-testid="finance-outstanding">{num(data.credits.outstanding)}</p>
          <p className="text-[0.6875rem] text-gray-400 mt-1">{tr("還沒用掉，之後要付成本")}</p>
        </div>
      </div>

      <div className={card} data-testid="finance-actual">
        <div className="flex items-center gap-2 flex-wrap">
          <h4 className="font-semibold text-gray-900 mr-auto">{tr("實際成本對帳")}</h4>
          <span className={`text-[0.6875rem] px-2 py-0.5 rounded-full ${real ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{real ? tr("已讀到 AtlasCloud 帳單") : tr("沒有讀到帳單")}</span>
        </div>
        <p className="text-xs text-gray-500 mt-1">{tr("實際成本是 AtlasCloud 帳單上真的扣的錢；估算是我們每次生成自己記的。兩個放在一起，看估算準不準。")}</p>
        <div className="grid grid-cols-3 gap-3 mt-3 text-sm">
          <div><p className="text-xs text-gray-500">{tr("實際成本")}</p><p className="font-bold text-gray-900" data-testid="finance-actual-total">{real ? nt(data.cost.actual.twd) : "—"}</p></div>
          <div><p className="text-xs text-gray-500">{tr("我們的估算")}</p><p className="font-bold text-gray-900" data-testid="finance-estimate-total">{nt(data.cost.twd)}</p></div>
          <div><p className="text-xs text-gray-500">{tr("估算差多少")}</p><p className={`font-bold ${data.cost.actual.estimateDiffPct !== null && Math.abs(data.cost.actual.estimateDiffPct) > 15 ? "text-amber-600" : "text-gray-900"}`} data-testid="finance-estimate-diff">
            {data.cost.actual.estimateDiffPct === null ? "—" : data.cost.actual.estimateDiffPct === 0 ? tr("一樣") : data.cost.actual.estimateDiffPct > 0 ? tr("多估 {0}%", { 0: data.cost.actual.estimateDiffPct }) : tr("少估 {0}%", { 0: -data.cost.actual.estimateDiffPct })}</p></div>
        </div>
        {!real && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">{trServer(data.cost.actual.error ?? "")}</p>}
        {real && data.cost.actual.byModel.length > 0 && (
          <div className="space-y-2 mt-4">
            <p className="text-xs font-medium text-gray-600">{tr("錢花在哪些模型（實際帳單，前 {0} 名）", { 0: data.cost.actual.byModel.length })}</p>
            {data.cost.actual.byModel.map(m => (
              <div key={m.model}>
                <div className="flex justify-between gap-3 text-sm"><span className="text-gray-700 font-mono text-xs break-all">{m.model}</span><span className="font-medium whitespace-nowrap">{nt(m.twd)}</span></div>
                <div className="h-1.5 bg-gray-100 rounded-full mt-1"><div className="h-1.5 bg-rose-400 rounded-full" style={{ width: `${data.cost.actual.twd > 0 ? Math.max(2, (m.twd / data.cost.actual.twd) * 100) : 0}%` }} /></div>
              </div>
            ))}
          </div>
        )}
        {real && <p className="text-[0.6875rem] text-gray-400 mt-3">{tr("帳單包含這把 AtlasCloud 金鑰的所有用量（測試、其他工具也算）。帳單的日期以 AtlasCloud 的日界為準，和台北時間會差幾個小時。")}</p>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={card}>
          <h4 className="font-semibold text-gray-900">{tr("收入來源")}</h4>
          <p className="text-xs text-gray-500 mt-1">{tr("{0} 筆訂單，{1} 位付款的人，平均每筆 {2}", { 0: data.revenue.orders, 1: data.revenue.payers, 2: nt(data.revenue.averageOrderTwd) })}</p>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className={th}>{tr("金流")}</th><th className={th}>{tr("訂單數")}</th><th className={th}>{tr("收款")}</th><th className={th}>{tr("賣出積分")}</th></tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.revenue.channels.map(c => (
                  <tr key={c.id} data-testid={`finance-channel-${c.id}`}><td className={td}>{CHANNEL[c.id] ?? c.id}</td><td className={td}>{c.orders}</td><td className={td}>{nt(c.grossTwd)}</td><td className={td}>{num(c.credits)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.revenue.estimatedOrders > 0 && <p className="text-[0.6875rem] text-amber-600 mt-2">{tr("其中 {0} 筆舊訂單沒有記實收金額，以 1 積分 1 元估算。", { 0: data.revenue.estimatedOrders })}</p>}
        </div>

        <div className={card}>
          <h4 className="font-semibold text-gray-900">{tr("估算成本去向")}</h4>
          <p className="text-xs text-gray-500 mt-1">{tr("每次生成成功記一筆，單價是估算值。")}</p>
          {data.cost.byKind.length === 0 ? <p className="text-sm text-gray-400 mt-3">{tr("這段期間還沒有成本紀錄。")}</p> : (
            <div className="space-y-2 mt-3">
              {data.cost.byKind.map(k => (
                <div key={k.kind} data-testid={`finance-kind-${k.kind}`}>
                  <div className="flex justify-between text-sm"><span className="text-gray-700">{KIND[k.kind] ?? k.kind}<span className="text-xs text-gray-400 ml-2">{tr("{0} 次", { 0: k.calls })}</span></span><span className="font-medium">{nt(k.costTwd)}</span></div>
                  <div className="h-1.5 bg-gray-100 rounded-full mt-1"><div className="h-1.5 bg-purple-500 rounded-full" style={{ width: `${data.cost.twd > 0 ? Math.max(2, (k.costTwd / data.cost.twd) * 100) : 0}%` }} /></div>
                </div>
              ))}
            </div>
          )}
          {partial && <p className="text-[0.6875rem] text-amber-600 mt-3">{tr("成本從 {0} 才開始記錄，更早的日子成本顯示為 0，毛利會偏高。", { 0: data.cost.since ?? "" })}</p>}
        </div>
      </div>

      <div className={card}>
        <div className="flex items-center gap-3 flex-wrap">
          <h4 className="font-semibold text-gray-900 mr-auto">{tr("每日收入與成本")}</h4>
          <span className="text-xs text-gray-500 inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />{tr("收款")}</span>
          <span className="text-xs text-gray-500 inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-rose-400 inline-block" />{tr("成本")}</span>
        </div>
        {chart.length === 0 ? <p className="text-sm text-gray-400 mt-3">{tr("這段期間還沒有資料。")}</p> : (
          <div className="flex items-end gap-1 h-36 mt-4 overflow-x-auto" data-testid="finance-chart">
            {chart.map(d => (
              <div key={d.day} className="flex-1 min-w-[10px] flex items-end gap-px h-full" title={`${d.day}　${nt(d.revenueTwd)} / ${nt(dayCost(d))}`}>
                <div className="flex-1 bg-emerald-500 rounded-t-sm" style={{ height: `${(d.revenueTwd / peak) * 100}%` }} />
                <div className="flex-1 bg-rose-400 rounded-t-sm" style={{ height: `${(dayCost(d) / peak) * 100}%` }} />
              </div>
            ))}
          </div>
        )}
        {chart.length > 0 && <div className="flex justify-between text-[0.6875rem] text-gray-400 mt-1"><span>{chart[0].day}</span><span>{chart[chart.length - 1].day}</span></div>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={card}>
          <h4 className="font-semibold text-gray-900">{tr("每月小計")}</h4>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className={th}>{tr("月份")}</th><th className={th}>{tr("訂單數")}</th><th className={th}>{tr("收款")}</th><th className={th}>{tr("成本")}</th><th className={th}>{tr("毛利")}</th></tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.byMonth.map(m => (
                  <tr key={m.month} data-testid={`finance-month-${m.month}`}><td className={td}>{m.month}</td><td className={td}>{m.orders}</td><td className={td}>{nt(m.revenueTwd)}</td><td className={td}>{nt(monthCost(m))}</td><td className={`${td} font-medium ${m.revenueTwd * (1 - fee) - monthCost(m) < 0 ? "text-red-600" : "text-emerald-600"}`}>{nt(m.revenueTwd * (1 - fee) - monthCost(m))}</td></tr>
                ))}
                {data.byMonth.length === 0 && <tr><td className={`${td} text-gray-400`} colSpan={5}>{tr("這段期間還沒有資料。")}</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-[0.6875rem] text-gray-400 mt-2">{tr("毛利 = 收款扣 {0}% 手續費，再減生成成本。", { 0: Math.round(data.settings.paymentFeeRate * 100) })}</p>
        </div>

        <div className={card}>
          <h4 className="font-semibold text-gray-900">{tr("積分進出")}</h4>
          <div className="space-y-1.5 text-sm mt-3">
            <div className="flex justify-between"><span className="text-gray-600">{tr("賣出的積分")}</span><span className="font-medium">{num(data.credits.sold)}</span></div>
            <div className="flex justify-between"><span className="text-gray-600">{tr("送出的積分（註冊、活動、手動調整）")}</span><span className="font-medium">{num(data.credits.free)}</span></div>
            <div className="flex justify-between"><span className="text-gray-600">{tr("用掉的積分")}</span><span className="font-medium">{num(data.usage.consumed)}</span></div>
            <div className="flex justify-between"><span className="text-gray-600">{tr("失敗退回的積分")}</span><span className="font-medium">{num(data.usage.refunded)}</span></div>
            <div className="flex justify-between border-t pt-1.5 mt-1.5"><span className="text-gray-600">{tr("實際用掉")}</span><span className="font-bold">{num(data.usage.netConsumed)}</span></div>
            <div className="flex justify-between"><span className="text-gray-600">{tr("這些積分值多少（已扣手續費）")}</span><span className="font-medium">{nt(data.usage.valueTwd)}</span></div>
            <div className="flex justify-between"><span className="text-gray-600">{tr("照用量算的毛利")}</span><span className={`font-bold ${data.usage.profitTwd < 0 ? "text-red-600" : "text-emerald-600"}`} data-testid="finance-usage-profit">{nt(data.usage.profitTwd)}</span></div>
          </div>
          <p className="text-[0.6875rem] text-gray-400 mt-2">{tr("照用量算會把送出去的積分也當成收入，只用來看每個功能的定價有沒有賠。")}</p>
        </div>
      </div>
    </div>
  );
}
