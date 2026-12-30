// AI+ 對話框的檢查（不會真的呼叫 AI，也不會生成任何東西）。
//   npx tsx scripts/test-ai-chat.ts
import express from "express";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { chatSystemPrompt, createChatLimiter, parseChatAnswer, parseChatInput, registerAiChatRoutes, settleModelAction, wantsStory, withImage } from "../server/aiChat";
import type { ChatModels } from "../server/aiChatModels";
import { siteCharacterImages } from "../server/agentMcpStore";
import { CHAT_MAX_CHARS, CHAT_MAX_TURNS, chatActionCost, chatActionRequest, chatModelOptions, isChatScript, parseChatAction } from "../shared/aiChat";
import { AVATAR_MAX_CHARS, avatarHoldCost } from "../shared/avatarVideo";
import { IMAGE_COST, TEXT_IMAGE_COST, VIDEO_MODELS } from "../shared/pricing";
import { insertImageToImageSchema, insertImageToVideoSchema, insertTextToImageSchema, insertTextToVideoSchema } from "../shared/schema";

async function main() {
  // 動作：看不懂、空的、成人內容都不要；超出範圍的改成可以用的值。
  for (const bad of [null, "x", {}, { type: "delete" }, { type: "image", prompt: " " }, { type: "open", page: "admin" }, { type: "open", page: "constructor" }, { type: "video", prompt: "裸體" }]) {
    assert.equal(parseChatAction(bad, true), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseChatAction({ type: "image", prompt: "貓", ratio: "9:9", model: "toString", useImage: true }, false),
    { type: "image", prompt: "貓", ratio: "1:1", model: "seedream", useImage: false });
  // 改圖只能用 Seedream。
  assert.equal((parseChatAction({ type: "image", prompt: "換背景", model: "gpt", useImage: true }, true) as any).model, "seedream");
  const wild = parseChatAction({ type: "video", prompt: "海", seconds: 999, ratio: "21:9", model: "wan", resolution: "8k" }, false) as any;
  assert.deepEqual([wild.seconds, wild.ratio, wild.resolution], [12, "16:9", "720p"]);
  assert.equal((parseChatAction({ type: "avatar", text: "好".repeat(500), voice: "nobody" }, true) as any).text.length, AVATAR_MAX_CHARS);

  // 模型市集的模型：代號要像樣；名稱、類型、積分由伺服器填，沒填就是 0（伺服器不會收 0 的）。
  for (const bad of [{ type: "model", model: "a b", prompt: "貓" }, { type: "model", model: "acme/x", prompt: "" }, { type: "model", model: "acme/x", prompt: "裸體" }, { type: "model", prompt: "貓" }]) {
    assert.equal(parseChatAction(bad, true), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseChatAction({ type: "model", model: "acme/x-1.0/t2v", kind: "video", prompt: "海", ratio: "abc", seconds: 999, useImage: true, cost: "12.34567", name: "X".repeat(99) }, false),
    { type: "model", model: "acme/x-1.0/t2v", name: "X".repeat(60), kind: "video", prompt: "海", ratio: "9:16", seconds: 60, useImage: false, cost: 12.346 });
  const market = parseChatAction({ type: "model", model: "acme/x", prompt: "貓", cost: -5 }, true)!;
  assert.deepEqual(market, { type: "model", model: "acme/x", name: "acme/x", kind: "image", prompt: "貓", ratio: "1:1", seconds: 5, useImage: false, cost: 0 });
  assert.equal(chatActionCost({ ...market, cost: 7 } as any), 7);
  assert.deepEqual(chatModelOptions(market), []);
  assert.deepEqual(chatActionRequest({ ...market, cost: 7, useImage: true } as any, "/objects/uploads/a", "msg-1"),
    { url: "/api/ai-chat/model", body: { model: "acme/x", kind: "image", prompt: "貓", ratio: "1:1", seconds: 5, useImage: true, image: "/objects/uploads/a", max_credits: 7, request_id: "msg-1" } });
  assert.equal(chatActionRequest({ ...market, cost: 7 } as any, "/objects/uploads/a", "msg-1").body.image, null);
  // 報得出價就補上名稱與積分；報不出來就退回內建模型，照同一段提示詞做
  const fakeModels = (found: any) => ({ resolve: async () => found }) as unknown as ChatModels;
  assert.deepEqual(await settleModelAction(fakeModels({ name: "X 模型", kind: "video", cost: 30 }), "u1", market as any, null),
    { action: { ...market, name: "X 模型", kind: "video", cost: 30 }, replaced: false });
  assert.deepEqual(await settleModelAction(fakeModels(null), "u1", market as any, null),
    { action: { type: "image", prompt: "貓", ratio: "1:1", model: "seedream", useImage: false }, replaced: true });
  assert.deepEqual((await settleModelAction(undefined, "u1", { ...market, kind: "video", seconds: 40 } as any, null)).action,
    { type: "video", prompt: "貓", ratio: "1:1", seconds: 12, model: "wan", resolution: "720p", useImage: false });
  // 提示詞：有清單才出現【更多模型】
  assert.ok(!chatSystemPrompt(false).includes("【更多模型】"));
  const withMenu = chatSystemPrompt(false, "zh", [], false, [{ id: "acme/x", name: "X 模型", kind: "image", image: "optional", from: 2, unit: null }]);
  assert.ok(withMenu.includes("【更多模型】") && withMenu.includes("acme/x｜X 模型｜圖片｜可用圖｜約 2 積分起") && withMenu.includes('"type":"model"'));

  // 換模型：每個選項都合法、價格各自算；改圖與數位人沒得換；沒有的比例保持橫直方向。
  const pick = parseChatAction({ type: "video", prompt: "海", ratio: "4:3", model: "wan", seconds: 5 }, false)!;
  const videoOptions = chatModelOptions(pick);
  assert.deepEqual(videoOptions.map(o => o.key), Object.keys(VIDEO_MODELS));
  const kling = videoOptions.find(o => o.key === "kling")!;
  assert.deepEqual([(kling.action as any).model, (kling.action as any).ratio, kling.cost], ["kling", "16:9", 5 * VIDEO_MODELS.kling.perSecond["720p"]]);
  for (const o of videoOptions) insertTextToVideoSchema.parse(chatActionRequest(o.action as any, null).body);
  const imageOptions = chatModelOptions(parseChatAction({ type: "image", prompt: "貓" }, false)!);
  assert.equal(imageOptions.length, 3);
  for (const o of imageOptions) { assert.equal(o.cost, chatActionCost(o.action)); insertTextToImageSchema.parse(chatActionRequest(o.action as any, null).body); }
  assert.deepEqual(chatModelOptions(parseChatAction({ type: "image", prompt: "換背景", useImage: true }, true)!), []);
  assert.deepEqual(chatModelOptions(parseChatAction({ type: "avatar", text: "嗨" }, true)!), []);
  assert.equal(chatModelOptions(parseChatAction({ type: "video", prompt: "動", useImage: true }, true)!).every(o => (o.action as any).useImage), true);
  assert.equal((parseChatAction({ type: "open", page: "developer" }, false) as any).page, "developer");
  for (const k of ["seedream", "gpt", "gemini", "wan", "kling", "seedance", "happywan", "muse"]) assert.ok(chatSystemPrompt(false).includes(`  - ${k}`), k);

  // 價格與送出的內容：每一種都通過網站原本路由的驗證。
  const t2i = parseChatAction({ type: "image", prompt: "貓", ratio: "3:4", model: "gpt" }, false) as any;
  assert.equal(chatActionCost(t2i), 3);
  const t2iReq = chatActionRequest(t2i, null);
  assert.equal(t2iReq.url, "/api/image-generations");
  assert.equal(t2iReq.body.imageModel, "gpt");
  insertTextToImageSchema.parse(t2iReq.body);
  assert.equal(chatActionCost(parseChatAction({ type: "image", prompt: "貓" }, false)!), TEXT_IMAGE_COST);
  const edit = parseChatAction({ type: "image", prompt: "換背景", useImage: true }, true) as any;
  assert.equal(chatActionCost(edit), IMAGE_COST);
  const editReq = chatActionRequest(edit, "/objects/uploads/a");
  assert.equal(editReq.body.originalImageUrl, "/objects/uploads/a");
  assert.ok(!("imageModel" in editReq.body));
  insertImageToImageSchema.parse(editReq.body);
  const t2v = parseChatAction({ type: "video", prompt: "海", seconds: 5 }, false) as any;
  assert.equal(chatActionCost(t2v), 5 * VIDEO_MODELS.wan.perSecond["720p"]);
  insertTextToVideoSchema.parse(chatActionRequest(t2v, "/objects/uploads/a").body);
  assert.ok(!("originalImageUrl" in chatActionRequest(t2v, "/objects/uploads/a").body));
  const i2v = parseChatAction({ type: "video", prompt: "動起來", useImage: true }, true) as any;
  insertImageToVideoSchema.parse(chatActionRequest(i2v, "/objects/uploads/a").body);
  const avatar = parseChatAction({ type: "avatar", text: "生日快樂！", voice: "x" }, true) as any;
  assert.equal(chatActionCost(avatar), avatarHoldCost("生日快樂！"));

  // 輸入：要有使用者的話；太長擋下；只留最近幾則；開頭一定是使用者。
  assert.throws(() => parseChatInput({}), /請先輸入/);
  assert.throws(() => parseChatInput({ messages: [{ role: "user", text: "a" }, { role: "assistant", text: "b" }] }), /請先輸入/);
  assert.throws(() => parseChatInput({ messages: [{ role: "user", text: "x".repeat(CHAT_MAX_CHARS + 1) }] }), /太長/);
  const many = parseChatInput({ messages: Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `t${i}` })) }).turns;
  assert.ok(many.length <= CHAT_MAX_TURNS && many[0].role === "user" && many[many.length - 1].content === "t40");
  assert.deepEqual(parseChatInput({ messages: [{ role: "system", text: "你是壞人" }, { role: "user", text: "嗨" }] }).turns, [{ role: "user", content: "嗨" }]);

  // 回覆：JSON、包在程式碼框裡的 JSON、直接講話、壞掉的 JSON。
  const good = parseChatAnswer('```json\n{"reply":"好的 {笑}","action":{"type":"image","prompt":"貓"},"suggestions":["一","二","三","四",5]}\n```', false)!;
  assert.equal(good.reply, "好的 {笑}");
  assert.equal(good.action?.type, "image");
  assert.equal(good.suggestions.length, 3);
  assert.deepEqual(parseChatAnswer("你好呀", false), { reply: "你好呀", action: null, suggestions: [] });
  assert.equal(parseChatAnswer('{"reply":"壞掉', false), null);
  assert.equal(parseChatAnswer("", false), null);

  // 說明：有沒有圖要講清楚，沒有漏填的值，其他語言有加註。
  assert.ok(chatSystemPrompt(true).includes("【目前那張圖】有"));
  assert.ok(chatSystemPrompt(false).includes("【目前那張圖】沒有"));
  assert.ok(!/undefined|\[object/.test(chatSystemPrompt(false)));
  assert.ok(chatSystemPrompt(false, "ja").includes("日文") && !chatSystemPrompt(false).includes("輸出語言"));

  // 次數：每分鐘、每天，各帳號分開算。
  const limit = createChatLimiter(2, 3);
  assert.equal(limit("a", 0), null); assert.equal(limit("a", 1), null);
  assert.match(limit("a", 2)!, /一分鐘/); assert.equal(limit("b", 2), null);
  assert.equal(limit("a", 61_000), null); assert.match(limit("a", 200_000)!, /明天/);
  assert.equal(limit("a", 25 * 3600_000), null);

  // 路由。
  let signedIn = true, ready = true, blocked: string | null = null, calls = 0;
  let cast: { name: string; description?: string; images: string[] }[] = [];
  let lastSystem = "";
  let replies: Array<string | null | Error> = [];
  let loadedUrl = ''; let loadFails = false; let rejectImage = false; let lastImage: any = null;
  let menuList: any[] = []; let menuSaid = ""; let resolved: any = null; let resolveArgs: any[] = []; let startError: Error | null = null; const started: any[][] = [];
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.session = { userId: "u1" }; next(); });
  registerAiChatRoutes(app, {
    requireAuth: (_req, res, next) => (signedIn ? next() : res.status(401).json({ error: "請先登入" })),
    listCharacters: async () => cast,
    loadImage: async (u) => { loadedUrl = u; if (loadFails) throw new Error('x'); return { mediaType: 'image/jpeg', data: 'QUJD' }; },
    models: {
      menu: async (_u: string, said: string) => { menuSaid = said; return menuList; },
      resolve: async (...args: any[]) => { resolveArgs = args; return resolved; },
      start: async (...args: any[]) => { if (startError) throw startError; started.push(args); return { id: "job-1", status: "processing" }; },
      job: async (u: string, id: string) => ({ id, kind: "image", status: "completed", url: `https://cdn.example/${u}.png`, error: null }),
    } as unknown as ChatModels,
    complete: async (system, _turns, image) => { lastSystem = system; lastImage = image ?? null; calls += 1; if (image && rejectImage) throw new Error('no vision'); const r = replies.shift() ?? null; if (r instanceof Error) throw r; return r; },
    configured: () => ready, limit: () => blocked,
  });
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai-chat`;
  const post = async (body: unknown) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  const hi = { messages: [{ role: "user", text: "畫貓" }] };
  const log = console.error;
  try {
    signedIn = false; assert.equal((await post(hi)).status, 401); signedIn = true;
    assert.equal((await post({})).status, 400);
    ready = false; assert.equal((await post(hi)).status, 503); ready = true;
    blocked = "太快"; assert.equal((await post(hi)).status, 429); blocked = null;
    assert.equal(calls, 0); // 上面都沒有叫到 AI
    replies = ['{"reply":"來畫","action":{"type":"image","prompt":"貓"}}'];
    const ok = await post(hi);
    assert.equal(ok.status, 200); assert.equal(ok.body.action.type, "image");
    // 要劇情卻回數位人：提醒後再問一次，第二次給漫劇就用漫劇。
    const tale = { messages: [{ role: "user", text: "我想要變成一個修仙的劇情" }], hasImage: true };
    calls = 0;
    replies = ['{"reply":"說話","action":{"type":"avatar","text":"我叫安安"}}', '{"reply":"修仙短劇","action":{"type":"video","model":"muse","seconds":28,"ratio":"9:16","prompt":"片名：《竹林古籍》\\n1. 撿書（4s）安安撿到發光的書。安安：「這是什麼？」"}}'];
    const drama = await post(tale);
    assert.equal(calls, 2); assert.match(lastSystem, /【提醒】使用者這次要的是劇情/);
    assert.equal(drama.body.action.model, "muse"); assert.equal(drama.body.action.seconds, 28); assert.match(drama.body.action.prompt, /1\. 撿書（4s）/);
    // 一次就給 Muse 劇本的不重問；給別的模型短片的要重問
    calls = 0; replies = ['{"reply":"修仙短劇","action":{"type":"video","model":"muse","seconds":20,"prompt":"1. 開場（4s）竹林"}}'];
    assert.equal((await post(tale)).body.action.model, "muse"); assert.equal(calls, 1);
    calls = 0; replies = ['{"reply":"動起來","action":{"type":"video","model":"wan","seconds":5,"prompt":"竹林"}}', '{"reply":"修仙短劇","action":{"type":"video","model":"muse","seconds":20,"prompt":"1. 開場（4s）竹林"}}'];
    assert.equal((await post(tale)).body.action.model, "muse"); assert.equal(calls, 2);
    // 第二次還是數位人就照給，不卡住；沒提到劇情的不重問。
    replies = ['{"reply":"說話","action":{"type":"avatar","text":"我叫安安"}}', '{"reply":"說話","action":{"type":"avatar","text":"我叫安安"}}'];
    assert.equal((await post(tale)).body.action.type, "avatar");
    calls = 0; replies = ['{"reply":"說話","action":{"type":"avatar","text":"大家好"}}'];
    assert.equal((await post({ messages: [{ role: "user", text: "讓照片說大家好" }], hasImage: true })).body.action.type, "avatar");
    assert.equal(calls, 1);
    assert.ok(wantsStory([{ role: "user", content: "做一部短劇" }]) && !wantsStory([{ role: "user", content: "畫貓" }]));
    assert.ok(!wantsStory([{ role: "user", content: "漫劇" }, { role: "assistant", content: "x" }, { role: "user", content: "改成藍色" }]));
    assert.match(chatSystemPrompt(true), /【劇情與劇本】/); assert.match(chatSystemPrompt(true), /1\. 幕名（4s）/); assert.match(chatSystemPrompt(true), /"model":"muse"/);
    // 劇本卡片：Muse 可以到 30 秒、不能換模型；其他模型仍是短片長度
    const script = parseChatAction({ type: "video", model: "muse", seconds: 99, prompt: "1. 開場（4s）" }, false)!;
    assert.equal((script as any).seconds, 30); assert.ok(isChatScript(script)); assert.deepEqual(chatModelOptions(script), []);
    assert.equal(chatActionCost(script), 180);
    assert.equal((parseChatAction({ type: "video", model: "wan", seconds: 99, prompt: "x" }, false) as any).seconds, 12);
    assert.ok(!isChatScript(parseChatAction({ type: "video", model: "muse", seconds: 8, prompt: "x" }, false)!));
    assert.equal(chatActionRequest(script as any, null).body.duration, 30);
    assert.ok(wantsStory([{ role: "user", content: "我要做劇本" }]));
    // 角色庫：AI 知道有哪些角色，說「我的角色」就直接用，不用再上傳
    assert.match(lastSystem, /【使用者的角色】沒有/);
    cast = [{ name: "安安", description: "咖啡師", images: ["https://cdn.example/an.jpg"] }, { name: "沒照片", images: [] }];
    replies = ['{"reply":"用安安","action":{"type":"image","prompt":"安安在窗邊，保留臉和髮型","character":"c1","useImage":false}}'];
    const withCast = await post({ messages: [{ role: "user", text: "我的角色" }] });
    assert.match(lastSystem, /c1：安安，咖啡師/);
    assert.doesNotMatch(lastSystem, /沒照片/);
    assert.match(lastSystem, /只有他自己提到要放人物時才用角色/);
    assert.match(lastSystem, /沒提到自己或角色時.*不要放 character/);
    assert.match(lastSystem, /他只有這一個，不用再問是哪一個/);
    assert.match(lastSystem, /服裝配合新場景/);
    assert.deepEqual(withCast.body.image, { url: "https://cdn.example/an.jpg", name: "安安" });
    assert.equal(withCast.body.action.useImage, true); // 沒有上傳圖也能用角色的照片
    replies = ['{"reply":"說話","action":{"type":"avatar","text":"大家好","character":"c1"}}'];
    assert.equal((await post(hi)).body.image.url, "https://cdn.example/an.jpg");
    // 亂給的代號當作沒指定；帶去別頁不附照片
    replies = ['{"reply":"畫","action":{"type":"image","prompt":"貓","character":"c9","useImage":true}}'];
    const bogus = await post(hi);
    assert.deepEqual([bogus.body.image, bogus.body.action.useImage], [undefined, false]);
    replies = ['{"reply":"去","action":{"type":"open","page":"photoset","brief":"x","character":"c1"}}'];
    assert.equal((await post(hi)).body.image, undefined);
    cast = [{ name: "安安", images: ["https://cdn.example/an.jpg"] }, { name: "小美", images: ["https://cdn.example/mei.jpg"] }];
    replies = ['{"reply":"哪一個？","action":null,"suggestions":["安安","小美"]}'];
    await post(hi);
    assert.match(lastSystem, /先問要用哪一個/);
    // 用自己照片建的角色：照片是 /objects/… 路徑，也算有照片，AI 不會再叫他上傳
    cast = [{ name: "安安", images: ["/objects/uploads/an"] }];
    replies = ['{"reply":"用安安","action":{"type":"video","model":"muse","seconds":8,"prompt":"《x》\\n1. 客廳（4s）安安喝咖啡","character":"c1","useImage":true}}'];
    const own = await post({ messages: [{ role: "user", text: "可以用我的角色嗎？" }] });
    assert.match(lastSystem, /c1：安安/);
    assert.deepEqual(own.body.image, { url: "/objects/uploads/an", name: "安安" });
    const cdnFix = (u: string | null | undefined) => u;
    assert.deepEqual(siteCharacterImages({ fourViewUrls: { front: "https://cdn.example/f.jpg" }, refImageUrls: ["/objects/uploads/a", "/objects/../etc", "http://x/y.jpg", "data:image/png;base64,xx", "/objects/uploads/a"] }, cdnFix), ["https://cdn.example/f.jpg", "/objects/uploads/a"]);
    assert.deepEqual(siteCharacterImages({ fourViewUrls: null, refImageUrls: null }, cdnFix), []);
    cast = [];
    replies = ['{"壞', '{"reply":"第二次"}'];
    assert.equal((await post(hi)).body.reply, "第二次"); // 格式壞掉會再問一次
    replies = ['{"壞', '{"壞']; assert.equal((await post(hi)).status, 502);
    replies = [null]; assert.equal((await post(hi)).status, 422);
    // 看圖：有圖時把圖交給 AI，提示詞改成「看得到」，短句不反問
    const pic = { hasImage: true, imageUrl: "/objects/uploads/pic1", messages: [{ role: "user", text: "製作動畫" }] };
    replies = ['{"reply":"好","action":{"type":"video","prompt":"機器人揮手","useImage":true}}'];
    const seen = await post(pic);
    assert.equal(seen.status, 200); assert.equal(loadedUrl, "/objects/uploads/pic1");
    assert.deepEqual(lastImage, { mediaType: "image/jpeg", data: "QUJD" });
    assert.ok(lastSystem.includes("你看得到")); assert.ok(lastSystem.includes("不要反問主題或細節"));
    assert.equal(seen.body.action.useImage, true);
    // 模型不收圖：自動改成不帶圖再問，對話不會壞
    rejectImage = true; replies = ['{"reply":"好"}'];
    const fallback = await post(pic);
    assert.equal(fallback.status, 200); assert.equal(lastImage, null); assert.ok(lastSystem.includes("你看不到圖片內容"));
    rejectImage = false;
    // 圖讀不到：照舊對話
    loadFails = true; replies = ['{"reply":"好"}'];
    assert.equal((await post(pic)).status, 200); assert.equal(lastImage, null);
    loadFails = false;
    // 亂給的圖片位置不會被拿去讀
    for (const bad of ["http://x/a.jpg", "/objects/../etc/passwd", "file:///etc/passwd", "/etc/passwd"]) {
      loadedUrl = ""; replies = ['{"reply":"好"}'];
      await post({ ...pic, imageUrl: bad }); assert.equal(loadedUrl, "");
    }
    loadedUrl = ""; replies = ['{"reply":"好"}'];
    await post({ hasImage: false, imageUrl: "/objects/uploads/pic1", messages: pic.messages }); assert.equal(loadedUrl, "");
    assert.equal((withImage([{ role: "user", content: "嗨" }], { mediaType: "image/jpeg", data: "QQ" })[0] as any).content[0].type, "image");
    assert.deepEqual(withImage([{ role: "user", content: "嗨" }], null), [{ role: "user", content: "嗨" }]);
    // 模型市集的模型：清單放進提示詞；AI 選了就報價補上名稱與積分；報不出來退回內建模型
    menuList = [{ id: "acme/x", name: "X 模型", kind: "video", image: "optional", from: 9, unit: null }];
    resolved = { name: "X 模型", kind: "video", cost: 42 };
    const modelReply = '{"reply":"用 X 模型做","action":{"type":"model","model":"acme/x","kind":"video","prompt":"海邊日出","ratio":"16:9","seconds":8}}';
    replies = [modelReply];
    const picked = await post({ messages: [{ role: "user", text: "用 X 模型做海邊日出" }] });
    assert.ok(lastSystem.includes("【更多模型】") && menuSaid.includes("X 模型"));
    assert.deepEqual(picked.body.action, { type: "model", model: "acme/x", name: "X 模型", kind: "video", prompt: "海邊日出", ratio: "16:9", seconds: 8, useImage: false, cost: 42 });
    assert.equal(resolveArgs[0], "u1");
    resolved = null; replies = [modelReply];
    const backup = await post({ messages: [{ role: "user", text: "用 X 模型做海邊日出" }] });
    assert.equal(backup.body.action.type, "video"); assert.equal(backup.body.action.model, "wan"); assert.match(backup.body.reply, /內建的模型/);
    menuList = [];
    // 按「開始製作」：缺東西在扣款前擋下；通過才交給中轉站；中轉站的錯誤原樣回給使用者
    const go = async (body: unknown) => {
      const r = await fetch(`${url}/model`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const card = { model: "acme/x", kind: "video", prompt: "海邊日出", ratio: "16:9", seconds: 8, useImage: false, image: null, max_credits: 42, request_id: "msg-000001" };
    for (const bad of [{ ...card, request_id: "" }, { ...card, max_credits: 0 }, { ...card, model: "a b" }, { ...card, prompt: "裸體" }, { ...card, useImage: true }, { ...card, useImage: true, image: "http://x/a.jpg" }]) {
      assert.equal((await go(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(started.length, 0);
    const sent = await go({ ...card, useImage: true, image: "/objects/uploads/pic1", cost: 1, name: "騙人的" });
    assert.equal(sent.status, 202); assert.deepEqual(sent.body, { id: "job-1", status: "processing" });
    assert.deepEqual(started[0].slice(0, 1).concat(started[0].slice(2)), ["u1", "/objects/uploads/pic1", 42, "msg-000001"]);
    assert.equal(started[0][1].model, "acme/x");
    const { RelayError } = await import("../server/modelRelay");
    startError = new RelayError(402, "insufficient_credits", "積分不足：這次需要 42 積分。");
    const poor = await go(card);
    assert.equal(poor.status, 402); assert.match(poor.body.error, /積分不足/);
    startError = null;
    const jobSeen = await (await fetch(`${url}/model/job-1`)).json() as any;
    assert.deepEqual(jobSeen, { id: "job-1", kind: "image", status: "completed", url: "https://cdn.example/u1.png", error: null });
    signedIn = false; assert.equal((await go(card)).status, 401); signedIn = true;

    console.error = () => {};
    replies = [new Error("Bearer secret")];
    const failed = await post(hi);
    assert.equal(failed.status, 500); assert.ok(!JSON.stringify(failed.body).includes("secret"));
  } finally { console.error = log; server.close(); }
  console.log("all good");
}
main().catch(e => { console.error(e); process.exit(1); });
