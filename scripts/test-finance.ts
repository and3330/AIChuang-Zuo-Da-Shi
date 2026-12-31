// 後台財務報表的算法（server/finance.ts）。用假資料，不連資料庫。
//   npx tsx --tsconfig tsconfig.json scripts/test-finance.ts
import assert from "node:assert/strict";
import { atlasCostRows, financeCsv, paidTwd, paymentChannel, summarizeFinance, taipeiDay } from "../server/finance";

// 哪些加值算收入
assert.equal(paymentChannel("Stripe 付款 cs_1"), "stripe");
assert.equal(paymentChannel("Stripe 訂閱 in_1"), "subscription");
assert.equal(paymentChannel("Airwallex 付款 int_1"), "airwallex");
assert.equal(paymentChannel("藍新付款 A1"), "newebpay");
for (const free of ["註冊歡迎獎勵", "LINE 註冊歡迎獎勵", "加值 100 積分", "管理員調整", "", null, undefined]) assert.equal(paymentChannel(free), null, String(free));

// 實收金額：資料庫存的是最小單位（分）；美金換成台幣；沒記的以 1 積分 1 元估
assert.deepEqual(paidTwd({ amount: 500, paidAmount: 50000, paidCurrency: "twd" }, 32), { twd: 500, estimated: false });
assert.deepEqual(paidTwd({ amount: 3000, paidAmount: 9900, paidCurrency: "USD" }, 32), { twd: 3168, estimated: false });
assert.deepEqual(paidTwd({ amount: 300, paidAmount: null, paidCurrency: null }, 32), { twd: 300, estimated: true });
assert.deepEqual(paidTwd({ amount: 0, paidAmount: 0, paidCurrency: "twd" }, 32), { twd: 0, estimated: false });

// 日期用台北時間：UTC 16:00 已經是台北隔天
assert.equal(taipeiDay("2026-12-30T15:59:59Z"), "2026-12-30");
assert.equal(taipeiDay("2026-12-30T16:00:00Z"), "2026-12-31");
assert.equal(taipeiDay(null), "");

const settings = { usdTwd: 32, paymentFeeRate: 0.08, creditPriceTwd: 1 };
const report = summarizeFinance({
  days: 30, settings, outstandingCredits: 17105, costSince: "2026-12-04",
  topups: [
    { userId: "a", amount: 500, description: "藍新付款 A1", paidAmount: 50000, paidCurrency: "twd", createdAt: "2026-12-29T03:00:00Z" },
    { userId: "a", amount: 1000, description: "Stripe 付款 cs_1", paidAmount: 100000, paidCurrency: "twd", createdAt: "2026-12-29T18:00:00Z" }, // 台北 12-30
    { userId: "b", amount: 3000, description: "Stripe 付款 cs_2", paidAmount: 9900, paidCurrency: "usd", createdAt: "2026-11-20T03:00:00Z" },
    { userId: "c", amount: 300, description: "Airwallex 付款 int_1", paidAmount: null, paidCurrency: null, createdAt: "2026-12-30T03:00:00Z" },
    { userId: "d", amount: 800, description: "Stripe 訂閱 in_1", paidAmount: 79900, paidCurrency: "twd", createdAt: "2026-12-30T04:00:00Z" },
    { userId: "e", amount: 30, description: "註冊歡迎獎勵", paidAmount: null, paidCurrency: null, createdAt: "2026-12-30T03:00:00Z" },
    { userId: "a", amount: 200, description: "加值 200 積分", paidAmount: null, paidCurrency: null, createdAt: "2026-12-30T03:00:00Z" },
  ],
  flows: [
    { day: "2026-12-29", type: "consume", total: -400 },
    { day: "2026-12-30", type: "consume", total: -700 },
    { day: "2026-12-30", type: "refund", total: 100 },
  ],
  costs: [
    { day: "2026-12-29", kind: "image", calls: 20, costUsd: 0.5 },
    { day: "2026-12-30", kind: "video", calls: 4, costUsd: 4 },
    { day: "2026-12-30", kind: "image", calls: 10, costUsd: 0.25 },
  ],
});

// 收入：500 + 1000 + 3168 + 300 + 799 = 5767；手續費 8%
assert.equal(report.revenue.grossTwd, 5767);
assert.equal(report.revenue.feeTwd, 461.36);
assert.equal(report.revenue.netTwd, 5305.64);
assert.equal(report.revenue.orders, 5);
assert.equal(report.revenue.payers, 4);
assert.equal(report.revenue.averageOrderTwd, 1153.4);
assert.equal(report.revenue.estimatedOrders, 1);
assert.deepEqual(report.revenue.channels, [
  { id: "stripe", orders: 2, grossTwd: 4168, credits: 4000 },
  { id: "subscription", orders: 1, grossTwd: 799, credits: 800 },
  { id: "airwallex", orders: 1, grossTwd: 300, credits: 300 },
  { id: "newebpay", orders: 1, grossTwd: 500, credits: 500 },
]);
// 成本：4.75 美金 × 32 = 152，全部是台幣，不會再把台幣乘一次匯率
assert.equal(report.cost.usd, 4.75);
assert.equal(report.cost.twd, 152);
assert.deepEqual(report.cost.byKind, [{ kind: "video", calls: 4, costTwd: 128 }, { kind: "image", calls: 30, costTwd: 24 }]);
assert.equal(report.profit.twd, 5153.64);
assert.equal(report.profit.marginPct, 97);
// 積分
assert.deepEqual(report.credits, { sold: 5600, free: 230, outstanding: 17105, outstandingTwd: 17105 });
assert.deepEqual(report.usage, { consumed: 1100, refunded: 100, netConsumed: 1000, valueTwd: 920, profitTwd: 768 });
// 每日（新的在前）與每月
assert.deepEqual(report.byDay.map(d => d.day), ["2026-12-30", "2026-12-29", "2026-11-20"]);
assert.deepEqual(report.byDay[0], { day: "2026-12-30", orders: 3, revenueTwd: 2099, costTwd: 136, profitTwd: 1795.08, consumed: 600 });
assert.deepEqual(report.byDay[1], { day: "2026-12-29", orders: 1, revenueTwd: 500, costTwd: 16, profitTwd: 444, consumed: 400 });
assert.deepEqual(report.byMonth, [
  { month: "2026-12", orders: 4, revenueTwd: 2599, costTwd: 152, profitTwd: 2239.08 },
  { month: "2026-11", orders: 1, revenueTwd: 3168, costTwd: 0, profitTwd: 2914.56 },
]);
assert.equal(r(report.byDay.reduce((n, d) => n + d.revenueTwd, 0)), report.revenue.grossTwd, "每日加總等於總收入");
assert.equal(r(report.byDay.reduce((n, d) => n + d.costTwd, 0)), report.cost.twd, "每日加總等於總成本");

