// 藍新金流：加密與檢查碼（對照官方手冊 NDNF-1.2.6 第 4.1 節的範例）、訂單編號、繳費通知的判斷。
//   npx tsx scripts/test-newebpay.ts
// 這裡的金鑰是手冊公開的範例值，不是任何商店的真實金鑰。
import assert from "node:assert/strict";

process.env.NEWEBPAY_MERCHANT_ID = "MS127874575";
process.env.NEWEBPAY_HASH_KEY = "Fs5cX1TGqYM2PpdbE14a9H83YQSQF5jn";
process.env.NEWEBPAY_HASH_IV = "C6AcmfqJILwgnhIP";
delete process.env.NEWEBPAY_ENV;

const { seal, newebpayConfigured, buildPaymentForm, readPaidNotice, orderNoFor, userIdFromOrderNo, NEWEBPAY_LIMITS } = await import("../server/newebpay");
const { resolvePaymentProvider, showsTaiwanMethods } = await import("../shared/paymentProvider");

// 1. 官方範例：同樣的明文與金鑰要得到同樣的 TradeInfo 與 TradeSha。
const sample = seal("MerchantID=MS127874575&RespondType=String&TimeStamp=1695795410&Version=2.0&MerchantOrderNo=Vanespl_ec_1695795410&Amt=30&ItemDesc=test&NotifyURL=https%3A%2F%2Fwebhook.site%2Fd4db5ad1-2278-466a-9d66-78585c0dbadb");
assert.equal(sample.TradeInfo, "f79eac33c4f3245d58f17b544c5d38b09457a6d77e77bae6f10fcc7236fe153ccef1a80001c0746afc063a7570f80ad970d8a32c72332c9ec5547410188007876bdca2bafa52d07d31b6b183f2204d6e4feee6d245e286ab198cf95422ad5843c7696fc943cbb65979ad207607d4b5d97dac4a90ccd5e7a37adb7d7062e838be09d94e8c5dfa145c048e17feabe58c2e310792f0f50f5af32961ffb07ff6649ae1021ad558242551de5f09316e3182e198775e5d1ad5b66a70be290004de750fa85d86b0c2f087b40005d89e048be2ab6fd83f1c522494c093426a10a1f73fe4");
assert.equal(sample.TradeSha, "84E4D9F96537E029F8450BE1E759080F9AF6995921B7F6F9AAFDDD2C36E7B287");
assert.equal(newebpayConfigured(), true);

// 2. 訂單編號：30 碼英數字，讀得回會員編號；同一人不同時間不重複。
const userId = "3f2b8c1e-9a4d-4e7b-8c21-0a1b2c3d4e5f";
const orderNo = orderNoFor(userId, 1798000000000)!;
assert.match(orderNo, /^[0-9A-Za-z]{30}$/);
assert.equal(userIdFromOrderNo(orderNo), userId);
assert.notEqual(orderNoFor(userId, 1798000000001), orderNo);
assert.equal(userIdFromOrderNo(orderNoFor("ffffffff-ffff-ffff-ffff-ffffffffffff")!), "ffffffff-ffff-ffff-ffff-ffffffffffff");
assert.equal(userIdFromOrderNo(orderNoFor("00000000-0000-0000-0000-000000000001")!), "00000000-0000-0000-0000-000000000001");
assert.equal(orderNoFor("paidtest"), null);
assert.equal(userIdFromOrderNo("short"), null);
assert.equal(userIdFromOrderNo("z".repeat(30)), null); // 超過 128 位元，不是會員編號

// 3. 付款表單：測試環境網址、只開選的那一種、金鑰不出現在表單裡。
const form = buildPaymentForm({ orderNo, amount: 500, method: "cvs", itemDesc: "AI 創意工坊 - 550 積分", email: "a@example.com",
  notifyUrl: "https://example.com/api/newebpay/notify", returnUrl: "https://example.com/api/newebpay/return", backUrl: "https://example.com/store?payment=pending" });
assert.equal(form.action, "https://ccore.newebpay.com/MPG/mpg_gateway");
assert.deepEqual(Object.keys(form.fields).sort(), ["MerchantID", "TradeInfo", "TradeSha", "Version"]);
assert.ok(!JSON.stringify(form).includes(process.env.NEWEBPAY_HASH_KEY!) && !JSON.stringify(form).includes(process.env.NEWEBPAY_HASH_IV!));
const crypto = await import("node:crypto");
const d = crypto.createDecipheriv("aes-256-cbc", process.env.NEWEBPAY_HASH_KEY!, process.env.NEWEBPAY_HASH_IV!);
const sent = new URLSearchParams(d.update(form.fields.TradeInfo, "hex", "utf8") + d.final("utf8"));
assert.equal(sent.get("MerchantOrderNo"), orderNo);
assert.equal(sent.get("Amt"), "500");
assert.equal(sent.get("CVS"), "1");
assert.equal(sent.get("VACC"), "0");
assert.equal(sent.get("CREDIT"), "0");
assert.equal(sent.get("RespondType"), "JSON");
assert.equal(sent.get("LoginType"), null);
assert.equal(sent.get("NotifyURL"), "https://example.com/api/newebpay/notify");
process.env.NEWEBPAY_ENV = "prod";
assert.equal(buildPaymentForm({ orderNo, amount: 500, method: "atm", itemDesc: "x", notifyUrl: "https://e.com/n", returnUrl: "https://e.com/r", backUrl: "https://e.com/b" }).action, "https://core.newebpay.com/MPG/mpg_gateway");
delete process.env.NEWEBPAY_ENV;
assert.deepEqual(NEWEBPAY_LIMITS.cvs, { min: 30, max: 20000 });
assert.equal(NEWEBPAY_LIMITS.atm.max, 49999);

