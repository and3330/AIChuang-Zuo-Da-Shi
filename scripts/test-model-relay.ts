// 模型中轉站（開發者 STUDIO）測試：npx tsx scripts/test-model-relay.ts
// 用記憶體假資料庫與假的上游跑真的 express 路由。不連 AtlasCloud、不花錢。
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import type { RelayAccount, RelayJob, RelayModelOverride } from "../shared/schema";
import { MILLI, relayPriceMilli, relayMargin, relayBreakEven, relayExclusion, relayIs3d, relayKindOf, relayFeatures, relayFileKind } from "../shared/modelRelay";
import {
  registerRelayRoutes, relaySettings, schemaParams, validateInput, publicFailure, extractOutputs,
  RelayInsufficient, RelayIdempotencyRace, UpstreamRejected, RelayError,
  type RelayStore, type RelayUpstream, type CatalogModel, type UpstreamCheck, type RelayUser,
} from "../server/modelRelay";
import { callTool, toolsFor, RELAY_TOOLS, type AgentMcpDeps } from "../server/agentMcp";
import { createChatModels, chatModelInput, chatModelMenu, chatModelLine, modelWords } from "../server/aiChatModels";

/* ───────── 假資料 ───────── */
let clock = Date.UTC(2026, 11, 24, 3, 0, 0);
const users = new Map<string, RelayUser>();
const accounts = new Map<string, RelayAccount>();
const jobs: RelayJob[] = [];
const overrides = new Map<string, RelayModelOverride>();
const ledger: { userId: string; type: string; amount: number; description: string }[] = [];
const rehosted: { src: string; path: string }[] = [];
let rehostFails = 0;
let storageUp = true;
let seq = 0;

const store: RelayStore = {
  async getAccount(id) { return accounts.get(id); },
  async enableAccount(id, termsVersion) {
    const a = accounts.get(id) ?? { userId: id, enabledAt: new Date(clock), termsVersion, carryMilli: 0, markupOverride: null, dailyCapCredits: null, suspendedAt: null };
    a.termsVersion = termsVersion; accounts.set(id, a); return a;
  },
  async updateAccount(id, patch) { const a = accounts.get(id); if (a) Object.assign(a, patch); return a; },
  async listAccounts() { return Array.from(accounts.values()); },
  async charge(id, milli, description) {
    const a = accounts.get(id); const u = users.get(id);
    if (!u) throw new RelayInsufficient();
    if (!a) {
      // 沒開通的帳號：直接扣整數積分。
      const whole = Math.ceil(milli / MILLI);
      if ((u.credits ?? 0) < whole) throw new RelayInsufficient();
      u.credits = (u.credits ?? 0) - whole;
      ledger.push({ userId: id, type: "consume", amount: -whole, description });
      return;
    }
    if (a.carryMilli >= milli) { a.carryMilli -= milli; return; }
    const short = milli - a.carryMilli;
    const credits = Math.ceil(short / MILLI);
    if ((u.credits ?? 0) < credits) throw new RelayInsufficient();
    u.credits = (u.credits ?? 0) - credits;
    a.carryMilli = credits * MILLI - short;
    ledger.push({ userId: id, type: "consume", amount: -credits, description });
  },
  async refund(id, milli, description) {
    const a = accounts.get(id); const u = users.get(id)!;
    const total = (a?.carryMilli ?? 0) + milli;
    const credits = Math.floor(total / MILLI);
    if (a) a.carryMilli = total - credits * MILLI;
    if (credits > 0) { u.credits = (u.credits ?? 0) + credits; ledger.push({ userId: id, type: "refund", amount: credits, description }); }
  },
  async createJob(d) {
    if (d.idempotencyKey && jobs.some(j => j.userId === d.userId && j.idempotencyKey === d.idempotencyKey)) throw new RelayIdempotencyRace();
    const j: RelayJob = {
      id: `0000000${++seq}-aaaa-bbbb-cccc-000000000000`.slice(-36), status: "queued", predictionId: null, chargedMilli: 0, refundedMilli: 0,
      outputs: [], error: null, errorCode: null, createdAt: new Date(clock), finishedAt: null, ...d,
    };
    jobs.push(j); return j;
  },
  async getJob(id) { return jobs.find(j => j.id === id); },
  async findJobByKey(uid, key) { return jobs.find(j => j.userId === uid && j.idempotencyKey === key); },
  async updateJob(id, patch) { Object.assign(jobs.find(j => j.id === id)!, patch); },
  async deleteJob(id) { const i = jobs.findIndex(j => j.id === id); if (i >= 0) jobs.splice(i, 1); },
  async finishJob(id, patch) {
    const j = jobs.find(x => x.id === id);
    if (!j || (j.status !== "queued" && j.status !== "processing")) return false;
    Object.assign(j, patch); return true;
  },
  async listOpenJobs(limit) { return jobs.filter(j => j.status === "queued" || j.status === "processing").slice(0, limit).map(j => ({ ...j })); },
  async listJobs(uid, limit) { return jobs.filter(j => j.userId === uid).reverse().slice(0, limit); },
  async countOpenJobs(uid) { return jobs.filter(j => j.userId === uid && (j.status === "queued" || j.status === "processing")).length; },
  async spentMilliSince(uid, since) { return jobs.filter(j => j.userId === uid && j.createdAt! >= since).reduce((s, j) => s + j.chargedMilli - j.refundedMilli, 0); },
  async globalUsdSince(since) { return jobs.filter(j => j.createdAt! >= since && j.status !== "failed").reduce((s, j) => s + j.costUsd, 0); },
  async listOverrides() { return Array.from(overrides.values()); },
  async setOverride(id, status, note) { if (status === null) overrides.delete(id); else overrides.set(id, { modelId: id, status, note, updatedAt: new Date(clock) }); },
};

const model = (id: string, type: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  id, name: id.split("/").pop()!, type, vendor: id.split("/")[0], description: "", categories: [], tags: [],
  schemaUrl: `https://static.atlascloud.ai/model/schema/${id.replace(/\//g, "-")}.json`, baseUsd: 0.05, unit: null, ...extra,
});
const CATALOG = [
  model("acme/painter/text-to-image", "Image", { categories: ["Text-to-Image"], baseUsd: 0.03, tags: ["HOT"], coverUrl: "https://static.atlascloud.ai/cover.png" }),
  model("acme/mover/text-to-video", "Video", { categories: ["Text-to-Video"], baseUsd: 0.08 }),
  model("acme/talker/tts", "Audio", { categories: ["Text-to-Speech"], baseUsd: 0.001 }),
  model("acme/chat-large", "Text"),
  model("acme/voice-clone-pro", "Audio", { categories: ["Voice Clone"] }),
  model("acme/face-swap", "Image", { categories: ["Face Swap"] }),
  // 上游把 3D 模型歸在 Image。
  model("acme/sculptor/image-to-3d", "Image", { categories: ["IMAGE-TO-3D"], baseUsd: 0.02 }),
];
const SCHEMA = {
  components: { schemas: { Input: {
    required: ["prompt"],
    properties: {
      model: { type: "string" },
      prompt: { type: "string", description: "要畫什麼" },
      size: { type: "string", enum: ["1024*1024", "2048*2048"], default: "1024*1024" },
      duration: { type: "integer", minimum: 3, maximum: 10 },
      images: { type: "array", items: { type: "string" } },
      seed: { type: "integer" },
    },
  } } },
};

let quoteUsd = 0.1;
let quoteEstimated = false;
let quoteError: Error | null = null;
let submitError: Error | null = null;
let catalogCalls = 0;
const submitted: { kind: string; payload: any }[] = [];
const checks = new Map<string, UpstreamCheck>();

