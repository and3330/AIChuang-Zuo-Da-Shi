// npx tsx --tsconfig tsconfig.json scripts/test-agent-mcp.ts
// Exercises the MCP server with in-memory fakes: no database, no provider, no money.
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import { registerAgentMcp, handleRpc, callTool, parsePosts, MCP_TOOLS, McpToolError, MCP_SERVER_INFO, MCP_CHANGELOG, type AgentMcpDeps } from "../server/agentMcp";
import { imageCost, videoCostPerSecond, UGC_FINISH_COST, soundFxCost } from "../shared/pricing";
import { STUDIO_TOOLS } from "../server/agentMcpStudio";

const TOKEN = "ptk_" + "a".repeat(43);
const calls: { path: string; method: string; body?: any; key?: string }[] = [];
let balance = 100;

const deps: AgentMcpDeps = {
  findToken: async (raw) => (raw === TOKEN ? { id: "tok1", userId: "u1", revokedAt: null } : undefined),
  partner: async (_raw, req) => {
    calls.push({ path: req.path, method: req.method, body: req.body, key: req.idempotencyKey });
    if (req.path === "/balance") return { status: 200, body: { credits: balance } };
    if (req.path === "/photosets" || req.path === "/images") {
      if (balance < 20) return { status: 402, body: { error: "積分不足", code: "insufficient_credits" } };
      return { status: 202, body: { job_id: "11111111-2222-3333-4444-555555555555", status: "queued", credits_charged: 36 } };
    }
    if (req.path.startsWith("/jobs/")) return { status: 200, body: { job_id: req.path.slice(6), status: "succeeded", images: [{ url: "https://cdn.example/a.png" }] } };
    return { status: 404, body: { error: "找不到", code: "not_found" } };
  },
  listCharacters: async (userId) => userId === "u1"
    ? [{ id: "c1", name: "小雨", description: "", style: "realistic", images: ["https://cdn.example/f.png", "https://cdn.example/t.png"] },
       { id: "c2", name: "空的", description: "", style: "", images: [] }]
    : [],
  listScenes: async (userId) => userId === "u1" ? [{ id: "s1", name: "咖啡廳", description: "", images: ["https://cdn.example/s.png"] }] : [],
  searchAssets: async (q) => ({ items: [{ id: "costume:trench:beige", library: q.library, category: "外套", name: "米色風衣", usage: "穿著米色長版風衣", tags: ["秋"], imageUrl: "https://cdn.example/c.png" }], total: 1, categories: ["外套"] }),
  getAssets: async (ids) => ids.flatMap(i =>
    i === "costume:trench:beige" ? [{ id: i, library: "costume" as const, category: "外套", name: "米色風衣", usage: "穿著米色長版風衣", tags: [], imageUrl: "https://cdn.example/c.png" }]
    : i === "portrait:short-hair" ? [{ id: i, library: "portrait" as const, category: "短髮", name: "短髮女生", usage: "黑色短髮的年輕女性", tags: [], imageUrl: "https://cdn.example/p.png" }]
    : []),
  isCdnUrl: (u) => u.startsWith("https://cdn.example/"),
  writeText: async () => '```json\n{"posts":[{"caption":"秋天的第一杯拿鐵","hashtags":["秋天穿搭","#咖啡"]}]}\n```',
  maxCreditsPerCall: 300,
};
const ctx = { token: TOKEN, tokenId: "tok1", userId: "u1" };

const TOOLS_REQUIRED = (name: string): string[] => ((MCP_TOOLS.find(t => t.name === name) as any)?.inputSchema?.required ?? []);

