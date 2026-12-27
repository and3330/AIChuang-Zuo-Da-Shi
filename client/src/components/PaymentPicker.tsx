import { tr, getLang } from "@/lib/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isNewebpay, resolvePaymentProvider, showsTaiwanMethods, type PaymentProvider } from "@shared/paymentProvider";

// 付款方式：Stripe 與 Airwallex 刷卡；台灣另外有藍新金流的 ATM 轉帳與超商繳費（只用於儲值積分）。
// 伺服器沒設定的方式不會出現；只剩刷卡一種時選擇器不顯示。上次選的方式記在這台裝置的瀏覽器裡。

export type { PaymentProvider } from "@shared/paymentProvider";
const KEY = "payment-provider";

export function usePaymentProvider() {
  const { data } = useQuery<{ available: boolean }>({ queryKey: ["/api/airwallex/available"], staleTime: 5 * 60_000 });
  const { data: neweb } = useQuery<{ available: boolean }>({ queryKey: ["/api/newebpay/available"], staleTime: 5 * 60_000 });
  const airwallexOn = !!data?.available;
  const [chosen, setChosen] = useState<string | null>(() => {
    try { return localStorage.getItem(KEY); } catch { return null; }
  });
  const [timeZone] = useState(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; }
  });
  const newebpayOn = !!neweb?.available && showsTaiwanMethods(timeZone, getLang());
  const provider = resolvePaymentProvider(airwallexOn, chosen, timeZone, newebpayOn);
  const card = resolvePaymentProvider(airwallexOn, isNewebpay(chosen) ? null : chosen, timeZone);
  const choose = (p: PaymentProvider) => {
    setChosen(p);
    try { localStorage.setItem(KEY, p); } catch { /* private window: just not remembered */ }
  };
  const cardPath = card === "airwallex" ? "/api/airwallex/create-checkout" : "/api/stripe/create-checkout";
  const cardNote = tr("付款由 {0} 處理。", { 0: card === "airwallex" ? "Airwallex" : "Stripe" });
  return {
    provider, choose, airwallexOn, newebpayOn,
    /** 刷卡的那一種（黃金會員與月費用）。 */
    cardProvider: card,
    /** 儲值積分用的付款路徑；選 ATM／超商時走藍新。 */
    checkoutPath: isNewebpay(provider) ? "/api/newebpay/create-checkout" : cardPath,
    /** 藍新要多帶的欄位；刷卡時是空的。 */
    checkoutExtra: provider === "newebpay-atm" ? { method: "atm" } : provider === "newebpay-cvs" ? { method: "cvs" } : {},
    /** 黃金會員與月費只收信用卡。 */
    cardCheckoutPath: cardPath,
    cardNote,
    /** "付款由 Stripe 處理。" for the chosen method. */
    note: isNewebpay(provider) ? tr("付款由藍新金流處理。") : cardNote,
  };
}

export function PaymentPicker({ provider, choose, airwallexOn, newebpayOn = false, className = "" }: {
  provider: PaymentProvider; choose: (p: PaymentProvider) => void; airwallexOn: boolean; newebpayOn?: boolean; className?: string;
}) {
  if (!airwallexOn && !newebpayOn) return null;
  const options: { id: PaymentProvider; label: string; icon: string }[] = [
    // 只有一種刷卡方式時直接叫「信用卡」，長輩不必認識金流公司的名字。
    { id: "stripe", label: airwallexOn ? "Stripe" : tr("信用卡"), icon: "fa-credit-card" },
    ...(airwallexOn ? [{ id: "airwallex" as const, label: "Airwallex", icon: "fa-credit-card" }] : []),
    ...(newebpayOn ? [
      { id: "newebpay-atm" as const, label: tr("ATM 轉帳"), icon: "fa-landmark" },
      { id: "newebpay-cvs" as const, label: tr("超商繳費"), icon: "fa-store" },
    ] : []),
  ];
  const hint = provider === "newebpay-atm"
    ? tr("按「付款」後會給你一組轉帳帳號。用 ATM 或網路銀行轉帳，入帳後積分會自動加上。")
    : provider === "newebpay-cvs"
    ? tr("按「付款」後會給你一組繳費代碼。到 7-11、全家、萊爾富或 OK 的機台輸入代碼，再到櫃台付現金，積分會自動加上。")
    : airwallexOn ? tr("兩種都可以刷信用卡，選你方便的就好。") : tr("用信用卡付款，付完積分馬上到帳。");
  return (
    <div className={className} data-testid="payment-picker">
      <p className={`${newebpayOn ? "text-base" : "text-xs"} font-semibold text-slate-700 mb-2`}>{tr("付款方式")}</p>
      <div className={`grid gap-2 ${options.length === 3 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-2"}`} role="radiogroup" aria-label={tr("付款方式")}>
        {options.map(o => (
          <button key={o.id} type="button" role="radio" aria-checked={provider === o.id} onClick={() => choose(o.id)}
            className={`${newebpayOn ? "h-14 text-base" : "h-11 text-sm"} rounded-xl border-2 font-semibold flex items-center justify-center gap-2 ${provider === o.id ? "border-indigo-500 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:border-indigo-300"}`}
            data-testid={`payment-${o.id}`}>
            <i className={`fas ${provider === o.id ? "fa-circle-check" : o.icon} ${newebpayOn ? "text-base" : "text-xs"}`} aria-hidden="true" />{o.label}
          </button>
        ))}
      </div>
      <p className={`${newebpayOn ? "text-sm leading-relaxed" : "text-[0.6875rem]"} text-slate-500 mt-2`} data-testid="payment-hint">{hint}</p>
    </div>
  );
}
