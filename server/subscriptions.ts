/**
 * 月費方案（SUBSCRIPTION_PLANS in shared/pricing.ts），Stripe 每月自動扣款。
 *
 *   POST /api/subscription/checkout  { plan }   → Stripe 訂閱付款頁
 *   POST /api/subscription/verify    { sessionId } 付款完成回到網站時補發（和 webhook 誰先到都只發一次）
 *   POST /api/subscription/cancel               到期後停止（這期已付的照用）
 *   POST /api/subscription/resume               取消前反悔
 *   GET  /api/subscription                      目前方案
 *
 * 積分只在「Stripe 上確認已付款的帳單」發：webhook 收到 invoice.paid 時，一律再向 Stripe 取一次帳單
 * 與訂閱核對（不信任 webhook 內容本身），帳單編號寫進積分紀錄，重複的事件不會多發。
 * 訂閱中的帳號算會員（isMember），取消或扣款失敗不收回已發的積分與會員資格。
 */
import { realEmail } from "@shared/lineAccount";
import type { Express, Request, Response, NextFunction } from "express";
import type Stripe from "stripe";
import { SUBSCRIPTION_PLANS, subscriptionPlan } from "@shared/pricing";
import type { User } from "@shared/schema";

type SubPatch = Partial<Pick<User, "subscriptionPlan" | "subscriptionStatus" | "stripeCustomerId" | "stripeSubscriptionId" | "subscriptionRenewsAt" | "subscriptionCancelAtPeriodEnd">>;

export type SubscriptionDeps = {
  stripe: Pick<Stripe, "checkout" | "invoices" | "subscriptions">;
  storage: {
    getUser(id: string): Promise<User | undefined>;
    getCreditTransactionByDescription(d: string): Promise<unknown>;
    atomicAddCredits(userId: string, amount: number, description: string): Promise<unknown>;
    setTransactionPayment(description: string, amountMinor: number, currency: string): Promise<unknown>;
    updateUserProfile(userId: string, patch: { isMember?: boolean; memberSince?: Date | null }): Promise<unknown>;
    setUserSubscription(userId: string, patch: SubPatch): Promise<unknown>;
  };
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  byLang: (req: Request, zh: string, en: string) => string;
};

/** 還在扣款中的狀態（不能再訂第二個）。 */
export const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "incomplete"]);

export function hasLivePlan(u: Pick<User, "stripeSubscriptionId" | "subscriptionStatus"> | undefined): boolean {
  return !!u?.stripeSubscriptionId && LIVE_STATUSES.has(u.subscriptionStatus ?? "");
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);

export function createSubscriptionService(deps: SubscriptionDeps) {
  const { stripe, storage } = deps;

  /** 把 Stripe 上的訂閱狀態寫回帳號。 */
  async function sync(sub: Stripe.Subscription): Promise<void> {
    const userId = sub.metadata?.userId;
    if (!userId) return;
    const end = sub.items?.data?.[0]?.current_period_end;
    await storage.setUserSubscription(userId, {
      subscriptionPlan: subscriptionPlan(sub.metadata?.plan)?.id ?? null,
      subscriptionStatus: sub.status,
      stripeSubscriptionId: sub.id,
      stripeCustomerId: idOf(sub.customer as any),
      subscriptionRenewsAt: end ? new Date(end * 1000) : null,
      subscriptionCancelAtPeriodEnd: !!sub.cancel_at_period_end,
    });
  }

  /**
   * 一張帳單付清就發一次積分。帳單與訂閱都向 Stripe 重新讀取。回傳發了多少（已發過或不符合就是 0）。
   * expectUserId：回到網站時的核對，必須是同一個帳號。
   */
  async function grantInvoice(invoiceId: string, expectUserId?: string): Promise<{ credits: number; plan?: string }> {
    const invoice = await stripe.invoices.retrieve(invoiceId);
    if (invoice.status !== "paid") return { credits: 0 };
    const subId = idOf(invoice.parent?.subscription_details?.subscription as any);
    if (!subId) return { credits: 0 };
    const sub = await stripe.subscriptions.retrieve(subId);
    const userId = sub.metadata?.userId;
    const plan = subscriptionPlan(sub.metadata?.plan);
    if (!userId || !plan) return { credits: 0 };
    if (expectUserId && expectUserId !== userId) return { credits: 0 };
    await sync(sub);
    const ref = `Stripe 訂閱 ${invoice.id}`;
    if (await storage.getCreditTransactionByDescription(ref)) return { credits: 0, plan: plan.id };
    await storage.atomicAddCredits(userId, plan.credits, ref);
    await storage.setTransactionPayment(ref, invoice.amount_paid ?? 0, invoice.currency ?? "twd").catch(() => {});
    const u = await storage.getUser(userId);
    if (u && !u.isMember) await storage.updateUserProfile(userId, { isMember: true, memberSince: u.memberSince ?? new Date() });
    return { credits: plan.credits, plan: plan.id };
  }

  /** Webhook 事件（已在 routes.ts 驗簽或解析）。只看 id，內容都向 Stripe 重讀。 */
  async function handleEvent(event: Stripe.Event): Promise<boolean> {
    if (event.type === "invoice.paid") {
      const id = (event.data.object as Stripe.Invoice).id;
      if (id) await grantInvoice(id);
      return true;
    }
    if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted" || event.type === "customer.subscription.created") {
      const id = (event.data.object as Stripe.Subscription).id;
      await sync(await stripe.subscriptions.retrieve(id));
      return true;
    }
    return false;
  }

  return { sync, grantInvoice, handleEvent };
}

