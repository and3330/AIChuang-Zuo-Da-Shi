import { tr } from "@/lib/i18n";
import { sendMetaEvent, trackPaymentConfirmed, trackPurchase } from "@/lib/metaPixel";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useUser } from "@/hooks/use-user";
import { useToast } from "@/hooks/use-toast";
import { useSeo } from "@/hooks/use-seo";
import { NavigationHeader } from "@/components/AppNav";
import { hasGoldAccess } from "@/lib/zone";
import { GOLD_MEMBERSHIP, IMAGE_COST, MEMBERSHIP, MIN_TOPUP, SIGNUP_CREDITS, SUBSCRIPTION_PLANS, TOPUP_PACKS, TRIAL, topupCredits } from "@shared/pricing";
import { goldApplicationDone } from "@shared/safety";
import { PaymentPicker, usePaymentProvider } from "@/components/PaymentPicker";

// 會員商城（/store）：所有付費都在這一頁。數字都在 shared/pricing.ts。
//
// 三個階段，畫面只顯示目前階段該看到的東西：
//   1. 還不是會員   小試身手（TRIAL，每個帳號一次）與正式會員（MEMBERSHIP）；儲值包看得到但上鎖。
//   2. 正式會員     儲值包（TOPUP_PACKS，金額越大加贈越多）與自訂金額。
//   3. 正式會員，而且已經在帳戶設定完成黃金會員申請（goldApplicationDone：Email 認證、真實姓名、同意條款）
//      才會出現黃金會員（GOLD_MEMBERSHIP）。條款已經在申請時同意過，這裡直接付款。
// 黃金會員付款成功回來會跳出導覽，告訴使用者從「我的」選單進入黃金專區。
// 月費方案（SUBSCRIPTION_PLANS，server/subscriptions.ts）每個階段都看得到；訂閱就算會員，只走 Stripe。

type Kind = "trial" | "membership" | "topup" | "gold";
const POPULAR_PACK = 500;

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) {
    try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return j.error; } catch { /* fall through */ }
  }
  return msg;
}

const images = (credits: number) => Math.floor(credits / IMAGE_COST);
const bonusPercent = (twd: number, credits: number) => Math.round((credits / twd - 1) * 100);

type SubInfo = { current: null | { plan: string; status: string; renewsAt: string | null; cancelAtPeriodEnd: boolean } };
const POPULAR_PLAN = "creator";

