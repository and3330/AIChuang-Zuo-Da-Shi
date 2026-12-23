// 數字人測試：npx tsx scripts/test-avatar-video.ts
// 用記憶體假資料與假的生成服務跑真的 express 路由：驗證都在扣積分之前、預扣、照實際秒數結算退差額、
// 失敗全額退、失敗訊息不外洩供應商原文、只能看自己的影片。不會呼叫任何外部服務。
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  registerAvatarVideoRoutes, avatarFailureMessage, type AvatarDeps, type AvatarRow,
  AVATAR_FAILED, AVATAR_COPYRIGHT, AVATAR_CONTENT, AVATAR_TIMEOUT, AVATAR_TOO_LONG,
} from "../server/avatarVideo";
import {
  AVATAR_COST_PER_SECOND, AVATAR_MAX_CHARS, AVATAR_MAX_SECONDS, AVATAR_MIN_SECONDS, AVATAR_VIDEO_TYPE,
  avatarCost, avatarHoldCost, billableAvatarSeconds, cleanAvatarText, estimateAvatarSeconds,
} from "../shared/avatarVideo";

const balances = new Map<string, number>([["alice", 500], ["bob", 500], ["poor", 5]]);
const ledger: Array<{ user: string; amount: number; description: string }> = [];
const rows: AvatarRow[] = [];
const calls = { speech: 0, generate: 0 };
let audioSeconds: number | null = 4.3;
let generateError: string | null = null;
let speechError: string | null = null;
let configured = true;
let hang: Promise<void> | null = null;
const pending: Promise<unknown>[] = [];

const deps: AvatarDeps = {
  requireAuth: (req: any, res, next) => req.session.userId ? next() : res.status(401).json({ error: "login" }),
  async getUser(id) { return balances.has(id) ? { id, username: id, credits: balances.get(id) } : undefined; },
  async deductCredits(user, amount, description) {
    const b = balances.get(user) ?? 0;
    if (b < amount) throw new Error("insufficient");
    balances.set(user, b - amount); ledger.push({ user, amount: -amount, description });
  },
  async addCredits(user, amount, description) { balances.set(user, (balances.get(user) ?? 0) + amount); ledger.push({ user, amount, description }); },
  async createRow({ userId, image, text, seconds, credits }) {
    const row: AvatarRow = { id: `v${rows.length + 1}`, userId, type: AVATAR_VIDEO_TYPE, status: "pending", prompt: text, originalImageUrl: image, duration: seconds, creditsUsed: credits, createdAt: new Date() };
    rows.unshift(row);
    return row;
  },
  async getRow(id) { return rows.find(r => r.id === id); },
  async updateRow(id, updates) { Object.assign(rows.find(r => r.id === id)!, updates); },
  async listRows(userId) { return rows.filter(r => r.userId === userId); },
  async failAndRefund(id, message) {
    const row = rows.find(r => r.id === id)!;
    if (row.status === "failed") return;
    row.status = "failed"; row.errorMessage = message;
    await deps.addCredits(row.userId, row.creditsUsed ?? 0, "refund");
  },
  checkImage(image) { if (!image.startsWith("/objects/") && !image.startsWith("https://cdn.test/")) throw new Error("bad image"); },
  refuse: (text) => text.includes("違規") ? { status: 403, body: { error: "不行", code: "content_not_allowed" } } : null,
  configured: () => configured,
  async speech(req) {
    calls.speech++;
    assert.equal(req.model, "elevenlabs/v4/text-to-speech");
    if (speechError) throw new Error(speechError);
    return "https://provider.test/speech.mp3";
  },
  async storeAudio() { return { url: "https://cdn.test/a.mp3", seconds: audioSeconds }; },
  async publicImage() { return "https://cdn.test/p.jpg"; },
  async generate(args) {
    calls.generate++;
    assert.equal(args.image, "https://cdn.test/p.jpg");
    assert.equal(args.audio, "https://cdn.test/a.mp3");
    if (hang) await hang;
    if (generateError) throw new Error(generateError);
    return { videoUrl: "https://provider.test/out.mp4", predictionId: "p1", processingTime: 3 };
  },
  async storeVideo() { return "https://cdn.test/out.mp4"; },
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => { const who = req.header("x-user"); (req as any).session = who ? { userId: who } : {}; next(); });
registerAvatarVideoRoutes(app, deps);

const good = { image: "/objects/uploads/photo1", text: "大家好，我是小明，今天天氣真好。", voice: "River", consent: true };

