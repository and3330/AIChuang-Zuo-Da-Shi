/** UGC「人物自己開口說」與 HappyWan 模型：提示詞接台詞、模型對應、秒數範圍、價格。 */
import assert from "node:assert/strict";
import { ugcSpokenMotion, spokenLines } from "../shared/ugcSpeak";
import { VIDEO_MODELS, VIDEO_MODEL_KEYS, videoModelKey, videoCostPerSecond, clampVideoSeconds } from "../shared/pricing";
import { insertImageToVideoSchema } from "../shared/schema";
import { ugcSpeaks } from "../server/photoset";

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

console.log("test-ugc-speak: ok");
