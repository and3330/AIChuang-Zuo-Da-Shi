// npx tsx --tsconfig tsconfig.json scripts/test-drama-simple.ts
// 漫劇簡單模式：走到哪一步、換演員與畫風要重畫哪些幕、報價、卡住時的退款、白話改一格。不碰資料庫、不呼叫 AI。
import assert from "node:assert/strict";
import {
  applyCast, castFlagsFromLocks, clearSceneVideo, dramaCast, dramaStyleLock, dramaStyleOf, drawQuote, filmQuote, releaseStalled, simpleStage, trialScene,
} from "../shared/dramaSimple";
import { IMAGE_COST } from "../shared/pricing";
import { dramaFinishCost, dramaSceneSeconds, dramaVideoCost } from "../shared/dramaMotion";
import { dramaScriptPrompt } from "../server/dramaScript";
import { parseLook, parseRevision, revisePrompt } from "../server/dramaSimplePrompts";

const S1 = { id: "S1", name: "阿嬤", lock: "七十歲女子，白髮", voice: "River" };
const S2 = { id: "S2", name: "阿哲", lock: "三十歲男子，短髮", voice: "Charlie" };
const S10 = { id: "S10", name: "路人", lock: "中年男子" };
const G1 = { id: "G1", name: "畫風", lock: "水彩" };
const base: any[] = [
  { id: "a", title: "一", description: "店門口", dialogue: "", locks: [S1, G1], imageStatus: "pending", plannedSeconds: 4 },
  { id: "b", title: "二", description: "對看", dialogue: "你怎麼來了？", locks: [S2, S1, G1], imageStatus: "pending", plannedSeconds: 5 },
  { id: "c", title: "三", description: "離開", dialogue: "", locks: [S10, G1], imageStatus: "pending", plannedSeconds: 4 },
];
const drawn = base.map(s => ({ ...s, imageStatus: "completed", bunnyUrl: `https://cdn/${s.id}.jpg` }));
const filmed = drawn.map(s => ({ ...s, videoStatus: "completed", videoBunnyUrl: `https://cdn/${s.id}.mp4`, videoPrompt: "舊動作", videoDuration: 5 }));

// 演員名單照編號排，S10 在 S2 後面；舊作品沒有名單就是空的
assert.deepEqual(dramaCast(base).map(c => c.id), ["S1", "S2", "S10"]);
assert.deepEqual(dramaCast([{ id: "x" } as any]), []);

// 走到哪一步
const ep = { status: "draft", compiledStatus: "idle" };
assert.equal(simpleStage({ status: "scripting" }, []), "writing");
assert.equal(simpleStage(ep, []), "failed");
assert.equal(simpleStage(ep, base), "cast");
assert.equal(simpleStage(ep, base.map((s, i) => i ? s : { ...s, imageStatus: "generating" })), "comic");
assert.equal(simpleStage(ep, drawn), "comic");
assert.equal(simpleStage(ep, drawn.map((s, i) => i === 1 ? filmed[1] : s)), "video");
assert.equal(simpleStage({ ...ep, animateAllInProgress: true }, drawn), "video");
assert.equal(simpleStage({ ...ep, compiledStatus: "completed", compiledVideoUrl: "https://cdn/x.mp4" }, filmed), "done");
// 做完之後又改了一格：不能還顯示完成
assert.equal(simpleStage({ ...ep, compiledStatus: "completed", compiledVideoUrl: "https://cdn/x.mp4" }, filmed.map((s, i) => i ? s : { ...s, imageStatus: "pending" })), "comic");

// 只改名字和聲音：每一幕一起改，不用重畫，影片留著
const renamed = applyCast(filmed, { id: "S1", name: "林阿嬤", voice: "Lily" });
assert.equal(renamed.redraw, 0);
assert.ok(renamed.scenes.slice(0, 2).every(s => s.locks!.some(l => l.name === "林阿嬤" && l.voice === "Lily")));
assert.equal(renamed.scenes[0].videoBunnyUrl, filmed[0].videoBunnyUrl);
// 改長相：只有出場的幕要重畫，舊影片與動態提示詞清掉
const relooked = applyCast(filmed, { id: "S2", look: "三十歲男子，長髮" });
assert.equal(relooked.redraw, 1);
assert.deepEqual(relooked.scenes.map(s => s.imageStatus), ["completed", "pending", "completed"]);
assert.equal(relooked.scenes[1].videoBunnyUrl, undefined);
assert.equal(relooked.scenes[1].videoPrompt, undefined);
assert.equal(relooked.scenes[1].bunnyUrl, "https://cdn/b.jpg", "the old picture stays visible until the new one is drawn");
// 換照片但長相沒變：一樣要重畫
assert.equal(applyCast(filmed, { id: "S1", newPhoto: true }).redraw, 2);
// 換畫風：整集重畫；沒有 G1 的舊作品補上
const restyled = applyCast(drawn, null, dramaStyleLock("anime"));
assert.equal(restyled.redraw, 3);
assert.equal(dramaStyleOf(restyled.scenes), "anime");
assert.equal(applyCast(restyled.scenes, null, dramaStyleLock("anime")).redraw, 0);
assert.equal(dramaStyleOf(applyCast([{ id: "x", description: "", imageStatus: "pending" } as any], null, dramaStyleLock("real")).scenes), "real");
assert.equal(dramaStyleLock("nope"), null);
assert.equal(applyCast(base, { id: "S1", voice: "不存在" }).scenes[0].locks![0].voice, "River");