function SubscriptionPlans() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<SubInfo>({ queryKey: ["/api/subscription"] });
  const [busy, setBusy] = useState("");
  const current = data?.current ?? null;
  const currentPlan = SUBSCRIPTION_PLANS.find(p => p.id === current?.plan);
  const renews = current?.renewsAt ? new Date(current.renewsAt).toLocaleDateString() : "";

  const subscribe = async (plan: string) => {
    setBusy(plan);
    try {
      const data = await (await apiRequest("POST", "/api/subscription/checkout", { plan })).json();
      if (!data.url) throw new Error(tr("無法建立付款頁面"));
      sendMetaEvent("InitiateCheckout");
      window.location.href = data.url;
    } catch (e) {
      toast({ title: tr("無法前往付款"), description: errorText(e), variant: "destructive" });
      setBusy("");
    }
  };
  const setCancel = async (cancel: boolean) => {
    if (cancel && !window.confirm(tr("確定取消月費？這一期已付的積分照常可用，到期後不再扣款。"))) return;
    setBusy(cancel ? "cancel" : "resume");
    try {
      await apiRequest("POST", cancel ? "/api/subscription/cancel" : "/api/subscription/resume", {});
      await queryClient.invalidateQueries({ queryKey: ["/api/subscription"] });
      toast({ title: cancel ? tr("已取消月費，到期後停止") : tr("已恢復月費") });
    } catch (e) {
      toast({ title: tr("操作失敗"), description: errorText(e), variant: "destructive" });
    } finally { setBusy(""); }
  };

  return (
    <section className="bg-white border border-indigo-100 rounded-3xl p-5 md:p-6" data-testid="store-subscription">
      <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900 mb-1">
        <span className="w-8 h-8 rounded-xl bg-brand-soft text-indigo-600 flex items-center justify-center text-sm"><i className="fas fa-rotate" /></span>
        {tr("月費方案")}
      </h2>
      <p className="text-xs text-slate-500 mb-4">{tr("每月自動扣款、每月送積分，積分不會過期。訂閱就算會員，可隨時取消。")}</p>
      {current && currentPlan && (
        <div className="mb-4 rounded-2xl bg-indigo-50 border border-indigo-200 p-4 flex items-center justify-between gap-3 flex-wrap" data-testid="subscription-current">
          <p className="text-sm text-slate-700">
            {tr("目前方案：{0}（每月 {1} 積分）", { 0: tr(currentPlan.name), 1: currentPlan.credits })}
            {renews && <span className="block text-xs text-slate-500 mt-0.5">{current.cancelAtPeriodEnd ? tr("已取消，{0} 到期後停止", { 0: renews }) : current.status === "past_due" ? tr("扣款失敗，請到 Stripe 更新付款方式") : tr("下次扣款：{0}", { 0: renews })}</span>}
          </p>
          <button onClick={() => setCancel(!current.cancelAtPeriodEnd)} disabled={!!busy}
            className="min-h-10 px-4 rounded-full border border-slate-300 text-sm text-slate-700 disabled:opacity-50" data-testid="button-subscription-toggle">
            {current.cancelAtPeriodEnd ? tr("恢復月費") : tr("取消月費")}
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {SUBSCRIPTION_PLANS.map(p => {
          const mine = current?.plan === p.id;
          return (
            <div key={p.id} className={`relative rounded-3xl border-2 p-5 flex flex-col ${p.id === POPULAR_PLAN ? "border-indigo-400 bg-brand-soft" : "border-slate-200"}`} data-testid={`plan-${p.id}`}>
              {p.id === POPULAR_PLAN && <span className="absolute -top-3 left-5 px-3 py-1 rounded-full bg-fuchsia-500 text-white text-[0.6875rem] font-bold">{tr("最多人選")}</span>}
              <p className="text-xs font-semibold text-indigo-600">{tr(p.name)}</p>
              <p className="mt-1 text-3xl font-bold text-slate-900">NT${p.twd.toLocaleString()}<span className="text-sm font-normal text-slate-500">{tr("／月")}</span></p>
              <ul className="mt-3 space-y-1.5 text-sm text-slate-600 flex-1">
                <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("每月 {0} 積分（加贈 {1}%）", { 0: p.credits.toLocaleString(), 1: bonusPercent(p.twd, p.credits) })}</li>
                <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("約 {0} 張圖", { 0: images(p.credits) })}</li>
                <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("隨時取消，已付的這期照用")}</li>
              </ul>
              <button onClick={() => subscribe(p.id)} disabled={!!busy || !!current}
                className={`mt-4 h-12 rounded-full text-sm font-semibold disabled:opacity-50 ${p.id === POPULAR_PLAN ? "bg-indigo-600 text-white shadow-glow" : "border-2 border-indigo-200 text-indigo-700"}`} data-testid={`button-plan-${p.id}`}>
                {mine ? tr("目前方案") : busy === p.id ? tr("前往付款中…") : tr("訂閱 NT${0}／月", { 0: p.twd.toLocaleString() })}
              </button>
            </div>
          );
        })}
      </div>
      <p className="text-[0.6875rem] text-slate-500 mt-3">{tr("月費用信用卡經 Stripe 每月扣款。要換方案，請先取消，到期後再訂新的。")}</p>
    </section>
  );
}

