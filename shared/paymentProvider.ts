// "newebpay-atm"／"newebpay-cvs"：藍新金流的 ATM 轉帳與超商代碼繳費，只在台灣、只用於儲值積分。
export type PaymentProvider = "stripe" | "airwallex" | "newebpay-atm" | "newebpay-cvs";

export const isNewebpay = (p: string | null): p is "newebpay-atm" | "newebpay-cvs" => p === "newebpay-atm" || p === "newebpay-cvs";

/** 藍新的兩種方式只給台灣的客人看：瀏覽器時區在台灣，或網站語言是繁體中文。 */
export function showsTaiwanMethods(timeZone: string, lang: string): boolean {
  return timeZone === "Asia/Taipei" || lang === "zh";
}

// Browser time zones are a default-selection hint, not verified geolocation.
const southeastAsiaTimeZones = new Set([
  "Asia/Bangkok", "Asia/Ho_Chi_Minh", "Asia/Saigon",
  "Asia/Phnom_Penh", "Asia/Vientiane",
  "Asia/Yangon", "Asia/Rangoon",
  "Asia/Kuala_Lumpur", "Asia/Kuching", "Asia/Singapore",
  "Singapore", "Asia/Brunei", "Asia/Manila",
  "Asia/Jakarta", "Asia/Pontianak", "Asia/Makassar",
  "Asia/Ujung_Pandang", "Asia/Jayapura", "Asia/Dili",
]);

export function resolvePaymentProvider(
  available: boolean,
  saved: string | null,
  timeZone: string,
  newebpay = false,
): PaymentProvider {
  // 上次選過 ATM／超商而且現在還能用，就照舊；預設仍然是刷卡。
  if (newebpay && isNewebpay(saved)) return saved;
  if (!available) return "stripe";
  if (saved === "stripe" || saved === "airwallex") return saved;
  return southeastAsiaTimeZones.has(timeZone) ? "airwallex" : "stripe";
}
