// DATABASE_URL=postgres://u:p@127.0.0.1:1/x npx tsx --tsconfig tsconfig.json scripts/test-ugc-finish.ts（不連資料庫，只是 costs.ts 需要這個變數）
// UGC 完片後製（價格、字幕、品管）、UGC 腳本新欄位、漫劇長鏡頭，以及「每個收費項目都要保有利潤」。
import assert from "node:assert/strict";
import { parsePlan, planRequestSchema } from "../server/photoset";
import { unitEconomics } from "../server/costs";
import { evaluateUgcQa, narrationSeconds, ugcCoverAss, ugcFinishCost, ugcQaMarkdown, ugcSubtitleAss } from "../shared/ugcFinish";
import { UGC_FINISH_COST } from "../shared/pricing";
import { DRAMA_SECONDS, DRAMA_VIDEO_COST, dramaFinishCost, dramaResolution, dramaSceneSeconds, isMultiShotPrompt } from "../shared/dramaMotion";
import { parseDramaScript } from "../server/dramaScript";

// ── UGC 腳本：目的、鉤子、旁白 ──
const req = planRequestSchema.parse({
  mode: "ugc", productImageUrls: ["/objects/a"], count: 3, totalSeconds: 15,
  ugcGoal: "lead_gen", audience: "上班族", cta: "留言＋1", price: "590 元", voiceover: true,
});
assert.equal(req.ugcGoal, "lead_gen");
assert.equal(req.voiceover, true);
assert.throws(() => planRequestSchema.parse({ mode: "ugc", productImageUrls: ["/objects/a"], ugcGoal: "brand" }));

const plan = parsePlan({
  analysis: "a", intent: "b",
  hooks: [{ text: "你的保濕其實做錯了", formula: "反直覺" }, { text: "3 天毛孔變小", formula: "數字" }, { text: "混合肌的人看過來", formula: "點名" }, { text: "多的", formula: "x" }],
  shots: [1, 2, 3].map(i => ({ title: `t${i}`, prompt: `p${i}`, seconds: 5, subtitle: `s${i}`, narration: ` 旁白${i} ` })),
  clips: [],
}, 3);
assert.equal(plan.hooks?.length, 3, "hooks are capped at 3");
assert.equal(plan.hooks?.[0].formula, "反直覺");
assert.equal(plan.shots[0].narration, "旁白1");
assert.equal(parsePlan({ analysis: "a", shots: [{ title: "t", prompt: "p" }] }, 1).hooks, undefined);

// ── 完片價格：只有旁白與配樂收費 ──
const shots = [
  { start: 0, seconds: 3, subtitle: "鉤子", narration: "你的保濕做錯了" },
  { start: 3, seconds: 5, subtitle: "痛點" },
  { start: 8, seconds: 7, subtitle: "下單", narration: "點連結今天免運" },
];
assert.equal(ugcFinishCost(shots, { voiceover: true, music: true }), 2 * UGC_FINISH_COST.voiceLine + UGC_FINISH_COST.music);
assert.equal(ugcFinishCost(shots, { voiceover: false, music: false }), 0);
assert.ok(narrationSeconds("你的保濕做錯了") > 1.5 && narrationSeconds("") === 0);

// ── 字幕與封面 ──
const { ass, lines } = ugcSubtitleAss(shots, "Noto Sans CJK TC", 15);
assert.equal(lines, 3);
assert.ok(ass.includes("PlayResX: 1080") && ass.includes("PlayResY: 1920"));
assert.ok(ass.includes("Dialogue: 0,0:00:00.00,0:00:02.95,Sub,,0,0,0,,鉤子"));
assert.equal(ugcSubtitleAss([{ start: 0, seconds: 3, subtitle: "a{b}" }], "F", 3).ass.includes("a\\{b\\}"), true);
assert.ok(ugcCoverAss("一二三四五六七八九十一二三四", "F").includes("\\N"), "long cover titles wrap to two lines");

// ── 品管 ──
const good = evaluateUgcQa({ width: 1080, height: 1920, duration: 15.04, hasAudio: true, meanVolume: -18, blackSeconds: 0, subtitleLines: 3, narrationAsked: 2, narrationVoiced: 2, musicAsked: true, musicAdded: true, coverMade: true }, { seconds: 15, subtitles: 3 });
assert.ok(good.every(i => i.ok));
const bad = evaluateUgcQa({ width: 720, height: 1280, duration: 9, hasAudio: false, meanVolume: null, blackSeconds: 2, subtitleLines: 1, narrationAsked: 2, narrationVoiced: 1, musicAsked: true, musicAdded: false, coverMade: false }, { seconds: 15, subtitles: 3 });
assert.equal(bad.filter(i => !i.ok).length, bad.length);
const md = ugcQaMarkdown(bad, { costCredits: 3 });
assert.ok(md.includes("待人工驗收") && md.includes("不會自動發布"));

// ── 漫劇長鏡頭 ──
assert.equal(dramaResolution("draft"), "draft");
assert.equal(dramaSceneSeconds({}, 40, "draft"), 40);
assert.equal(dramaSceneSeconds({}, 40, "720p"), DRAMA_SECONDS.max);
assert.equal(dramaFinishCost(30), 30 * DRAMA_VIDEO_COST.final);
assert.ok(isMultiShotPrompt("鏡頭1（0-6秒）推近。鏡頭2（6-12秒）切特寫"));
const longRaw = { title: "t", scenes: [{ description: "d", dialogue: "x", videoPrompt: "鏡頭1（0-6秒）a。".repeat(60), seconds: 20 }] };
const longScript = parseDramaScript(longRaw, 1, [], { longTakes: true });
assert.equal(longScript.scenes[0].plannedSeconds, 20, "long-take scenes keep 12–30 s");
assert.ok((longScript.scenes[0].videoPrompt ?? "").length > 400, "long-take prompts may run past 400 characters");
assert.equal(parseDramaScript(longRaw, 1).scenes[0].plannedSeconds, DRAMA_SECONDS.planMax, "normal scenes are capped");

// ── 利潤：扣掉金流手續費後，每個收費項目至少是成本的 2.5 倍 ──
const econ = unitEconomics();
const KNOWN_LOW = new Set(["寫真 1 張（帶滿 10 張參考圖）", "影片 Kling 4.0 720p 5 秒", "影片 Seedance 2.5 720p 5 秒", "影片 Seedance 2.5 1080p 5 秒",
  // HappyWan 6／12 積分約成本 1.92 倍：老闆 2026-12-28 決定
  "影片 HappyWan 720p 5 秒", "影片 HappyWan 1080p 5 秒"]);
const low: string[] = [];
for (const r of econ.rows) {
  const x = r.revenueUsd / r.costUsd;
  if (KNOWN_LOW.has(r.name)) { console.log(`  （舊價格，待老闆決定）${r.name}：${x.toFixed(2)} 倍`); continue; }
  console.log(`  ${r.name}：${x.toFixed(2)} 倍`);
  if (x < 2.5) low.push(`${r.name} ${x.toFixed(2)}×`);
}
assert.deepEqual(low, [], `prices below 2.5× cost: ${low.join(", ")}`);

console.log("ugc finish: all good");
