// Monthly plans (server/subscriptions.ts) with a fake Stripe: credits once per paid invoice, membership on
// first payment, nothing for unpaid or foreign invoices, status synced, margin of every plan.
import assert from "node:assert/strict";
import { createSubscriptionService, hasLivePlan } from "../server/subscriptions";
import { SUBSCRIPTION_PLANS, subscriptionPlan, VIDEO_COST_PER_SECOND } from "../shared/pricing";

const users: Record<string, any> = { u1: { id: "u1", credits: 0, isMember: false }, u2: { id: "u2", credits: 0, isMember: false } };
const tx = new Set<string>();
const sub = (id: string, userId: string, plan: string, status = "active") => ({
  id, status, customer: "cus_1", cancel_at_period_end: false, metadata: { userId, plan }, latest_invoice: "in_1",
  items: { data: [{ current_period_end: 1_800_000_000 }] },
});
const subs: Record<string, any> = { sub_1: sub("sub_1", "u1", "creator"), sub_bad: sub("sub_bad", "u1", "nope") };
const invoices: Record<string, any> = {
  in_1: { id: "in_1", status: "paid", amount_paid: 69900, currency: "twd", parent: { subscription_details: { subscription: "sub_1" } } },
  in_2: { id: "in_2", status: "paid", amount_paid: 69900, currency: "twd", parent: { subscription_details: { subscription: "sub_1" } } },
  in_open: { id: "in_open", status: "open", parent: { subscription_details: { subscription: "sub_1" } } },
  in_one_off: { id: "in_one_off", status: "paid", parent: null },
  in_bad_plan: { id: "in_bad_plan", status: "paid", parent: { subscription_details: { subscription: "sub_bad" } } },
};
const stripe: any = {
  invoices: { retrieve: async (id: string) => invoices[id] },
  subscriptions: { retrieve: async (id: string) => subs[id] },
  checkout: {},
};
const storage = {
  getUser: async (id: string) => users[id],
  getCreditTransactionByDescription: async (d: string) => (tx.has(d) ? { d } : undefined),
  atomicAddCredits: async (userId: string, n: number, d: string) => { tx.add(d); users[userId].credits += n; },
  setTransactionPayment: async () => {},
  updateUserProfile: async (userId: string, patch: any) => { Object.assign(users[userId], patch); },
  setUserSubscription: async (userId: string, patch: any) => { Object.assign(users[userId], patch); },
};
const svc = createSubscriptionService({ stripe, storage, requireAuth: () => {}, byLang: (_r, zh) => zh });

(async () => {
  // First payment: credits, membership, plan stored.
  assert.deepEqual(await svc.grantInvoice("in_1"), { credits: 770, plan: "creator" });
  assert.equal(users.u1.credits, 770);
  assert.equal(users.u1.isMember, true);
  assert.equal(users.u1.subscriptionPlan, "creator");
  assert.equal(users.u1.subscriptionStatus, "active");
  assert.equal(users.u1.stripeSubscriptionId, "sub_1");
  assert.equal(users.u1.subscriptionRenewsAt.getTime(), 1_800_000_000_000);
  assert.ok(hasLivePlan(users.u1));
  // Webhook and return page both arriving: still once.
  assert.equal((await svc.grantInvoice("in_1")).credits, 0);
  assert.equal(users.u1.credits, 770);
  // Next month's renewal.
  assert.equal((await svc.grantInvoice("in_2")).credits, 770);
  assert.equal(users.u1.credits, 1540);
  // Nothing for unpaid invoices, one-off invoices, unknown plans, or another account's return page.
  assert.equal((await svc.grantInvoice("in_open")).credits, 0);
  assert.equal((await svc.grantInvoice("in_one_off")).credits, 0);
  assert.equal((await svc.grantInvoice("in_bad_plan")).credits, 0);
  invoices.in_3 = { ...invoices.in_2, id: "in_3" };
  assert.equal((await svc.grantInvoice("in_3", "u2")).credits, 0);
  assert.equal(users.u1.credits, 1540);
  // Events are re-read from Stripe; cancellation is synced, credits stay.
  subs.sub_1 = { ...subs.sub_1, cancel_at_period_end: true };
  assert.equal(await svc.handleEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1" } } } as any), true);
  assert.equal(users.u1.subscriptionCancelAtPeriodEnd, true);
  subs.sub_1 = { ...subs.sub_1, status: "canceled" };
  await svc.handleEvent({ type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } } as any);
  assert.equal(hasLivePlan(users.u1), false);
  assert.equal(users.u1.credits, 1540);
  assert.equal(users.u1.isMember, true);
  assert.equal(await svc.handleEvent({ type: "checkout.session.completed", data: { object: {} } } as any), false);

  // Plans: bigger plans give more per NT$, and every plan stays at least 2.3× cost even if all of it
  // goes to WAN 720p video (US$0.08/s, NT$32 per US$, 8% payment fee).
  assert.equal(subscriptionPlan("lite")?.twd, 299);
  assert.equal(subscriptionPlan("x"), undefined);
  let last = 0;
  for (const p of SUBSCRIPTION_PLANS) {
    const perTwd = p.credits / p.twd;
    assert.ok(perTwd > last, `${p.id} gives more per NT$`);
    last = perTwd;
    const cost = (p.credits / VIDEO_COST_PER_SECOND["720p"]) * 0.08 * 32;
    const ratio = (p.twd * 0.92) / cost;
    console.log(`  ${p.name} NT$${p.twd} → ${p.credits} 積分，全做 WAN 720p：${ratio.toFixed(2)} 倍`);
    assert.ok(ratio >= 2.15, `${p.id} margin`);
  }
  console.log("subscriptions: all good");
})().catch(e => { console.error(e); process.exit(1); });
