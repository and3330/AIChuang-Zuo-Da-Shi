// 藍新金流（NewebPay）MPG：台灣的 ATM 轉帳與超商代碼繳費，只用在儲值積分（新台幣）。
// Stripe 與 Airwallex 照舊。流程：
//   1. 伺服器把訂單加密成 TradeInfo，瀏覽器用表單送到藍新的付款頁。
//   2. 客人在藍新頁面拿到轉帳帳號或超商代碼，之後去 ATM／超商繳費（不是當下付清）。
//   3. 客人真的繳了錢，藍新才呼叫 NotifyURL；驗過檢查碼並解密後才加積分。
//
// 不另開資料表：訂單編號本身帶著會員編號（見 orderNoFor），金額以藍新通知裡的實收金額為準，
// 積分用同一張價目表算。通知內容由 HashKey／HashIV 加密並簽章，外人偽造不出來。
//
// 環境變數（只寫名稱，值放在 Replit Secrets）：
//   NEWEBPAY_MERCHANT_ID   商店代號
//   NEWEBPAY_HASH_KEY      32 個字元
//   NEWEBPAY_HASH_IV       16 個字元
//   NEWEBPAY_ENV           "prod" 才是正式收款；其他值一律走藍新測試環境

import crypto from "node:crypto";

export type NewebpayMethod = "atm" | "cvs";

/** 藍新各付款方式的單筆金額範圍（新台幣）。 */
export const NEWEBPAY_LIMITS: Record<NewebpayMethod, { min: number; max: number }> = {
  atm: { min: 1, max: 49999 },
  cvs: { min: 30, max: 20000 },
};

const VERSION = "2.0";
const isProd = () => process.env.NEWEBPAY_ENV === "prod";
const gateway = () => (isProd() ? "https://core.newebpay.com/MPG/mpg_gateway" : "https://ccore.newebpay.com/MPG/mpg_gateway");

type Keys = { merchantId: string; hashKey: string; hashIv: string };

function keys(): Keys | null {
  const merchantId = process.env.NEWEBPAY_MERCHANT_ID, hashKey = process.env.NEWEBPAY_HASH_KEY, hashIv = process.env.NEWEBPAY_HASH_IV;
  if (!merchantId || !hashKey || !hashIv) return null;
  // AES-256-CBC 需要剛好 32 與 16 個位元組；長度不對就當作沒設定，不讓付款頁壞在半路。
  if (Buffer.byteLength(hashKey) !== 32 || Buffer.byteLength(hashIv) !== 16) return null;
  return { merchantId, hashKey, hashIv };
}

export function newebpayConfigured(): boolean {
  return keys() !== null;
}

function encrypt(plain: string, k: Keys): string {
  const c = crypto.createCipheriv("aes-256-cbc", k.hashKey, k.hashIv);
  return c.update(plain, "utf8", "hex") + c.final("hex");
}

function decrypt(hex: string, k: Keys): string {
  const d = crypto.createDecipheriv("aes-256-cbc", k.hashKey, k.hashIv);
  return d.update(hex, "hex", "utf8") + d.final("utf8");
}

function sha(tradeInfo: string, k: Keys): string {
  return crypto.createHash("sha256").update(`HashKey=${k.hashKey}&${tradeInfo}&HashIV=${k.hashIv}`).digest("hex").toUpperCase();
}

// ---- 訂單編號：會員編號（UUID）轉 62 進位 22 碼 + 建單時間 36 進位 8 碼，共 30 碼英數字 ----

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBase62(n: bigint, width: number): string {
  let s = "";
  while (n > BigInt(0)) { s = B62[Number(n % BigInt(62))] + s; n /= BigInt(62); }
  return s.padStart(width, "0");
}

function fromBase62(s: string): bigint | null {
  let n = BigInt(0);
  for (const ch of s) {
    const i = B62.indexOf(ch);
    if (i < 0) return null;
    n = n * BigInt(62) + BigInt(i);
  }
  return n;
}

/** 這位會員的一張新訂單編號；會員編號不是 UUID 時回 null（這種帳號請改用信用卡）。 */
export function orderNoFor(userId: string, now = Date.now()): string | null {
  if (!UUID.test(userId)) return null;
  const stamp = now.toString(36).padStart(8, "0");
  if (stamp.length !== 8) return null;
  return toBase62(BigInt("0x" + userId.replace(/-/g, "")), 22) + stamp;
}

