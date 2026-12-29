// npx tsx --tsconfig tsconfig.json scripts/test-prompt-library.ts
// 提示詞模組庫與「用文字生成角色」的純函式。No database, no provider, no money.
import assert from "node:assert/strict";
import { PROMPT_CATEGORIES, appendSnippet, canUsePromptLibrary, filterPromptSnippets, promptCategory, CHARACTER_KINDS, characterDesignPrompt, characterKind, CHARACTER_DESIGN_MAX_CHARS, promptCatalog, briefTopic, PROMPT_PREVIEW_CHARS } from "../shared/promptLibrary";
import { PROMPT_FLOWS, PROMPT_SNIPPETS, searchPromptFlows, searchPromptLibrary } from "../server/promptSnippets";
import { readFileSync } from "node:fs";
import { PROMPT_DOCS } from "../server/promptDocs";
import { SITE_TEMPLATES } from "../server/promptTemplates";
import { ComposeError, composeInstruction, composePrompts, composeTooMany, parseComposed, pickExamples } from "../server/promptCompose";
import { agentPathAllowed } from "../server/agentSiteBridge";

// 每條都有分類、id 不重複、內容不空、能單獨接在提示詞後面
const ids = new Set<string>();
for (const p of PROMPT_SNIPPETS) {
  assert.ok(!ids.has(p.id), `重複的 id：${p.id}`);
  ids.add(p.id);
  assert.ok(promptCategory(p.cat), `沒有這個分類：${p.cat}（${p.id}）`);
  const example = p.cat === "imgex" || p.cat === "videx"; // 完整範例比較長
  assert.ok(p.label.length >= 2 && p.label.length <= (example ? 16 : 12), p.id);
  assert.ok(p.text.length >= 12 && p.text.length <= (example ? 260 : 140), `${p.id} 長度 ${p.text.length}`);
  assert.ok(!/这|们|为了|时候|东西|视频|镜头/.test(p.text + p.label), `${p.id} 有簡體字`);
  assert.ok(!/這張圖|上圖|如下/.test(p.text), p.id);
}
assert.ok(PROMPT_SNIPPETS.length >= 500);
assert.equal(PROMPT_SNIPPETS.filter(p => p.cat === "imgex").length, 100);
assert.equal(PROMPT_SNIPPETS.filter(p => p.cat === "videx").length, 108);
for (const c of PROMPT_CATEGORIES) assert.ok(PROMPT_SNIPPETS.filter(p => p.cat === c.id).length >= 6, `${c.label} 太少`);

// 搜尋：分類、用途、關鍵字（多個字要全部符合）、筆數
assert.ok(searchPromptLibrary({ cat: "camera" }).every(p => p.cat === "camera"));
assert.equal(searchPromptLibrary({ cat: "camera", use: "image" }).length, 0); // 運鏡不給做圖用
assert.ok(searchPromptLibrary({ use: "image" }).every(p => promptCategory(p.cat)!.uses.includes("image")));
assert.ok(searchPromptLibrary({ q: "九宮格" }).some(p => p.id === "layout-grid9"));
assert.equal(searchPromptLibrary({ q: "九宮格 不存在的字" }).length, 0);
assert.equal(searchPromptLibrary({ limit: 5 }).length, 5);
assert.equal(filterPromptSnippets([], { cat: "camera" }).length, 0);

// 現成流程：id 不重複、每個至少三步、範本有【】可以填
const fids = new Set<string>();
for (const f of PROMPT_FLOWS) {
  assert.ok(f.id.startsWith("flow-") && !fids.has(f.id), f.id);
  fids.add(f.id);
  assert.ok(f.steps.length >= 3 && f.uses.length > 0, f.id);
  for (const st of f.steps) assert.ok(st.title && st.how.length >= 8, `${f.id}／${st.title}`);
  if (f.template) assert.match(f.template, /【[^】]+】/, f.id);
}
assert.ok(PROMPT_FLOWS.length >= 10);
assert.ok(searchPromptFlows({ use: "image" }).every(f => f.uses.includes("image")));
assert.ok(searchPromptFlows({ q: "漫劇" }).some(f => f.id === "flow-drama-episode"));

// 接詞句：補逗號、去掉結尾標點、超過上限就不加
assert.equal(appendSnippet("", "鏡頭推近"), "鏡頭推近");
assert.equal(appendSnippet("一個女孩在海邊。 ", "鏡頭推近"), "一個女孩在海邊，鏡頭推近");
assert.equal(appendSnippet("abc", "鏡頭推近", 5), "abc");

