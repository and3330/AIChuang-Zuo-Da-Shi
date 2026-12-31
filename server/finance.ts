/**
 * 後台「財務」分頁的報表：收了多少錢、花了多少成本、賺多少、還欠使用者多少積分。
 *
 * 全部換成新台幣。收入來自 credit_transactions 裡有付款紀錄的加值列（Stripe、Airwallex、藍新、訂閱），
 * 成本來自 provider_costs（每次生成記一筆，美金）。兩邊都只讀，不改任何資料。
 *
 * 舊版儀表板把美金的圖片成本和台幣的影片成本加在一起再乘匯率，而且收入沒算藍新，數字是錯的；
 * 這支取代它。
 */

import type { Express, Request, Response, NextFunction } from "express";
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { creditTransactions, providerCosts, users } from "@shared/schema";
import { atlasBilling, costSettings } from "./costs";

export type FinanceChannel = "stripe" | "subscription" | "airwallex" | "newebpay";

export interface TopupRow { userId: string; amount: number; description: string | null; paidAmount: number | null; paidCurrency: string | null; createdAt: Date | string | null }
export interface FlowRow { day: string; type: string; total: number }
export interface CostRow { day: string; kind: string; calls: number; costUsd: number }
/** AtlasCloud 帳單的一列：哪一天、哪個模型、實際扣了多少美金。 */
export interface ActualRow { day: string; model: string; usd: number }

/** AtlasCloud 帳單 API 的回傳格式文件沒寫死，所以寬鬆地讀（和後台成本面板同一套讀法）。 */
export function atlasCostRows(costs: any): ActualRow[] {
  const out: ActualRow[] = [];
  const pick = (o: any, keys: string[]) => keys.map(k => o?.[k]).find(v => v !== undefined && v !== null);
  const amountOf = (o: any): number => {
    const v = pick(o, ["cost", "amount", "value", "total_cost", "total"]);
    if (v && typeof v === "object") return Number(pick(v, ["value", "amount"]) ?? 0);
    return Number(v ?? 0);
  };
  const buckets: any[] = Array.isArray(costs) ? costs : Array.isArray(costs?.data) ? costs.data : Array.isArray(costs?.buckets) ? costs.buckets : [];
  for (const b of buckets) {
    const day = String(pick(b, ["date", "start_date", "day", "start_time", "bucket"]) ?? "").slice(0, 10);
    const groups: any[] = Array.isArray(b?.results) ? b.results : Array.isArray(b?.groups) ? b.groups : Array.isArray(b?.items) ? b.items : [b];
    for (const g of groups) {
      const usd = amountOf(g);
      if (!Number.isFinite(usd) || usd === 0) continue;
      out.push({ day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "", model: String(pick(g, ["model", "model_id", "model_name"]) ?? "").slice(0, 120), usd });
    }
  }
  return out;
}

/** 這筆加值是哪個金流收的錢；不是付款（註冊贈送、管理員調整、活動領取）回 null。 */
export function paymentChannel(description: string | null | undefined): FinanceChannel | null {
  const d = String(description ?? "");
  if (d.startsWith("Stripe 訂閱")) return "subscription";
  if (d.startsWith("Stripe")) return "stripe";
  if (d.startsWith("Airwallex")) return "airwallex";
  if (d.startsWith("藍新")) return "newebpay";
  return null;
}