/** 從訂單編號讀回會員編號；格式不對回 null。 */
export function userIdFromOrderNo(orderNo: string): string | null {
  if (!/^[0-9A-Za-z]{30}$/.test(orderNo)) return null;
  const n = fromBase62(orderNo.slice(0, 22));
  if (n === null || n >= (BigInt(1) << BigInt(128))) return null;
  const h = n.toString(16).padStart(32, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---- 建立付款表單 ----

/** 把一段明文加密並算出檢查碼（藍新手冊 4.1 的算法）。 */
export function seal(plain: string, k: Keys | null = keys()): { TradeInfo: string; TradeSha: string } {
  if (!k) throw new Error("藍新金流尚未設定");
  const tradeInfo = encrypt(plain, k);
  return { TradeInfo: tradeInfo, TradeSha: sha(tradeInfo, k) };
}

export type NewebpayForm = { action: string; fields: { MerchantID: string; TradeInfo: string; TradeSha: string; Version: string } };

/** 送往藍新付款頁的表單。金額範圍要先用 NEWEBPAY_LIMITS 檢查過。 */
export function buildPaymentForm(o: {
  orderNo: string; amount: number; method: NewebpayMethod; itemDesc: string; email?: string | null;
  notifyUrl: string; returnUrl: string; backUrl: string; now?: number;
}): NewebpayForm {
  const k = keys();
  if (!k) throw new Error("藍新金流尚未設定");
  const q = new URLSearchParams({
    MerchantID: k.merchantId,
    RespondType: "JSON",
    TimeStamp: String(Math.floor((o.now ?? Date.now()) / 1000)),
    Version: VERSION,
    MerchantOrderNo: o.orderNo,
    Amt: String(o.amount),
    ItemDesc: o.itemDesc.slice(0, 50),
    NotifyURL: o.notifyUrl,
    ReturnURL: o.returnUrl,
    ClientBackURL: o.backUrl,
    // 只開客人選的那一種，藍新頁面就不會再讓長輩多選一次。
    CREDIT: "0",
    VACC: o.method === "atm" ? "1" : "0",
    CVS: o.method === "cvs" ? "1" : "0",
  });
  if (o.email) q.set("Email", o.email);
  return { action: gateway(), fields: { MerchantID: k.merchantId, ...seal(q.toString(), k), Version: VERSION } };
}

// ---- 繳費完成通知 ----

export type NewebpayPaid = { orderNo: string; tradeNo: string; amount: number; paymentType: string };

/**
 * 檢查藍新送來的通知。只有「檢查碼正確、解得開、是本商店、狀態成功、而且有付款時間」才算繳費完成；
 * 其他一律回原因，不加積分。取號（還沒繳錢）的回覆沒有付款時間，不會被當成已付款。
 */
export function readPaidNotice(body: unknown): { paid: NewebpayPaid } | { reason: string } {
  const k = keys();
  if (!k) return { reason: "not configured" };
  const b = (body ?? {}) as Record<string, unknown>;
  const tradeInfo = typeof b.TradeInfo === "string" ? b.TradeInfo : "";
  const tradeSha = typeof b.TradeSha === "string" ? b.TradeSha : "";
  if (!/^[0-9a-f]+$/i.test(tradeInfo) || tradeInfo.length > 20000) return { reason: "bad payload" };
  const expected = Buffer.from(sha(tradeInfo, k)), given = Buffer.from(tradeSha.toUpperCase());
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { reason: "bad signature" };
  let data: any;
  try { data = JSON.parse(decrypt(tradeInfo, k)); } catch { return { reason: "cannot decrypt" }; }
  const r = data?.Result ?? {};
  if (data?.Status !== "SUCCESS") return { reason: `status ${String(data?.Status).slice(0, 40)}` };
  if (String(r.MerchantID) !== k.merchantId) return { reason: "other merchant" };
  if (!r.PayTime || !String(r.PayTime).trim()) return { reason: "not paid yet" };
  const amount = Number(r.Amt);
  const orderNo = String(r.MerchantOrderNo ?? ""), tradeNo = String(r.TradeNo ?? "");
  if (!Number.isInteger(amount) || amount <= 0 || !orderNo) return { reason: "bad result" };
  return { paid: { orderNo, tradeNo, amount, paymentType: String(r.PaymentType ?? "") } };
}
