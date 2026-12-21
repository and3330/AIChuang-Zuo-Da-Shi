// 活動掃碼領點數測試：npx tsx scripts/test-claims.ts
// 用記憶體假資料庫跑真的 express 路由，檢查份數、重複領、過期、認證、後台權限。
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import type { ClaimCampaign } from "../shared/schema";
import {
  registerClaimRoutes, parseCreateInput, campaignStatus, isValidClaimCode, newClaimCode, isVerifiedUser,
  type ClaimStore, type RedeemResult, type ClaimUser,
} from "../server/claims";

const campaigns: ClaimCampaign[] = [];
const redemptions = new Set<string>();
const balances = new Map<string, number>();

const store: ClaimStore = {
  async createCampaign(d) {
    const c: ClaimCampaign = { id: `c${campaigns.length + 1}`, claimedCount: 0, active: true, createdAt: new Date(), ...d };
    campaigns.push(c);
    return c;
  },
  async listCampaigns() { return [...campaigns].reverse(); },
  async getCampaignByCode(code) { return campaigns.find(c => c.code === code); },
  async setCampaignActive(id, active) { const c = campaigns.find(x => x.id === id); if (c) c.active = active; return c; },
  async hasRedeemed(cid, uid) { return redemptions.has(`${cid}:${uid}`); },
  async redeem(cid, uid): Promise<RedeemResult> {
    const c = campaigns.find(x => x.id === cid)!;
    if (campaignStatus(c) !== "open") return { ok: false, reason: "unavailable" };
    if (redemptions.has(`${cid}:${uid}`)) return { ok: false, reason: "already" };
    redemptions.add(`${cid}:${uid}`);
    c.claimedCount++;
    const b = (balances.get(uid) ?? 0) + c.credits;
    balances.set(uid, b);
    return { ok: true, credits: c.credits, balance: b };
  },
};

const people: Record<string, ClaimUser & { isAdmin?: boolean }> = {
  admin: { id: "admin", emailVerifiedAt: new Date(), isAdmin: true },
  alice: { id: "alice", emailVerifiedAt: new Date() },
  bob: { id: "bob", googleId: "g-1" },
  carol: { id: "carol" }, // 沒認證
  dave: { id: "dave", emailVerifiedAt: new Date() },
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const who = req.header("x-user");
  (req as any).session = who && people[who] ? { userId: who, isAdmin: !!people[who].isAdmin } : {};
  if (req.header("x-embed")) (req as any).session.embed = { returnOrigin: "x" };
  next();
});
const requireAuth = (req: any, res: any, next: any) => req.session.userId ? next() : res.status(401).json({ error: "login" });
const requireAdmin = (req: any, res: any, next: any) => req.session.isAdmin ? next() : res.status(403).json({ error: "admin" });
registerClaimRoutes(app, { store, getUser: async (id) => people[id], requireAuth, requireAdmin });