/** 一筆付款實收多少新台幣。舊資料沒有記實收金額時，以 1 積分 = 1 元估。 */
export function paidTwd(row: Pick<TopupRow, "amount" | "paidAmount" | "paidCurrency">, usdTwd: number): { twd: number; estimated: boolean } {
  if (row.paidAmount === null || row.paidAmount === undefined) return { twd: Math.max(0, row.amount), estimated: true };
  const major = row.paidAmount / 100;
  return { twd: String(row.paidCurrency ?? "twd").toLowerCase() === "usd" ? major * usdTwd : major, estimated: false };
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
/** 台北時間的日期（YYYY-MM-DD）。 */
export function taipeiDay(d: Date | string | null): string {
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t + TAIPEI_OFFSET_MS).toISOString().slice(0, 10) : "";
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function summarizeFinance(input: {
  days: number;
  topups: TopupRow[];
  flows: FlowRow[];
  costs: CostRow[];
  outstandingCredits: number;
  costSince: string | null;
  settings: { usdTwd: number; paymentFeeRate: number; creditPriceTwd: number };
  /** AtlasCloud 實際帳單（讀得到才給）；讀不到時 actualError 說原因。 */
  actual?: ActualRow[] | null;
  actualError?: string | null;
}) {
  const { usdTwd, paymentFeeRate, creditPriceTwd } = input.settings;
  const channels: Record<FinanceChannel, { orders: number; grossTwd: number; credits: number }> = {
    stripe: { orders: 0, grossTwd: 0, credits: 0 }, subscription: { orders: 0, grossTwd: 0, credits: 0 },
    airwallex: { orders: 0, grossTwd: 0, credits: 0 }, newebpay: { orders: 0, grossTwd: 0, credits: 0 },
  };
  const days = new Map<string, { day: string; revenueTwd: number; costTwd: number; orders: number; consumed: number }>();
  const dayOf = (day: string) => {
    let d = days.get(day);
    if (!d) { d = { day, revenueTwd: 0, costTwd: 0, orders: 0, consumed: 0 }; days.set(day, d); }
    return d;
  };
  const payers = new Set<string>();
  let freeCredits = 0, estimatedOrders = 0;
  for (const row of input.topups) {
    const channel = paymentChannel(row.description);
    if (!channel) { freeCredits += Math.max(0, row.amount); continue; }
    const paid = paidTwd(row, usdTwd);
    if (paid.estimated) estimatedOrders += 1;
    channels[channel].orders += 1;
    channels[channel].grossTwd += paid.twd;
    channels[channel].credits += Math.max(0, row.amount);
    payers.add(row.userId);
    const day = taipeiDay(row.createdAt);
    if (day) { const d = dayOf(day); d.revenueTwd += paid.twd; d.orders += 1; }
  }
  let consumed = 0, refunded = 0;
  for (const f of input.flows) {
    const n = Math.abs(Number(f.total) || 0);
    if (f.type === "consume") { consumed += n; if (f.day) dayOf(f.day).consumed += n; }
    else if (f.type === "refund") { refunded += n; if (f.day) dayOf(f.day).consumed -= n; }
  }
  const byKind = new Map<string, { kind: string; calls: number; costTwd: number }>();
  let costUsd = 0;
  for (const c of input.costs) {
    const usd = Number(c.costUsd) || 0;
    costUsd += usd;
    const k = byKind.get(c.kind) ?? { kind: c.kind, calls: 0, costTwd: 0 };
    k.calls += Number(c.calls) || 0; k.costTwd += usd * usdTwd;
    byKind.set(c.kind, k);
    if (c.day) dayOf(c.day).costTwd += usd * usdTwd;
  }

  const grossTwd = Object.values(channels).reduce((n, c) => n + c.grossTwd, 0);
  const orders = Object.values(channels).reduce((n, c) => n + c.orders, 0);
  const soldCredits = Object.values(channels).reduce((n, c) => n + c.credits, 0);
  const feeTwd = grossTwd * paymentFeeRate;
  const netTwd = grossTwd - feeTwd;
  const estimateTwd = costUsd * usdTwd;
  // 實際成本：AtlasCloud 帳單上真的扣的錢。讀得到、而且不是 0 才採用；
  // 帳單是 0 但我們自己有記到生成，多半是帳單格式沒讀懂，這時退回估算並說明。
  const actualRows = input.actual ?? [];
  const actualUsd = actualRows.reduce((n, r) => n + r.usd, 0);
  const actualOk = !!input.actual && (actualUsd > 0 || costUsd === 0);
  const actualByModel = new Map<string, number>();
  const actualByDay = new Map<string, number>();
  for (const r of actualRows) {
    actualByModel.set(r.model || "—", (actualByModel.get(r.model || "—") ?? 0) + r.usd);
    if (r.day) actualByDay.set(r.day, (actualByDay.get(r.day) ?? 0) + r.usd);
  }
  const costTwd = actualOk ? actualUsd * usdTwd : estimateTwd;
  const netConsumed = Math.max(0, consumed - refunded);
  const usageValueTwd = netConsumed * creditPriceTwd * (1 - paymentFeeRate);

  const months = new Map<string, { month: string; revenueTwd: number; costTwd: number; orders: number }>();
  for (const d of Array.from(days.values())) {
    const key = d.day.slice(0, 7);
    const m = months.get(key) ?? { month: key, revenueTwd: 0, costTwd: 0, orders: 0 };
    m.revenueTwd += d.revenueTwd; m.costTwd += d.costTwd; m.orders += d.orders;
    months.set(key, m);
  }
  const profitOf = (revenue: number, cost: number) => r2(revenue * (1 - paymentFeeRate) - cost);

  return {
    days: input.days,
    settings: { usdTwd, paymentFeeRate, creditPriceTwd },
    revenue: {
      grossTwd: r2(grossTwd), feeTwd: r2(feeTwd), netTwd: r2(netTwd), orders, payers: payers.size,
      averageOrderTwd: orders ? r2(grossTwd / orders) : 0, estimatedOrders,
      channels: (Object.keys(channels) as FinanceChannel[]).map(id => ({ id, orders: channels[id].orders, grossTwd: r2(channels[id].grossTwd), credits: channels[id].credits })),
    },
    cost: {
      usd: r2(costUsd), twd: r2(estimateTwd), since: input.costSince,
      /** 算毛利用的是哪一個：actual＝AtlasCloud 實際帳單，estimate＝我們自己的估算。 */
      basis: actualOk ? "actual" as const : "estimate" as const,
      usedTwd: r2(costTwd),
      actual: {
        available: actualOk,
        error: actualOk ? null : input.actual ? "AtlasCloud 帳單回傳 0 元，但這段期間有生成紀錄，先用估算。" : input.actualError ?? "沒有讀到 AtlasCloud 帳單。",
        usd: r2(actualUsd), twd: r2(actualUsd * usdTwd),
        /** 估算比實際多（正）或少（負）幾 %；沒有實際數字時是 null。 */
        estimateDiffPct: actualOk && actualUsd > 0 ? Math.round(((costUsd - actualUsd) / actualUsd) * 100) : null,
        byModel: Array.from(actualByModel.entries()).map(([model, usd]) => ({ model, usd: r2(usd), twd: r2(usd * usdTwd) })).sort((a, b) => b.twd - a.twd).slice(0, 15),
        models: actualByModel.size,
        /** 帳單的日期是 AtlasCloud 的日界（UTC），和上面台北時間的每日數字會差幾個小時。 */
        byDay: Array.from(actualByDay.entries()).map(([day, usd]) => ({ day, twd: r2(usd * usdTwd) })).sort((a, b) => b.day.localeCompare(a.day)),
      },
      byKind: Array.from(byKind.values()).map(k => ({ ...k, costTwd: r2(k.costTwd) })).sort((a, b) => b.costTwd - a.costTwd),
    },
    /** 收付實現：這段期間實收的錢減掉這段期間的生成成本。 */
    profit: { twd: r2(netTwd - costTwd), marginPct: netTwd > 0 ? Math.round(((netTwd - costTwd) / netTwd) * 100) : null, basis: actualOk ? "actual" as const : "estimate" as const },
    /** 用量基礎：使用者實際用掉的積分值多少錢，減掉成本。贈送的積分也算在內，所以會比收付實現保守。 */
    usage: { consumed, refunded, netConsumed, valueTwd: r2(usageValueTwd), profitTwd: r2(usageValueTwd - costTwd) },
    credits: {
      sold: soldCredits, free: freeCredits,
      /** 使用者手上還沒用的積分：之後用掉時要付成本，是負債。 */
      outstanding: input.outstandingCredits, outstandingTwd: r2(input.outstandingCredits * creditPriceTwd),
    },
    byDay: Array.from(days.values()).sort((a, b) => b.day.localeCompare(a.day))
      .map(d => ({ day: d.day, orders: d.orders, revenueTwd: r2(d.revenueTwd), costTwd: r2(d.costTwd), profitTwd: profitOf(d.revenueTwd, d.costTwd), consumed: Math.max(0, d.consumed) })),
    byMonth: Array.from(months.values()).sort((a, b) => b.month.localeCompare(a.month))
      .map(m => ({ month: m.month, orders: m.orders, revenueTwd: r2(m.revenueTwd), costTwd: r2(m.costTwd), profitTwd: profitOf(m.revenueTwd, m.costTwd) })),
  };
}

export type FinanceReport = ReturnType<typeof summarizeFinance>;

/** 報表轉成 CSV（每日一列），給會計用。開頭加 BOM，Excel 才不會亂碼。 */
export function financeCsv(report: FinanceReport): string {
  const actual = new Map(report.cost.actual.byDay.map(d => [d.day, d.twd]));
  const lines = [["日期", "訂單數", "收入(TWD)", "估算成本(TWD)", "估算毛利(TWD)", "用掉積分", "實際成本(TWD)"].join(",")];
  for (const d of [...report.byDay].reverse()) lines.push([d.day, d.orders, d.revenueTwd, d.costTwd, d.profitTwd, d.consumed, report.cost.actual.available ? actual.get(d.day) ?? 0 : ""].join(","));
  lines.push(["合計", report.revenue.orders, report.revenue.grossTwd, report.cost.twd, r2(report.revenue.netTwd - report.cost.twd), report.usage.netConsumed, report.cost.actual.available ? report.cost.actual.twd : ""].join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

const taipeiDaySql = (col: unknown) => sql<string>`to_char(${col} + interval '8 hours', 'YYYY-MM-DD')`;

export function registerFinanceRoutes(app: Express, deps: {
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
}) {
  app.get("/api/admin/finance", deps.requireAuth, deps.requireAdmin, async (req, res) => {
    try {
      const days = Math.min(730, Math.max(1, Math.floor(Number(req.query.days)) || 30));
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const s = costSettings();
      const [topups, flows, costs, outstanding, first] = await Promise.all([
        db.select({
          userId: creditTransactions.userId, amount: creditTransactions.amount, description: creditTransactions.description,
          paidAmount: creditTransactions.paidAmount, paidCurrency: creditTransactions.paidCurrency, createdAt: creditTransactions.createdAt,
        }).from(creditTransactions).where(and(eq(creditTransactions.type, "topup"), gte(creditTransactions.createdAt, since))),
        db.select({ day: taipeiDaySql(creditTransactions.createdAt), type: creditTransactions.type, total: sql<number>`coalesce(sum(${creditTransactions.amount}),0)::int` })
          .from(creditTransactions).where(and(sql`${creditTransactions.type} in ('consume','refund')`, gte(creditTransactions.createdAt, since)))
          .groupBy(taipeiDaySql(creditTransactions.createdAt), creditTransactions.type),
        db.select({ day: taipeiDaySql(providerCosts.createdAt), kind: providerCosts.kind, calls: sql<number>`count(*)::int`, costUsd: sql<number>`coalesce(sum(${providerCosts.costUsd}),0)::float` })
          .from(providerCosts).where(gte(providerCosts.createdAt, since)).groupBy(taipeiDaySql(providerCosts.createdAt), providerCosts.kind)
          .catch(() => [] as CostRow[]),
        db.select({ total: sql<number>`coalesce(sum(${users.credits}),0)::int` }).from(users),
        db.select({ first: sql<string | null>`to_char(min(${providerCosts.createdAt}) + interval '8 hours', 'YYYY-MM-DD')` }).from(providerCosts).catch(() => [{ first: null }]),
      ]);
      // AtlasCloud 實際帳單：依模型分組一次；列數碰到上限（可能被截斷）時，再讀一次不分組的總數。
      const ymd = (d: Date) => d.toISOString().slice(0, 10);
      const range = `start_date=${ymd(since)}&end_date=${ymd(new Date(Date.now() + 24 * 60 * 60 * 1000))}`;
      const billed = await atlasBilling(`/model-costs?${range}&group_by[]=model&limit=1000`);
      let actual = billed.ok ? atlasCostRows(billed.data) : null;
      if (actual && actual.length >= 1000) {
        const whole = await atlasBilling(`/model-costs?${range}&limit=1000`);
        const rows = whole.ok ? atlasCostRows(whole.data) : [];
        if (rows.reduce((n, r) => n + r.usd, 0) > actual.reduce((n, r) => n + r.usd, 0)) actual = rows;
      }
      const report = summarizeFinance({
        actual, actualError: billed.ok ? null : billed.error,
        days, topups, flows, costs,
        outstandingCredits: Number(outstanding[0]?.total ?? 0),
        costSince: first[0]?.first ?? null,
        settings: { usdTwd: s.usdTwd, paymentFeeRate: s.paymentFeeRate, creditPriceTwd: s.creditPriceTwd },
      });
      res.setHeader("Cache-Control", "no-store");
      if (req.query.format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="finance-${days}d.csv"`);
        return res.send(financeCsv(report));
      }
      res.json(report);
    } catch (error) {
      console.error("Error building finance report:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
      res.status(500).json({ error: "讀取財務報表失敗，請稍後再試。" });
    }
  });
}