// 權限：預設沒有；後台開通、AI 大學會員、管理員才有
assert.equal(canUsePromptLibrary(null), false);
assert.equal(canUsePromptLibrary({ isAdmin: false, promptLibrary: false, isAiUniversity: false }), false);
assert.equal(canUsePromptLibrary({ promptLibrary: null, isAiUniversity: null }), false);
assert.equal(canUsePromptLibrary({ promptLibrary: true }), true);
assert.equal(canUsePromptLibrary({ isAiUniversity: true }), true);
assert.equal(canUsePromptLibrary({ isAdmin: true }), true);

// 詞句不可以打包進前端：shared 與 client 都不能直接匯入 server/promptSnippets
assert.ok(!/PROMPT_SNIPPETS\s*[:=]/.test(readFileSync("shared/promptLibrary.ts", "utf8")));
for (const f of ["client/src/components/PromptLibraryButton.tsx", "client/src/components/CharacterFromText.tsx"]) {
  assert.ok(!/promptSnippets/.test(readFileSync(f, "utf8")), f);
}

// 第三方原文：34 份、id 不重複、都有來源與授權、只收有授權的三個來源
assert.equal(PROMPT_DOCS.length, 34);
assert.equal(new Set(PROMPT_DOCS.map(d => d.id)).size, 34);
assert.equal(PROMPT_DOCS.filter(d => d.kind === "template").length, 27);
for (const d of PROMPT_DOCS) {
  assert.ok(d.text.length > 800 && d.title && d.summary && d.url.startsWith("https://github.com/"), d.id);
  assert.ok((d.license === "CC BY 4.0" && d.source.includes("awesome-seedance")) || (d.license === "MIT" && /seedance-prompt|ai-mandrama-skills/.test(d.source)), d.id);
  assert.ok(!/^---\n/.test(d.text), d.id);
}
assert.match(readFileSync("docs/third-party-prompts.md", "utf8"), /Permission is hereby granted/);
// 本站範本：繁體、有【】可填、id 以 site- 開頭且不和第三方原文重複
assert.equal(SITE_TEMPLATES.length, 20);
const allIds = new Set([...SITE_TEMPLATES, ...PROMPT_DOCS].map(d => d.id));
assert.equal(allIds.size, 54);
for (const d of SITE_TEMPLATES) {
  assert.ok(d.id.startsWith("site-") && d.source === "本站整理" && d.url === "", d.id);
  assert.match(d.text, /【[^】]+】/, d.id);
  assert.ok(d.text.length >= 200 && d.title.length <= 16 && d.summary.length <= 60, `${d.id} ${d.text.length}/${d.title.length}/${d.summary.length}`);
  assert.ok(!/这|们|为了|时候|东西|视频|镜头|剧本|设计/.test(d.text), `${d.id} 有簡體字`);
}

