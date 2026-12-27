// 扣積分與作品權限的安全檢查（不連資料庫）。
//   npx tsx scripts/test-charging.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ownsRow, chargeWith, chargeEachWith } from "../server/charging";

// 假的積分帳本：跟資料庫一樣，一次扣款只在餘額足夠時成功。
function ledger(start: number) {
  const state = { balance: start, log: [] as string[] };
  return {
    state,
    async atomicDeductCredits(_user: string, amount: number, description: string) {
      await Promise.resolve();
      if (state.balance < amount) throw new Error(`積分不足，需要 ${amount} 積分`);
      state.balance -= amount;
      state.log.push(`-${amount} ${description}`);
    },
    async atomicAddCredits(_user: string, amount: number, description: string) {
      state.balance += amount;
      state.log.push(`+${amount} ${description}`);
    },
  };
}
function reply() {
  const sent: { status?: number; body?: any } = {};
  return { sent, status(code: number) { sent.status = code; return { json(body: unknown) { sent.body = body; } }; } };
}

// 只有本人或管理員能讀一筆作品。
assert.equal(ownsRow({ userId: "a" }, "a"), true);
assert.equal(ownsRow({ userId: "a" }, "b"), false);
assert.equal(ownsRow({ userId: "a" }, null), false);
assert.equal(ownsRow({}, "a"), false);
assert.equal(ownsRow({}, null), false);
assert.equal(ownsRow({ userId: "admin", isAdmin: true }, "b"), true);

// 扣得到：不回覆，餘額減少。
{
  const store = ledger(10), res = reply();
  assert.equal(await chargeWith(store, res, "u", 7, "圖片"), true);
  assert.equal(store.state.balance, 3);
  assert.equal(res.sent.status, undefined);
}
// 餘額不夠：回覆指定的狀態碼，餘額不動。
{
  const store = ledger(5), res = reply();
  assert.equal(await chargeWith(store, res, "u", 7, "圖片", 402), false);
  assert.equal(store.state.balance, 5);
  assert.equal(res.sent.status, 402);
  assert.deepEqual(res.sent.body, { error: "積分不足，需要 7 積分", required: 7 });
}
// 0 積分不必扣。
{
  const store = ledger(0), res = reply();
  assert.equal(await chargeWith(store, res, "u", 0, "免費"), true);
  assert.equal(store.state.log.length, 0);
}
// 其他錯誤（例如對方錢包連不上）：503，並保留原因。
{
  const res = reply();
  const broken = { atomicDeductCredits: async () => { throw new Error("生成服務暫時無法使用，請聯絡平台管理員。"); }, atomicAddCredits: async () => {} };
  assert.equal(await chargeWith(broken, res, "u", 5, "圖片"), false);
  assert.equal(res.sent.status, 503);
  assert.equal(res.sent.body.error, "生成服務暫時無法使用，請聯絡平台管理員。");
}
// 同時兩個請求，餘額只夠一個：只有一個成功，餘額不會變負。
{
  const store = ledger(10);
  const results = await Promise.all([chargeWith(store, reply(), "u", 7, "A"), chargeWith(store, reply(), "u", 7, "B")]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(store.state.balance, 3);
}
// 分項扣款：全部成功時每項各一筆。
{
  const store = ledger(20), res = reply();
  const items = [1, 2, 3].map(i => ({ amount: 5, description: `第 ${i} 幕` }));
  assert.equal(await chargeEachWith(store, res, "u", 15, items), true);
  assert.equal(store.state.balance, 5);
  assert.equal(store.state.log.length, 3);
}
// 分項扣款：扣到一半不夠，已扣的全部退回，回覆需要的總數。
{
  const store = ledger(12), res = reply();
  const items = [1, 2, 3].map(i => ({ amount: 5, description: `第 ${i} 幕` }));
  assert.equal(await chargeEachWith(store, res, "u", 15, items), false);
  assert.equal(store.state.balance, 12);
  assert.equal(res.sent.status, 400);
  assert.deepEqual(res.sent.body, { error: "積分不足，需要 15 積分", required: 15 });
  assert.equal(store.state.log.filter(l => l.startsWith("+")).length, 2);
}

// ── 程式碼守門：這些寫法修掉之後不可以再出現 ──────────────────────────────
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const routes = read("server/routes.ts");

// 作品清單一定要登入，而且只回自己的。
for (const kind of ["image", "video"]) {
  assert.ok(routes.includes(`app.get("/api/${kind}-generations", requireAuth,`), `${kind} 清單要登入`);
  assert.ok(routes.includes(`app.get("/api/${kind}-generations/:id", requireAuth,`), `${kind} 單筆要登入`);
}
// 全部會員的作品只有管理後台那一支可以讀。
const adminList = routes.indexOf('app.get("/api/admin/generations", requireAuth, requireAdmin,');
assert.ok(adminList > 0);
const allReads = [...routes.matchAll(/storage\.getAll(Image|Video)Generations\(\)/g)].map(m => m.index!);
assert.equal(allReads.length, 2, "全部會員的作品只能在管理後台讀");
assert.ok(allReads.every(i => i > adminList && i - adminList < 600), "全部會員的作品只能在管理後台讀");
assert.equal((routes.match(/ownsRow\(req, /g) ?? []).length, 3, "單筆與整批查詢要檢查是不是本人的");

// 不可以「先讀餘額再寫回去」：只剩新帳號的起始積分可以直接設定。
for (const file of ["server/routes.ts", "server/dramaLibrary.ts", "server/dramaSimple.ts", "server/telegramBot.ts", "server/avatarVideo.ts", "server/finishedVideo.ts"]) {
  const lines = read(file).split(/\r?\n/).filter(l => l.includes("updateUserCredits("));
  for (const l of lines) assert.ok(/welcomeCredits|SIGNUP_CREDITS/.test(l), `${file} 仍有讀後寫的扣款：${l.trim()}`);
  // 扣款不可以用「加負數」：那樣擋不住餘額變負。
  assert.ok(!/atomicAddCredits\([^,\n]+,\s*-/.test(read(file)), `${file} 用加負數扣款`);
}

// 失敗退款只退還沒結束的工作，完成的不會再退一次。
const storageSrc = read("server/storage.ts");
assert.equal((storageSrc.match(/NOT IN \('failed', 'completed'\)/g) ?? []).length, 3);

console.log("test-charging: ok");