(async () => {
  // ── protocol ──
  const init: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.ok(init.result.capabilities.tools);
  const init2: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(init2.result.protocolVersion, "2025-06-18");
  assert.equal(await handleRpc(deps, ctx, { jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 3, method: "tools/list" });
  // Without the site bridge only the photo tools are offered (UGC/drama are tested in test-agent-mcp-studio.ts).
  assert.equal(list.result.tools.length, MCP_TOOLS.length - STUDIO_TOOLS.length);
  assert.ok(list.result.tools.every((t: any) => t.inputSchema?.type === "object" && t.description));
  const unknown: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 4, method: "nope" });
  assert.equal(unknown.error.code, -32601);
  const badTool: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm_rf" } });
  assert.equal(badTool.error.code, -32602);

  // ── reads ──
  const chars: any = await callTool(deps, ctx, "list_characters", {});
  assert.deepEqual(chars.characters.map((c: any) => [c.id, c.ready]), [["c1", true], ["c2", false]]);
  const opts: any = await callTool(deps, ctx, "list_options", {});
  assert.ok(opts.poses.length > 10 && opts.looks.length > 0 && opts.sizes.length > 0);
  const q: any = await callTool(deps, ctx, "quote", { kind: "photoset", count: 6 });
  assert.deepEqual([q.credits, q.balance, q.enough], [36, 100, true]);
  await assert.rejects(() => callTool(deps, ctx, "quote", { kind: "image", count: 6 }), (e: any) => e instanceof McpToolError && e.code === "invalid_arguments");
  await assert.rejects(() => callTool(deps, ctx, "quote", { kind: "photoset" }), (e: any) => e.code === "invalid_arguments");
  // UGC 報價：和實際扣款同一張價目表
  const qk: any = await callTool(deps, ctx, "quote", { kind: "ugc_keyframes", count: 4 });
  assert.equal(qk.credits, 4 * imageCost(false));
  const qv: any = await callTool(deps, ctx, "quote", { kind: "ugc_video", seconds: 15, video_model: "kling" });
  assert.deepEqual([qv.credits, qv.per_second], [15 * videoCostPerSecond("kling", "720p"), videoCostPerSecond("kling", "720p")]);
  await assert.rejects(() => callTool(deps, ctx, "quote", { kind: "ugc_video", seconds: 3, video_model: "seedance" }), (e: any) => e.code === "invalid_arguments" && /4–30/.test(e.message));
  const qf: any = await callTool(deps, ctx, "quote", { kind: "ugc_finish", seconds: 12, narration_lines: 0 });
  assert.deepEqual([qf.credits, qf.credits_min, qf.breakdown.sound_fx_max], [UGC_FINISH_COST.music + soundFxCost(12), UGC_FINISH_COST.music, soundFxCost(12)]);
  assert.equal(qf.credits, 30); // 回報裡的例子：12 秒的片預收 30、實收 12
  assert.match(MCP_SERVER_INFO.version, /^\d+\.\d+\.\d+$/);
  assert.ok(MCP_CHANGELOG[0].startsWith(MCP_SERVER_INFO.version));

  // ── photoset: character + costume + poses, budget respected ──
  calls.length = 0;
  const poses = ["stand-relaxed", "stand-hip", "stand-pocket"];
  const ps: any = await callTool(deps, ctx, "create_photoset", { character_id: "c1", costume_ids: ["costume:trench:beige"], poses, theme: "秋天街拍", max_credits: 18, request_id: "req-12345678" });
  assert.equal(ps.job_id, "11111111-2222-3333-4444-555555555555");
  assert.equal(ps.note, undefined);
  const plain: any = await callTool(deps, ctx, "create_photoset", { character_id: "c1", count: 2, max_credits: 18 });
  assert.match(plain.note, /沒有指定服裝/);
  const sent = calls.find(c => c.path === "/photosets")!;
  assert.equal(sent.key, "req-12345678");
  assert.equal(sent.body.mode, "character");
  assert.equal(sent.body.count, 3); // poses decide the count
  assert.equal(sent.body.nsfw, false);
  assert.deepEqual(sent.body.reference_image_urls, ["https://cdn.example/f.png", "https://cdn.example/t.png", "https://cdn.example/c.png"]);
  assert.ok(sent.body.direction.includes("秋天街拍") && sent.body.direction.includes("穿著米色長版風衣") && sent.body.direction.includes("小雨"));
  // 3 images × 6 = 18 fits; 6 images × 6 = 36 > 20
  await assert.rejects(() => callTool(deps, ctx, "create_photoset", { character_id: "c1", count: 6, max_credits: 20 }), (e: any) => e.code === "over_budget" && e.extra.credits === 36);
  await assert.rejects(() => callTool({ ...deps, maxCreditsPerCall: 30 }, ctx, "create_photoset", { character_id: "c1", count: 6, max_credits: 100 }), (e: any) => e.code === "over_call_limit");
  await assert.rejects(() => callTool(deps, ctx, "create_photoset", { character_id: "c1", poses: ["moonwalk", "stand-hip"], max_credits: 100 }), (e: any) => e.code === "invalid_arguments");
  await assert.rejects(() => callTool(deps, ctx, "create_photoset", { max_credits: 100 }), (e: any) => e.code === "invalid_arguments");
  // 預設不設單次上限，max_credits 也可以不給
  const freeQ: any = await callTool({ ...deps, maxCreditsPerCall: Infinity }, ctx, "quote", { kind: "image", count: 1 });
  assert.equal(freeQ.max_credits_per_call, null);
  assert.equal(TOOLS_REQUIRED("create_image").includes("max_credits"), false);
  await assert.rejects(() => callTool(deps, ctx, "create_photoset", { character_id: "c2", max_credits: 100 }), (e: any) => e.code === "character_not_ready");
  // someone else's character looks missing
  await assert.rejects(() => callTool(deps, { ...ctx, userId: "u2" }, "create_photoset", { character_id: "c1", max_credits: 100 }), (e: any) => e.code === "not_found");
  await assert.rejects(() => callTool(deps, ctx, "create_photoset", { character_id: "c1", nsfw: true, max_credits: 100 } as any), (e: any) => e.code === "invalid_arguments");

  // scene mode
  calls.length = 0;
  await callTool(deps, ctx, "create_photoset", { portrait_id: "portrait:short-hair", scene_id: "s1", count: 4, max_credits: 24 });
  const sc = calls.find(c => c.path === "/photosets")!;
  assert.equal(sc.body.mode, "scene");
  assert.equal(sc.body.scene_image_url, "https://cdn.example/s.png");
  assert.deepEqual(sc.body.reference_image_urls, ["https://cdn.example/p.png"]);
  assert.ok(sc.key && sc.key.length >= 8); // a key is always sent

  // ── image ──
  calls.length = 0;
  await callTool(deps, ctx, "create_image", { prompt: "在咖啡廳看書", character_id: "c1", scene_id: "s1", count: 2, max_credits: 12 });
  const im = calls.find(c => c.path === "/images")!;
  assert.equal(im.body.reference_image_urls.at(-1), "https://cdn.example/s.png");
  assert.ok(im.body.prompt.startsWith("在咖啡廳看書"));

  // partner errors become tool errors the agent can read
  balance = 10;
  const failed: any = await handleRpc(deps, ctx, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "create_image", arguments: { prompt: "x", max_credits: 10 } } });
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.structuredContent.code, "insufficient_credits");
  assert.equal(failed.result.structuredContent.retryable, false);
  balance = 100;

  // ── job + post ──
  const job: any = await callTool(deps, ctx, "get_job", { job_id: "11111111-2222-3333-4444-555555555555" });
  assert.equal(job.status, "succeeded");
  await assert.rejects(() => callTool(deps, ctx, "get_job", { job_id: "../balance" }), (e: any) => e.code === "invalid_arguments");
  const post: any = await callTool(deps, ctx, "write_post", { platform: "instagram", topic: "秋天穿搭", image_urls: ["https://cdn.example/a.png"] });
  assert.deepEqual(post.posts[0].hashtags, ["#秋天穿搭", "#咖啡"]);
  await assert.rejects(() => callTool(deps, ctx, "write_post", { platform: "instagram", topic: "x", image_urls: ["https://evil.example/a.png"] }), (e: any) => e.code === "invalid_arguments");
  assert.throws(() => parsePosts("抱歉我不能", 1), (e: any) => e.code === "write_failed");

  // ── HTTP: auth, origin, notifications, batch ──
  const app = express();
  app.use(express.json());
  registerAgentMcp(app, deps);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`;
  const post2 = (body: unknown, headers: Record<string, string> = {}) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body),
  });
  const auth = { Authorization: `Bearer ${TOKEN}` };
  let r = await post2({ jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(r.status, 401);
  assert.ok(r.headers.get("www-authenticate")?.startsWith("Bearer"));
  r = await post2({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer ptk_wrong" });
  assert.equal(r.status, 401);
  r = await post2({ jsonrpc: "2.0", id: 1, method: "ping" }, { ...auth, Origin: "https://evil.example" });
  assert.equal(r.status, 403);
  r = await post2({ jsonrpc: "2.0", id: 1, method: "ping" }, auth);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { jsonrpc: "2.0", id: 1, result: {} });
  r = await post2({ jsonrpc: "2.0", method: "notifications/initialized" }, auth);
  assert.equal(r.status, 202);
  r = await post2([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }], auth);
  const arr: any = await r.json();
  assert.equal(arr.length, 2);
  r = await fetch(url, { method: "GET", headers: auth });
  assert.equal(r.status, 405);
  const text = await (await post2({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "get_balance", arguments: {} } }, auth)).text();
  assert.ok(!text.includes(TOKEN)); // the token is never echoed
  server.close();

  console.log("agent mcp: all good");
})().catch((e) => { console.error(e); process.exit(1); });
