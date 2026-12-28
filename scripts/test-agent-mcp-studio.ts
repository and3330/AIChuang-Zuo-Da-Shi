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
    if (req.path.startsWith("/api/vault?")) return { status: 200, body: { total: 3, counts: { image: 2, video: 1 }, items: [
      { id: "g1:0", generationId: "g1", kind: "image", url: CDN + "w1.png", source: "image", prompt: "貓".repeat(300), sensitive: false, createdAt: "2026-12-27T00:00:00.000Z" },
      { id: "g2:0", generationId: "g2", kind: "image", url: CDN + "w2.png", source: "image", prompt: "", sensitive: true },
      { id: "v7", generationId: "v7", kind: "video", url: "https://provider.example/raw.mp4", source: "video", prompt: "" },
    ] } };
    if (req.path === "/api/avatar-videos") return { status: 200, body: { id: "av1", heldCredits: 40, estimatedSeconds: 10 } };
    if (req.path === "/api/avatar-videos/av1") return { status: 200, body: { id: "av1", status: "completed", videoUrl: CDN + "av1.mp4", seconds: 9, creditsUsed: 36, error: null } };
    if (req.path === "/api/finished-videos") return { status: 200, body: { id: "fv1", heldCredits: 11 } };
    if (req.path === "/api/finished-videos/fv1") return { status: 200, body: { id: "fv1", status: "failed", videoUrl: null, error: "成片製作失敗，積分已退回。" } };
    if (req.path.endsWith("/cast-ideas")) return { status: 200, body: { ideas: [{ name: "林芳", look: "短髮", note: "嘴硬心軟" }] } };
    if (req.path.endsWith("/cast")) return { status: 200, body: { episode: {}, redraw: 2 } };
    if (req.path.endsWith("/music")) return { status: 200, body: { ok: true, cost: 12 } };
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

  // ── 作品庫、改圖、數位人、成片 ──
  const works: any = await callTool(deps, ctx, "list_works", { kind: "all" });
  assert.deepEqual(works.works.map((w: any) => w.id), ["g1"], "成人向與不是本站網址的作品不給 Agent");
  assert.equal(works.works[0].prompt.length, 160);
  assert.equal(site.at(-1)!.path, "/api/vault?kind=all&page=1&pageSize=30");

  let sent = site.length;
  assert.equal(await err("edit_image", { image_url: "https://evil.example/x.png", prompt: "換成藍色", max_credits: 20 }), "invalid_arguments");
  assert.equal(await err("edit_image", { image_url: CDN + "w1.png", prompt: "換成藍色", max_credits: 1 }), "over_budget");
  assert.equal(site.length, sent, "沒過檢查就不送");
  const edited: any = await callTool(deps, ctx, "edit_image", { image_url: CDN + "w1.png", prompt: "換成藍色", max_credits: 20 });
  assert.equal(edited.batch_id, "b1");
  assert.equal(site.at(-1)!.body.type, "image-to-image");
  assert.deepEqual(site.at(-1)!.body.prompts, ["換成藍色"]);
  assert.equal(site.at(-1)!.body.watermark, false);

  sent = site.length;
  const say = { image_url: CDN + "w1.png", text: "大家好，我是小雨。", voice: PICKABLE_VOICES[0].id, max_credits: 300 };
  assert.equal(await err("avatar_create", say), "invalid_arguments", "沒有確認同意就不做");
  assert.equal(await err("avatar_create", { ...say, consent: false }), "invalid_arguments");
  assert.equal(await err("avatar_create", { ...say, consent: true, image_url: "https://evil.example/a.png" }), "invalid_arguments");
  assert.equal(await err("avatar_create", { ...say, consent: true, max_credits: 1 }), "over_budget");
  assert.equal(site.length, sent);
  const av: any = await callTool(deps, ctx, "avatar_create", { ...say, consent: true });
  assert.equal(av.video_id, "av1");
  assert.equal(av.credits, 40);
  assert.equal(site.at(-1)!.body.consent, true);
  const avDone: any = await callTool(deps, ctx, "check_progress", { kind: "avatar", id: "av1" });
  assert.deepEqual([avDone.status, avDone.url, avDone.credits], ["succeeded", CDN + "av1.mp4", 36]);

  sent = site.length;
  assert.equal(await err("finish_video", { source_id: "v7", max_credits: 50 }), "invalid_arguments", "要字幕就要給 text");
  assert.equal(await err("finish_video", { source_id: "v7", subtitles: false, broll: 2, max_credits: 50 }), "invalid_arguments");
  assert.equal(await err("finish_video", { source_id: "v7", text: "今天教你三招", broll: 3, max_credits: 6 }), "over_budget");
  assert.equal(await err("finish_video", { source_id: "v7", text: "今天教你三招", broll: 9, max_credits: 60 }), "invalid_arguments");
  assert.equal(site.length, sent);
  const fv: any = await callTool(deps, ctx, "finish_video", { source_id: "v7", title: "三招", text: "今天教你三招", broll: 2, max_credits: 60 });
  assert.equal(fv.job_id, "fv1");
  assert.deepEqual(site.at(-1)!.body, { sourceId: "v7", style: "variety", title: "三招", name: "", role: "", text: "今天教你三招", subtitles: true, broll: 2 });
  const fvDone: any = await callTool(deps, ctx, "check_progress", { kind: "finished_video", id: "fv1" });
  assert.deepEqual([fvDone.status, fvDone.url, fvDone.error], ["failed", null, "成片製作失敗，積分已退回。"]);

  // ── 漫劇：演員版本、換演員、配樂 ──
  const castIdeas: any = await callTool(deps, ctx, "drama_cast_ideas", { episode_id: "ep1", cast_id: "S1" });
  assert.equal(castIdeas.ideas[0].name, "林芳");
  assert.deepEqual(site.at(-1)!.body, { id: "S1" });
  assert.equal(await err("drama_update_cast", { episode_id: "ep1", cast_id: "S1" }), "invalid_arguments");
  assert.equal(await err("drama_update_cast", { episode_id: "ep1", cast_id: "../x", name: "林芳" }), "invalid_arguments");
  const cast: any = await callTool(deps, ctx, "drama_update_cast", { episode_id: "ep1", cast_id: "S1", name: "林芳", look: "短髮，米色風衣" });
  assert.equal(cast.redraw, true);
  sent = site.length;
  assert.equal(await err("drama_add_music", { episode_id: "ep1", max_credits: 5 }), "over_budget");
  assert.equal(site.length, sent);
  const music: any = await callTool(deps, ctx, "drama_add_music", { episode_id: "ep1", max_credits: 12 });
  assert.equal(music.credits, 12);
  const withMusic = episodeSummary({ id: "e", compiledStatus: "completed", scenes: JSON.stringify([{ title: "a", bgmUrl: CDN + "bgm.mp3", locks: [{ id: "S1", name: "林芳", lock: "短髮", voice: PICKABLE_VOICES[0].id }, { id: "G1", name: "畫風", lock: "韓漫" }] }]) });
  assert.equal(withMusic.music, "added");
  assert.deepEqual(withMusic.cast.map(c => c.id), ["S1"]);
  for (const name of ["list_works", "edit_image", "avatar_create", "finish_video", "drama_cast_ideas", "drama_update_cast", "drama_add_music"]) assert.ok(STUDIO_TOOLS.some(t => t.name === name), name);

  // ── loopback bridge ──
  for (const [m, p] of [["GET", "/api/vault"], ["POST", "/api/avatar-videos"], ["GET", "/api/avatar-videos/av1"], ["POST", "/api/finished-videos"], ["GET", "/api/finished-videos/fv1"], ["POST", "/api/drama/episodes/ep1/music"], ["POST", "/api/drama/episodes/ep1/cast-ideas"], ["POST", "/api/drama/episodes/ep1/cast"]]) assert.ok(agentPathAllowed(m, p), `${m} ${p}`);
  for (const [m, p] of [["GET", "/api/vault/download"], ["GET", "/api/vault/proxy"], ["POST", "/api/avatar-videos/script"], ["GET", "/api/avatar-videos"], ["POST", "/api/drama/projects/p1/portrait"], ["GET", "/api/transactions"]]) assert.ok(!agentPathAllowed(m, p), `${m} ${p} 不開放`);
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
