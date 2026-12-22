// MCP 授權連線（OAuth 2.1）測試：npx tsx scripts/test-oauth.ts
// 用記憶體假資料庫跑真的 express 路由：登記、授權頁、換權杖、PKCE、換發、撤銷、帳號頁權杖、MCP 401 提示與每次上限。
import assert from "node:assert/strict";
import express from "express";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { OAuthClient, OAuthCode, PartnerToken } from "../shared/schema";
import { apiImageCost, fourViewShares, FOUR_VIEW_COST } from "../shared/pricing";
import { isAllowedRedirectUri, verifyPkce, registerOAuth, resourceMetadataUrl, type OAuthStore, type OAuthUser } from "../server/oauth";
import { hashPartnerToken } from "../server/partnerApi";
import { registerAgentMcp, type AgentMcpDeps } from "../server/agentMcp";

/* ── 價格：跟網站一樣 ── */
assert.equal(apiImageCost({ watermark: true, hasReferences: false }), 3);
assert.equal(apiImageCost({ watermark: false, hasReferences: false }), 4);
assert.equal(apiImageCost({ watermark: true, hasReferences: false, model: "gpt", size: "1024x1024" }), 3);
assert.equal(apiImageCost({ watermark: true, hasReferences: false, model: "gpt", size: "2048x2048" }), 5);
assert.equal(apiImageCost({ watermark: true, hasReferences: true }), 5);
assert.equal(apiImageCost({ watermark: false, hasReferences: true }), 6);
assert.equal(apiImageCost({ watermark: false, hasReferences: true, nsfw: true }), 8);
assert.equal(fourViewShares().reduce((a, b) => a + b, 0), FOUR_VIEW_COST);