// 照主題生成：教材挑對用途、說明裡有主題與規則、回覆解析、錯誤處理、頻率限制
{
  const img = pickExamples("我賣手工皂，要一張商品主圖", "image");
  assert.equal(img.examples.length, 5);
  assert.ok(img.examples.every(p => p.cat === "imgex") && img.examples.some(p => /手工皂|商品/.test(p.label + p.text)));
  assert.ok(img.phrases.length === 6 && img.phrases.every(p => p.cat !== "imgex" && p.cat !== "videx"));
  const vid = pickExamples("兩個人在巷子裡打鬥", "video");
  assert.ok(vid.examples.every(p => p.cat === "videx") && vid.examples.some(p => p.label.startsWith("打鬥")));
  const ins = composeInstruction("我賣手工皂，要一支 10 秒的廣告", "video");
  assert.ok(ins.includes("我賣手工皂") && ins.includes("成年人") && ins.includes('"prompts"') && ins.includes("不要照抄"));
  assert.deepEqual(parseComposed("沒有 JSON"), []);
  assert.deepEqual(parseComposed('{"prompts":[{"label":"x","text":"太短"}]}'), []);
  const good = '```json\n{"prompts":[{"label":"清爽主圖","text":"一塊手工皂放在濕潤的石板上，旁邊是乾燥花與亞麻布，柔和的側光。"},{"text":"三塊手工皂疊在淺木桌面，晨光從左側照入，俯斜角度拍攝。"},{"label":"a","text":"第三條提示詞，手工皂立在白色背景前，正面柔光。"},{"label":"b","text":"第四條不應該出現，因為只取三條提示詞而已。"}]}\n```';
  const got = parseComposed(good);
  assert.equal(got.length, 3);
  assert.equal(got[0].label, "清爽主圖");
  assert.equal(got[1].label, "做法 2");
  const saved = process.env.ATLASCLOUD_API_KEY;
  process.env.ATLASCLOUD_API_KEY = "test";
  const fake = (text: string, stop = "end_turn"): any => ({ messages: { create: async () => ({ stop_reason: stop, content: [{ type: "text", text }] }) } });
  assert.equal((await composePrompts({ topic: "手工皂主圖", use: "image" }, fake(good))).length, 3);
  await assert.rejects(composePrompts({ topic: "x", use: "image" }, fake(good)), (e: any) => e instanceof ComposeError && e.status === 400);
  await assert.rejects(composePrompts({ topic: "手工皂", use: "audio" }, fake(good)), (e: any) => e.status === 400);
  await assert.rejects(composePrompts({ topic: "手工皂主圖", use: "image" }, fake("抱歉")), (e: any) => e.status === 502);
  await assert.rejects(composePrompts({ topic: "手工皂主圖", use: "image" }, fake("", "refusal")), (e: any) => e.status === 422);
  if (saved === undefined) delete process.env.ATLASCLOUD_API_KEY; else process.env.ATLASCLOUD_API_KEY = saved;
  for (let i = 0; i < 10; i++) assert.equal(composeTooMany("u-test", 1000 + i), false);
  assert.equal(composeTooMany("u-test", 1020), true);
  assert.equal(composeTooMany("u-test", 70_000), false);
  assert.equal(agentPathAllowed("POST", "/api/prompt-library/compose"), false); // agent 自己會寫，不開給 MCP
  const routes = readFileSync("server/routes.ts", "utf8");
  const at = routes.indexOf('app.post("/api/prompt-library/compose"');
  assert.ok(at > 0 && routes.slice(at, at + 400).includes("canUsePromptLibrary"));
}

// MCP 橋接：只開模組庫與「用帳號開通」這兩類路徑，其他管理員路徑不開
assert.ok(agentPathAllowed("GET", "/api/prompt-library/docs/tpl-3d-cartoon"));
assert.ok(agentPathAllowed("POST", "/api/admin/prompt-library-access"));
assert.ok(!agentPathAllowed("PATCH", "/api/admin/users/u1/access"));
assert.ok(!agentPathAllowed("POST", "/api/admin/users/u1/credits"));
assert.ok(!agentPathAllowed("GET", "/api/admin/users"));

// 用文字生成角色
assert.equal(CHARACTER_KINDS.length, 7);
assert.equal(characterKind("nope").id, "realistic");
assert.equal(characterKind(undefined).id, "realistic");
const d = characterDesignPrompt("animal", "  橘色胖貓，綠眼睛  ");
assert.match(d, /角色定妝圖：橘色胖貓，綠眼睛/);
assert.match(d, /動物角色/);
assert.match(d, /只有這一個角色/);
assert.ok(characterDesignPrompt("anime", "字".repeat(900)).length < CHARACTER_DESIGN_MAX_CHARS + 300);
for (const k of CHARACTER_KINDS) assert.ok(["auto", "anime", "realistic", "3d", "manga"].includes(k.styleHint), k.id);

// 模板庫頁面的目錄：大家都看得到，但只有名稱和開頭幾個字，沒有全文
const cat0 = promptCatalog([
  { id: "a", cat: "camera", label: "推近", text: "鏡頭緩慢推近主角的臉，背景逐漸虛化，最後停在眼神的特寫，光線由冷轉暖" },
  { id: "b", cat: "shot", label: "短句", text: "近景" },
]);
assert.equal(cat0[0].preview.length, PROMPT_PREVIEW_CHARS + 1);
assert.ok(cat0[0].preview.endsWith("…") && !cat0[0].preview.includes("光線由冷轉暖"));
assert.equal(cat0[1].preview, "近景");
assert.ok(!("text" in cat0[0]));

// 提示詞撰寫機：填空組成給 AI 的主題，空的欄位不寫
assert.equal(briefTopic("image", {}), "");
assert.equal(briefTopic("video", { subject: " 手工皂 ", place: "", feel: "清爽明亮" }), "我要做一支短影片。主角或商品：手工皂；想要的感覺：清爽明亮");
assert.ok(briefTopic("drama", { subject: "阿明", action: "轉身" }).startsWith("我要做一段漫劇鏡頭。"));

console.log("prompt library: all good");
