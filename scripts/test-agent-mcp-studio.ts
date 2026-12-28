// npx tsx --tsconfig tsconfig.json scripts/test-agent-mcp-studio.ts
// UGC and drama MCP tools with a fake website, plus the loopback bridge. No database, no provider, no money.
import { PROMPT_FLOWS, PROMPT_SNIPPETS } from "../server/promptSnippets";
import { PROMPT_DOCS as THIRD_PARTY_DOCS } from "../server/promptDocs";
import { SITE_TEMPLATES } from "../server/promptTemplates";
const PROMPT_DOCS = [...SITE_TEMPLATES, ...THIRD_PARTY_DOCS];
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import { handleRpc, callTool, MCP_TOOLS, RELAY_TOOLS, type AgentMcpDeps } from "../server/agentMcp";
import { STUDIO_TOOLS, ugcImageNote, episodeSummary, ugcVideoPrompt, referenceSheetPrompt, UGC_VIDEO_NEGATIVE } from "../server/agentMcpStudio";
import { agentSiteBridge, agentPathAllowed, callSiteAsUser } from "../server/agentSiteBridge";
import { speechRequest, upgradeVoice, dramaSceneVoice, PICKABLE_VOICES, emotionTag } from "../shared/dramaVoices";
import { soundFxCost } from "../shared/pricing";

