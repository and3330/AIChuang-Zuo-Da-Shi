// npx tsx --tsconfig tsconfig.json scripts/test-agent-mcp-studio.ts
// UGC and drama MCP tools with a fake website, plus the loopback bridge. No database, no provider, no money.
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import { handleRpc, callTool, MCP_TOOLS, type AgentMcpDeps } from "../server/agentMcp";
import { STUDIO_TOOLS, ugcImageNote, episodeSummary } from "../server/agentMcpStudio";
import { agentSiteBridge, agentPathAllowed, callSiteAsUser } from "../server/agentSiteBridge";
import { speechRequest, upgradeVoice, dramaSceneVoice, PICKABLE_VOICES, emotionTag } from "../shared/dramaVoices";
import { soundFxCost } from "../shared/pricing";

const CDN = "https://anan.b-cdn.net/";
const site: { method: string; path: string; body?: any }[] = [];
let quote = 30;
const episodeRow = {
  id: "ep1", projectId: "p1", episodeNumber: 1, title: "第 1 集", status: "draft",
  scenes: JSON.stringify([
    { title: "開場", description: "雨夜", dialogue: "你來了", imageStatus: "completed", imageUrl: CDN + "a.png", videoStatus: "completed", videoUrl: CDN + "a.mp4", videoDuration: 8, sfxUrl: CDN + "s.mp3", sfxFor: CDN + "a.mp4" },
    { title: "對峙", description: "走廊", imageStatus: "completed", videoStatus: "generating" },
  ]),
};

const deps: AgentMcpDeps = {
  findToken: async () => undefined,
  partner: async () => ({ status: 200, body: { credits: 500 } }),
  listCharacters: async (u) => u === "u1" ? [{ id: "c1", name: "小雨", description: "長髮", style: "", images: [CDN + "f.png", CDN + "t.png"] }] : [],
  listScenes: async () => [],
  searchAssets: async () => ({ items: [], total: 0, categories: [] }),
  getAssets: async () => [],
  isCdnUrl: (u) => u.startsWith(CDN),
  writeText: async () => "",
  maxCreditsPerCall: 300,
  site: async (_userId, req) => {
    site.push(req);
    const q = req.body?.quoteOnly === true;
    if (req.path === "/api/photosets/plan") return { status: 200, body: { shots: [{ keyframe: true, prompt: "拿起瓶子", narration: "這瓶很好用", start: 0, seconds: 5 }, { keyframe: true, prompt: "特寫", start: 5, seconds: 5 }], clips: [{ seconds: 10, motion: "..." }], hooks: [{ text: "別再買錯", formula: "痛點" }] } };
    if (req.path === "/api/image-generations") return { status: 200, body: { batchId: "b1" } };
    if (req.path === "/api/video-generations") return { status: 200, body: { id: "v1" } };
    if (req.path === "/api/ugc/finish") return q ? { status: 200, body: { quote: true, creditCost: quote } } : { status: 200, body: { jobId: "j1", creditCost: quote } };
    if (req.path.endsWith("/sound-fx")) return q ? { status: 200, body: { quote: true, creditCost: 14, scenes: 1 } } : { status: 200, body: { ok: true, scenes: 1, creditCost: 14 } };
    if (req.path.endsWith("/animate-all")) return q ? { status: 200, body: { quote: true, creditCost: 900 } } : { status: 200, body: { ok: true } };
    if (req.path === "/api/drama/episodes/ep1") return { status: 200, body: episodeRow };
    if (req.path === "/api/drama/projects") return req.method === "POST" ? { status: 200, body: { id: "p9", title: req.body.title } } : { status: 200, body: [] };
    if (req.path === "/api/drama/episodes/nope") return { status: 404, body: { error: "找不到集數" } };
    return { status: 404, body: { error: "找不到" } };
  },
  importImage: async (_u, url) => CDN + "imported/" + url.length + ".png",
  scriptToScenes: (script) => script.scenes ?? [],
};
const ctx = { token: "ptk_x", tokenId: "t1", userId: "u1" };
const err = async (name: string, args: unknown) => {
  try { await callTool(deps, ctx, name, args); } catch (e: any) { return e.code as string; }
  throw new Error(`${name} should have failed`);
};