/* ── 純函式 ── */
assert.equal(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback"), true);
assert.equal(isAllowedRedirectUri("http://localhost:33418/callback"), true);
assert.equal(isAllowedRedirectUri("http://127.0.0.1/cb"), true);
assert.equal(isAllowedRedirectUri("cursor://anysphere.cursor-retrieval/oauth/callback"), true);
assert.equal(isAllowedRedirectUri("http://evil.example/cb"), false);
assert.equal(isAllowedRedirectUri("javascript:alert(1)"), false);
assert.equal(isAllowedRedirectUri("https://a.example/cb#x"), false);
assert.equal(isAllowedRedirectUri("https://user:pw@a.example/cb"), false);
const verifier = randomBytes(40).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
assert.equal(verifyPkce(verifier, challenge), true);
assert.equal(verifyPkce(verifier + "x", challenge), false);
assert.equal(verifyPkce("short", challenge), false);

/* ── 記憶體資料庫 ── */
const clients: OAuthClient[] = [];
const codes: OAuthCode[] = [];
const tokens: PartnerToken[] = [];
let clock = Date.now();
const store: OAuthStore = {
  async createClient(c) { const row = { ...c, createdAt: new Date(), lastUsedAt: null }; clients.push(row); return row; },
  async getClient(id) { return clients.find(c => c.id === id); },
  async touchClient() {},
  async createCode(c) { codes.push({ ...c, usedAt: null, createdAt: new Date() } as OAuthCode); },
  async consumeCode(h) { const c = codes.find(x => x.codeHash === h && !x.usedAt); if (c) c.usedAt = new Date(); return c; },
  async createToken(t) {
    const row = { id: `t${tokens.length + 1}`, allowNsfw: false, rateLimitPerMinute: 60, dailyVideoLimit: null, createdBy: t.userId, createdAt: new Date(), lastUsedAt: null, revokedAt: null, ...t } as PartnerToken;
    tokens.push(row);
    return row;
  },
  async findTokenByHash(h) { return tokens.find(t => t.tokenHash === h); },
  async findTokenByRefreshHash(h) { return tokens.find(t => t.refreshTokenHash === h); },
  async rotateToken(id, old, next) {
    const t = tokens.find(x => x.id === id && x.refreshTokenHash === old && !x.revokedAt);
    if (!t) return undefined;
    Object.assign(t, next);
    return t;
  },
  async revokeToken(id) { const t = tokens.find(x => x.id === id); if (t && !t.revokedAt) { t.revokedAt = new Date(); t.refreshTokenHash = null; } },
  async listUserTokens(uid) { return tokens.filter(t => t.userId === uid); },
};

const people: Record<string, OAuthUser> = {
  alice: { id: "alice", email: "alice@example.com", emailVerifiedAt: new Date() },
  bob: { id: "bob", email: "bob@example.com", googleId: "g-1" },
  carol: { id: "carol", email: "carol@example.com" }, // 沒認證
};

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use((req, _res, next) => {
  const who = req.header("x-user");
  (req as any).session = who && people[who] ? { userId: who } : {};
  next();
});
const requireAuth = (req: any, res: any, next: any) => req.session.userId ? next() : res.status(401).json({ error: "login" });
registerOAuth(app, { store, getUser: async (id) => people[id], requireAuth, now: () => clock });

// MCP：只接上驗證與預算，生成工具不會真的跑到。
const mcpDeps = {
  findToken: async (raw: string) => {
    const t = tokens.find(x => x.tokenHash === hashPartnerToken(raw));
    return t ? { id: t.id, userId: t.userId, revokedAt: t.revokedAt, expiresAt: t.expiresAt, maxCreditsPerCall: t.maxCreditsPerCall } : undefined;
  },
  partner: async () => ({ status: 200, body: { credits: 999 } }),
  listCharacters: async () => [], listScenes: async () => [],
  searchAssets: async () => ({ items: [], total: 0, categories: [] }), getAssets: async () => [],
  isCdnUrl: () => true, writeText: async () => "", maxCreditsPerCall: 300, now: () => clock,
  resourceMetadataUrl,
} as unknown as AgentMcpDeps;
registerAgentMcp(app, mcpDeps);

async function main() {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, user?: string) => fetch(base + path, { redirect: "manual", headers: user ? { "x-user": user } : {} });
  const post = (path: string, body: unknown, opts: { user?: string; origin?: string | null; form?: boolean } = {}) => fetch(base + path, {
    method: "POST", redirect: "manual",
    headers: {
      "Content-Type": opts.form ? "application/x-www-form-urlencoded" : "application/json",
      ...(opts.user ? { "x-user": opts.user } : {}),
      ...(opts.origin === null ? {} : { Origin: opts.origin ?? base }),
    },
    body: opts.form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
  });

  try {
    // 說明文件
    const prm = await (await get("/.well-known/oauth-protected-resource")).json();
    assert.equal(prm.resource, `${base}/api/mcp`);
    assert.deepEqual(prm.authorization_servers, [base]);
    const asm = await (await get("/.well-known/oauth-authorization-server")).json();
    assert.equal(asm.token_endpoint, `${base}/oauth/token`);
    assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);

    // MCP 沒帶權杖 → 401，告訴 Agent 去哪裡授權
    const noAuth = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get("www-authenticate") ?? "", /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);

    // 登記
    const redirect = "https://claude.ai/api/mcp/auth_callback";
    assert.equal((await post("/oauth/register", { client_name: "x", redirect_uris: ["http://evil.example/cb"] }, { origin: null })).status, 400);
    assert.equal((await post("/oauth/register", { client_name: "x", redirect_uris: [redirect], token_endpoint_auth_method: "client_secret_basic" }, { origin: null })).status, 400);
    const reg = await post("/oauth/register", { client_name: "Claude", redirect_uris: [redirect] }, { origin: null });
    assert.equal(reg.status, 201);
    const { client_id } = await reg.json();
    assert.match(client_id, /^mcl_/);

    // authorize
    const q = (extra: Record<string, string> = {}) => "?" + new URLSearchParams({
      response_type: "code", client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st1", ...extra,
    }).toString();
    assert.equal((await get("/oauth/authorize" + q({ client_id: "mcl_nope" }))).status, 400);
    assert.equal((await get("/oauth/authorize" + q({ redirect_uri: "https://evil.example/cb" }))).status, 400);
    const noPkce = await get("/oauth/authorize" + q({ code_challenge_method: "plain" }));
    assert.equal(noPkce.status, 302);
    assert.match(noPkce.headers.get("location") ?? "", /^https:\/\/claude\.ai\/.*error=invalid_request.*state=st1/);
    const ok = await get("/oauth/authorize" + q());
    assert.equal(ok.status, 302);
    assert.match(ok.headers.get("location") ?? "", /^\/oauth\/consent\?.*client_id=mcl_/);

    // 授權頁資料
    const infoOut = await (await get(`/api/oauth/consent-info?client_id=${client_id}&redirect_uri=${encodeURIComponent(redirect)}`)).json();
    assert.equal(infoOut.loggedIn, false);
    assert.equal(infoOut.clientName, "Claude");
    assert.equal(infoOut.redirectLabel, "claude.ai");
    const infoCarol = await (await get(`/api/oauth/consent-info?client_id=${client_id}&redirect_uri=${encodeURIComponent(redirect)}`, "carol")).json();
    assert.equal(infoCarol.verified, false);

    // 按允許／拒絕
    const consent = { response_type: "code", client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st1", approve: true, max_credits_per_call: 30, daily_image_limit: 20 };
    assert.equal((await post("/api/oauth/consent", consent)).status, 401, "要登入");
    assert.equal((await post("/api/oauth/consent", consent, { user: "alice", origin: "https://evil.example" })).status, 403, "別的網站代按");
    assert.equal((await post("/api/oauth/consent", consent, { user: "alice", origin: null })).status, 403, "沒有 Origin");
    assert.equal((await post("/api/oauth/consent", consent, { user: "carol" })).status, 403, "沒認證");
    const denied = await (await post("/api/oauth/consent", { ...consent, approve: false }, { user: "alice" })).json();
    assert.match(denied.redirect, /error=access_denied/);
    const approved = await (await post("/api/oauth/consent", consent, { user: "alice" })).json();
    const code = new URL(approved.redirect).searchParams.get("code")!;
    assert.equal(new URL(approved.redirect).searchParams.get("state"), "st1");
    assert.ok(code);

    // 換權杖
    const tokenReq = (b: Record<string, string>) => post("/oauth/token", b, { origin: null, form: true });
    const bad = await tokenReq({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id, code_verifier: verifier.replace(/.$/, c => c === "a" ? "b" : "a") });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "invalid_grant");
    // 驗證失敗也會把授權碼用掉（只能試一次），所以重新授權一次。
    const approved2 = await (await post("/api/oauth/consent", consent, { user: "alice" })).json();
    const code2 = new URL(approved2.redirect).searchParams.get("code")!;
    const tok = await tokenReq({ grant_type: "authorization_code", code: code2, redirect_uri: redirect, client_id, code_verifier: verifier });
    assert.equal(tok.status, 200);
    const t1 = await tok.json();
    assert.match(t1.access_token, /^ptk_/);
    assert.match(t1.refresh_token, /^prt_/);
    assert.equal(t1.expires_in, 3600);
    assert.equal((await tokenReq({ grant_type: "authorization_code", code: code2, redirect_uri: redirect, client_id, code_verifier: verifier })).status, 400, "授權碼不能用兩次");
    const row = tokens.find(t => t.tokenHash === hashPartnerToken(t1.access_token))!;
    assert.equal(row.kind, "oauth");
    assert.equal(row.userId, "alice");
    assert.equal(row.maxCreditsPerCall, 30);
    assert.equal(row.dailyImageLimit, 20);
    assert.ok(!JSON.stringify(tokens).includes(t1.access_token) && !JSON.stringify(tokens).includes(t1.refresh_token), "只存雜湊");

    // 過期的授權碼
    const approved3 = await (await post("/api/oauth/consent", consent, { user: "alice" })).json();
    const code3 = new URL(approved3.redirect).searchParams.get("code")!;
    clock += 11 * 60_000;
    assert.equal((await tokenReq({ grant_type: "authorization_code", code: code3, redirect_uri: redirect, client_id, code_verifier: verifier })).status, 400);
    clock -= 11 * 60_000;

    // MCP：用存取權杖，每次上限是使用者選的 30
    const mcp = (token: string, body: unknown) => fetch(`${base}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const ping = await mcp(t1.access_token, { jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal(ping.status, 200);
    const over = await (await mcp(t1.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_photoset", arguments: { character_id: "c1", count: 7, max_credits: 100 } } })).json();
    assert.equal(over.result.isError, true);
    assert.match(over.result.content[0].text, /over_call_limit/);

    // 存取權杖過期 → 401 invalid_token；用更新權杖換新的
    clock += 3601_000;
    const expired = await mcp(t1.access_token, { jsonrpc: "2.0", id: 3, method: "ping" });
    assert.equal(expired.status, 401);
    assert.match(expired.headers.get("www-authenticate") ?? "", /invalid_token/);
    assert.equal((await tokenReq({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id: "mcl_other" })).status, 400, "client_id 不一致");
    const r2 = await tokenReq({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id });
    assert.equal(r2.status, 200);
    const t2 = await r2.json();
    assert.notEqual(t2.access_token, t1.access_token);
    assert.equal((await mcp(t2.access_token, { jsonrpc: "2.0", id: 4, method: "ping" })).status, 200);
    assert.equal((await tokenReq({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id })).status, 400, "舊的更新權杖不能再用");

    // 帳號頁：看得到、別人撤銷不了、自己可以撤銷
    const mine = await (await get("/api/account/agents", "alice")).json();
    assert.equal(mine.agents.length, 1);
    assert.equal(mine.agents[0].clientName, "Claude");
    assert.equal(mine.mcpUrl, `${base}/api/mcp`);
    assert.equal((await post(`/api/account/agents/${mine.agents[0].id}/revoke`, {}, { user: "bob" })).status, 404);
    assert.equal((await post(`/api/account/agents/${mine.agents[0].id}/revoke`, {}, { user: "alice" })).status, 200);
    assert.equal((await mcp(t2.access_token, { jsonrpc: "2.0", id: 5, method: "ping" })).status, 401, "撤銷後不能用");
    assert.equal((await tokenReq({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id })).status, 400, "撤銷後不能換發");
    assert.equal((await (await get("/api/account/agents", "alice")).json()).agents.length, 0);

    // /oauth/revoke（Agent 自己登出）
    const approved4 = await (await post("/api/oauth/consent", consent, { user: "bob" })).json();
    const t4 = await (await tokenReq({ grant_type: "authorization_code", code: new URL(approved4.redirect).searchParams.get("code")!, redirect_uri: redirect, client_id, code_verifier: verifier })).json();
    assert.equal((await post("/oauth/revoke", { token: t4.refresh_token }, { origin: null, form: true })).status, 200);
    assert.equal((await mcp(t4.access_token, { jsonrpc: "2.0", id: 6, method: "ping" })).status, 401);

    // 自己建立權杖
    const mk = (user: string, body: unknown) => post("/api/account/agents", body, { user });
    assert.equal((await mk("carol", { name: "x", max_credits_per_call: 100, daily_image_limit: 50 })).status, 403, "沒認證");
    assert.equal((await mk("alice", { name: "x", max_credits_per_call: 99999, daily_image_limit: 50 })).status, 400, "上限只能用選項");
    const p1 = await (await mk("alice", { name: "我的 Claude Code", max_credits_per_call: 100, daily_image_limit: 50 })).json();
    assert.match(p1.token, /^ptk_/);
    assert.equal((await mcp(p1.token, { jsonrpc: "2.0", id: 7, method: "ping" })).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await mk("alice", { name: `t${i}`, max_credits_per_call: 30, daily_image_limit: 20 })).status, 200);
    assert.equal((await mk("alice", { name: "too many", max_credits_per_call: 30, daily_image_limit: 20 })).status, 400, "最多 5 組");
    const list = await (await get("/api/account/agents", "alice")).json();
    assert.equal(list.agents.length, 5);
    assert.ok(list.agents.every((a: any) => a.tokenPrefix && !("token" in a)));

    console.log("test-oauth: all good");
  } finally {
    server.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
