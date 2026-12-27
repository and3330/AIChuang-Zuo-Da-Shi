// 「我的聲音」測試：npx tsx scripts/test-custom-voice.ts
// 用記憶體假資料與假的 ElevenLabs 跑真的 express 路由：輸入驗證、同意、上限、名額輪替、刪除要刪乾淨、
// 只能用自己的聲音，以及數位人用自己聲音時多收的積分與結算。不會呼叫任何外部服務。
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerCustomVoiceRoutes, ownsCustomVoice, speakWithCustomVoice, type CustomVoiceDeps, type VoiceRow } from "../server/customVoice";
import { registerAvatarVideoRoutes, type AvatarDeps, type AvatarRow } from "../server/avatarVideo";
import {
  CUSTOM_VOICE_MAX, CUSTOM_VOICE_PHRASES, CUSTOM_VOICE_SURCHARGE, cleanVoiceName, customVoiceId, customVoiceRef, isVoicePhrase, pickVoicePhrase,
} from "../shared/customVoice";
import { AVATAR_VIDEO_TYPE, avatarCost, avatarHoldCost, billableAvatarSeconds } from "../shared/avatarVideo";

const voices: VoiceRow[] = [];
const files = new Map<string, Buffer>();
const provider = new Map<string, string>(); // voice_id → 名稱
const log: string[] = [];
let configured = true;
let slots = 2;
let sampleSeconds: number | null = 14;
let createError: { status: number } | null = null;
let deleteError = false;
let n = 0;
let made = 0;
let clock = 1_700_000_000_000;

const vdeps: CustomVoiceDeps = {
  requireAuth: (req: any, res, next) => req.session.userId ? next() : res.status(401).json({ error: "login" }),
  async getUser(id) { return { id, username: id }; },
  configured: () => configured,
  slots: () => slots,
  store: {
    async list(userId) { return voices.filter(v => v.userId === userId); },
    async get(id) { return voices.find(v => v.id === id); },
    async create(row) {
      const v: VoiceRow = { id: `voice-${String(++n).padStart(4, "0")}`, providerVoiceId: null, lastUsedAt: null, createdAt: new Date(clock += 1000), ...row };
      voices.push(v); return v;
    },
    async update(id, patch) { Object.assign(voices.find(v => v.id === id)!, patch); },
    async remove(id) { const i = voices.findIndex(v => v.id === id); if (i >= 0) voices.splice(i, 1); },
    async synced() {
      return voices.filter(v => v.providerVoiceId).sort((a, b) => (a.lastUsedAt ?? a.createdAt!).getTime() - (b.lastUsedAt ?? b.createdAt!).getTime());
    },
  },
  async prepareSample(path) {
    if (path.includes("broken")) throw new Error("ffmpeg failed");
    return { mp3: Buffer.from(`mp3:${path}`), seconds: sampleSeconds };
  },
  async putFile(buf, remotePath) { const url = `https://cdn.test/${remotePath}`; files.set(url, buf); return url; },
  async fetchSample(url) { const b = files.get(url); if (!b) throw new Error("missing sample"); return b; },
  async deleteFile(url) { files.delete(url); },
  provider: {
    async createVoice(name, sample) {
      if (createError) throw Object.assign(new Error("create failed xi-secret"), createError);
      assert.ok(sample.length > 0);
      const id = `el-${++made}-${name}`;
      provider.set(id, name); log.push(`create ${name}`);
      return id;
    },
    async deleteVoice(id) {
      if (deleteError) throw Object.assign(new Error("delete failed"), { status: 500 });
      provider.delete(id); log.push(`delete ${id}`);
    },
    async speak(id, text) {
      if (!provider.has(id)) throw Object.assign(new Error("voice not found"), { status: 404 });
      log.push(`speak ${id}`);
      return Buffer.from(`audio:${id}:${text}`);
    },
  },
};