// 出場的人照名單
assert.deepEqual(castFlagsFromLocks(base).map(s => [s.useCharA, s.useCharB]), [[true, false], [true, true], [false, false]]);

// 報價跟伺服器扣款用同一組公式
assert.deepEqual(drawQuote(base), { panels: 3, credits: 3 * IMAGE_COST });
assert.equal(drawQuote(drawn).credits, 0);
const q = filmQuote(drawn);
assert.equal(q.clips, 3);
assert.equal(q.lines, 1);
assert.equal(q.credits, drawn.reduce((t, s) => t + dramaVideoCost(dramaSceneSeconds(s), "720p"), 0) + 1);
assert.equal(filmQuote(filmed).videoCredits, 0);
assert.equal(trialScene(drawn), 1, "the first panel with a line is tried first");
assert.equal(trialScene([base[0]]), 0);

// 卡住：放開並算出該退多少
assert.equal(releaseStalled(ep, filmed), null);
const stuckDraw = releaseStalled({ status: "generating" }, base.map((s, i) => i ? { ...s, imageStatus: "generating" } : drawn[0]))!;
assert.equal(stuckDraw.credits, 2 * IMAGE_COST);
assert.deepEqual(stuckDraw.scenes.map(s => s.imageStatus), ["completed", "failed", "failed"]);
const stuckFilm = releaseStalled({ ...ep, animateAllInProgress: true }, [filmed[0], { ...drawn[1], videoStatus: "generating", videoDuration: 5, videoResolution: "720p" }, drawn[2]])!;
assert.equal(stuckFilm.credits, dramaVideoCost(5, "720p"));
assert.equal(stuckFilm.scenes[1].videoStatus, "failed");
const stuckDraft = releaseStalled(ep, [{ ...filmed[0], videoStatus: "generating", videoDraftId: "d", videoResolution: "draft", videoDuration: 10 } as any])!;
assert.equal(stuckDraft.credits, dramaFinishCost(10));
assert.equal(stuckDraft.scenes[0].videoStatus, "completed", "the draft itself is still there");
assert.equal(releaseStalled({ status: "scripting" }, [])!.credits, 0);

assert.equal(clearSceneVideo(filmed[0]).videoStatus, "pending");

// 白話改一格
const prompt = revisePrompt(drawn[1], "讓他笑");
assert.ok(prompt.includes("讓他笑") && prompt.includes("三十歲男子，短髮"));
assert.equal(parseRevision({ description: "" }), null);
assert.equal(parseRevision(null), null);
assert.deepEqual(parseRevision({ description: "他笑了", dialogue: "（沒有台詞）", framing: "近景", angle: "亂寫", emotion: "開心" }), { description: "他笑了", dialogue: "", dialogueEmotion: "開心", framing: "近景" });
assert.ok(!("dialogue" in parseRevision({ description: "他笑了" })!));
assert.equal(parseLook({ look: " 短髮 " }), "短髮");
assert.equal(parseLook({}), null);

// 指定畫風與沒取名字的角色會寫進編劇提示詞；舊流程的提示詞不變
const input = { pitch: "x", genre: "短劇", charA: "角色A", charB: "小明", count: 4 };
const withStyle = dramaScriptPrompt({ ...input, styleLock: dramaStyleLock("real")! });
assert.ok(withStyle.includes("【指定畫風】") && withStyle.includes("S1 還沒有名字"));
const plain = dramaScriptPrompt({ ...input, charA: "小美" });
assert.ok(!plain.includes("【指定畫風】") && !plain.includes("還沒有名字"));

console.log("drama simple: all checks passed");