// 沒有收款：毛利是負的成本，毛利率不顯示
const empty = summarizeFinance({ days: 7, settings, outstandingCredits: 0, costSince: null, topups: [], flows: [], costs: [{ day: "2026-12-30", kind: "image", calls: 1, costUsd: 1 }] });
assert.equal(empty.profit.twd, -32);
assert.equal(empty.profit.marginPct, null);
assert.equal(empty.revenue.averageOrderTwd, 0);

// CSV：日期由舊到新，開頭有 BOM
const csv = financeCsv(report);
assert.ok(csv.startsWith("\uFEFF日期,訂單數,收入(TWD),估算成本(TWD),估算毛利(TWD),用掉積分,實際成本(TWD)\r\n2026-11-20,1,3168,0,2914.56,0,\r\n"));
assert.ok(csv.endsWith("2026-12-30,3,2099,136,1795.08,600,\r\n合計,5,5767,152,5153.64,1000,\r\n"));

// 沒給實際帳單：用估算，並說明原因
assert.equal(report.cost.basis, "estimate");
assert.equal(report.cost.usedTwd, 152);
assert.equal(report.cost.actual.available, false);
assert.equal(report.profit.basis, "estimate");

// AtlasCloud 帳單格式寬鬆讀：一天一桶、桶裡依模型分組；金額可能是數字或 { value }
const rows = atlasCostRows({ data: [
  { date: "2026-12-29", results: [{ model: "seedream", cost: 1.5 }, { model: "kling", cost: { value: "2.5" } }] },
  { start_time: "2026-12-30T00:00:00Z", groups: [{ model_id: "kling", amount: 2 }, { model_id: "free", amount: 0 }] },
] });
assert.deepEqual(rows, [{ day: "2026-12-29", model: "seedream", usd: 1.5 }, { day: "2026-12-29", model: "kling", usd: 2.5 }, { day: "2026-12-30", model: "kling", usd: 2 }]);
assert.deepEqual(atlasCostRows([{ day: "2026-12-30", total: 3 }]), [{ day: "2026-12-30", model: "", usd: 3 }]);
assert.deepEqual(atlasCostRows(null), []);
assert.deepEqual(atlasCostRows({ message: "nope" }), []);

// 有實際帳單：毛利改用實際成本；估算和實際差多少要算出來
const base = { days: 30, settings, outstandingCredits: 0, costSince: null, flows: [],
  topups: [{ userId: "a", amount: 1000, description: "藍新付款 A1", paidAmount: 100000, paidCurrency: "twd", createdAt: "2026-12-29T03:00:00Z" }],
  costs: [{ day: "2026-12-29", kind: "video", calls: 4, costUsd: 4.5 }] };
const real = summarizeFinance({ ...base, actual: rows });
assert.equal(real.cost.basis, "actual");
assert.equal(real.cost.twd, 144, "估算照舊留著");
assert.equal(real.cost.actual.usd, 6);
assert.equal(real.cost.actual.twd, 192);
assert.equal(real.cost.usedTwd, 192);
assert.equal(real.cost.actual.estimateDiffPct, -25, "估算比實際少 25%");
assert.deepEqual(real.cost.actual.byModel, [{ model: "kling", usd: 4.5, twd: 144 }, { model: "seedream", usd: 1.5, twd: 48 }]);
assert.deepEqual(real.cost.actual.byDay, [{ day: "2026-12-30", twd: 64 }, { day: "2026-12-29", twd: 128 }]);
assert.equal(real.profit.twd, 728, "實收 920 − 實際成本 192");
assert.equal(real.profit.basis, "actual");
assert.ok(financeCsv(real).endsWith("2026-12-29,1,1000,144,776,0,128\r\n合計,1,1000,144,776,0,192\r\n"));
// 帳單是 0 但我們有記到生成：多半是沒讀懂，退回估算
const zero = summarizeFinance({ ...base, actual: [] });
assert.equal(zero.cost.basis, "estimate");
assert.equal(zero.profit.twd, 776);
assert.ok(zero.cost.actual.error);
// 帳單讀不到：把原因帶出去
assert.equal(summarizeFinance({ ...base, actual: null, actualError: "連不上 AtlasCloud 帳務 API。" }).cost.actual.error, "連不上 AtlasCloud 帳務 API。");
// 真的沒有任何生成：實際 0 元也算數
assert.equal(summarizeFinance({ ...base, costs: [], actual: [] }).cost.basis, "actual");

function r(n: number) { return Math.round(n * 100) / 100; }
console.log("finance: all good");
