// 成片 API：驗證在扣積分之前、只能用自己的影片、失敗全退、配圖少做退差額。外部服務全用假的。
// 跑法：npx tsx scripts/test-finished-video-api.ts
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerFinishedVideoRoutes, FINISH_FAILED, type FinishDeps, type FinishRow } from "../server/finishedVideo";

async function main() {
  const users: Record<string, any> = { u1: { id: "u1", username: "amy", credits: 20 }, u2: { id: "u2", credits: 100 } };
  const rows: Record<string, FinishRow & Record<string, any>> = {
    src: { id: "src", userId: "u1", type: "digital-human", status: "completed", prompt: "大家好，我是小美。今天 3 折！", bunnyVideoUrl: "https://cdn/src.mp4" },
    other: { id: "other", userId: "u2", type: "digital-human", status: "completed", prompt: "x", bunnyVideoUrl: "https://cdn/o.mp4" },
    nocdn: { id: "nocdn", userId: "u1", type: "text-to-video", status: "completed", prompt: "x", bunnyVideoUrl: null },
    done: { id: "done", userId: "u1", type: "finished-video", status: "completed", prompt: "x", bunnyVideoUrl: "https://cdn/d.mp4" },
  };
  const ledger: string[] = [];
  let release = () => {}; let gate: Promise<void> = Promise.resolve();
  let n = 0, failImage = -1, failCompose = false, composed: any = null, planned: string[] = [], failPlan = false; const asked: string[] = [];
  const deps: FinishDeps = {
    requireAuth: (_q, _s, next) => next(),
    getUser: async id => users[id],
    deductCredits: async (id, a) => { if (users[id].credits < a) throw new Error("short"); users[id].credits -= a; ledger.push(`-${a}`); },
    addCredits: async (id, a) => { users[id].credits += a; ledger.push(`+${a}`); },
    createRow: async r => (rows[`f${++n}`] = { id: `f${n}`, userId: r.userId, type: "finished-video", status: "pending", prompt: r.text, originalImageUrl: r.sourceUrl, taskId: r.options, creditsUsed: r.credits }),
    getRow: async id => rows[id],
    updateRow: async (id, up) => { Object.assign(rows[id], up); },
    listRows: async u => Object.values(rows).filter(r => r.userId === u),
    failAndRefund: async (id, m) => { const r = rows[id]; if (r.status === "failed") return; r.status = "failed"; r.errorMessage = m; users[r.userId].credits += r.creditsUsed ?? 0; ledger.push(`refund${r.creditsUsed}`); },
    refuse: text => text.includes("壞字") ? { status: 400, body: { error: "內容不行" } } : null,
    configured: () => true,
    cdnUrl: u => u,
    downloadSource: async () => { await gate; },
    probe: async () => ({ seconds: 9, hasAudio: true }),
    planBroll: async () => planned,
    planHighlights: async (lines, kind) => { asked.push(kind); if (failPlan) throw new Error("ai down"); return { points: [{ line: 1, text: "重點一" }, { line: 2, text: "重點二" }], quote: { line: 1, text: lines[0] } }; },
    makeImage: async (_p, dest) => { if (dest.endsWith(`b${failImage}.jpg`)) throw new Error("blocked"); },
    fontsDir: async () => undefined,
    upload: async (_f, folder, id) => `https://cdn/users/${folder}/finished/${id}.mp4`,
    compose: async a => { if (failCompose) throw new Error("ffmpeg died: secret-internal-detail"); composed = a; },
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.session = { userId: "u1" }; next(); });
  registerFinishedVideoRoutes(app, deps);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown) => fetch(`${base}/api/finished-videos`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async (id: string) => (await fetch(`${base}/api/finished-videos/${id}`)).json() as Promise<any>;
  const settle = async (id: string) => { for (let i = 0; i < 100 && ["pending", "processing"].includes(rows[id].status); i++) await new Promise(r => setTimeout(r, 20)); };
  try {
    // 驗證都在扣積分之前
    for (const [body, status] of [
      [{}, 400], [{ sourceId: "other", text: "a" }, 404], [{ sourceId: "missing", text: "a" }, 404], [{ sourceId: "done", text: "a" }, 400],
      [{ sourceId: "nocdn", text: "a" }, 400], [{ sourceId: "src" }, 400], [{ sourceId: "src", text: "a", broll: 9 }, 400],
      [{ sourceId: "src", text: "有壞字" }, 400], [{ sourceId: "src", text: "字".repeat(401) }, 400], [{ sourceId: "src", subtitles: false, broll: 2 }, 400],
    ] as const) assert.equal((await post(body)).status, status, JSON.stringify(body));
    assert.equal(users.u1.credits, 20); assert.deepEqual(ledger, []);

    // 正常：2 張配圖，其中 1 張失敗 → 影片照樣完成，退 3 積分
    planned = ["一碗牛肉麵", "店門口"]; failImage = 1;
    gate = new Promise<void>(r => { release = r; });
    let r = await post({ sourceId: "src", title: "招牌{牛肉麵}", text: rows.src.prompt, broll: 2, style: "clean" });
    assert.equal(r.status, 200);
    const made = await r.json() as any;
    assert.equal(made.heldCredits, 11); assert.equal(users.u1.credits, 9);
    assert.equal((await post({ sourceId: "src", text: "a" })).status, 409); // 一次一支
    release();
    await settle(made.id);
    let pub = await get(made.id);
    assert.equal(pub.status, "completed"); assert.equal(pub.creditsUsed, 8); assert.equal(pub.videoUrl, `https://cdn/users/amy/finished/${made.id}.mp4`);
    assert.equal(users.u1.credits, 12);
    assert.equal(composed.broll.length, 1); assert.equal(composed.style, "clean"); assert.equal(composed.title, "招牌 牛肉麵"); assert.ok(composed.lines.length >= 2);
    assert.ok(!("taskId" in pub) && !JSON.stringify(pub).includes("src.mp4"));

    // 規劃不出配圖描述 → 用講稿句子頂替，仍然做
    planned = []; failImage = -1;
    r = await post({ sourceId: "src", text: rows.src.prompt, broll: 2 });
    const second = await r.json() as any; await settle(second.id);
    assert.equal(composed.broll.length, 2); assert.equal(composed.style, "variety"); assert.equal(users.u1.credits, 1);

    // 積分不足
    assert.equal((await post({ sourceId: "src", text: "a", broll: 0 })).status, 402); assert.equal(users.u1.credits, 1);

    // 合成失敗 → 全退，錯誤訊息不外洩
    users.u1.credits = 5; failCompose = true;
    r = await post({ sourceId: "src", text: "a", broll: 0 });
    const third = await r.json() as any; await settle(third.id);
    pub = await get(third.id);
    assert.equal(pub.status, "failed"); assert.equal(pub.error, FINISH_FAILED); assert.equal(users.u1.credits, 5); assert.equal(pub.videoUrl, null);

    // 新範本：人名條存得進去、AI 挑的重點放得上去；壞字在名字裡也擋；AI 掛了照樣做，不多扣也不失敗
    failCompose = false; users.u1.credits = 20;
    assert.equal((await post({ sourceId: "src", text: "a", broll: 0, name: "壞字" })).status, 400); assert.equal(users.u1.credits, 20);
    r = await post({ sourceId: "src", text: rows.src.prompt, broll: 0, style: "list", name: "  王{小}美這個名字超過十個字喔喔 ", role: "老闆" });
    const fourth = await r.json() as any; await settle(fourth.id);
    assert.equal(composed.style, "list"); assert.deepEqual(asked, ["numbers"]);
    assert.equal(Array.from(composed.extras.lower.name).length, 10); assert.ok(!/[{}]/.test(composed.extras.lower.name)); assert.equal(composed.extras.lower.role, "老闆");
    assert.equal(composed.extras.points.length, 2); assert.equal(composed.extras.points[0].text, "重點一");
    assert.equal(users.u1.credits, 15);
    failPlan = true;
    r = await post({ sourceId: "src", text: rows.src.prompt, broll: 0, style: "interview", role: "沒名字的頭銜" });
    const fifth = await r.json() as any; await settle(fifth.id);
    pub = await get(fifth.id);
    assert.equal(pub.status, "completed"); assert.equal(composed.style, "interview"); assert.equal(composed.extras.lower, undefined); assert.ok(!composed.extras.quote);
    assert.equal(users.u1.credits, 10);
    failPlan = false;
    r = await post({ sourceId: "src", text: rows.src.prompt, broll: 0, style: "interview", subtitles: false });
    const sixth = await r.json() as any; await settle(sixth.id);
    assert.equal(composed.lines.length, 0); assert.ok(composed.extras.quote?.text, "沒開字幕也放得了金句");
    // 舊範本不問 AI
    r = await post({ sourceId: "src", text: rows.src.prompt, broll: 0, style: "hook" });
    await settle((await r.json() as any).id);
    assert.deepEqual(asked, ["numbers", "quote", "quote"]);

    // 別人的成片查不到
    rows.theirs = { id: "theirs", userId: "u2", type: "finished-video", status: "completed", prompt: "" };
    assert.equal((await fetch(`${base}/api/finished-videos/theirs`)).status, 404);
    assert.equal((await fetch(`${base}/api/finished-videos/src`)).status, 404);
    console.log("finished video api: all checks passed");
  } finally { server.close(); }
}
main().catch(e => { console.error(e); process.exit(1); });