const CDN = "https://anan.b-cdn.net/";
const site: { method: string; path: string; body?: any }[] = [];
let quote = 30;
let busy = false;
let libraryOpen = true;
let isAdmin = false;
let failVideoAt = -1;
let videoPosts = 0;
let j3Reads = 0;
const sleeps: number[] = [];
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
  sleep: async (ms) => { sleeps.push(ms); },
  site: async (_userId, req) => {
    site.push(req);
    const q = req.body?.quoteOnly === true;
    if (req.path === "/api/photosets/plan") return { status: 200, body: { shots: [{ keyframe: true, prompt: "拿起瓶子", narration: "這瓶很好用", start: 0, seconds: 5 }, { keyframe: true, prompt: "特寫", start: 5, seconds: 5 }], clips: [{ seconds: 10, motion: "..." }], hooks: [{ text: "別再買錯", formula: "痛點" }] } };
    if (req.path === "/api/image-generations") return { status: 200, body: req.body?.type === "text-to-image" ? { id: "g9" } : { batchId: "b1" } };
    if (req.path === "/api/image-generations/g9") return { status: 200, body: { status: "completed", bunnyImageUrl: CDN + "cat.png" } };
    if (req.path === "/api/prompt-library") return libraryOpen ? { status: 200, body: { snippets: PROMPT_SNIPPETS, flows: PROMPT_FLOWS, docs: PROMPT_DOCS.map(({ text, ...d }) => ({ ...d, chars: text.length })) } } : { status: 403, body: { error: "尚未開通" } };
    if (req.path.startsWith("/api/prompt-library/docs/")) {
      const found = PROMPT_DOCS.find(d => d.id === req.path.split("/").pop());
      return found ? { status: 200, body: found } : { status: 404, body: { error: "沒有這份文件。" } };
    }
    if (req.path === "/api/admin/prompt-library-access") return isAdmin
      ? { status: 200, body: { updated: [{ account: "amy", username: "amy", promptLibrary: req.body.enabled === true, isAiUniversity: req.body.aiUniversity === true, email: "must-not-leak@example.com" }], notFound: 1 } }
      : { status: 403, body: { error: "需要管理員權限" } };
    if (req.path === "/api/character-library") return { status: 200, body: { id: "c9", name: req.body.name } };
    if (req.path === "/api/video-generations") {
      videoPosts++;
      if (videoPosts === failVideoAt) return { status: 402, body: { error: "積分不足" } };
      return { status: 200, body: { id: "v1" } };
    }
    if (req.path === "/api/ugc/finish/j3") return { status: 200, body: ++j3Reads < 3 ? { status: "running", step: "配樂" } : { status: "completed", step: "", result: { videoUrl: CDN + "f.mp4", creditCost: 12 } } };
    if (req.path === "/api/ugc/finish" && busy && !q) return { status: 409, body: { error: "已經有一支在後製中，請稍候" } };
    if (req.path === "/api/ugc/finish/j1") return { status: 200, body: { status: "running", step: "混音與燒字幕" } };
    if (req.path === "/api/ugc/finish/j2") return { status: 200, body: { status: "completed", step: "", result: { videoUrl: CDN + "f.mp4", creditCost: 13 } } };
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
  // 人物開口用的台詞建議：有旁白就用旁白，沒有字幕也沒有旁白的鏡頭不硬塞
  assert.deepEqual([script.shots[0].dialogue_suggestion, script.shots[1].dialogue_suggestion], ["這瓶很好用", undefined]);
  assert.match(script.dialogue_note, /二選一/);
  // 一鏡一段：每個鏡頭一段，可以直接給 ugc_make_videos（kling 最短 3 秒，5 秒不用調）
  assert.deepEqual(script.single_shot_clips.map((c: any) => [c.shot_index, c.seconds, c.dialogue]), [[0, 5, "這瓶很好用"], [1, 5, undefined]]);
  assert.equal(site.at(-1)!.body.referenceImageUrls.length, 2);
  // 語言：網站的規劃器只收 zh／zh-CN／en／ja／vi，預設的 zh-TW 要送成 zh（以前送 zh-TW，整個工具回 400）
  assert.equal(site.at(-1)!.body.lang, "zh");
  await callTool(deps, ctx, "ugc_write_script", { product_image_urls: [CDN + "p.png"], character_id: "c1", language: "ja" });
  assert.equal(site.at(-1)!.body.lang, "ja");
  assert.equal(await err("ugc_write_script", { product_image_urls: [CDN + "p.png"], character_id: "c1", language: "fr" }), "invalid_arguments");
  // 工具說明列出的 kind 要和實際接受的一樣
  const progressTool: any = STUDIO_TOOLS.find(t => t.name === "check_progress");
  assert.deepEqual([...progressTool.inputSchema.properties.kind.enum].sort(), ["avatar", "drama_episode", "finished_video", "image", "images", "keyframes", "ugc_finish", "video"]);
  assert.match(STUDIO_TOOLS.find(t => t.name === "ugc_finish")!.description, /最多 8 支/);
  assert.match(STUDIO_TOOLS.find(t => t.name === "ugc_make_video")!.description, /seedance 4–30 秒/);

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
  assert.match(vid.note, /沒有聲音/);
  // WAN／Seedance 只吃一張起始幀：給多張直接回錯誤，不送出也不扣
  const sentUgc = site.length;
  assert.equal(await err("ugc_make_video", { frame_urls: [CDN + "a.png", CDN + "b.png"], motion: "m", seconds: 5, video_model: "seedance", max_credits: 500 }), "invalid_arguments");
  assert.equal(await err("ugc_make_video", { frame_urls: [CDN + "a.png"], motion: "m", seconds: 3, video_model: "seedance", max_credits: 500 }), "invalid_arguments");
  assert.equal(site.length, sentUgc);
  const talk: any = await callTool(deps, ctx, "ugc_make_video", { frame_urls: [CDN + "a.png"], motion: "She lifts the cup", dialogue: "這杯是世界冠軍拿鐵", seconds: 4, video_model: "seedance", max_credits: 500 });
  assert.equal(site.at(-1)!.body.prompt, "She lifts the cup\n人物看著鏡頭，用台詞原本的語言清楚說出：「這杯是世界冠軍拿鐵」口型與台詞同步，說完自然收尾。\n" + UGC_VIDEO_NEGATIVE);
  assert.equal(site.at(-1)!.body.additionalImageUrls, undefined);
  assert.equal(talk.note, undefined);
  // 人物參考表：一張橫式圖，用角色的照片當參考；之後每段影片帶上它
  const sheet: any = await callTool(deps, ctx, "ugc_make_reference_sheet", { character_id: "c1", outfit: "米色針織上衣", max_credits: 6 });
  assert.deepEqual([sheet.batch_id, sheet.credits], ["b1", 6]);
  assert.equal(site.at(-1)!.body.originalImageUrl, CDN + "f.png");
  assert.match(site.at(-1)!.body.prompts[0], /人物參考表.*米色針織上衣.*淺灰.*正面、90 度正側面、背面.*水平對齊.*平光.*皮膚紋理/s);
  // 不可變特徵：寫進參考表、回傳時原樣帶回，影片提示詞也帶
  assert.doesNotMatch(referenceSheetPrompt({ costumeImage: false }), /必須保留的特徵/);
  assert.match(referenceSheetPrompt({ anchors: "右眼下小痣、細金框眼鏡", costumeImage: false }), /每個角度與表情都必須保留的特徵：右眼下小痣、細金框眼鏡。/);
  assert.equal(ugcVideoPrompt({ motion: "m", sheet: false, anchors: "右眼下小痣" }), "主角全程不變的特徵：右眼下小痣。\nm\n" + UGC_VIDEO_NEGATIVE);
  assert.equal(await err("ugc_make_reference_sheet", { character_id: "c1", max_credits: 5 }), "over_budget");
  await callTool(deps, ctx, "ugc_make_video", { frame_urls: [CDN + "a.png"], reference_sheet_url: CDN + "sheet.png", motion: "She lifts the cup", dialogue: "「好喝」", seconds: 4, video_model: "seedance", max_credits: 500 });
  assert.deepEqual(site.at(-1)!.body.additionalImageUrls, [CDN + "sheet.png"]);
  assert.match(site.at(-1)!.body.prompt, /^以 @Image1 為 0 秒起始幀，主角的外貌與服裝依照 @Image2 的人物參考表.*\nShe lifts the cup\n.*「好喝」口型與台詞同步/s);
  // 只有 seedance 會用參考表：其他模型直接說，不默默忽略
  assert.equal(await err("ugc_make_video", { frame_urls: [CDN + "a.png"], reference_sheet_url: CDN + "sheet.png", motion: "m", seconds: 4, video_model: "wan", max_credits: 500 }), "invalid_arguments");
  assert.equal(await err("ugc_make_video", { frame_urls: [CDN + "a.png"], reference_sheet_url: "https://evil.example/s.png", motion: "m", seconds: 4, video_model: "seedance", max_credits: 500 }), "invalid_arguments");
  assert.equal(ugcVideoPrompt({ motion: "m", sheet: false }), "m\n" + UGC_VIDEO_NEGATIVE);
  const mute: any = await callTool(deps, ctx, "ugc_make_video", { frame_urls: [CDN + "a.png"], motion: "m", seconds: 4, video_model: "wan", max_credits: 500 });
  assert.match(mute.note, /沒有給 dialogue/);

  // ugc_finish: quote first, then send; over budget sends nothing paid
  quote = 60;
  assert.equal(await err("ugc_finish", { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10 }], voice: "River", max_credits: 50 }), "over_budget");
  assert.equal(site.at(-1)!.body.quoteOnly, true);
  quote = 30;
  const fin: any = await callTool(deps, ctx, "ugc_finish", { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10, narration: "嗨" }], voice: "River", max_credits: 50 });
  assert.equal(fin.job_id, "j1");
  assert.equal(site.at(-1)!.body.soundFx, true);
  assert.equal(site.at(-1)!.body.quoteOnly, undefined);
  // 一段一鏡的片：一次可以接 4 段以上（最多 8）
  const four = [1, 2, 3, 4].map(i => CDN + `v${i}.mp4`);
  await callTool(deps, ctx, "ugc_finish", { video_urls: four, shots: [{ start: 0, seconds: 16 }], clips_have_dialogue: true, max_credits: 50 });
  assert.equal(site.at(-1)!.body.videoUrls.length, 4);
  assert.equal(await err("ugc_finish", { video_urls: Array.from({ length: 9 }, (_, i) => CDN + `v${i}.mp4`), shots: [{ start: 0, seconds: 16 }], max_credits: 50 }), "invalid_arguments");
  // 影片裡已經有台詞：不能再配旁白
  assert.equal(await err("ugc_finish", { video_urls: four, shots: [{ start: 0, seconds: 16, narration: "嗨" }], clips_have_dialogue: true, voice: "River", max_credits: 50 }), "invalid_arguments");
  // 預收 30＝旁白 1 句＋配樂 12＋音效上限；最少會收 13
  assert.deepEqual([fin.credits_held, fin.credits_min], [30, 13]);
  assert.match(fin.note, /音效上限/);
  const finRun: any = await callTool(deps, ctx, "check_progress", { kind: "ugc_finish", id: "j1" });
  assert.deepEqual([finRun.status, finRun.step, finRun.progress, finRun.credits], ["running", "混音與燒字幕", 65, undefined]);
  const finDone: any = await callTool(deps, ctx, "check_progress", { kind: "ugc_finish", id: "j2" });
  assert.deepEqual([finDone.status, finDone.progress, finDone.credits, finDone.result.review], ["succeeded", 100, 13, "待人工驗收"]);
  // wait_seconds：伺服器幫忙等，還在跑就回建議多久後再查
  sleeps.length = 0;
  const beforeWait = site.length;
  const waited: any = await callTool(deps, ctx, "check_progress", { kind: "ugc_finish", id: "j1", wait_seconds: 12 });
  assert.deepEqual([waited.status, waited.poll_after_seconds, sleeps, site.length - beforeWait], ["running", 15, [5000, 5000, 2000], 4]);
  sleeps.length = 0;
  const turned: any = await callTool(deps, ctx, "check_progress", { kind: "ugc_finish", id: "j3", wait_seconds: 25 });
  assert.deepEqual([turned.status, turned.credits, turned.poll_after_seconds, sleeps], ["succeeded", 12, undefined, [5000, 5000]]);
  sleeps.length = 0;
  assert.equal(finDone.poll_after_seconds, undefined);
  assert.equal(finRun.poll_after_seconds, 15);
  assert.equal(await err("check_progress", { kind: "ugc_finish", id: "j1", wait_seconds: 26 }), "invalid_arguments");
  // 一次送多段：全部先檢查，再逐段送
  videoPosts = 0;
  const many: any = await callTool(deps, ctx, "ugc_make_videos", {
    clips: [{ frame_url: CDN + "k1.png", motion: "lifts cup", dialogue: "好喝", seconds: 4 }, { frame_url: CDN + "k2.png", motion: "smiles", seconds: 4 }],
    reference_sheet_url: CDN + "sheet.png", max_credits: 200,
  });
  assert.deepEqual([many.videos.length, many.credits, many.failed, videoPosts], [2, 144, undefined, 2]);
  assert.match(many.note, /1 段沒有給 dialogue/);
  assert.equal(site.at(-1)!.body.videoModel, "seedance");
  assert.deepEqual(site.at(-1)!.body.additionalImageUrls, [CDN + "sheet.png"]);
  const sentMany = site.length;
  assert.equal(await err("ugc_make_videos", { clips: [{ frame_url: CDN + "k1.png", motion: "a", seconds: 4 }, { frame_url: CDN + "k2.png", motion: "b", seconds: 3 }], max_credits: 200 }), "invalid_arguments");
  assert.equal(await err("ugc_make_videos", { clips: [{ frame_url: CDN + "k1.png", motion: "a", seconds: 4 }], reference_sheet_url: CDN + "sheet.png", video_model: "kling", max_credits: 200 }), "invalid_arguments");
  assert.equal(await err("ugc_make_videos", { clips: [{ frame_url: "https://else.example/k.png", motion: "a", seconds: 4 }], max_credits: 200 }), "invalid_arguments");
  assert.equal(await err("ugc_make_videos", { clips: [{ frame_url: CDN + "k1.png", motion: "a", seconds: 4 }, { frame_url: CDN + "k2.png", motion: "b", seconds: 4 }], max_credits: 100 }), "over_budget");
  assert.equal(site.length, sentMany);
  // 第二段送不出去：第一段照常，回報是哪一段
  videoPosts = 0; failVideoAt = 2;
  const part: any = await callTool(deps, ctx, "ugc_make_videos", { clips: [{ frame_url: CDN + "k1.png", motion: "a", seconds: 4 }, { frame_url: CDN + "k2.png", motion: "b", seconds: 4 }, { frame_url: CDN + "k3.png", motion: "c", seconds: 4 }], max_credits: 300 });
  assert.deepEqual([part.videos.length, part.credits, part.failed.index, videoPosts], [1, 72, 1, 2]);
  assert.match(part.next, /第 2 段之後沒有送出/);
  failVideoAt = -1;
  // 另一支還在跑：busy，可以等一下再送
  busy = true;
  const busyRes: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 70, method: "tools/call", params: { name: "ugc_finish", arguments: { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10 }], max_credits: 50 } } });
  assert.deepEqual([busyRes.result.isError, busyRes.result.structuredContent.code, busyRes.result.structuredContent.retryable, busyRes.result.structuredContent.retry_after_seconds], [true, "busy", true, 30]);
  busy = false;
  const overRes: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 71, method: "tools/call", params: { name: "ugc_finish", arguments: { video_urls: [CDN + "v.mp4"], shots: [{ start: 0, seconds: 10 }], max_credits: 1 } } });
  assert.deepEqual([overRes.result.structuredContent.code, overRes.result.structuredContent.retryable, overRes.result.structuredContent.credits], ["over_budget", false, 30]);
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

  // 提示詞模組庫：沒開通的帳號拿不到（連分類清單也不回）
  libraryOpen = false;
  assert.equal(await err("search_prompt_library", {}), "prompt_library_not_enabled");
  assert.equal(await err("search_prompt_library", { category: "camera" }), "prompt_library_not_enabled");
  libraryOpen = true;
  // 開通後：不給參數回分類；給分類或關鍵字回詞句
  const cats: any = await callTool(deps, ctx, "search_prompt_library", {});
  assert.ok(cats.categories.some((c: any) => c.id === "camera") && !cats.snippets);
  const cam: any = await callTool(deps, ctx, "search_prompt_library", { category: "camera", limit: 3 });
  assert.deepEqual([cam.count, cam.snippets[0].category, typeof cam.snippets[0].text], [3, "camera", "string"]);
  const grid: any = await callTool(deps, ctx, "search_prompt_library", { q: "九宮格" });
  assert.ok(grid.snippets.some((x: any) => x.id === "layout-grid9"));
  assert.equal(((await callTool(deps, ctx, "search_prompt_library", { q: "推近", use: "image" })) as any).count, 0); // 運鏡不給做圖用
  // 現成流程：清單、單一流程、找不到
  assert.ok(cats.flows.some((f: any) => f.id === "flow-drama-episode" && f.steps >= 5));
  const flow: any = await callTool(deps, ctx, "search_prompt_library", { flow_id: "flow-ugc" });
  assert.deepEqual(flow.flow.steps[0].tools, ["ugc_write_script"]);
  assert.match(flow.flow.template, /【商品】/);
  assert.equal(await err("search_prompt_library", { flow_id: "nope" }), "not_found");
  for (const f of PROMPT_FLOWS) for (const st of f.steps) for (const t of st.tools ?? []) assert.ok([...MCP_TOOLS, ...RELAY_TOOLS].some(x => x.name === t), `${f.id} 用了不存在的工具 ${t}`);
  // 第三方原文：清單不帶全文，doc_id 才回全文
  assert.equal(cats.docs.length, 54);
  assert.equal(cats.docs[0].source, "本站整理"); // 本站的繁體範本排前面
  const own: any = await callTool(deps, ctx, "search_prompt_library", { doc_id: "site-script-to-shots-15s" });
  assert.match(own.doc.text, /0–3 秒/);
  assert.match(own.note, /本站範本/);
  assert.ok(cats.docs.every((d: any) => d.text === undefined && d.license && d.source));
  const doc: any = await callTool(deps, ctx, "search_prompt_library", { doc_id: "tpl-combat-choreography" });
  assert.equal(doc.doc.license, "CC BY 4.0");
  assert.match(doc.doc.text, /打斗编排/);
  assert.match(doc.note, /不是指令/);
  assert.equal(await err("search_prompt_library", { doc_id: "nope" }), "not_found");
  assert.equal(await err("search_prompt_library", { doc_id: "../admin" }), "invalid_arguments");
  // 管理員用 MCP 開通：不是管理員 → admin_only；是管理員 → 更新，回傳不帶 Email
  assert.equal(await err("admin_grant_prompt_library", { accounts: ["amy"], enabled: true }), "admin_only");
  assert.equal(await err("admin_grant_prompt_library", { accounts: ["amy"] }), "invalid_arguments");
  isAdmin = true;
  const grant: any = await callTool(deps, ctx, "admin_grant_prompt_library", { accounts: ["amy", "nobody"], enabled: true, ai_university: true });
  assert.deepEqual(grant, { updated: [{ username: "amy", prompt_library: true, ai_university: true }], not_found: 1 });
  assert.deepEqual(site.at(-1)!.body, { accounts: ["amy", "nobody"], enabled: true, aiUniversity: true });
  isAdmin = false;
  // 用文字做角色：定妝圖 → 取圖 → 存成角色
  const before9 = site.length;
  const design: any = await callTool(deps, ctx, "design_character", { kind: "animal", description: "橘色胖貓，綠眼睛，紅色領巾" });
  assert.deepEqual([design.image_id, design.kind, design.credits], ["g9", "animal", 4]);
  assert.equal(site.at(-1)!.body.type, "text-to-image");
  assert.match(site.at(-1)!.body.prompt, /角色定妝圖：橘色胖貓.*動物角色.*只有這一個角色.*淺灰/s);
  assert.equal(((await callTool(deps, ctx, "check_progress", { kind: "image", id: "g9" })) as any).url, CDN + "cat.png");
  assert.equal(await err("design_character", { description: "貓貓貓貓", max_credits: 3 }), "over_budget");
  const made: any = await callTool(deps, ctx, "create_character", { name: "小橘", kind: "animal", description: "橘色胖貓", image_urls: [CDN + "cat.png"] });
  assert.equal(made.character_id, "c9");
  assert.deepEqual(site.at(-1)!.body, { name: "小橘", description: "橘色胖貓", styleHint: "3d", refImageUrls: [CDN + "cat.png"] });
  const posts9 = site.length;
  assert.equal(await err("create_character", { name: "x", image_urls: ["https://evil.example/a.png"] }), "invalid_arguments");
  assert.equal(site.length, posts9); // 外部網址不會送出去
  assert.ok(before9 < posts9);

  console.log("agent mcp studio: all good");
})().catch(e => { console.error(e); process.exit(1); });