const upstream: RelayUpstream = {
  async fetchCatalog() { catalogCalls++; return CATALOG; },
  async fetchSchema() { return SCHEMA; },
  async quote() { if (quoteError) throw quoteError; return { usd: quoteUsd, estimated: quoteEstimated }; },
  async submit(kind, payload) { if (submitError) throw submitError; submitted.push({ kind, payload }); return `pred_${submitted.length}`; },
  async check(id) { return checks.get(id) ?? { state: "running" }; },
};

const TOKENS: Record<string, { id: string; userId: string; revokedAt: Date | null; expiresAt?: Date | null; maxCreditsPerCall?: number | null }> = {
  ptk_dev: { id: "t1", userId: "dev", revokedAt: null },
  ptk_newbie: { id: "t2", userId: "newbie", revokedAt: null },
  ptk_revoked: { id: "t3", userId: "dev", revokedAt: new Date() },
  ptk_small: { id: "t4", userId: "dev", revokedAt: null, maxCreditsPerCall: 3 },
  ptk_other: { id: "t5", userId: "other", revokedAt: null },
};

users.set("dev", { id: "dev", credits: 100, emailVerifiedAt: new Date(), isMember: true });
users.set("other", { id: "other", credits: 50, emailVerifiedAt: new Date(), isMember: true });
users.set("newbie", { id: "newbie", credits: 100, emailVerifiedAt: new Date(), isMember: false });
users.set("unverified", { id: "unverified", credits: 100, isMember: true });
users.set("boss", { id: "boss", credits: 0, isAdmin: true });

const settings = { ...relaySettings({}), writesPerMinute: 1000, readsPerMinute: 1000 };

const app = express();
app.use(express.json());
// 假登入：x-user 標頭當作登入的帳號，x-embed 當作嵌入模式。
app.use((req, _res, next) => { (req as any).session = { userId: req.headers["x-user"], embed: req.headers["x-embed"] ? {} : undefined }; next(); });
const service = registerRelayRoutes(app, {
  store, upstream, settings,
  findToken: async (raw) => TOKENS[raw],
  getUser: async (id) => users.get(id),
  rehost: async (src, path) => { if (rehostFails > 0) { rehostFails--; throw new Error("cdn down"); } rehosted.push({ src, path }); return `https://cdn.example/${path}`; },
  storageReady: () => storageUp,
  storeImage: async (userId, data) => {
    if (data[0] !== 0x89) throw new RelayError(415, "unsupported_file_type", "只接受 JPG、PNG、WEBP 圖片。");
    return { url: `https://cdn.example/relay/u/${userId}/inputs/${data.length}.png` };
  },
  requireAuth: (req, res, next) => ((req as any).session.userId ? next() : res.status(401).json({ error: "請先登入" })),
  requireAdmin: (req, res, next) => (users.get((req as any).session.userId)?.isAdmin ? next() : res.status(403).json({ error: "需要管理員" })),
  onJobDone: (job, outputs, credits) => chat.finished(job, outputs, credits),
  now: () => clock,
  noTimer: true,
});
// AI+ 對話用的那一層（server/aiChatModels.ts），接在同一個中轉站上。
const vault: { userId: string; kind: string; model: string; prompt: string; urls: string[]; credits: number }[] = [];
const chat = createChatModels({
  relay: () => service,
  publicImage: async (userId, url) => (url.startsWith("/objects/") ? `https://cdn.example/relay/u/${userId}/inputs/x.jpg` : url.startsWith("https://cdn.example/") ? url : null),
  saveToVault: async (item) => { vault.push(item); },
});