// 4. 繳費通知。
const result = { MerchantID: "MS127874575", Amt: 500, TradeNo: "26122300000001", MerchantOrderNo: orderNo, PaymentType: "CVS", PayTime: "2026-12-24 10:00:00" };
const paid = readPaidNotice({ Status: "SUCCESS", ...seal(JSON.stringify({ Status: "SUCCESS", Message: "", Result: result })) });
assert.deepEqual(paid, { paid: { orderNo, tradeNo: "26122300000001", amount: 500, paymentType: "CVS" } });
const reason = (payload: unknown, tamper?: (n: { TradeInfo: string; TradeSha: string }) => unknown) => {
  const n = seal(JSON.stringify(payload));
  const r = readPaidNotice(tamper ? tamper(n) : n);
  return "reason" in r ? r.reason : "paid";
};
// 取號（還沒繳錢）：沒有付款時間，不算已付款。
assert.equal(reason({ Status: "SUCCESS", Result: { ...result, PayTime: undefined, CodeNo: "LLL23122900001", ExpireDate: "2026-12-30" } }), "not paid yet");
assert.equal(reason({ Status: "SUCCESS", Result: { ...result, PayTime: " " } }), "not paid yet");
assert.equal(reason({ Status: "MPG03009", Result: result }), "status MPG03009");
assert.equal(reason({ Status: "SUCCESS", Result: { ...result, MerchantID: "MS999" } }), "other merchant");
assert.equal(reason({ Status: "SUCCESS", Result: { ...result, Amt: "abc" } }), "bad result");
assert.equal(reason({ Status: "SUCCESS", Result: { ...result, Amt: -5 } }), "bad result");
// 檢查碼不對、內容被改、缺欄位：一律拒絕。
assert.equal(reason({ Status: "SUCCESS", Result: result }, n => ({ ...n, TradeSha: "0".repeat(64) })), "bad signature");
assert.equal(reason({ Status: "SUCCESS", Result: result }, n => ({ ...n, TradeInfo: n.TradeInfo.slice(0, -2) + (n.TradeInfo.endsWith("00") ? "11" : "00") })), "bad signature");
assert.equal(reason({ Status: "SUCCESS", Result: result }, n => ({ TradeInfo: n.TradeInfo })), "bad signature");
assert.equal(reason({}, () => ({ TradeInfo: "not hex", TradeSha: "x" })), "bad payload");
assert.equal(reason({}, () => undefined), "bad payload");
// 別的金鑰簽的通知：拒絕。
const real = process.env.NEWEBPAY_HASH_KEY;
process.env.NEWEBPAY_HASH_KEY = "A".repeat(32);
const forged = seal(JSON.stringify({ Status: "SUCCESS", Result: result }));
process.env.NEWEBPAY_HASH_KEY = real;
assert.deepEqual(readPaidNotice(forged), { reason: "bad signature" });
// 金鑰長度不對就當作沒設定。
process.env.NEWEBPAY_HASH_IV = "short";
assert.equal(newebpayConfigured(), false);
assert.deepEqual(readPaidNotice(forged), { reason: "not configured" });

// 5. 付款方式的預設：預設仍是刷卡；選過 ATM／超商且還能用才沿用。
assert.equal(resolvePaymentProvider(false, null, "Asia/Taipei", true), "stripe");
assert.equal(resolvePaymentProvider(false, "newebpay-cvs", "Asia/Taipei", true), "newebpay-cvs");
assert.equal(resolvePaymentProvider(true, "newebpay-atm", "Asia/Taipei", true), "newebpay-atm");
assert.equal(resolvePaymentProvider(false, "newebpay-cvs", "Asia/Taipei", false), "stripe");
assert.equal(resolvePaymentProvider(true, "newebpay-cvs", "Asia/Bangkok"), "airwallex");
assert.equal(showsTaiwanMethods("Asia/Taipei", "en"), true);
assert.equal(showsTaiwanMethods("America/New_York", "zh"), true);
assert.equal(showsTaiwanMethods("Asia/Tokyo", "ja"), false);

console.log("NewebPay: official encryption sample, order numbers, payment form and paid-notice checks passed.");
