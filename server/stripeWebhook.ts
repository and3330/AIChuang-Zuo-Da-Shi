import type Stripe from "stripe";

// Stripe webhook 安全檢查。
// 1. 正式站一定要有 STRIPE_WEBHOOK_SECRET，沒有簽章的通知一律拒收。
// 2. 單次儲值不信任通知內容：拿 session id 回 Stripe 重新查，查到的才算數。

export function isProductionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" || env.REPLIT_DEPLOYMENT === "1";
}

type ParseResult = { ok: true; event: Stripe.Event } | { ok: false; status: number; error: string };

export function parseStripeWebhook(opts: {
  body: unknown;
  signature: string | undefined;
  secret: string | undefined;
  production: boolean;
  constructEvent: (body: any, sig: string, secret: string) => Stripe.Event;
}): ParseResult {
  const { body, signature, secret, production, constructEvent } = opts;
  if (secret) {
    if (!signature) return { ok: false, status: 400, error: "missing stripe-signature" };
    try {
      return { ok: true, event: constructEvent(body, signature, secret) };
    } catch (err: any) {
      return { ok: false, status: 400, error: `signature verification failed: ${err?.message ?? "unknown"}` };
    }
  }
  if (production) {
    // 正式站沒設簽章密鑰：寧可不收，也不能讓人偽造付款通知。
    return { ok: false, status: 503, error: "webhook signing secret not configured" };
  }
  try {
    const raw = Buffer.isBuffer(body) ? body.toString("utf8") : body;
    const event = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!event || typeof event !== "object" || typeof (event as any).type !== "string") {
      return { ok: false, status: 400, error: "invalid event" };
    }
    return { ok: true, event: event as Stripe.Event };
  } catch (err: any) {
    return { ok: false, status: 400, error: `invalid JSON: ${err?.message ?? "unknown"}` };
  }
}

// 拿通知裡的 session id 回 Stripe 查一次；只有真的付清的單次付款才回傳。
export async function fetchPaidCheckoutSession(
  stripe: { checkout: { sessions: { retrieve: (id: string) => Promise<Stripe.Checkout.Session> } } },
  sessionId: unknown,
): Promise<Stripe.Checkout.Session | null> {
  if (typeof sessionId !== "string" || !/^cs_\w+$/.test(sessionId)) return null;
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (!session || session.id !== sessionId) return null;
  if (session.mode !== "payment" || session.payment_status !== "paid") return null;
  return session;
}