const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
async function call(method: string, path: string, opts: { token?: string; user?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.user ? { "x-user": opts.user } : {}),
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...opts.headers,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await r.text();
  let body: any = null; try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body, text, headers: r.headers };
}
const balance = (id: string) => (users.get(id)!.credits ?? 0) * MILLI + (accounts.get(id)?.carryMilli ?? 0);

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}`); console.error(e); server.close(); process.exit(1); }
}

await test("價格換算與加價試算", () => {
  assert.equal(relayPriceMilli(0.10, { usdTwd: 32, markup: 1.4 }), 4480);
  assert.equal(relayPriceMilli(0.0012, { usdTwd: 32, markup: 1.4 }), 54);
  assert.equal(relayPriceMilli(0, { usdTwd: 32, markup: 1.4 }), 0);
  assert.ok(Math.abs(relayBreakEven() - 1.087) < 0.001);
  assert.ok(Math.abs(relayMargin(1.4).marginPct - 22.4) < 0.1);
});

await test("排除規則：文字、聲音複製、換臉不開放", () => {
  assert.equal(relayExclusion({ id: "acme/chat-large", type: "Text" }), "text");
  assert.equal(relayExclusion({ id: "acme/voice-clone-pro", type: "Audio", categories: ["Voice Clone"] }), "voice_clone");
  assert.equal(relayExclusion({ id: "acme/face-swap", type: "Image", categories: ["Face Swap"] }), "likeness");
  assert.equal(relayExclusion({ id: "acme/painter/text-to-image", type: "Image" }), null);
});

await test("參數檢查", () => {
  const params = schemaParams(SCHEMA);
  assert.deepEqual(params.map(p => p.name), ["prompt", "size", "duration", "images", "seed"]);
  assert.equal(params[0].required, true);
  const bad = (input: unknown, re: RegExp) => assert.throws(() => validateInput(params, input), (e: any) => e instanceof RelayError && e.status === 400 && re.test(e.message));
  bad({ size: "1024*1024" }, /缺少必填/);
  bad({ prompt: "a", webhook: "https://x" }, /沒有「webhook」/);
  bad({ prompt: "a", size: "9999" }, /只能是/);
  bad({ prompt: "a", duration: 99 }, /最大是 10/);
  bad({ prompt: "a", duration: 4.5 }, /整數/);
  bad({ prompt: "a", images: ["http://insecure/x.png"] }, /https/);
  bad({ prompt: "a", images: ["data:image/png;base64,AAAA"] }, /base64/);
  bad({ prompt: 5 }, /文字/);
  bad("hi", /物件/);
  assert.deepEqual(validateInput(params, { prompt: "a cat", size: "2048*2048", seed: null }), { prompt: "a cat", size: "2048*2048" });
});

await test("失敗原因只回固定說法", () => {
  assert.equal(publicFailure("Sensitive content 1039 at /srv/x").code, "content_rejected");
  assert.equal(publicFailure("boom internal stack").error.includes("stack"), false);
  assert.deepEqual(extractOutputs({ outputs: ["https://a/1.png", { url: "https://a/2.png" }, 5] }), ["https://a/1.png", "https://a/2.png"]);
});

await test("金鑰端點：沒帶、錯的、撤銷的金鑰與瀏覽器請求都擋", async () => {
  assert.equal((await call("GET", "/api/v1/relay/models")).status, 401);
  assert.equal((await call("GET", "/api/v1/relay/models", { token: "ptk_nope" })).status, 401);
  assert.equal((await call("GET", "/api/v1/relay/models", { token: "ptk_revoked" })).status, 401);
  const r = await call("GET", "/api/v1/relay/models", { token: "ptk_dev", headers: { Origin: "https://evil.example" } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "browser_requests_not_allowed");
});

await test("沒開通的帳號不能用金鑰端點", async () => {
  const r = await call("GET", "/api/v1/relay/models", { token: "ptk_dev" });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "relay_not_enabled");
});

await test("開通：要登入、要同意條款、要信箱認證、要正式會員、嵌入模式不行", async () => {
  assert.equal((await call("GET", "/api/developer/status")).status, 401);
  const s = await call("GET", "/api/developer/status", { user: "dev" });
  assert.equal(s.body.enabled, false);
  assert.equal(s.body.requirements.ok, true);
  assert.ok(s.body.terms.length >= 4);
  assert.equal((await call("POST", "/api/developer/enable", { user: "dev", body: {} })).body.code, "terms_required");
  assert.equal((await call("POST", "/api/developer/enable", { user: "unverified", body: { accept: true } })).body.code, "verification_required");
  assert.equal((await call("POST", "/api/developer/enable", { user: "newbie", body: { accept: true } })).body.code, "membership_required");
  assert.equal((await call("POST", "/api/developer/enable", { user: "dev", body: { accept: true }, headers: { "x-embed": "1" } })).body.code, "embed_not_allowed");
  assert.equal(accounts.size, 0);
  const ok = await call("POST", "/api/developer/enable", { user: "dev", body: { accept: true } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.enabled, true);
  assert.equal((await call("POST", "/api/developer/enable", { user: "other", body: { accept: true } })).status, 200);
  assert.equal((await call("POST", "/api/developer/enable", { user: "boss", body: { accept: true } })).status, 200);
});

await test("模型列表：只有開放的類型，價格含加價，三種幣別", async () => {
  const r = await call("GET", "/api/v1/relay/models", { token: "ptk_dev" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.models.map((m: any) => m.id), ["acme/painter/text-to-image", "acme/mover/text-to-video", "acme/talker/tts", "acme/sculptor/image-to-3d"]);
  // US$0.03 × 32 × 1.4 = 1.344 積分
  assert.deepEqual(r.body.models[0].from_price, { credits: 1.344, twd: 1.344, usd: 0.042 });
  assert.equal(JSON.stringify(r.body).includes("schema"), false);
  const v = await call("GET", "/api/v1/relay/models?type=video&q=mover", { token: "ptk_dev" });
  assert.equal(v.body.total, 1);
  assert.equal((await call("GET", "/api/v1/relay/models?type=text", { token: "ptk_dev" })).status, 400);
  assert.equal(catalogCalls, 1, "目錄有快取");
});

await test("模型詳情：路徑與 ?id= 都可以；沒開放的模型一律 404", async () => {
  const a = await call("GET", "/api/v1/relay/models/acme/painter/text-to-image", { token: "ptk_dev" });
  assert.equal(a.status, 200);
  assert.equal(a.body.params.find((p: any) => p.name === "prompt").required, true);
  assert.equal(a.body.params.some((p: any) => p.name === "model"), false);
  const b = await call("GET", "/api/v1/relay/models?id=" + encodeURIComponent("acme/painter/text-to-image"), { token: "ptk_dev" });
  assert.equal(b.body.id, "acme/painter/text-to-image");
  for (const id of ["acme/chat-large", "acme/voice-clone-pro", "acme/face-swap", "acme/nope"]) {
    const r = await call("GET", "/api/v1/relay/models/" + id, { token: "ptk_dev" });
    assert.equal(r.status, 404, id);
    assert.equal(r.body.code, "model_not_found");
  }
});

await test("黃金專區規則：只給網頁上有資格的帳號；金鑰呼叫不變", async () => {
  users.set("gold", { id: "gold", credits: 100, emailVerifiedAt: new Date(), isMember: true, isGold: true, nsfwEnabled: true, birthDate: "1990-01-01" });
  const run = async (userId: string, prompt: string, site: boolean) => {
    try { await service.quote(userId, "acme/painter/text-to-image", { prompt }, site); return "ok"; }
    catch (e: any) { return e.code; }
  };
  assert.equal(await run("gold", "nude adult woman", true), "ok");
  assert.equal(await run("gold", "nude schoolgirl", true), "minor_content");
  assert.equal(await run("gold", "a student reading", true), "minor_content");
  assert.equal(await run("gold", "nude adult woman", false), "content_not_allowed");
  assert.equal(await run("dev", "nude adult woman", true), "content_not_allowed");
  users.get("gold")!.nsfwEnabled = false;
  assert.equal(await run("gold", "nude adult woman", true), "content_not_allowed");
  users.delete("gold");
});

await test("報價：不扣款；成人字詞、參數錯誤、上游拒絕、上游掛掉各有答案", async () => {
  const before = balance("dev");
  const r = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.price, { credits: 4.48, twd: 4.48, usd: 0.14 });
  assert.equal(r.body.enough, true);
  assert.equal(balance("dev"), before);
  assert.equal((await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "nsfw nude girl" } } })).body.code, "content_not_allowed");
  assert.equal((await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: {} } })).status, 400);
  quoteError = new UpstreamRejected("image url unreachable");
  const rej = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a" } } });
  assert.equal(rej.status, 400);
  quoteError = new Error("ECONNRESET secret-host.internal");
  const down = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a" } } });
  assert.equal(down.status, 503);
  assert.equal(down.text.includes("secret-host"), false);
  quoteError = null;
});

let firstJobId = "";
await test("生成：先扣款、送出、輪詢、轉存、照實結算", async () => {
  const before = balance("dev");
  const r = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, max_credits: 10 }, headers: { "Idempotency-Key": "job-1" } });
  assert.equal(r.status, 202);
  assert.equal(r.body.status, "processing");
  assert.equal(r.body.charged.credits, 4.48);
  assert.equal(r.text.includes("pred_"), false, "不回上游任務代號");
  firstJobId = r.body.id;
  assert.equal(before - balance("dev"), 4480);
  assert.equal(users.get("dev")!.credits, 95, "從主帳扣 5 積分");
  assert.equal(accounts.get("dev")!.carryMilli, 520, "找零 0.52 積分留在零頭");
  assert.deepEqual(submitted[0], { kind: "image", payload: { prompt: "a cat", model: "acme/painter/text-to-image" } });

  await service.tick();
  assert.equal((await call("GET", `/api/v1/relay/generations/${firstJobId}`, { token: "ptk_dev" })).body.status, "processing");

  checks.set("pred_1", { state: "done", outputs: ["https://upstream.example/out/a.png?sig=1"], actualUsd: 0.09 });
  await service.tick();
  const done = await call("GET", `/api/v1/relay/generations/${firstJobId}`, { token: "ptk_dev" });
  assert.equal(done.body.status, "succeeded");
  assert.deepEqual(done.body.outputs, [`https://cdn.example/relay/u/dev/${firstJobId}_0.png`]);
  assert.equal(done.text.includes("upstream.example"), false, "不回上游網址");
  // 實際 US$0.09 → 4.032 積分，退 0.448
  assert.equal(done.body.charged.credits, 4.48);
  assert.equal(done.body.refunded.credits, 0.448);
  assert.equal(before - balance("dev"), 4032);

  await service.tick(); // 再跑一次不會重複結算
  assert.equal(before - balance("dev"), 4032);
});

await test("重送同一個 Idempotency-Key 不重複扣款；內容不同回 409", async () => {
  const before = balance("dev");
  const again = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, max_credits: 10 }, headers: { "Idempotency-Key": "job-1" } });
  assert.equal(again.body.id, firstJobId);
  assert.equal(balance("dev"), before);
  assert.equal(submitted.length, 1);
  const diff = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a dog" } }, headers: { "Idempotency-Key": "job-1" } });
  assert.equal(diff.status, 409);
});

await test("別人的任務查不到", async () => {
  const r = await call("GET", `/api/v1/relay/generations/${firstJobId}`, { token: "ptk_other" });
  assert.equal(r.status, 404);
  assert.equal((await call("GET", "/api/v1/relay/generations/not-a-real-id", { token: "ptk_dev" })).status, 404);
});