(async () => {
  // ── tools/list includes UGC and drama when the bridge is wired ──
  const list: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(list.result.tools.length, MCP_TOOLS.length);
  for (const t of STUDIO_TOOLS) assert.ok(t.inputSchema.type === "object" && t.description, t.name);
  const init: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
  assert.match(init.result.instructions, /UGC 帶貨短片/);

  // ── UGC ──
  assert.equal(await err("ugc_write_script", { product_image_urls: ["https://evil.example/x.png"], character_id: "c1" }), "invalid_arguments");
  assert.equal(await err("ugc_write_script", { product_image_urls: [CDN + "p.png"], character_id: "other" }), "not_found");
  const script: any = await callTool(deps, ctx, "ugc_write_script", { product_image_urls: [CDN + "p.png"], character_id: "c1", seconds: 10, shot_count: 3 });
  assert.equal(script.hooks.length, 1);
  assert.equal(script.estimate.keyframes, 12); // 2 keyframes × 6
  assert.equal(site.at(-1)!.body.referenceImageUrls.length, 2);

  const before = site.length;
  assert.equal(await err("ugc_make_keyframes", { character_id: "c1", product_image_urls: [CDN + "p.png"], shots: script.shots, max_credits: 5 }), "over_budget");
  assert.equal(site.length, before, "nothing sent when over budget");
  const kf: any = await callTool(deps, ctx, "ugc_make_keyframes", { character_id: "c1", product_image_urls: [CDN + "p.png"], shots: script.shots, shot_indexes: [0], max_credits: 6 });
  assert.equal(kf.batch_id, "b1");
  const imgReq = site.at(-1)!.body;
  assert.equal(imgReq.originalImageUrl, CDN + "f.png");
  assert.equal(imgReq.watermark, false);
  assert.match(imgReq.prompts[0], /第 1 到 2 張圖是同一位人物/);
  assert.ok(ugcImageNote(1, 2).includes("第 2 到 3 張圖是同一件商品"));

  assert.equal(await err("ugc_make_video", { frame_urls: [CDN + "a.png"], motion: "m", seconds: 10, video_model: "kling", max_credits: 50 }), "over_budget");
  const vid: any = await callTool(deps, ctx, "ugc_make_video", { frame_urls: [CDN + "a.png", CDN + "b.png"], motion: "m", seconds: 10, video_model: "kling", max_credits: 200 });
  assert.equal(vid.video_id, "v1");
  assert.deepEqual(site.at(-1)!.body.additionalImageUrls, [CDN + "b.png"]);

  // ugc_finish: quote first, then send; over budget sends nothing paid
  quote = 60;
  assert.equal(await err("ugc_finish", { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10 }], voice: "River", max_credits: 50 }), "over_budget");
  assert.equal(site.at(-1)!.body.quoteOnly, true);
  quote = 30;
  const fin: any = await callTool(deps, ctx, "ugc_finish", { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10, narration: "嗨" }], voice: "River", max_credits: 50 });
  assert.equal(fin.job_id, "j1");
  assert.equal(site.at(-1)!.body.soundFx, true);
  assert.equal(site.at(-1)!.body.quoteOnly, undefined);
  assert.equal(await err("ugc_finish", { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10 }], voice: "Leda", max_credits: 50 }), "invalid_arguments");

  // ── drama ──
  const proj: any = await callTool(deps, ctx, "drama_create_project", { title: "雨夜", character_a_id: "c1" });
  assert.equal(proj.project_id, "p9");
  assert.deepEqual(site.at(-1)!.body.characterAUrls, [CDN + "f.png", CDN + "t.png"]);
  const ep: any = await callTool(deps, ctx, "drama_get_episode", { episode_id: "ep1" });
  assert.equal(ep.scenes.length, 2);
  assert.equal(ep.scenes[0].sound, "added");
  assert.deepEqual(ep.videos, { done: 1, running: 1, total: 2 });
  assert.equal(await err("drama_get_episode", { episode_id: "nope" }), "not_found");
  assert.equal(await err("drama_animate", { episode_id: "ep1", max_credits: 2000 }), "over_call_limit");
  const sfx: any = await callTool(deps, ctx, "drama_add_sound", { episode_id: "ep1", max_credits: 20 });
  assert.equal(sfx.credits, 14);
  assert.equal(episodeSummary({ scenes: "not json" }).scenes.length, 0);

  // ── voices ──
  assert.ok(PICKABLE_VOICES.every(v => v.engine === "eleven"));
  assert.equal(upgradeVoice("Leda"), "River");
  assert.equal(upgradeVoice("Charon"), "Brian");
  assert.equal(upgradeVoice("Sarah"), "Sarah");
  assert.equal(dramaSceneVoice({ locks: [{ id: "S1", lock: "少女", voice: "Kore" }] }), "River");
  const el = speechRequest("River", "你好", { emotion: "生氣" });
  assert.equal(el.model, "elevenlabs/v4/text-to-speech");
  assert.equal(el.text, "[angry] 你好");
  assert.equal(el.extra.language_code, "zh");
  assert.equal(emotionTag("平靜"), null);
  assert.equal(speechRequest("Leda", "你好").model, "google/gemini-3.1-flash-tts");
  assert.equal(soundFxCost(30), 45);
  assert.equal(soundFxCost(1), 2);

  // ── loopback bridge ──
  assert.ok(agentPathAllowed("POST", "/api/drama/episodes/ep1/sound-fx"));
  assert.ok(agentPathAllowed("POST", "/api/ugc/finish"));
  assert.ok(!agentPathAllowed("POST", "/api/admin/partner-tokens"));
  assert.ok(!agentPathAllowed("DELETE", "/api/drama/projects/p1"));
  const app = express();
  app.use(express.json());
  app.use(agentSiteBridge);
  app.use((req: any, _res, next) => { req.session ??= {}; next(); });
  app.post("/api/ugc/finish", (req: any, res) => res.json({ user: req.session.userId ?? null, sawHeader: !!req.headers["x-agent-bridge"] }));
  app.post("/api/admin/partner-tokens", (_req, res) => res.json({ reached: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  const ok = await callSiteAsUser(port, "u1", { method: "POST", path: "/api/ugc/finish", body: {} });
  assert.deepEqual(ok.body, { user: "u1", sawHeader: false });
  const blocked = await callSiteAsUser(port, "u1", { method: "POST", path: "/api/admin/partner-tokens" as any, body: {} });
  assert.equal(blocked.status, 403);
  const forged = await fetch(`http://127.0.0.1:${port}/api/ugc/finish`, { method: "POST", headers: { "x-agent-bridge": "guess", "x-agent-user": "admin", "content-type": "application/json" }, body: "{}" });
  assert.equal(forged.status, 403);
  const plain = await fetch(`http://127.0.0.1:${port}/api/ugc/finish`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.deepEqual(await plain.json(), { user: null, sawHeader: false });
  server.close();

  console.log("agent mcp studio: all good");
})().catch(e => { console.error(e); process.exit(1); });
