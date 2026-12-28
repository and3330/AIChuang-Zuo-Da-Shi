// npx tsx --tsconfig tsconfig.json scripts/test-drama-take.ts
// 漫劇「一次生成」：怎麼分段、一段的提示詞、切點怎麼對到換鏡頭的位置、接片時哪些幕直接接。不碰資料庫、不呼叫 AI。
import assert from "node:assert/strict";
import { planTakes, seamlessAfter, snapCuts, takePrompt, TAKE_MAX_SECONDS } from "../shared/dramaTake";
import { clearSceneVideo } from "../shared/dramaSimple";
import { dramaScriptPrompt } from "../server/dramaScript";

const S1 = { id: "S1", name: "阿嬤", lock: "七十歲女子，白髮" };
const S2 = { id: "S2", name: "阿哲", lock: "三十歲男子，短髮" };
const G1 = { id: "G1", name: "畫風", lock: "水彩" };
const L1 = { id: "L1", name: "麵店", lock: "老麵店，木桌" };
const scene = (seconds: number, extra: Record<string, unknown> = {}) => ({ description: "她站在店門口，抬頭看招牌。", dialogue: "", plannedSeconds: seconds, locks: [S1, L1, G1], ...extra });
const plan = (secs: number[], targets = secs.map((_, i) => i), scenes: any[] = secs.map(s => scene(s))) =>
  planTakes(scenes, targets, i => secs[i]);

assert.equal(TAKE_MAX_SECONDS, 30);

// 整集 30 秒內：一段拍完
assert.deepEqual(plan([4, 5, 4, 6, 5, 6]), [[0, 1, 2, 3, 4, 5]]);
assert.deepEqual(plan([5]), [[0]]);
assert.deepEqual(plan([]), []);

// 超過 30 秒：切成最少段數，每段不超過 30 秒，而且長度盡量平均（不是前面塞滿、最後剩一小段）
const eight = [6, 6, 6, 6, 6, 6, 6, 6]; // 48 秒 → 兩段各 24 秒
assert.deepEqual(plan(eight), [[0, 1, 2, 3], [4, 5, 6, 7]]);
const uneven = [10, 10, 9, 3, 3]; // 35 秒：塞滿會是 29＋6，平均是 20＋15
assert.deepEqual(plan(uneven), [[0, 1], [2, 3, 4]]);
for (const secs of [eight, uneven, [10, 10, 10, 10, 10, 10, 10], [3, 9, 4, 8, 10, 10, 7, 5, 6, 3, 4, 10]]) {
  const takes = plan(secs);
  const total = secs.reduce((t, s) => t + s, 0);
  assert.equal(takes.length, Math.ceil(total / 30), "段數最少");
  assert.ok(takes.every(t => t.reduce((sum, i) => sum + secs[i], 0) <= 30), "每段不超過 30 秒");
  assert.deepEqual(takes.flat(), secs.map((_, i) => i), "每一幕都在、順序不變");
}

// 中間已經有影片的幕不在 targets 裡：前後各自成段，不會跨過去
assert.deepEqual(plan([4, 4, 4, 4, 4], [0, 1, 3, 4]), [[0, 1], [3, 4]]);

// 已經是一幕多鏡頭（長鏡頭模式）或本身就 30 秒的幕，自己一段
const long = [scene(5), scene(20, { videoPrompt: "鏡頭1（0-8秒）遠景…鏡頭2（8-20秒）近景…" }), scene(5), scene(4)];
assert.deepEqual(planTakes(long, [0, 1, 2, 3], i => [5, 20, 5, 4][i]), [[0], [1], [2, 3]]);
assert.deepEqual(plan([5, 30, 5]), [[0], [1], [2]]);