export function registerSubscriptionRoutes(app: Express, deps: SubscriptionDeps) {
  const svc = createSubscriptionService(deps);
  const { stripe, storage, requireAuth, byLang } = deps;

  app.get("/api/subscription", requireAuth, async (req, res) => {
    const u = await storage.getUser(req.session.userId!);
    res.json({
      plans: SUBSCRIPTION_PLANS,
      current: hasLivePlan(u) ? {
        plan: u!.subscriptionPlan, status: u!.subscriptionStatus,
        renewsAt: u!.subscriptionRenewsAt, cancelAtPeriodEnd: !!u!.subscriptionCancelAtPeriodEnd,
      } : null,
    });
  });

  app.post("/api/subscription/checkout", requireAuth, async (req, res) => {
    try {
      const plan = subscriptionPlan(req.body?.plan);
      if (!plan) return res.status(400).json({ error: "沒有這個方案" });
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(404).json({ error: "用戶不存在" });
      if (hasLivePlan(user)) return res.status(400).json({ error: "你已經有月費方案了。要換方案，請先取消，到期後再訂新的。", code: "already_subscribed" });
      const protocol = req.headers["x-forwarded-proto"] || "https";
      const baseUrl = `${protocol}://${req.headers.host}`;
      const meta = { userId: user.id, plan: plan.id };
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        payment_method_types: ["card"],
        line_items: [{
          price_data: {
            currency: "twd",
            unit_amount: plan.twd * 100,
            recurring: { interval: "month" },
            product_data: {
              name: byLang(req, `AI 創意工坊 - ${plan.name}月費`, `AI Creative Studio - ${plan.id} monthly plan`),
              description: byLang(req, `每月 ${plan.credits} 積分，可隨時取消`, `${plan.credits} credits every month, cancel any time`),
            },
          },
          quantity: 1,
        }],
        ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : realEmail(user.email) ? { customer_email: user.email } : {}),
        subscription_data: { metadata: meta },
        metadata: { ...meta, kind: "subscription" },
        success_url: `${baseUrl}/store?subscription=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/store?subscription=cancelled`,
      });
      res.json({ url: session.url });
    } catch (e: any) {
      console.error("[Subscription] checkout failed:", e?.message);
      res.status(500).json({ error: "無法建立訂閱付款頁面" });
    }
  });

  app.post("/api/subscription/verify", requireAuth, async (req, res) => {
    try {
      const sessionId = String(req.body?.sessionId ?? "");
      if (!/^cs_[\w]+$/.test(sessionId)) return res.status(400).json({ error: "缺少 session ID" });
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.metadata?.userId !== req.session.userId) return res.status(403).json({ error: "付款用戶不匹配" });
      const subId = idOf(session.subscription as any);
      if (!subId) return res.status(400).json({ error: "訂閱尚未建立" });
      const sub = await stripe.subscriptions.retrieve(subId);
      const invoiceId = idOf(sub.latest_invoice as any);
      const r = invoiceId ? await svc.grantInvoice(invoiceId, req.session.userId) : { credits: 0 };
      if (!invoiceId) await svc.sync(sub);
      const u = await storage.getUser(req.session.userId!);
      res.json({ success: sub.status === "active" || sub.status === "trialing", credits: r.credits, plan: subscriptionPlan(sub.metadata?.plan)?.id, newBalance: u?.credits });
    } catch (e: any) {
      console.error("[Subscription] verify failed:", e?.message);
      res.status(500).json({ error: "驗證訂閱失敗" });
    }
  });

  const setCancel = (cancel: boolean) => async (req: Request, res: Response) => {
    try {
      const u = await storage.getUser(req.session.userId!);
      if (!hasLivePlan(u)) return res.status(400).json({ error: "目前沒有月費方案" });
      const sub = await stripe.subscriptions.update(u!.stripeSubscriptionId!, { cancel_at_period_end: cancel });
      await svc.sync(sub);
      res.json({ ok: true, cancelAtPeriodEnd: sub.cancel_at_period_end });
    } catch (e: any) {
      console.error("[Subscription] update failed:", e?.message);
      res.status(500).json({ error: cancel ? "取消失敗，請稍後再試" : "恢復失敗，請稍後再試" });
    }
  };
  app.post("/api/subscription/cancel", requireAuth, setCancel(true));
  app.post("/api/subscription/resume", requireAuth, setCancel(false));

  return svc;
}