export default function StorePage() {
  const { user } = useUser();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"topup" | "plan">("topup");
  const [amount, setAmount] = useState<number>(POPULAR_PACK);
  const [customAmount, setCustomAmount] = useState("");
  const [paying, setPaying] = useState<"" | Kind>("");
  const [showGoldGuide, setShowGoldGuide] = useState(false);
  const pay = usePaymentProvider();

  useSeo({
    title: tr("會員商城 - 開通會員與儲值積分 | AI 創意工坊"),
    description: tr("AI 創意工坊會員商城：小試身手 US${0}、開通會員 US${1}，會員可加購積分，金額越大加贈越多。", { 0: TRIAL.priceUsd, 1: MEMBERSHIP.priceUsd }),
    keywords: tr("會員,積分,儲值,AI 圖片生成"),
  });

  // Coming back from Stripe or Airwallex: confirm the payment and refresh the balance.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const payment = params.get("payment");
    const sessionId = params.get("session_id");
    const intentId = params.get("provider") === "airwallex" ? params.get("intent_id") : null;
    const paymentId = sessionId || intentId;
    if (payment === "success" && paymentId) {
      window.history.replaceState({}, "", "/store");
      (async () => {
        try {
          const res = intentId
            ? await apiRequest("POST", "/api/airwallex/verify", { intentId })
            : await apiRequest("POST", "/api/stripe/verify-session", { sessionId });
          const data = await res.json();
          if (data.success && !data.gold && data.kind !== "gold") {
            trackPaymentConfirmed(paymentId);
            trackPurchase(data.purchase);
          }
          await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
          queryClient.invalidateQueries({ queryKey: ["/api/credits/transactions"] });
          if (data.gold) setShowGoldGuide(true);
          else toast({ title: data.membership ? tr("會員已開通") : tr("積分已到帳"), description: tr("{0} 積分已加入帳戶。", { 0: data.credits }) });
        } catch (e) {
          toast({ title: tr("付款確認中"), description: tr("{0}。請稍後重新整理頁面。", { 0: errorText(e) }), variant: "destructive" });
        }
      })();
    } else if (params.get("subscription") === "success" && sessionId) {
      window.history.replaceState({}, "", "/store");
      (async () => {
        try {
          const data = await (await apiRequest("POST", "/api/subscription/verify", { sessionId })).json();
          if (data.success) trackPaymentConfirmed(sessionId);
          await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
          queryClient.invalidateQueries({ queryKey: ["/api/subscription"] });
          queryClient.invalidateQueries({ queryKey: ["/api/credits/transactions"] });
          toast({ title: tr("月費已開通"), description: data.credits ? tr("{0} 積分已加入帳戶。", { 0: data.credits }) : tr("積分稍後到帳。") });
        } catch (e) {
          toast({ title: tr("付款確認中"), description: tr("{0}。請稍後重新整理頁面。", { 0: errorText(e) }), variant: "destructive" });
        }
      })();
    } else if (params.get("subscription") === "cancelled") {
      toast({ title: tr("付款已取消"), description: tr("沒有扣款，隨時可以再試一次。") });
      window.history.replaceState({}, "", "/store");
    } else if (payment === "pending") {
      // 從藍新的繳費資訊頁回來：錢還沒繳，積分要等繳費完成才會加上。
      toast({ title: tr("已取得繳費資訊"), description: tr("到 ATM 或超商繳費完成後，積分會自動加入帳戶，通常幾分鐘內到帳。") });
      window.history.replaceState({}, "", "/store");
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    } else if (payment === "cancelled") {
      toast({ title: tr("付款已取消"), description: tr("沒有扣款，隨時可以再試一次。") });
      window.history.replaceState({}, "", "/store");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) return null;

  // 最低一階的會員方案已取消（老闆 2026-12-23）：不再分會員與非會員，每個人都能儲值、訂月費、申請黃金會員。
  const isMember = true;
  const goldReady = hasGoldAccess(user);
  // Stage 3 only: nothing about the gold tier is shown before the application is complete.
  const showGoldOffer = isMember && goldApplicationDone(user) && !user.isGold && !goldReady;
  const canBuyTrial = !isMember && !user.trialUsedAt;
  const finalAmount = customAmount ? parseInt(customAmount, 10) || 0 : amount;
  const finalCredits = finalAmount >= MIN_TOPUP ? topupCredits(finalAmount) : 0;

  const checkout = async (kind: Kind) => {
    setPaying(kind);
    try {
      // ATM 轉帳與超商繳費只用在儲值積分；黃金會員一律刷卡。
      const res = kind === "topup"
        ? await apiRequest("POST", pay.checkoutPath, { amount: finalAmount, ...pay.checkoutExtra })
        : await apiRequest("POST", pay.cardCheckoutPath, { kind });
      const data = await res.json();
      if (data.form?.action && data.form?.fields) {
        // 藍新的付款頁要用表單送過去，不能只給網址。
        sendMetaEvent("InitiateCheckout");
        const form = document.createElement("form");
        form.method = "POST";
        form.action = data.form.action;
        for (const [name, value] of Object.entries(data.form.fields as Record<string, string>)) {
          const input = document.createElement("input");
          input.type = "hidden"; input.name = name; input.value = value;
          form.appendChild(input);
        }
        document.body.appendChild(form);
        form.submit();
      }
      else if (data.url) {
        if (kind !== "gold") sendMetaEvent("InitiateCheckout");
        window.location.href = data.url;
      }
      else throw new Error(tr("無法建立付款頁面"));
    } catch (e) {
      toast({ title: tr("無法前往付款"), description: errorText(e), variant: "destructive" });
      setPaying("");
    }
  };

  return (
    <div className="min-h-screen pb-10">
      <NavigationHeader />
      <div className="max-w-4xl mx-auto px-4 py-5 md:py-8 space-y-5">
        {/* 餘額 */}
        <section className="relative overflow-hidden bg-brand-night text-white rounded-3xl">
          <div className="absolute inset-0 tech-grid" />
          <div className="absolute -top-20 -right-10 w-64 h-64 rounded-full bg-sky-400/30 blur-3xl" />
          <div className="relative p-5 md:p-7 flex items-end justify-between gap-4 flex-wrap">
            <div>
              <p className="flex items-center gap-2 text-sm text-indigo-200">
                {tr("會員商城")}
                <span className={`px-2 py-0.5 rounded-full text-[0.6875rem] font-semibold ${user.isGold ? "bg-amber-400 text-amber-950" : "bg-white/15 text-white"}`} data-testid="store-badge">
                  {user.isGold ? tr("黃金會員") : tr("一般帳號")}
                </span>
              </p>
              <p className="mt-1 flex items-baseline gap-2">
                <span className="text-4xl font-bold tabular-nums" data-testid="store-credits">{(user.credits ?? 0).toLocaleString()}</span>
                <span className="text-sm text-indigo-200">{tr("積分・約可生成 {0} 張圖", { 0: images(user.credits ?? 0) })}</span>
              </p>
            </div>
            <Link href="/transactions"><span className="text-sm text-indigo-100 underline underline-offset-4 cursor-pointer">{tr("交易記錄")}</span></Link>
          </div>
        </section>

        {/* 兩個分頁：充值積分｜月費方案（老闆 2026-12-23）。黃金會員在兩個分頁下面都看得到。 */}
        <div className="grid grid-cols-2 gap-2 p-1.5 bg-white border border-indigo-100 rounded-2xl" role="tablist" data-testid="store-tabs">
          {([["topup", tr("充值積分"), "fa-coins"], ["plan", tr("月費方案"), "fa-rotate"]] as const).map(([id, label, icon]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} data-testid={`store-tab-${id}`}
              className={`h-14 rounded-xl text-lg font-extrabold flex items-center justify-center gap-2 transition-colors ${tab === id ? "bg-brand text-white shadow" : "text-slate-600 hover:bg-indigo-50"}`}>
              <i className={`fas ${icon}`} aria-hidden="true" />{label}
            </button>
          ))}
        </div>

        {tab === "plan" && <SubscriptionPlans />}

        {tab === "topup" && (<>

        <PaymentPicker {...pay} className="bg-white border border-slate-200 rounded-3xl p-4" />

        {/* 階段一：還不是會員 */}
        {!isMember && (
          <section data-testid="store-stage-1">
            <h2 className="text-sm font-semibold text-slate-900 mb-3">{tr("選一個方案繼續創作")}</h2>
            <div className={`grid grid-cols-1 gap-3 ${canBuyTrial ? "md:grid-cols-2" : ""}`}>
              {canBuyTrial && (
                <div className="bg-white border border-slate-200 rounded-3xl p-5 flex flex-col" data-testid="card-trial">
                  <p className="text-xs font-semibold text-slate-500">{tr("小試身手")}</p>
                  <p className="mt-1 text-3xl font-bold text-slate-900">US${TRIAL.priceUsd}</p>
                  <ul className="mt-3 space-y-1.5 text-sm text-slate-600 flex-1">
                    <li><i className="fas fa-check text-emerald-500 mr-2" /><b className="text-slate-900">{TRIAL.credits}</b> {tr("積分（約 {0} 張圖）", { 0: images(TRIAL.credits) })}</li>
                    <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("只付一次，不會自動續扣")}</li>
                    <li><i className="fas fa-minus text-slate-300 mr-2" />{tr("每個帳號限購一次，用完需開通會員才能加購")}</li>
                  </ul>
                  <button onClick={() => checkout("trial")} disabled={!!paying}
                    className="mt-4 h-12 rounded-full border-2 border-indigo-200 text-indigo-700 text-sm font-semibold hover:border-indigo-400 disabled:opacity-50" data-testid="button-trial">
                    {paying === "trial" ? tr("前往付款中…") : tr("先試試看 US${0}", { 0: TRIAL.priceUsd })}
                  </button>
                </div>
              )}
              <div className="relative bg-brand-soft border-2 border-indigo-400 rounded-3xl p-5 flex flex-col shadow-glow" data-testid="card-membership">
                <span className="absolute -top-3 left-5 px-3 py-1 rounded-full bg-fuchsia-500 text-white text-[0.6875rem] font-bold">{tr("最划算")}</span>
                <p className="text-xs font-semibold text-indigo-600"><i className="fas fa-crown mr-1" />{tr("正式會員")}</p>
                <p className="mt-1 text-3xl font-bold text-slate-900">US${MEMBERSHIP.priceUsd}</p>
                <ul className="mt-3 space-y-1.5 text-sm text-slate-600 flex-1">
                  <li><i className="fas fa-check text-emerald-500 mr-2" /><b className="text-slate-900">{MEMBERSHIP.credits}</b> {tr("積分（約 {0} 張圖）", { 0: images(MEMBERSHIP.credits) })}</li>
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("每張圖比小試身手便宜 {0}%", { 0: Math.round((1 - (MEMBERSHIP.priceUsd / MEMBERSHIP.credits) / (TRIAL.priceUsd / TRIAL.credits)) * 100) })}</li>
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("開通後可加購儲值包，金額越大加贈越多")}</li>
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("只付一次，不會自動續扣")}</li>
                </ul>
                <button onClick={() => checkout("membership")} disabled={!!paying}
                  className="mt-4 h-12 rounded-full bg-indigo-600 text-white text-sm font-semibold shadow-glow disabled:opacity-50" data-testid="button-membership">
                  {paying === "membership" ? tr("前往付款中…") : tr("開通會員 US${0}", { 0: MEMBERSHIP.priceUsd })}
                </button>
              </div>
            </div>
            <p className="text-[0.6875rem] text-slate-500 mt-3">{tr("註冊並完成信箱驗證已送你 {0} 積分。", { 0: SIGNUP_CREDITS })}{pay.cardNote}</p>
          </section>
        )}

        {/* 階段二：儲值包（非會員看得到但上鎖） */}
        <section className="bg-white border border-indigo-100 rounded-3xl p-5 md:p-6" data-testid="store-packs">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
              <span className="w-8 h-8 rounded-xl bg-brand-soft text-indigo-600 flex items-center justify-center text-sm"><i className="fas fa-coins" /></span>
              {tr("儲值包")}
            </h2>
            {!isMember && <span className="text-xs text-slate-500"><i className="fas fa-lock mr-1" />{tr("開通會員後可購買")}</span>}
          </div>
          <div className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 ${isMember ? "" : "opacity-60"}`}>
            {TOPUP_PACKS.map(p => {
              const selected = isMember && !customAmount && amount === p.twd;
              const bonus = bonusPercent(p.twd, p.credits);
              return (
                <button key={p.twd} disabled={!isMember} onClick={() => { setAmount(p.twd); setCustomAmount(""); }}
                  className={`relative rounded-2xl border-2 px-2 py-3 text-center transition-colors ${selected ? "border-indigo-500 bg-indigo-50" : "border-slate-200 hover:border-indigo-300"} disabled:cursor-not-allowed disabled:hover:border-slate-200`}
                  data-testid={`pack-${p.twd}`}>
                  {p.twd === POPULAR_PACK && <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-fuchsia-500 text-white text-[0.625rem] font-bold whitespace-nowrap">{tr("最多人選")}</span>}
                  <span className="block text-xl font-bold text-slate-900 tabular-nums">{p.credits.toLocaleString()}</span>
                  <span className="block text-[0.6875rem] text-slate-500">{tr("積分")}</span>
                  <span className="block text-sm font-semibold text-slate-700 mt-1.5">NT${p.twd.toLocaleString()}</span>
                  <span className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[0.625rem] font-semibold ${bonus > 0 ? "bg-emerald-50 text-emerald-700" : "text-transparent"}`}>{tr("加贈 {0}%", { 0: bonus })}</span>
                </button>
              );
            })}
          </div>
          {isMember && (
            <>
              <div className="flex flex-wrap gap-2 mt-4">
                <input type="number" inputMode="numeric" min={MIN_TOPUP} value={customAmount} onChange={e => setCustomAmount(e.target.value)} placeholder={tr("自訂金額，最少 NT${0}", { 0: MIN_TOPUP })}
                  className="flex-1 min-w-[10rem] min-h-12 px-3 border border-slate-200 rounded-xl text-sm" data-testid="input-topup-custom" />
                <button onClick={() => checkout("topup")} disabled={!!paying || finalAmount < MIN_TOPUP}
                  className="grow sm:grow-0 min-h-12 px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold whitespace-nowrap disabled:opacity-40" data-testid="button-topup">
                  {paying === "topup" ? tr("前往付款中…") : tr("付款 NT${0}", { 0: (finalAmount || 0).toLocaleString() })}
                </button>
              </div>
              <p className="text-xs text-slate-500 mt-2" data-testid="text-topup-credits">
                {finalCredits > 0 ? tr("可獲得 {0} 積分（約 {1} 張圖）。", { 0: finalCredits.toLocaleString(), 1: images(finalCredits) }) : tr("最少 NT${0}。", { 0: MIN_TOPUP })}{pay.note}
              </p>
            </>
          )}
        </section>
        </>)}

        {/* 階段三：正式會員完成黃金會員申請後才出現 */}
        {goldReady ? (
          <section className="rounded-3xl border border-amber-300 bg-amber-50 p-5 md:p-6 flex items-center justify-between gap-4 flex-wrap" data-testid="card-gold-active">
            <div>
              <p className="text-base font-bold text-slate-900"><i className="fas fa-crown text-amber-500 mr-2" />{tr("黃金會員")}</p>
              <p className="text-sm text-slate-600 mt-1">{tr("更多生成服務已開啟。")}</p>
            </div>
            <Link href="/gold"><span className="min-h-11 px-5 rounded-full bg-amber-400 text-amber-950 text-sm font-bold flex items-center cursor-pointer" data-testid="link-gold-zone">{tr("進入黃金專區")}</span></Link>
          </section>
        ) : showGoldOffer && (
          <section className="rounded-3xl border border-amber-300 bg-amber-50 p-5 md:p-6" data-testid="card-gold">
            <p className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-400 text-amber-950 text-[0.6875rem] font-bold"><i className="fas fa-crown" />{tr("會員升級")}</p>
            <div className="mt-3 flex items-end justify-between gap-4 flex-wrap">
              <div>
                <h2 className="text-xl font-bold text-slate-900">{tr("黃金會員")} <span className="text-amber-600">US${GOLD_MEMBERSHIP.priceUsd}</span></h2>
                <ul className="mt-2 space-y-1 text-sm text-slate-600">
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("立即獲得")} <b className="text-slate-900">{GOLD_MEMBERSHIP.credits}</b> {tr("積分")}</li>
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("專屬黃金專區：圖片、影片、寫真與專屬素材圖庫")}</li>
                  <li><i className="fas fa-check text-emerald-500 mr-2" />{tr("只付一次，不會自動續扣")}</li>
                </ul>
              </div>
              <button onClick={() => checkout("gold")} disabled={!!paying}
                className="min-h-12 px-6 rounded-full bg-amber-400 text-amber-950 text-sm font-bold disabled:opacity-50" data-testid="button-gold">
                {paying === "gold" ? tr("前往付款中…") : tr("加入黃金會員 US${0}", { 0: GOLD_MEMBERSHIP.priceUsd })}
              </button>
            </div>
            <p className="text-[0.6875rem] text-slate-500 mt-3">{tr("積分與一般區共用，用完可以隨時加購。")}{pay.cardNote}</p>
          </section>
        )}

        <p className="text-[0.6875rem] text-slate-400 text-center">{tr("積分沒有使用期限。生成失敗會自動退還該次扣的積分。")}</p>
      </div>

      {showGoldGuide && (
        <div className="fixed inset-0 z-[70] bg-slate-900/60 flex items-end md:items-center justify-center md:p-4" onClick={() => setShowGoldGuide(false)}>
          <div className="bg-white w-full md:max-w-md rounded-t-3xl md:rounded-3xl p-5 pb-[calc(20px+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()} data-testid="dialog-gold-guide">
            <h3 className="text-lg font-bold text-slate-900"><i className="fas fa-crown text-amber-500 mr-2" />{tr("歡迎加入黃金會員")}</h3>
            <p className="text-sm text-slate-600 mt-2">{tr("{0} 積分已加入帳戶。", { 0: GOLD_MEMBERSHIP.credits })}</p>
            <div className="mt-4 rounded-2xl bg-amber-50 border border-amber-200 p-4 text-sm text-slate-700">
              {tr("您可以在")}<b className="text-slate-900">{tr("「我的」")}</b>{tr("選單，選擇")}<b className="text-slate-900">「<i className="fas fa-crown text-amber-500 mx-0.5 text-xs" />{tr("黃金專區」")}</b>{tr("，進入黃金會員區域。")}
            </div>
            <div className="grid grid-cols-2 gap-2 mt-5">
              <button onClick={() => setShowGoldGuide(false)} className="h-11 rounded-xl border border-slate-200 text-sm text-slate-600" data-testid="button-gold-guide-close">{tr("知道了")}</button>
              <Link href="/gold">
                <span className="h-11 rounded-xl bg-amber-400 text-amber-950 text-sm font-bold flex items-center justify-center cursor-pointer" data-testid="button-gold-guide-go">{tr("進入黃金專區")}</span>
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