// 一段的提示詞：角色與畫風只寫一次，每個鏡頭有秒數範圍、畫面與運鏡；台詞文字不寫進去
const prompt = takePrompt([
  scene(4, { framing: "遠景", angle: "平視", cameraMovement: "push_in" }),
  scene(5, { description: "兩人隔著桌子對看。", dialogue: "你怎麼來了？", locks: [S2, S1, G1], framing: "中景" }),
  scene(3, { description: "他轉身走出店門。", locks: [S2, G1], cameraMovement: "pan_left" }),
], [4, 5, 3]);
assert.ok(prompt.startsWith("畫風：水彩。角色固定外觀：阿嬤：七十歲女子，白髮；阿哲：三十歲男子，短髮。"));
assert.ok(prompt.includes("鏡頭1（0-4秒）遠景・平視，她站在店門口，抬頭看招牌，鏡頭緩慢推近。"));
assert.ok(prompt.includes("鏡頭2（4-9秒）中景，兩人隔著桌子對看，說話的人開口說話、口型自然，鏡頭固定鏡頭。"));
assert.ok(prompt.includes("鏡頭3（9-12秒）他轉身走出店門，鏡頭向左平移。"));
assert.ok(!prompt.includes("你怎麼來了"), "台詞文字不放進影片提示詞");
assert.equal(prompt.split("阿嬤：").length, 2, "同一個角色的外觀只寫一次");
assert.ok(!prompt.includes("老麵店"), "場景已經在第一格畫面裡，不重複");
assert.ok(prompt.endsWith("畫面乾淨、只有人物與場景。"));

// 幕數多、描述長：整段提示詞還是控制在合理長度
const wordy = Array.from({ length: 8 }, () => scene(3, { description: "她慢慢走到櫃檯前面，伸手拿起桌上的舊照片，".repeat(12) }));
const longPrompt = takePrompt(wordy, wordy.map(() => 3));
assert.ok(longPrompt.length < 1700, `提示詞太長：${longPrompt.length}`);
assert.ok(longPrompt.includes("鏡頭8（21-24秒）"));

// 切點：附近（1.2 秒內）偵測到換鏡頭就用它，沒有就照規劃；每一幕至少 1.5 秒
assert.deepEqual(snapCuts([4, 9], [4.4, 8.2, 15], 12), [4.4, 8.2]);
assert.deepEqual(snapCuts([4, 9], [], 12), [4, 9]);
assert.deepEqual(snapCuts([4, 9], [6.5], 12), [4, 9], "離太遠的不採用");
assert.deepEqual(snapCuts([4, 9], [3.2, 4.25], 12), [4.25, 9], "挑最近的那一個");
assert.deepEqual(snapCuts([2], [0.9], 6), [2], "會讓第一幕太短的切點不採用");
assert.deepEqual(snapCuts([5], [5.8], 6.5), [5], "會讓最後一幕太短的切點不採用");
const cuts = snapCuts([3, 6, 9, 12], [3.5, 5.9, 9.9, 11.2], 15);
assert.ok(cuts.every((c, i) => c - (cuts[i - 1] ?? 0) >= 1.5) && 15 - cuts[cuts.length - 1] >= 1.5);

// 接片：同一段切出來的相鄰兩幕直接接；單獨重做過的幕（沒有 videoTake）前後都照一般方式接
const filmed = [{ videoTake: "t1" }, { videoTake: "t1" }, { videoTake: "t1" }, { videoTake: "t2" }, { videoTake: "t2" }, {}];
assert.deepEqual(filmed.map((_, i) => seamlessAfter(filmed, i)), [true, true, false, true, false, false]);
const redone = [{ videoTake: "t1" }, {}, { videoTake: "t1" }];
assert.deepEqual(redone.map((_, i) => seamlessAfter(redone, i)), [false, false, false]);
// 畫面改了要重畫：連同「屬於哪一段」一起清掉
assert.ok(!("videoTake" in clearSceneVideo({ id: "a", videoTake: "t1", videoBunnyUrl: "https://cdn/a.mp4" } as any)));

// 編劇提示詞：請 AI 把整集秒數盡量控制在一次拍得完的長度，相鄰兩幕要接得上
const script = dramaScriptPrompt({ pitch: "x", genre: "短劇", charA: "小美", charB: "小明", count: 6 });
assert.ok(script.includes("加總盡量不超過 30") && script.includes("要接得上"));

console.log("drama take: all checks passed");