async function main() {
  // 純函式
  assert.equal(isValidClaimCode(newClaimCode()), true);
  assert.equal(isValidClaimCode("../etc"), false);
  assert.equal(isValidClaimCode("ABCDEF0123456789"), false);
  assert.equal(isVerifiedUser({ id: "x" }), false);
  assert.equal(isVerifiedUser({ id: "x", googleId: "g" }), true);
  assert.equal(parseCreateInput({ name: "", credits: 10, maxClaims: 1 }).ok, false);
  assert.equal(parseCreateInput({ name: "a", credits: 0, maxClaims: 1 }).ok, false);
  assert.equal(parseCreateInput({ name: "a", credits: 5001, maxClaims: 1 }).ok, false);
  assert.equal(parseCreateInput({ name: "a", credits: 1.5, maxClaims: 1 }).ok, false);
  assert.equal(parseCreateInput({ name: "a", credits: 10, maxClaims: 0 }).ok, false);
  assert.equal(parseCreateInput({ name: "a", credits: 10, maxClaims: 2, expiresAt: "2000-01-01" }).ok, false);
  const okIn = parseCreateInput({ name: " 講座 ", credits: 10, maxClaims: 2 });
  assert.ok(okIn.ok && okIn.value.name === "講座" && okIn.value.requireVerified === true && okIn.value.expiresAt === null);

  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, who?: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", ...(who ? { "x-user": who } : {}), ...extra },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    // 後台權限
    assert.equal((await call("POST", "/api/admin/claims", "alice", { name: "x", credits: 10, maxClaims: 2 })).status, 403);
    assert.equal((await call("GET", "/api/admin/claims")).status, 401);

    // 建立活動：每人 30 積分、2 份
    const created = await call("POST", "/api/admin/claims", "admin", { name: "講座", credits: 30, maxClaims: 2 });
    assert.equal(created.status, 200);
    const code = created.body.code as string;
    assert.ok(isValidClaimCode(code));

    // 沒登入可以看，不能領
    const peek = await call("GET", `/api/claim/${code}`);
    assert.equal(peek.status, 200);
    assert.equal(peek.body.credits, 30);
    assert.equal(peek.body.status, "open");
    assert.equal(peek.body.alreadyClaimed, false);
    assert.equal(peek.body.code, undefined, "公開資料不該帶代碼以外的後台欄位");
    assert.equal((await call("POST", `/api/claim/${code}`)).status, 401);

    // 亂碼、不存在的代碼
    assert.equal((await call("GET", "/api/claim/nope")).status, 404);
    assert.equal((await call("POST", "/api/claim/0000000000000000", "alice")).status, 404);

    // 嵌入子帳號不能領
    assert.equal((await call("POST", `/api/claim/${code}`, "alice", undefined, { "x-embed": "1" })).status, 403);

    // 沒認證不能領
    const unverified = await call("POST", `/api/claim/${code}`, "carol");
    assert.equal(unverified.status, 403);
    assert.equal(unverified.body.needVerify, true);

    // alice 領成功，再領一次被擋
    const a1 = await call("POST", `/api/claim/${code}`, "alice");
    assert.equal(a1.status, 200);
    assert.equal(a1.body.credits, 30);
    assert.equal(balances.get("alice"), 30);
    assert.equal((await call("POST", `/api/claim/${code}`, "alice")).status, 409);
    assert.equal((await call("GET", `/api/claim/${code}`, "alice")).body.alreadyClaimed, true);
    assert.equal(balances.get("alice"), 30);

    // bob（Google）領第 2 份，之後 dave 領不到
    assert.equal((await call("POST", `/api/claim/${code}`, "bob")).status, 200);
    const full = await call("POST", `/api/claim/${code}`, "dave");
    assert.equal(full.status, 410);
    assert.equal(full.body.status, "full");
    assert.equal(balances.get("dave"), undefined);

    // 關閉活動
    const c2 = await call("POST", "/api/admin/claims", "admin", { name: "傳單", credits: 5, maxClaims: 10 });
    assert.equal((await call("PATCH", `/api/admin/claims/${c2.body.id}`, "admin", { active: false })).status, 200);
    assert.equal((await call("POST", `/api/claim/${c2.body.code}`, "dave")).body.status, "inactive");
    assert.equal((await call("PATCH", `/api/admin/claims/${c2.body.id}`, "admin", { active: true })).status, 200);
    assert.equal((await call("POST", `/api/claim/${c2.body.code}`, "dave")).status, 200);

    // 過期
    const c3 = await call("POST", "/api/admin/claims", "admin", { name: "限時", credits: 5, maxClaims: 10, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    campaigns.find(c => c.id === c3.body.id)!.expiresAt = new Date(Date.now() - 1000);
    assert.equal((await call("POST", `/api/claim/${c3.body.code}`, "dave")).body.status, "expired");

    // 不限認證的活動，沒認證也能領
    const c4 = await call("POST", "/api/admin/claims", "admin", { name: "開放", credits: 5, maxClaims: 10, requireVerified: false });
    assert.equal((await call("POST", `/api/claim/${c4.body.code}`, "carol")).status, 200);

    // 後台列表
    const list = await call("GET", "/api/admin/claims", "admin");
    assert.equal(list.body.length, 4);
    assert.equal(list.body.find((c: any) => c.id === created.body.id).claimedCount, 2);
  } finally {
    server.close();
  }
  console.log("test-claims: all good");
}

main().catch((e) => { console.error(e); process.exit(1); });
