/** UGC「人物自己開口說」與 HappyWan 模型：提示詞接台詞、模型對應、秒數範圍、價格。 */
import assert from "node:assert/strict";
import { ugcSpokenMotion, spokenLines, spokenChars, retimeMotion } from "../shared/ugcSpeak";
import { VIDEO_MODELS, VIDEO_MODEL_KEYS, videoModelKey, videoCostPerSecond, clampVideoSeconds } from "../shared/pricing";
import { insertImageToVideoSchema } from "../shared/schema";
import { ugcSpeaks, finishUgcPlan } from "../server/photoset";

const motion = "Style lock: vertical 9:16. Shot 1 (0–4s): same woman lifts cup. The product keeps its exact shape, color and label in every shot. No text overlay, no subtitles, no speech.";

// 沒有台詞：原樣
assert.equal(ugcSpokenMotion(motion, [{ start: 0, seconds: 4, text: "  " }]), motion);
assert.equal(spokenLines([{ start: 0, seconds: 4 }, { start: 4, seconds: 3, text: "「好喝」" }]).length, 1);

// 有台詞：拿掉 no speech、依序接上、引號清掉
const out = ugcSpokenMotion(motion, [
  { start: 0, seconds: 4, text: "這杯是世界冠軍拿鐵" },
  { start: 4, seconds: 3.5, text: "「喝一口就知道」\n真的" },
]);
assert.ok(!/no speech\./i.test(out.split("Dialogue:")[0]), "no speech removed from the motion");
assert.ok(out.includes("No text overlay, no subtitles."), "ending kept");
assert.ok(out.includes("0–4s：「這杯是世界冠軍拿鐵」"));
assert.ok(out.includes("4–7.5s：「喝一口就知道 真的」"));
assert.ok(out.indexOf("這杯是世界冠軍拿鐵") < out.indexOf("喝一口就知道"));
assert.ok(/lips in sync/.test(out) && /No other speech/.test(out));

// HappyWan 模型
assert.ok(VIDEO_MODEL_KEYS.includes("happywan"));
assert.equal(videoModelKey("happywan"), "happywan");
assert.equal(videoModelKey("alibaba/happywan/image-to-video"), "happywan");
assert.equal(videoModelKey("alibaba/wan-3.0/image-to-video"), "wan");
assert.equal(videoModelKey("kwaivgi/kling-v4.0/image-to-video"), "kling");
assert.equal(VIDEO_MODELS.happywan.maxSeconds, 45);
assert.equal(VIDEO_MODELS.happywan.audio, true);
assert.equal(clampVideoSeconds("happywan", 60), 45);
assert.equal(clampVideoSeconds("wan", 60), 30);
assert.equal(videoCostPerSecond("happywan", "720p"), 6);
assert.equal(videoCostPerSecond("happywan", "1080p"), 12);
assert.equal(insertImageToVideoSchema.parse({ type: "image-to-video", originalImageUrl: "x", prompt: "p", duration: 45, videoModel: "happywan" }).duration, 45);

// 只有會出聲音的模型才讓人物開口
assert.equal(ugcSpeaks({ speak: true, videoModel: "happywan" }), true);
assert.equal(ugcSpeaks({ speak: true, videoModel: "kling" }), false);
assert.equal(ugcSpeaks({ speak: false, videoModel: "happywan" }), false);
assert.equal(ugcSpeaks({ videoModel: "wan" }), false);

// 台詞字數不算標點；提示詞會要求說話時嘴不被擋住
assert.equal(spokenChars("這杯拿鐵，我每天都喝！"), 9);
assert.ok(/does not eat or drink/.test(out));

// 鏡頭秒數改成系統算好的（2026-12-29 實測：AI 寫到 12 秒，實際 15 秒）
const drifted = "Style lock: x. Shot 1 (0–3s, close-up): a. Shot 2 (3-5s, medium): b. Shot 3 (5–8 s, close-up): c. Shot 4 (8 to 12s, medium): d. No subtitles.";
assert.equal(
  retimeMotion(drifted, [4, 2.5, 4, 4.5]),
  "Style lock: x. Shot 1 (0–4s, close-up): a. Shot 2 (4–6.5s, medium): b. Shot 3 (6.5–10.5s, close-up): c. Shot 4 (10.5–15s, medium): d. No subtitles.",
);
// 鏡頭數對不上就不動
assert.equal(retimeMotion(drifted, [5, 5, 5]), drifted);

// 人物開口說：鏡頭秒數跟著台詞長短走，提示詞的秒數和鏡頭一致
const line = (narration: string, seconds: number) => ({ title: "鏡", prompt: "畫面", seconds, narration, subtitle: narration });
const spokenPlan = finishUgcPlan(
  { analysis: "", shots: [line("這杯拿鐵我真的每天早上都要來一杯", 3), line("點連結看看", 6), line("奶泡綿密到像在喝雲朵一樣真的不誇張", 3), line("香氣一打開整個廚房都是", 3)] },
  [{ shots: [1, 2, 3, 4], motion: drifted }],
  { totalSeconds: 15, videoModel: "happywan", speak: true },
);
const lens = spokenPlan.shots.map(s => s.seconds ?? 0);
assert.equal(lens.reduce((a, b) => a + b, 0), 15);
assert.ok(lens[1] < lens[0] && lens[1] < lens[2], "短台詞的鏡頭比較短");
assert.ok(lens[1] <= 2, "五個字不該佔到 6 秒");
assert.ok(spokenPlan.clips?.[0].motion.includes(`Shot 4 (${15 - lens[3]}–15s`));
// 不是開口說的模式，照 AI 給的秒數比例
const silent = finishUgcPlan(
  { analysis: "", shots: [line("這杯拿鐵我真的每天早上都要來一杯", 3), line("點連結看看", 6)] },
  [{ shots: [1, 2], motion: "m" }],
  { totalSeconds: 9, videoModel: "kling", speak: true },
);
assert.deepEqual(silent.shots.map(s => s.seconds), [3, 6]);

// 一鏡到底：送給影片模型的提示詞不留 Shot／cut to（實測會在鏡頭交界硬切、聲音停頓）
const oneTake = ugcSpokenMotion("Style lock: x. Shot 1 (0–4s, close-up): a. Shot 2 (4–8s, medium): hard cut to same woman. No subtitles, no speech.", [
  { start: 0, seconds: 4, text: "第一句" }, { start: 4, seconds: 4, text: "第二句" },
]);
assert.ok(!/\bShot \d/.test(oneTake) && !/cut to/.test(oneTake));
assert.ok(oneTake.includes("Beat 2 (4–8s, medium): camera moves to same woman"));
assert.ok(/One continuous unbroken take/.test(oneTake) && /never a stop/.test(oneTake));
// 沒有台詞時原樣不動
assert.equal(ugcSpokenMotion("Shot 1 (0–4s): a. hard cut to b.", []), "Shot 1 (0–4s): a. hard cut to b.");

console.log("test-ugc-speak: ok");