// ---- 數位人（接上我的聲音）----
const balances = new Map<string, number>([["alice", 500], ["bob", 500]]);
const rows: AvatarRow[] = [];
const pending: Promise<unknown>[] = [];
let audioSeconds = 4.3;
const calls = { atlasSpeech: 0, custom: 0 };
const adeps: AvatarDeps = {
  requireAuth: vdeps.requireAuth,
  async getUser(id) { return balances.has(id) ? { id, username: id, credits: balances.get(id) } : undefined; },
  async deductCredits(user, amount) { const b = balances.get(user) ?? 0; if (b < amount) throw new Error("insufficient"); balances.set(user, b - amount); },
  async addCredits(user, amount) { balances.set(user, (balances.get(user) ?? 0) + amount); },
  async createRow({ userId, image, text, seconds, credits }) {
    const row = { id: `v${rows.length + 1}`, userId, type: AVATAR_VIDEO_TYPE, status: "pending", prompt: text, originalImageUrl: image, duration: seconds, creditsUsed: credits, createdAt: new Date() } as AvatarRow;
    rows.unshift(row); return row;
  },
  async getRow(id) { return rows.find(r => r.id === id); },
  async updateRow(id, updates) { Object.assign(rows.find(r => r.id === id)!, updates); },
  async listRows(userId) { return rows.filter(r => r.userId === userId); },
  async failAndRefund(id, message) {
    const row = rows.find(r => r.id === id)!;
    if (row.status === "failed") return;
    row.status = "failed"; row.errorMessage = message;
    await adeps.addCredits(row.userId, row.creditsUsed ?? 0, "refund");
  },
  checkImage() {},
  refuse: () => null,
  configured: () => true,
  async speech() { calls.atlasSpeech++; return "https://provider.test/s.mp3"; },
  async storeAudio() { return { url: "https://cdn.test/a.mp3", seconds: audioSeconds }; },
  async publicImage() { return "https://cdn.test/p.jpg"; },
  async generate() { return { videoUrl: "https://provider.test/out.mp4", predictionId: "p1", processingTime: 3 }; },
  async storeVideo() { return "https://cdn.test/out.mp4"; },
  customVoice: {
    owns: (userId, voice) => ownsCustomVoice(userId, voice, vdeps),
    async speech(userId, voice, text) {
      calls.custom++;
      const buf = await speakWithCustomVoice(userId, voice, text, vdeps);
      assert.ok(buf.toString().startsWith("audio:el-"));
      return { url: "https://cdn.test/mine.mp3", seconds: audioSeconds };
    },
  },
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => { const who = req.header("x-user"); (req as any).session = who ? { userId: who } : {}; next(); });
registerCustomVoiceRoutes(app, vdeps);
registerAvatarVideoRoutes(app, adeps);