await test("上限：max_credits、金鑰單次上限、全站單次上限、餘額不足都在扣款前擋下", async () => {
  const before = balance("dev");
  const n = submitted.length;
  const post = (token: string, body: any) => call("POST", "/api/v1/relay/generations", { token, body });
  const input = { prompt: "a cat" };
  assert.equal((await post("ptk_dev", { model: "acme/painter/text-to-image", input, max_credits: 2 })).body.code, "over_budget");
  assert.equal((await post("ptk_small", { model: "acme/painter/text-to-image", input })).body.code, "over_call_limit");
  quoteUsd = 20; // 20 × 32 × 1.4 = 896 積分 > 500
  assert.equal((await post("ptk_dev", { model: "acme/mover/text-to-video", input })).body.code, "over_call_limit");
  quoteUsd = 3; // 134.4 積分，dev 只剩九十幾
  const poor = await post("ptk_dev", { model: "acme/mover/text-to-video", input });
  assert.equal(poor.status, 402);
  assert.equal(poor.body.code, "insufficient_credits");
  quoteUsd = 0.1;
  assert.equal(balance("dev"), before);
  assert.equal(submitted.length, n);
  assert.equal(jobs.filter(j => j.userId === "dev").length, 1, "沒扣到款的任務不留下");
});

await test("上游送出失敗：全額退款", async () => {
  const before = balance("dev");
  submitError = new UpstreamRejected("Sensitive content detected (1039)");
  const r = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "content_rejected");
  assert.equal(balance("dev"), before);
  submitError = new Error("connect ETIMEDOUT 10.0.0.1");
  const r2 = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  assert.equal(r2.status, 502);
  assert.equal(r2.text.includes("10.0.0.1"), false);
  assert.equal(balance("dev"), before);
  submitError = null;
  const last = jobs[jobs.length - 1];
  assert.equal(last.status, "failed");
  assert.equal(last.refundedMilli, last.chargedMilli);
});

await test("上游生成失敗、逾時：全額退款", async () => {
  const before = balance("dev");
  const a = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  const b = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/mover/text-to-video", input: { prompt: "a cat" } } });
  assert.equal(before - balance("dev"), 8960);
  checks.set(jobs.find(j => j.id === a.body.id)!.predictionId!, { state: "failed", reason: "worker crashed at /opt/x" });
  await service.tick();
  const fa = await call("GET", `/api/v1/relay/generations/${a.body.id}`, { token: "ptk_dev" });
  assert.equal(fa.body.status, "failed");
  assert.equal(fa.text.includes("/opt/x"), false);
  assert.equal(before - balance("dev"), 4480);
  clock += 31 * 60_000; // 影片超過 30 分鐘沒結果
  await service.tick();
  const fb = await call("GET", `/api/v1/relay/generations/${b.body.id}`, { token: "ptk_dev" });
  assert.equal(fb.body.code, "generation_timeout");
  assert.equal(balance("dev"), before);
});

await test("估算價多扣保留款，完成後退差額；轉存失敗會重試，一直失敗就全額退", async () => {
  const before = balance("dev");
  quoteEstimated = true;
  const q = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/talker/tts", input: { prompt: "你好" } } });
  assert.equal(q.body.price.credits, 4.48);
  assert.equal(q.body.hold.credits, 5.376);
  const a = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/talker/tts", input: { prompt: "你好" } } });
  quoteEstimated = false;
  assert.equal(before - balance("dev"), 5376);
  const ja = jobs.find(j => j.id === a.body.id)!;
  checks.set(ja.predictionId!, { state: "done", outputs: ["https://upstream.example/a.mp3"] });
  rehostFails = 1;
  await service.tick();
  assert.equal(ja.status, "processing", "轉存失敗一次先不結束");
  await service.tick();
  assert.equal(ja.status, "succeeded");
  assert.equal(before - balance("dev"), 4480, "沒有實際金額就照報價，保留款退回");

  const mid = balance("dev");
  const b = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/talker/tts", input: { prompt: "你好" } } });
  const jb = jobs.find(j => j.id === b.body.id)!;
  checks.set(jb.predictionId!, { state: "done", outputs: ["https://upstream.example/b.mp3"] });
  rehostFails = 99;
  for (let i = 0; i < 5; i++) await service.tick();
  rehostFails = 0;
  assert.equal(jb.status, "failed");
  assert.equal(jb.errorCode, "storage_failed");
  assert.equal(balance("dev"), mid);
});