async function main() {
  // ---- 純函式 ----
  assert.equal(cleanAvatarText("  你好\n\n 世界  "), "你好 世界");
  assert.equal(cleanAvatarText(123), "");
  assert.equal(estimateAvatarSeconds("嗨"), AVATAR_MIN_SECONDS);
  assert.equal(estimateAvatarSeconds("字".repeat(30)), 11); // 30/3 + 1
  assert.equal(estimateAvatarSeconds("字".repeat(5000)), AVATAR_MAX_SECONDS);
  assert.ok(estimateAvatarSeconds("hello world this is a test") >= 4);
  assert.equal(billableAvatarSeconds(0.4), AVATAR_MIN_SECONDS);
  assert.equal(billableAvatarSeconds(6.2), 7);
  assert.equal(billableAvatarSeconds(10), 10);
  assert.equal(avatarCost(7), 7 * AVATAR_COST_PER_SECOND);
  assert.equal(avatarHoldCost(good.text), estimateAvatarSeconds(good.text) * AVATAR_COST_PER_SECOND);
  assert.equal(avatarFailureMessage("AtlasCloud 任務失敗：Input may be related to copyright restrictions"), AVATAR_COPYRIGHT);
  assert.equal(avatarFailureMessage("output may contain sensitive content, blocked by moderation"), AVATAR_CONTENT);
  assert.equal(avatarFailureMessage("AtlasCloud 任務輪詢逾時 (last status: processing)"), AVATAR_TIMEOUT);
  assert.equal(avatarFailureMessage("HTTP 500 Bearer sk-secret"), AVATAR_FAILED);
  assert.equal(avatarFailureMessage(AVATAR_TOO_LONG), AVATAR_TOO_LONG);

  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, user?: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() as any };
  };
  const post = (user: string | undefined, body: unknown) => call("POST", "/api/avatar-videos", user, body);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5)); };

  try {
    // ---- 沒登入 ----
    assert.equal((await post(undefined, good)).status, 401);

    // ---- 驗證都在扣積分之前 ----
    const bad: Array<[Record<string, unknown>, number, string]> = [
      [{ ...good, text: "   " }, 400, "text_required"],
      [{ ...good, text: "字".repeat(AVATAR_MAX_CHARS + 1) }, 400, "text_too_long"],
      [{ ...good, voice: "Nobody" }, 400, "voice_invalid"],
      [{ ...good, voice: "Leda" }, 400, "voice_invalid"], // 舊的 Gemini 聲線不在選單
      [{ ...good, image: "" }, 400, "image_required"],
      [{ ...good, image: "https://evil.test/x.jpg" }, 400, "image_invalid"],
      [{ ...good, image: "http://127.0.0.1/x.jpg" }, 400, "image_invalid"],
      [{ ...good, consent: false }, 400, "consent_required"],
      [{ ...good, consent: "yes" }, 400, "consent_required"],
      [{ ...good, text: "這是違規內容" }, 403, "content_not_allowed"],
    ];
    for (const [body, status, code] of bad) {
      const r = await post("alice", body);
      assert.equal(r.status, status, code); assert.equal(r.json.code, code);
    }
    configured = false;
    assert.equal((await post("alice", good)).json.code, "unavailable");
    configured = true;
    const poor = await post("poor", good);
    assert.equal(poor.status, 402); assert.equal(poor.json.code, "insufficient_credits");
    assert.equal(balances.get("alice"), 500); assert.equal(balances.get("poor"), 5);
    assert.equal(ledger.length, 0); assert.equal(rows.length, 0); assert.equal(calls.speech, 0);

    // ---- 成功：先扣預估，再照實際秒數結算 ----
    const hold = avatarHoldCost(good.text);
    const ok = await post("alice", good);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.heldCredits, hold); assert.equal(ok.json.costPerSecond, AVATAR_COST_PER_SECOND);
    assert.equal(ok.json.videoUrl, null);
    await settle();
    const done = await call("GET", `/api/avatar-videos/${ok.json.id}`, "alice");
    assert.equal(done.json.status, "completed");
    assert.equal(done.json.videoUrl, "https://cdn.test/out.mp4");
    assert.equal(done.json.seconds, 5); // 4.3 秒進位
    assert.equal(done.json.creditsUsed, 20);
    assert.equal(balances.get("alice"), 500 - 20);
    assert.ok(hold > 20, "預估要比實際長，才有差額可退");
    assert.equal(ledger.filter(l => l.user === "alice").reduce((s, l) => s + l.amount, 0), -20);

    // ---- 實際比預估長：最多收先扣的那筆，不補扣 ----
    audioSeconds = 60;
    const long = await post("alice", good);
    await settle();
    const longDone = await call("GET", `/api/avatar-videos/${long.json.id}`, "alice");
    assert.equal(longDone.json.status, "completed"); assert.equal(longDone.json.creditsUsed, hold);
    assert.equal(balances.get("alice"), 500 - 20 - hold);

    // ---- 量不到語音長度：照預估收 ----
    audioSeconds = null;
    const unknown = await post("alice", good);
    await settle();
    assert.equal((await call("GET", `/api/avatar-videos/${unknown.json.id}`, "alice")).json.creditsUsed, hold);
    const afterThree = 500 - 20 - hold * 2;
    assert.equal(balances.get("alice"), afterThree);

    // ---- 語音太長：全額退 ----
    audioSeconds = AVATAR_MAX_SECONDS + 5;
    const tooLong = await post("alice", good);
    await settle();
    const tooLongRow = await call("GET", `/api/avatar-videos/${tooLong.json.id}`, "alice");
    assert.equal(tooLongRow.json.status, "failed"); assert.equal(tooLongRow.json.error, AVATAR_TOO_LONG);
    assert.equal(balances.get("alice"), afterThree);
    audioSeconds = 4.3;

    // ---- 生成失敗：全額退，訊息不含供應商原文 ----
    generateError = "AtlasCloud 任務失敗：Input may be related to copyright restrictions and was blocked. key=sk-live-123";
    const failed = await post("alice", good);
    await settle();
    const failedRow = await call("GET", `/api/avatar-videos/${failed.json.id}`, "alice");
    assert.equal(failedRow.json.status, "failed"); assert.equal(failedRow.json.error, AVATAR_COPYRIGHT);
    assert.equal(failedRow.json.videoUrl, null);
    assert.ok(!JSON.stringify(failedRow.json).includes("sk-live"));
    assert.ok(!JSON.stringify(rows).includes("sk-live"), "供應商原文不能存進紀錄");
    assert.equal(balances.get("alice"), afterThree);
    generateError = null;

    // ---- 配音失敗：全額退，沒有呼叫影片生成 ----
    speechError = "tts exploded";
    const before = calls.generate;
    const noVoice = await post("alice", good);
    await settle();
    assert.equal((await call("GET", `/api/avatar-videos/${noVoice.json.id}`, "alice")).json.error, AVATAR_FAILED);
    assert.equal(calls.generate, before); assert.equal(balances.get("alice"), afterThree);
    speechError = null;

    // ---- 製作中不能再送一支；別人不受影響 ----
    let release!: () => void;
    hang = new Promise<void>(r => { release = r; });
    const first = await post("alice", good);
    assert.equal(first.status, 200);
    await settle();
    const second = await post("alice", good);
    assert.equal(second.status, 409); assert.equal(second.json.code, "in_progress");
    assert.equal(balances.get("alice"), afterThree - hold, "被擋下的那次不能扣積分");
    const bobOk = await post("bob", { ...good, image: "https://cdn.test/char-front.jpg" });
    assert.equal(bobOk.status, 200);
    release(); hang = null;
    await settle();
    assert.equal((await call("GET", `/api/avatar-videos/${first.json.id}`, "alice")).json.status, "completed");

    // ---- 只能看自己的 ----
    assert.equal((await call("GET", `/api/avatar-videos/${first.json.id}`, "bob")).status, 404);
    assert.equal((await call("GET", "/api/avatar-videos/nope", "alice")).status, 404);
    assert.equal((await call("GET", "/api/avatar-videos", undefined)).status, 401);
    const mine = await call("GET", "/api/avatar-videos", "bob");
    assert.equal(mine.json.length, 1); assert.equal(mine.json[0].id, bobOk.json.id);
    assert.ok(!("originalImageUrl" in mine.json[0]) && !("userId" in mine.json[0]));

    // ---- 帳要對得起來 ----
    for (const user of ["alice", "bob", "poor"]) {
      const start = user === "poor" ? 5 : 500;
      assert.equal(start + ledger.filter(l => l.user === user).reduce((s, l) => s + l.amount, 0), balances.get(user), `${user} 的帳`);
    }
    console.log("avatar video: all checks passed");
  } finally {
    await Promise.all(pending);
    server.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });

// 2026-12-23 實測抓到：storage.updateVideoGeneration 沒有寫入 creditsUsed 與 duration，
// 結算與退款就照建立時的預設值算，正式站一支 13 秒影片只收了 13 積分。這裡守住那兩行。
{
  const src = (await import("node:fs")).readFileSync("server/storage.ts", "utf8");
  const body = src.slice(src.indexOf("async updateVideoGeneration("), src.indexOf("async getAllVideoGenerations("));
  if (!body.includes("dbUpdates.creditsUsed = updates.creditsUsed") || !body.includes("dbUpdates.duration = updates.duration")) {
    throw new Error("updateVideoGeneration must persist creditsUsed and duration (avatar settlement depends on it)");
  }
}