async function main() {
  // ---- 純函式 ----
  assert.equal(customVoiceId("my:voice-0001"), "voice-0001");
  assert.equal(customVoiceId("River"), null);
  assert.equal(customVoiceId("my:../x"), null);
  assert.equal(customVoiceId("my:"), null);
  assert.equal(customVoiceRef("abcd1234"), "my:abcd1234");
  assert.equal(cleanVoiceName("  我的\n聲音  "), "我的 聲音");
  assert.equal(cleanVoiceName("一二三四五六七八九十一二三四"), "一二三四五六七八九十一二");
  assert.ok(isVoicePhrase(pickVoicePhrase(0)) && isVoicePhrase(pickVoicePhrase(0.999)));
  assert.ok(!isVoicePhrase("隨便一句"));

  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, user: string | null, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() as any };
  };
  const phrase = CUSTOM_VOICE_PHRASES[0];
  const good = { audio: "/objects/uploads/rec1", name: "我的聲音", phrase, consent: true };

  try {
    // ---- 要登入 ----
    assert.equal((await call("GET", "/api/voices", null)).status, 401);
    assert.equal((await call("POST", "/api/voices", null, good)).status, 401);
    assert.equal((await call("DELETE", "/api/voices/x", null)).status, 401);

    // ---- 沒開通 ----
    configured = false;
    let r = await call("GET", "/api/voices", "alice");
    assert.equal(r.body.available, false);
    assert.equal((await call("POST", "/api/voices", "alice", good)).body.code, "unavailable");
    configured = true;

    // ---- 輸入驗證：都不會碰到 ElevenLabs ----
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ ...good, name: "  " }, "name_required"],
      [{ ...good, audio: "https://evil.test/a.mp3" }, "audio_required"],
      [{ ...good, phrase: "我自己亂寫的" }, "phrase_invalid"],
      [{ ...good, consent: "yes" }, "consent_required"],
      [{ ...good, audio: "/objects/uploads/broken" }, "audio_invalid"],
    ];
    for (const [body, code] of bad) {
      r = await call("POST", "/api/voices", "alice", body);
      assert.equal(r.status, 400, code); assert.equal(r.body.code, code);
    }
    sampleSeconds = 4; assert.equal((await call("POST", "/api/voices", "alice", good)).body.code, "audio_too_short");
    sampleSeconds = 90; assert.equal((await call("POST", "/api/voices", "alice", good)).body.code, "audio_too_long");
    sampleSeconds = null; assert.equal((await call("POST", "/api/voices", "alice", good)).body.code, "audio_invalid");
    sampleSeconds = 14;
    assert.equal(voices.length, 0); assert.equal(provider.size, 0); assert.equal(files.size, 0);

    // ---- ElevenLabs 建不起來：不留半成品，錯誤訊息不外洩 ----
    createError = { status: 422 };
    r = await call("POST", "/api/voices", "alice", good);
    assert.equal(r.status, 502); assert.equal(r.body.code, "provider_failed");
    assert.ok(!JSON.stringify(r.body).includes("xi-secret"));
    assert.equal(voices.length, 0); assert.equal(files.size, 0);
    createError = null;

    // ---- 建立成功 ----
    r = await call("POST", "/api/voices", "alice", good);
    assert.equal(r.status, 200);
    const a1 = r.body.id as string;
    assert.equal(r.body.ref, `my:${a1}`); assert.equal(r.body.name, "我的聲音");
    assert.ok(!("sampleUrl" in r.body) && !("providerVoiceId" in r.body), "不回傳樣本網址與 ElevenLabs 的 id");
    assert.equal(provider.size, 1);
    assert.ok([...provider.values()][0].startsWith("aicz-"), "ElevenLabs 上的名稱不含使用者資料");
    assert.ok(![...provider.values()][0].includes("alice") && ![...provider.values()][0].includes("我的聲音"));
    assert.equal(voices[0].consentPhrase, phrase);
    r = await call("GET", "/api/voices", "alice");
    assert.equal(r.body.voices.length, 1); assert.equal(r.body.max, CUSTOM_VOICE_MAX); assert.ok(isVoicePhrase(r.body.phrase));
    assert.equal((await call("GET", "/api/voices", "bob")).body.voices.length, 0, "看不到別人的聲音");

    // ---- 名額輪替：只有 2 個名額，第 3 個聲音進來時讓出最久沒用的 ----
    const b1 = (await call("POST", "/api/voices", "bob", { ...good, name: "阿伯" })).body.id as string;
    assert.equal(provider.size, 2);
    const a2 = (await call("POST", "/api/voices", "alice", { ...good, name: "第二個" })).body.id as string;
    assert.equal(provider.size, 2, "名額滿了要先讓出一個");
    assert.equal(voices.find(v => v.id === a1)!.providerVoiceId, null, "最久沒用的被讓出");
    assert.ok(files.has(voices.find(v => v.id === a1)!.sampleUrl), "樣本還在");
    // 再用 a1：自動重建，並把最久沒用的（b1）讓出
    const audio = await speakWithCustomVoice("alice", `my:${a1}`, "你好", vdeps);
    assert.ok(audio.toString().includes("你好"));
    assert.equal(provider.size, 2);
    assert.ok(voices.find(v => v.id === a1)!.providerVoiceId);
    assert.equal(voices.find(v => v.id === b1)!.providerVoiceId, null);
    assert.ok(voices.find(v => v.id === a1)!.lastUsedAt);

    // ---- 聲音在 ElevenLabs 被人工刪掉：重建一次 ----
    provider.delete(voices.find(v => v.id === a2)!.providerVoiceId!);
    assert.ok((await speakWithCustomVoice("alice", `my:${a2}`, "再一次", vdeps)).length > 0);

    // ---- 只能用自己的 ----
    assert.equal(await ownsCustomVoice("alice", `my:${a1}`, vdeps), true);
    assert.equal(await ownsCustomVoice("bob", `my:${a1}`, vdeps), false);
    assert.equal(await ownsCustomVoice("alice", "River", vdeps), false);
    await assert.rejects(speakWithCustomVoice("bob", `my:${a1}`, "偷用", vdeps));

    // ---- 上限 ----
    assert.equal((await call("POST", "/api/voices", "alice", { ...good, name: "第三個" })).status, 200);
    r = await call("POST", "/api/voices", "alice", { ...good, name: "第四個" });
    assert.equal(r.status, 409); assert.equal(r.body.code, "too_many");

    // ---- 數位人用自己的聲音 ----
    const text = "大家好，我是小明，今天天氣真好。";
    const before = balances.get("alice")!;
    r = await call("POST", "/api/avatar-videos", "alice", { image: "/objects/p", text, voice: `my:${a1}`, consent: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.heldCredits, avatarHoldCost(text) + CUSTOM_VOICE_SURCHARGE, "預扣多收自訂聲音的積分");
    await new Promise(res => setTimeout(res, 150));
    assert.equal(calls.custom, 1); assert.equal(calls.atlasSpeech, 0, "自己的聲音不走 AtlasCloud 配音");
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].creditsUsed, avatarCost(billableAvatarSeconds(audioSeconds)) + CUSTOM_VOICE_SURCHARGE);
    assert.equal(balances.get("alice"), before - rows[0].creditsUsed!, "結算後只收實際秒數加自訂聲音的費用");
    assert.equal((rows[0] as any).referenceAudioUrl, "https://cdn.test/mine.mp3");
    // 別人的聲音、不存在的聲音：不扣積分
    const bobBefore = balances.get("bob")!;
    r = await call("POST", "/api/avatar-videos", "bob", { image: "/objects/p", text, voice: `my:${a1}`, consent: true });
    assert.equal(r.status, 400); assert.equal(r.body.code, "voice_invalid");
    r = await call("POST", "/api/avatar-videos", "bob", { image: "/objects/p", text, voice: "my:nope-nope", consent: true });
    assert.equal(r.body.code, "voice_invalid");
    assert.equal(balances.get("bob"), bobBefore);
    // 內建聲線照舊，不多收
    r = await call("POST", "/api/avatar-videos", "bob", { image: "/objects/p", text, voice: "River", consent: true });
    assert.equal(r.body.heldCredits, avatarHoldCost(text));
    await new Promise(res => setTimeout(res, 150));
    assert.equal(calls.atlasSpeech, 1);
    // 配音失敗：全額退（含多收的）
    const aBefore = balances.get("alice")!;
    provider.clear(); createError = { status: 500 };
    for (const v of voices) v.providerVoiceId = null;
    r = await call("POST", "/api/avatar-videos", "alice", { image: "/objects/p", text, voice: `my:${a1}`, consent: true });
    assert.equal(r.status, 200);
    await new Promise(res => setTimeout(res, 150));
    assert.equal(rows[0].status, "failed");
    assert.ok(!String(rows[0].errorMessage).includes("xi-secret"));
    assert.equal(balances.get("alice"), aBefore, "失敗全額退回");
    createError = null;

    // ---- 刪除 ----
    assert.equal((await call("DELETE", `/api/voices/${a1}`, "bob")).status, 404, "不能刪別人的");
    await speakWithCustomVoice("alice", `my:${a1}`, "建回來", vdeps);
    const sampleUrl = voices.find(v => v.id === a1)!.sampleUrl;
    deleteError = true;
    r = await call("DELETE", `/api/voices/${a1}`, "alice");
    assert.equal(r.status, 502, "ElevenLabs 沒刪掉就不能說刪好了");
    assert.ok(voices.some(v => v.id === a1) && files.has(sampleUrl));
    deleteError = false;
    const pid = voices.find(v => v.id === a1)!.providerVoiceId!;
    r = await call("DELETE", `/api/voices/${a1}`, "alice");
    assert.equal(r.status, 200);
    assert.ok(!voices.some(v => v.id === a1), "資料列刪掉");
    assert.ok(!files.has(sampleUrl), "樣本檔刪掉");
    assert.ok(!provider.has(pid), "ElevenLabs 上的聲音刪掉");
    assert.equal((await call("DELETE", `/api/voices/${a1}`, "alice")).status, 404);
    assert.equal(await ownsCustomVoice("alice", `my:${a1}`, vdeps), false);

    console.log("custom voice: all good");
  } finally {
    server.close();
    await Promise.allSettled(pending);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