await test("每日上限、同時任務數、全站每日成本上限", async () => {
  const post = () => call("POST", "/api/v1/relay/generations", { token: "ptk_other", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  accounts.get("other")!.dailyCapCredits = 10;
  assert.equal((await post()).status, 202);
  assert.equal((await post()).status, 202);
  const capped = await post();
  assert.equal(capped.status, 429);
  assert.equal(capped.body.code, "daily_limit_reached");
  assert.ok(Number(capped.headers.get("retry-after")) > 0);
  accounts.get("other")!.dailyCapCredits = null;
  for (let i = 0; i < 3; i++) assert.equal((await post()).status, 202);
  assert.equal((await post()).body.code, "too_many_jobs");
  // 全站上限 US$300：已有 5 筆 × 0.1，再來一筆 299.9 的就超過
  for (const j of jobs.filter(x => x.userId === "other")) checks.set(j.predictionId!, { state: "done", outputs: ["https://upstream.example/x.png"] });
  await service.tick();
  users.get("other")!.credits = 100000;
  (settings as any).maxCreditsPerCall = 100000;
  accounts.get("other")!.dailyCapCredits = 1000000;
  quoteUsd = 299.9;
  const busy = await post();
  assert.equal(busy.status, 503);
  assert.equal(busy.body.code, "relay_busy");
  quoteUsd = 0.1;
  (settings as any).maxCreditsPerCall = 500;
});

await test("STUDIO 目錄：登入就能逛，有功能、系列、封面、加價後的參考價；不開放的模型不出現", async () => {
  assert.equal((await call("GET", "/api/developer/catalog")).status, 401);
  const r = await call("GET", "/api/developer/catalog", { user: "newbie" });
  assert.equal(r.status, 200, "沒開通也能逛");
  assert.deepEqual(r.body.models.map((m: any) => m.id), ["acme/painter/text-to-image", "acme/mover/text-to-video", "acme/talker/tts", "acme/sculptor/image-to-3d"]);
  const m = r.body.models[0];
  assert.deepEqual([m.features, m.vendor, m.cover, m.hot, m.from_price.credits], [["t2i"], "Other", "https://static.atlascloud.ai/cover.png", true, 1.344]);
  assert.deepEqual(r.body.models[1].features, ["t2v"]);
  assert.equal(/base_?usd|schema/i.test(r.text), false, "不回成本價");
});

await test("STUDIO 試用：要登入、要開通、嵌入模式不行；request_id 與 max_credits 必填，都在扣款前擋", async () => {
  const body = { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, max_credits: 10, request_id: "web-1" };
  const before = balance("other"); const sent = submitted.length;
  assert.equal((await call("POST", "/api/developer/quote", { body })).status, 401);
  assert.equal((await call("POST", "/api/developer/generations", { body })).status, 401);
  assert.equal((await call("POST", "/api/developer/quote", { user: "newbie", body })).body.code, "relay_not_enabled");
  assert.equal((await call("POST", "/api/developer/generations", { user: "newbie", body })).body.code, "relay_not_enabled");
  assert.equal((await call("POST", "/api/developer/generations", { user: "other", body, headers: { "x-embed": "1" } })).body.code, "embed_not_allowed");
  assert.equal((await call("POST", "/api/developer/generations", { user: "other", body: { ...body, request_id: undefined } })).status, 400);
  assert.equal((await call("POST", "/api/developer/generations", { user: "other", body: { ...body, max_credits: undefined } })).status, 400);
  assert.equal((await call("POST", "/api/developer/generations", { user: "other", body: { ...body, max_credits: 1 } })).status, 400, "比畫面上的價格低就不扣");
  assert.equal(balance("other"), before);
  assert.equal(submitted.length, sent);
});

await test("STUDIO 試用：報價不扣款；同時送兩次只扣一次；別人看不到我的任務；失敗全退", async () => {
  const before = balance("other"); const sent = submitted.length;
  const body = { model: "acme/painter/text-to-image", input: { prompt: "a dog" }, max_credits: 10, request_id: "web-2" };
  const q = await call("POST", "/api/developer/quote", { user: "other", body });
  assert.equal(q.body.price.credits, 4.48);
  assert.equal(balance("other"), before);
  const [a, b] = await Promise.all([1, 2].map(() => call("POST", "/api/developer/generations", { user: "other", body })));
  assert.equal(a.status, 202); assert.equal(b.status, 202);
  assert.equal(a.body.id, b.body.id);
  assert.equal(before - balance("other"), 4480);
  assert.equal(submitted.length, sent + 1);
  assert.equal((await call("GET", `/api/developer/generations/${a.body.id}`, { user: "dev" })).status, 404);
  checks.set(`pred_${submitted.length}`, { state: "failed", reason: "boom" });
  await service.tick();
  const done = await call("GET", `/api/developer/generations/${a.body.id}`, { user: "other" });
  assert.equal(done.body.status, "failed");
  assert.equal(balance("other"), before);
});

await test("STUDIO 上傳參考圖：要開通、只收圖片、存在自己的資料夾、儲存沒就緒回 503", async () => {
  const up = async (user: string, type: string, data: Uint8Array) => {
    const r = await fetch(base + "/api/developer/uploads", { method: "POST", headers: { "x-user": user, "Content-Type": type }, body: data as any });
    return { status: r.status, body: await r.json() as any };
  };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
  const ok = await up("other", "image/png", png);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.url, "https://cdn.example/relay/u/other/inputs/6.png");
  assert.equal((await up("newbie", "image/png", png)).status, 403);
  assert.equal((await up("other", "text/html", png)).status, 415);
  assert.equal((await up("other", "image/png", new Uint8Array([60, 104])) ).status, 415);
  assert.equal((await up("other", "image/png", new Uint8Array(10 * 1024 * 1024 + 10))).status, 413);
  storageUp = false;
  assert.equal((await up("other", "image/png", png)).status, 503);
  storageUp = true;
});

await test("用量頁與大量級距", async () => {
  const u = await call("GET", "/api/v1/relay/usage", { token: "ptk_dev" });
  assert.equal(u.status, 200);
  assert.equal(u.body.tier, "standard");
  assert.ok(u.body.jobs.length > 0);
  assert.equal(JSON.stringify(u.body).includes("pred_"), false);
  // 30 天內花超過 5000 積分 → 1.3 倍
  jobs.push({ ...jobs[0], id: "99999999-aaaa-bbbb-cccc-000000000000", idempotencyKey: null, chargedMilli: 6000 * MILLI, refundedMilli: 0, createdAt: new Date(clock - 86_400_000 * 3) });
  const q = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  assert.equal(q.body.price.credits, 4.16);
  assert.equal((await call("GET", "/api/developer/usage", { user: "dev" })).body.tier, "volume");
});

await test("後台：只有管理員；可關模型、可停用帳號、可指定加價", async () => {
  assert.equal((await call("GET", "/api/admin/relay", { user: "dev" })).status, 403);
  const o = await call("GET", "/api/admin/relay", { user: "boss" });
  assert.equal(o.status, 200);
  assert.equal(o.body.catalog.open, 4);
  assert.equal(o.body.catalog.excluded.text, 1);
  assert.equal(o.text.includes("ptk_"), false);

  assert.equal((await call("POST", "/api/admin/relay/models", { user: "boss", body: { modelId: "acme/talker/tts", status: "blocked" } })).status, 200);
  assert.equal((await call("GET", "/api/v1/relay/models/acme/talker/tts", { token: "ptk_dev" })).status, 404);
  assert.equal((await call("POST", "/api/admin/relay/models", { user: "boss", body: { modelId: "acme/face-swap", status: "allowed" } })).status, 200);
  assert.equal((await call("GET", "/api/v1/relay/models/acme/face-swap", { token: "ptk_dev" })).status, 200);
  assert.equal((await call("POST", "/api/admin/relay/models", { user: "boss", body: { modelId: "acme/chat-large", status: "allowed" } })).status, 200);
  assert.equal((await call("GET", "/api/v1/relay/models/acme/chat-large", { token: "ptk_dev" })).status, 404, "文字模型放行也不開");

  assert.equal((await call("POST", "/api/admin/relay/accounts/dev", { user: "boss", body: { markupOverride: 0.5 } })).status, 400);
  assert.equal((await call("POST", "/api/admin/relay/accounts/dev", { user: "boss", body: { markupOverride: 1.2 } })).status, 200);
  const q = await call("POST", "/api/v1/relay/quote", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  assert.equal(q.body.price.credits, 3.84);
  assert.equal((await call("POST", "/api/admin/relay/accounts/dev", { user: "boss", body: { suspended: true } })).status, 200);
  assert.equal((await call("GET", "/api/v1/relay/models", { token: "ptk_dev" })).body.code, "relay_suspended");
  assert.equal((await call("POST", "/api/developer/enable", { user: "dev", body: { accept: true } })).body.code, "relay_suspended", "被停用的人不能自己重開");
  assert.equal((await call("POST", "/api/admin/relay/accounts/dev", { user: "boss", body: { suspended: false, markupOverride: null } })).status, 200);
  assert.equal((await call("GET", "/api/v1/relay/models", { token: "ptk_dev" })).status, 200);
  assert.equal((await call("POST", "/api/admin/relay/accounts/nobody", { user: "boss", body: { suspended: true } })).status, 404);
});

await test("儲存沒就緒就不接單、不扣款", async () => {
  const before = balance("dev");
  storageUp = false;
  const r = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/painter/text-to-image", input: { prompt: "a cat" } } });
  storageUp = true;
  assert.equal(r.status, 503);
  assert.equal(balance("dev"), before);
});

await test("帳是平的：積分異動紀錄加總等於餘額變化", () => {
  for (const id of ["dev", "other"]) {
    const start = id === "dev" ? 100 : 50;
    const u = users.get(id)!;
    if (id === "other") continue; // other 的積分在測試中被直接改過
    const net = ledger.filter(l => l.userId === id).reduce((s, l) => s + l.amount, 0);
    assert.equal(start + net, u.credits);
    const spent = jobs.filter(j => j.userId === id && j.id !== "99999999-aaaa-bbbb-cccc-000000000000").reduce((s, j) => s + j.chargedMilli - j.refundedMilli, 0);
    assert.equal(start * MILLI - spent, balance(id), "任務淨花費等於（積分＋零頭）的減少");
  }
});

await test("總開關關掉：金鑰端點 503，開通也不行", async () => {
  const off = express();
  off.use(express.json());
  off.use((req, _res, next) => { (req as any).session = { userId: req.headers["x-user"] }; next(); });
  registerRelayRoutes(off, {
    store, upstream, settings: relaySettings({ MODEL_RELAY: "off" }),
    findToken: async (raw) => TOKENS[raw], getUser: async (id) => users.get(id),
    rehost: async () => "", storageReady: () => true,
    requireAuth: (_q, _s, n) => n(), requireAdmin: (_q, _s, n) => n(), noTimer: true,
  });
  const s2 = off.listen(0);
  const b2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
  const r = await fetch(`${b2}/api/v1/relay/models`, { headers: { Authorization: "Bearer ptk_dev" } });
  assert.equal(r.status, 503);
  const e = await fetch(`${b2}/api/developer/enable`, { method: "POST", headers: { "x-user": "newbie", "Content-Type": "application/json" }, body: JSON.stringify({ accept: true }) });
  assert.equal(e.status, 503);
  s2.close();
  assert.equal(relaySettings({ RELAY_MARKUP: "0.5" }).markup, 1.4, "加價不能設成低於 1");
  assert.equal(relaySettings({ RELAY_MARKUP: "1.25" }).markup, 1.25);
});

await test("AI+ 對話：開通的照開發者價，沒開通的照網站標準價（整數積分）", async () => {
  const T2I = "acme/painter/text-to-image", T2V = "acme/mover/text-to-video";
  const before = { quoteUsd, quoteEstimated };
  quoteUsd = 0.1; quoteEstimated = false;
  users.set("walkin", { id: "walkin", credits: 20 });
  assert.equal(accounts.has("walkin"), false);
  assert.equal(accounts.has("dev"), true);
  const pick = { model: T2I, prompt: "一隻貓", ratio: "1:1", seconds: 5, useImage: false };

  // 給 AI 的清單：只有圖片和影片模型；參考價照各自的倍數（0.03 美金 × 32 × 2 ＝ 1.92；dev 這時已是大量級距 × 1.3 ＝ 1.248）
  const menuWalkin = await chat.menu("walkin", "");
  assert.ok(menuWalkin.some(m => m.id === T2V) && menuWalkin.every(m => m.kind === "image" || m.kind === "video" || m.kind === "3d"));
  assert.ok(!menuWalkin.some(m => /tts|chat-large|voice-clone/.test(m.id)));
  assert.equal(menuWalkin.find(m => m.id === T2I)!.from, 1.92);
  assert.equal((await chat.menu("dev", "")).find(m => m.id === T2I)!.from, 1.248);

  // 報價：0.1 美金 × 32 ＝ 3.2 → 沒開通 × 2 ＝ 6.4，進位 7；開通的和開發者專區同價（這時 × 1.3 ＝ 4.16）
  const walkin = await chat.resolve("walkin", pick, null);
  assert.deepEqual(walkin, { name: "text-to-image", kind: "image", cost: 7 });
  assert.equal((await chat.resolve("dev", pick, null))!.cost, 4.16);
  assert.equal((await call("POST", "/api/developer/quote", { user: "dev", body: { model: T2I, input: { prompt: "一隻貓" } } })).body.price.credits, 4.16);
  // 沒有這個模型、不開放的模型、需要圖卻沒有圖：都回 null（對話會退回內建模型）
  assert.equal(await chat.resolve("walkin", { ...pick, model: "acme/nope" }, null), null);
  assert.equal(await chat.resolve("walkin", { ...pick, model: "acme/chat-large" }, null), null);
  assert.equal(await chat.resolve("walkin", { ...pick, model: "acme/talker/tts" }, null), null);
  assert.equal(await chat.resolve("walkin", { ...pick, useImage: true }, null), null);
  assert.equal(await chat.resolve("walkin", { ...pick, useImage: true }, "https://evil.example/a.jpg"), null);
  assert.equal((await chat.resolve("walkin", { ...pick, useImage: true }, "/objects/uploads/a"))!.cost, 7);

  // 沒開通：扣 7 整數積分、不會多出零頭帳；價格變貴超過卡片上寫的就不做
  await assert.rejects(chat.start("walkin", pick, null, 6, "card-000001"), (e: any) => e.status === 409 && /價格/.test(e.message));
  assert.equal(users.get("walkin")!.credits, 20);
  const sent = submitted.length;
  const job = await chat.start("walkin", pick, null, 7, "card-000002");
  assert.equal(job.status, "processing");
  assert.equal(users.get("walkin")!.credits, 13);
  assert.equal(accounts.has("walkin"), false);
  assert.deepEqual(submitted[submitted.length - 1].payload, { prompt: "一隻貓", size: "1024*1024", model: T2I });
  assert.match(ledger[ledger.length - 1].description, /^AI\+ 模型 /);
  // 同一張卡片連點：同一個任務、不重複扣
  assert.equal((await chat.start("walkin", pick, null, 7, "card-000002")).id, job.id);
  assert.equal(users.get("walkin")!.credits, 13);
  assert.equal(submitted.length, sent + 1);
  // 別人查不到
  await assert.rejects(chat.job("dev", job.id), (e: any) => e.status === 404);
  assert.equal((await chat.job("walkin", job.id)).status, "processing");

  // 做好：實際成本 0.06 美金 → × 32 × 2 ＝ 3.84，進位 4，退回 3；成品進作品庫
  checks.set(`pred_${submitted.length}`, { state: "done", outputs: ["https://up.example/out.png"], actualUsd: 0.06 });
  await service.tick();
  const done = await chat.job("walkin", job.id);
  assert.equal(done.status, "completed"); assert.equal(done.kind, "image"); assert.match(done.url!, /^https:\/\/cdn\.example\//);
  assert.equal(users.get("walkin")!.credits, 16);
  assert.equal(accounts.has("walkin"), false);
  assert.deepEqual(vault[vault.length - 1], { userId: "walkin", kind: "image", model: T2I, prompt: "一隻貓", urls: [done.url], credits: 4, seconds: 5, ratio: "1:1" });

  // 失敗：全額退回
  const bad = await chat.start("walkin", pick, null, 7, "card-000003");
  assert.equal(users.get("walkin")!.credits, 9);
  checks.set(`pred_${submitted.length}`, { state: "failed", reason: "boom" });
  await service.tick();
  assert.equal((await chat.job("walkin", bad.id)).status, "failed");
  assert.equal(users.get("walkin")!.credits, 16);

  // 積分不夠
  users.get("walkin")!.credits = 3;
  await assert.rejects(chat.start("walkin", pick, null, 7, "card-000004"), (e: any) => e.status === 402);
  assert.equal(users.get("walkin")!.credits, 3);

  // 開通的帳號：和開發者專區同價（4.16），用零頭帳
  const devBefore = balance("dev");
  const vaultBefore = vault.length;
  const devJob = await chat.start("dev", { ...pick, model: T2V, ratio: "16:9", seconds: 30 }, null, 4.16, "card-000005");
  assert.equal(balance("dev"), devBefore - 4160);
  assert.equal(submitted[submitted.length - 1].payload.duration, 10, "秒數收在模型的範圍內");
  checks.set(`pred_${submitted.length}`, { state: "done", outputs: ["https://up.example/out.mp4"] });
  await service.tick();
  assert.equal((await chat.job("dev", devJob.id)).kind, "video");
  assert.equal(vault.length, vaultBefore + 1);
  assert.equal(vault[vault.length - 1].kind, "video");
  // 開發者專區自己送的任務不會進作品庫
  const own = await call("POST", "/api/developer/generations", { user: "dev", body: { model: T2I, input: { prompt: "a cat" }, max_credits: 10, request_id: "own-000001" } });
  assert.equal(own.status, 202);
  checks.set(`pred_${submitted.length}`, { state: "done", outputs: ["https://up.example/own.png"] });
  await service.tick();
  assert.equal(vault.length, vaultBefore + 1);

  // 估算價：先多扣兩成（進位到整數），做完照實際退
  users.get("walkin")!.credits = 20; quoteEstimated = true;
  assert.equal((await chat.resolve("walkin", pick, null))!.cost, 9, "7 × 1.2 ＝ 8.4 → 9");
  quoteEstimated = false;

  // 被停用的開發者帳號不能用；沒開通又被關閉功能時也不能用
  accounts.get("other")!.suspendedAt = new Date(clock);
  assert.equal(await chat.resolve("other", pick, null), null);
  await assert.rejects(chat.start("other", pick, null, 10, "card-000006"), (e: any) => e.status === 403);
  accounts.get("other")!.suspendedAt = null;

  // 沒開通的人還是不能用開發者專區自己的頁面
  const page = await call("POST", "/api/developer/quote", { user: "walkin", body: { model: T2I, input: { prompt: "a cat" } } });
  assert.equal(page.status, 403);
  assert.equal(relaySettings({ RELAY_SITE_MARKUP: "0.5" }).siteMarkup, 2, "網站標準價不能設成低於成本");
  assert.equal(relaySettings({ RELAY_SITE_MARKUP: "2.5" }).siteMarkup, 2.5);
  ({ quoteUsd, quoteEstimated } = before);
});

await test("AI+ 對話：依模型的參數規格組請求、挑給 AI 的清單", async () => {
  const P = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: "string", required: false, description: "", ...extra });
  const base = { model: "x", prompt: "海邊", ratio: "9:16", seconds: 6, useImage: false, image: null };
  // 比例欄位、秒數選項（挑最接近的）、720p
  const video = [P("prompt", { required: true }), P("aspect_ratio", { enum: ["16:9", "9:16"] }), P("duration", { type: "integer", enum: [5, 10] }), P("resolution", { enum: ["1080p", "720p"] }), P("image")];
  assert.deepEqual(chatModelInput(video, { ...base, kind: "video" }), { prompt: "海邊", aspect_ratio: "9:16", duration: 5, resolution: "720p" });
  assert.deepEqual(chatModelInput(video, { ...base, kind: "video", useImage: true, image: "https://cdn.example/a.jpg" }),
    { prompt: "海邊", image: "https://cdn.example/a.jpg", aspect_ratio: "9:16", duration: 5, resolution: "720p" });
  // 沒有比例欄位：從尺寸裡挑同比例、至少一百萬像素裡最小的
  const image = [P("prompt", { required: true }), P("size", { enum: ["512*512", "1024*1024", "2048*2048", "720*1280", "1440*2560"] }), P("images", { type: "array", items: "string" })];
  assert.deepEqual(chatModelInput(image, { ...base, kind: "image", ratio: "1:1" }), { prompt: "海邊", size: "1024*1024" });
  assert.deepEqual(chatModelInput(image, { ...base, kind: "image" }), { prompt: "海邊", size: "1440*2560" });
  assert.deepEqual(chatModelInput(image, { ...base, kind: "image", ratio: "4:3" }), { prompt: "海邊" }, "沒有同比例的就用模型預設");
  assert.deepEqual(chatModelInput(image, { ...base, kind: "image", ratio: "1:1", image: "https://cdn.example/a.jpg" }), { prompt: "海邊", images: ["https://cdn.example/a.jpg"], size: "1024*1024" });
  // 必填的圖片欄位優先；遮罩、結尾圖不算
  const edit = [P("prompt", { required: true }), P("mask_image"), P("end_image"), P("reference_images", { type: "array", items: "string" }), P("image_url", { required: true })];
  assert.deepEqual(chatModelInput(edit, { ...base, kind: "image", image: "https://cdn.example/a.jpg" }), { prompt: "海邊", image_url: "https://cdn.example/a.jpg" });
  // 組不出來的：沒有提示詞欄位、一定要圖卻沒有圖、要圖卻沒有圖片欄位、還有別的必填素材
  assert.equal(chatModelInput([P("lyrics", { required: true })], { ...base, kind: "image" }), null);
  assert.equal(chatModelInput(edit, { ...base, kind: "image" }), null);
  assert.equal(chatModelInput([P("prompt")], { ...base, kind: "image", image: "https://cdn.example/a.jpg" }), null);
  assert.equal(chatModelInput([P("prompt"), P("video_url", { required: true })], { ...base, kind: "video" }), null);
  assert.equal(chatModelInput([P("prompt"), P("voice_id", { required: true })], { ...base, kind: "video" }), null);
  // 其他必填欄位：有預設用預設、有選項用第一個、開關給關；範例網址不拿來用
  assert.deepEqual(chatModelInput([P("prompt"), P("style", { required: true, enum: ["anime", "photo"] }), P("steps", { type: "integer", required: true, default: 30 }), P("hd", { type: "boolean", required: true })], { ...base, kind: "image" }),
    { prompt: "海邊", style: "anime", steps: 30, hd: false });
  assert.equal(chatModelInput([P("prompt"), P("webhook_target", { required: true, default: "https://example.com/hook" })], { ...base, kind: "image" }), null);
  // 秒數是數字範圍
  assert.equal(chatModelInput([P("prompt"), P("duration", { type: "integer", minimum: 4, maximum: 8 })], { ...base, kind: "video", seconds: 30 })!.duration, 8);

  // 清單：使用者提到的排最前面；只有圖片與影片、文字或圖生的功能
  assert.deepEqual(modelWords("我想用可靈 做，或是 Flux.1 也可以"), ["flux.1", "kling"]);
  const B = (id: string, type: string, features: string[], hot = false) => ({ id, name: id, type, vendor: id.split("/")[0], features, hot, from_price: { credits: 2 }, price_unit: "image" });
  const list = [B("a/one", "image", ["t2i"], true), B("kwaivgi/kling-v3/i2v", "video", ["i2v"]), B("a/tts", "audio", ["t2a"], true), B("a/up", "image", ["tool"]), B("a/both", "video", ["t2v", "i2v"], true), B("a/ref", "video", ["r2v"])];
  const menu = chatModelMenu(list, "用可靈做");
  assert.deepEqual(menu.map(m => m.id), ["kwaivgi/kling-v3/i2v", "a/one", "a/both"]);
  assert.deepEqual(menu.map(m => m.image), ["required", "no", "optional"]);
  assert.equal(chatModelMenu(Array.from({ length: 80 }, (_, i) => B(`v${i}/m`, "image", ["t2i"])), "").length, 40);
  // 同一家同一類最多兩個系列；一個系列只放一個不用圖的、一個用圖的；要兩張圖或影片素材的不放；指名的不受限
  const crowd = [B("a/s1/text-to-image", "image", ["t2i"]), B("a/s1/sequential", "image", ["t2i"]), B("a/s1/text-to-image-fast", "image", ["t2i"]), B("a/s1/edit", "image", ["i2i"]),
    B("a/s2/text-to-image", "image", ["t2i"]), B("a/zeta/text-to-image", "image", ["t2i"]), B("a/zeta/text-to-video", "video", ["t2v"]), B("a/s9/start-end-to-video", "video", ["i2v"]), B("b/up/upscaler", "image", ["i2i"])];
  assert.deepEqual(chatModelMenu(crowd, "").map(m => m.id), ["a/s1/text-to-image", "a/s1/edit", "a/s2/text-to-image", "a/zeta/text-to-video"]);
  assert.deepEqual(chatModelMenu(crowd, "我要 zeta").map(m => m.id), ["a/zeta/text-to-image", "a/zeta/text-to-video", "a/s1/text-to-image", "a/s1/edit"]);
  assert.equal(chatModelLine(menu[0]), "  - kwaivgi/kling-v3/i2v｜kwaivgi/kling-v3/i2v｜影片｜一定要有圖｜約 2 積分起（每 image）");
});

await test("3D 模型：開放、分成 3d 一類、成品保留模型檔的副檔名、AI+ 也挑得到", async () => {
  const m3 = { id: "acme/sculptor/image-to-3d", type: "Image", categories: ["IMAGE-TO-3D"] };
  assert.equal(relayExclusion(m3), null, "2026-12-31 起開放");
  assert.equal(relayIs3d(m3), true);
  assert.equal(relayIs3d({ id: "meta/sam-3d-objects/x", type: "Image" }), true, "代號裡有 3d 也算");
  assert.equal(relayIs3d({ id: "acme/painter/text-to-image", type: "Image", categories: ["Text-to-Image"] }), false);
  assert.equal(relayKindOf(m3), "3d");
  assert.equal(relayKindOf({ id: "acme/painter/text-to-image", type: "Image" }), "image");
  assert.equal(relayKindOf({ id: "acme/chat-3d", type: "Text" }), null);
  assert.deepEqual(relayFeatures(m3), ["i3d"]);
  assert.deepEqual(relayFeatures({ id: "x/y/text-to-3d", type: "Image", tags: ["TEXT-TO-3D", "NEW"] }), ["t3d"]);
  assert.deepEqual(["https://c/a.glb?x=1", "https://c/a.GLTF", "https://c/a.fbx", "https://c/a.zip", "https://c/a.png", "https://c/a.mp4", "https://c/a.mp3", "https://c/noext"].map(relayFileKind),
    ["model", "model", "file", "file", "image", "video", "audio", "image"]);

  const only3d = await call("GET", "/api/v1/relay/models?type=3d", { token: "ptk_dev" });
  assert.deepEqual(only3d.body.models.map((m: any) => [m.id, m.type]), [["acme/sculptor/image-to-3d", "3d"]]);
  assert.equal((await call("GET", "/api/v1/relay/models?type=image", { token: "ptk_dev" })).body.models.some((m: any) => m.id.includes("3d")), false, "不混在圖片裡");
  assert.equal((await call("GET", "/api/v1/relay/models?type=cube", { token: "ptk_dev" })).status, 400);

  const before = submitted.length;
  const r = await call("POST", "/api/v1/relay/generations", { token: "ptk_dev", body: { model: "acme/sculptor/image-to-3d", input: { prompt: "a chair" }, max_credits: 50 }, headers: { "Idempotency-Key": "job-3d-1" } });
  assert.equal(r.status, 202, r.text);
  assert.equal(r.body.type, "3d");
  assert.equal(submitted.length, before + 1);
  assert.equal(submitted[before].kind, "3d");
  checks.set(`pred_${submitted.length}`, { state: "done", outputs: ["https://upstream.example/out/mesh.glb?sig=1", "https://upstream.example/out/mesh.fbx", "https://upstream.example/out/preview.png"] });
  await service.tick();
  const done = await call("GET", `/api/v1/relay/generations/${r.body.id}`, { token: "ptk_dev" });
  assert.equal(done.body.status, "succeeded");
  assert.deepEqual(done.body.outputs, ["glb", "fbx", "png"].map((ext, i) => `https://cdn.example/relay/u/dev/${r.body.id}_${i}.${ext}`));

  // AI+：說「3D」會把 3D 模型排到前面；照片變 3D 可以沒有提示詞欄位，但一定要有照片
  const B = (id: string, type: string, features: string[]) => ({ id, name: id, type, vendor: id.split("/")[0], features, hot: false, from_price: { credits: 1 }, price_unit: null });
  const list = [B("a/one/text-to-image", "image", ["t2i"]), B("t/hy3d/image-to-3d", "3d", ["i3d"]), B("t/hy3d/text-to-3d", "3d", ["t3d"])];
  const menu = chatModelMenu(list, "幫我做一個 3D 公仔");
  assert.deepEqual(menu.map(m => [m.id, m.kind, m.image]), [["t/hy3d/image-to-3d", "3d", "required"], ["t/hy3d/text-to-3d", "3d", "no"], ["a/one/text-to-image", "image", "no"]]);
  assert.equal(chatModelMenu(list, "早安圖").some(m => m.kind === "3d"), true, "沒指名也留了位置");
  assert.equal(chatModelLine(menu[0]).includes("｜3D 模型｜一定要有圖｜"), true);
  const P = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: "string", required: false, description: "", ...extra });
  const pick = { model: "x", prompt: "一張椅子", ratio: "1:1", seconds: 5, useImage: true };
  assert.deepEqual(chatModelInput([P("image", { required: true }), P("format", { enum: ["GLB", "OBJ"], default: "GLB" })], { ...pick, kind: "3d", image: "https://cdn.example/a.jpg" }), { image: "https://cdn.example/a.jpg" });
  assert.equal(chatModelInput([P("image", { required: true })], { ...pick, kind: "3d", image: null }), null);
  assert.equal(chatModelInput([P("image", { required: true })], { ...pick, kind: "image", image: "https://cdn.example/a.jpg" }), null, "圖片模型還是一定要有提示詞欄位");
  assert.deepEqual(chatModelInput([P("prompt", { required: true }), P("enable_pbr", { type: "boolean", default: false })], { ...pick, useImage: false, kind: "3d", image: null }), { prompt: "一張椅子" });
});

