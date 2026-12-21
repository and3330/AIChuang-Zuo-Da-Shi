// Stripe webhook 安全檢查測試：npx tsx scripts/test-stripe-webhook.ts
import assert from "node:assert/strict";
import { parseStripeWebhook, isProductionRuntime, fetchPaidCheckoutSession } from "../server/stripeWebhook";

const fakeEvent = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_test_1" } } };
const body = Buffer.from(JSON.stringify(fakeEvent));
const construct = (_b: any, sig: string, secret: string) => {
  if (sig !== "good" || secret !== "whsec_x") throw new Error("bad signature");
  return fakeEvent as any;
};

async function main() {
  // 正式站沒密鑰：拒收
  let r = parseStripeWebhook({ body, signature: undefined, secret: undefined, production: true, constructEvent: construct });
  assert.equal(r.ok, false); if (!r.ok) assert.equal(r.status, 503);

  // 有密鑰但沒簽章／簽章錯：拒收
  r = parseStripeWebhook({ body, signature: undefined, secret: "whsec_x", production: true, constructEvent: construct });
  assert.equal(r.ok, false);
  r = parseStripeWebhook({ body, signature: "forged", secret: "whsec_x", production: true, constructEvent: construct });
  assert.equal(r.ok, false); if (!r.ok) assert.equal(r.status, 400);

  // 簽章正確：收
  r = parseStripeWebhook({ body, signature: "good", secret: "whsec_x", production: true, constructEvent: construct });
  assert.equal(r.ok, true);

  // 開發環境沒密鑰：可收，但壞 JSON 拒收
  r = parseStripeWebhook({ body, signature: undefined, secret: undefined, production: false, constructEvent: construct });
  assert.equal(r.ok, true);
  r = parseStripeWebhook({ body: Buffer.from("{}"), signature: undefined, secret: undefined, production: false, constructEvent: construct });
  assert.equal(r.ok, false);

  // 正式環境判斷
  assert.equal(isProductionRuntime({ NODE_ENV: "production" } as any), true);
  assert.equal(isProductionRuntime({ REPLIT_DEPLOYMENT: "1" } as any), true);
  assert.equal(isProductionRuntime({ NODE_ENV: "development" } as any), false);

  // 回 Stripe 重查：只認真的付清單次付款
  const sessions: Record<string, any> = {
    cs_paid: { id: "cs_paid", mode: "payment", payment_status: "paid", metadata: { userId: "u1", credits: "100" } },
    cs_unpaid: { id: "cs_unpaid", mode: "payment", payment_status: "unpaid" },
    cs_sub: { id: "cs_sub", mode: "subscription", payment_status: "paid" },
  };
  const stripe = { checkout: { sessions: { retrieve: async (id: string) => {
    if (!sessions[id]) throw new Error("No such checkout.session");
    return sessions[id];
  } } } };
  assert.equal((await fetchPaidCheckoutSession(stripe, "cs_paid"))?.id, "cs_paid");
  assert.equal(await fetchPaidCheckoutSession(stripe, "cs_unpaid"), null);
  assert.equal(await fetchPaidCheckoutSession(stripe, "cs_sub"), null);
  assert.equal(await fetchPaidCheckoutSession(stripe, "../evil"), null);
  assert.equal(await fetchPaidCheckoutSession(stripe, undefined), null);
  await assert.rejects(fetchPaidCheckoutSession(stripe, "cs_forged"));

  console.log("test-stripe-webhook: all good");
}

main().catch((e) => { console.error(e); process.exit(1); });