await test("MCP 工具：繞回同一組端點", async () => {
  const deps = {
    relay: async (raw: string, req: any) => {
      const r = await call(req.method, `/api/v1/relay${req.path}`, { token: raw, body: req.body, headers: req.idempotencyKey ? { "Idempotency-Key": req.idempotencyKey } : {} });
      return { status: r.status, body: r.body };
    },
  } as unknown as AgentMcpDeps;
  assert.equal(toolsFor(deps).filter(t => t.name.startsWith("relay_")).length, RELAY_TOOLS.length);
  assert.equal(toolsFor({} as AgentMcpDeps).some(t => t.name.startsWith("relay_")), false);
  const ctx = { token: "ptk_dev", tokenId: "t1", userId: "dev" };
  const list: any = await callTool(deps, ctx, "relay_list_models", { type: "image" });
  assert.equal(list.models[0].id, "acme/painter/text-to-image");
  const m: any = await callTool(deps, ctx, "relay_get_model", { model: "acme/painter/text-to-image" });
  assert.ok(m.params.length > 0);
  const q: any = await callTool(deps, ctx, "relay_quote", { model: "acme/painter/text-to-image", input: { prompt: "a cat" } });
  assert.equal(q.price.credits, 4.16);
  await assert.rejects(callTool(deps, ctx, "relay_generate", { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, max_credits: 1 }), (e: any) => e.code === "over_budget");
  const g: any = await callTool(deps, ctx, "relay_generate", { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, max_credits: 10, request_id: "mcp-1" });
  assert.equal(g.status, "processing");
  // max_credits 是選填：不給也能送（同一個 request_id 不會重複扣款）
  const again: any = await callTool(deps, ctx, "relay_generate", { model: "acme/painter/text-to-image", input: { prompt: "a cat" }, request_id: "mcp-1" });
  assert.equal(again.id, g.id);
  const res: any = await callTool(deps, ctx, "relay_get_result", { job_id: g.id });
  assert.equal(res.id, g.id);
  await assert.rejects(callTool(deps, { token: "ptk_newbie", tokenId: "t2", userId: "newbie" }, "relay_list_models", {}), (e: any) => e.code === "relay_not_enabled" && /開發者 STUDIO/.test(e.message) && /開通/.test(e.extra?.next ?? ""));
  // 用量與等待
  const use: any = await callTool(deps, ctx, "relay_usage", {});
  assert.ok(use.spent_today && typeof use.open_jobs === "number" && typeof use.daily_cap_credits === "number");
  const waitedRes: any = await callTool(deps, ctx, "relay_get_result", { job_id: g.id, wait_seconds: 5 });
  assert.equal(waitedRes.id, g.id);
  await assert.rejects(callTool(deps, ctx, "relay_get_result", { job_id: g.id, wait_seconds: 99 }), (e: any) => e.code === "invalid_arguments");
});

server.close();
console.log(`\n${passed} 項測試全部通過`);
