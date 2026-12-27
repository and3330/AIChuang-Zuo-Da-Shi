// 卡住的工作：太久沒動靜就標成失敗並退款（不連資料庫）。
//   npx tsx scripts/test-stuck-jobs.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isStuck, videoStuckLimit, sweepStuckJobs, type StuckStore,
  STUCK_IMAGE_MS, STUCK_VIDEO_MS, STUCK_SOLO_VIDEO_MS, STUCK_STORY_MS,
  STUCK_IMAGE_MESSAGE, STUCK_VIDEO_MESSAGE, STUCK_STORY_MESSAGE,
} from "../server/stuckJobs";
import { videoFailureMessage, VIDEO_COPYRIGHT_REFUNDED, VIDEO_CONTENT_REFUNDED, VIDEO_TIMEOUT_REFUNDED, VIDEO_FAILED_REFUNDED } from "../server/generationFailure";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms);
const MIN = 60_000;

// 判斷卡住：看最後一次更新；沒有時間可看就不動它。
assert.equal(isStuck({ updatedAt: ago(46 * MIN) }, STUCK_SOLO_VIDEO_MS, NOW), true);
assert.equal(isStuck({ updatedAt: ago(44 * MIN) }, STUCK_SOLO_VIDEO_MS, NOW), false);
assert.equal(isStuck({ createdAt: ago(46 * MIN).toISOString() }, STUCK_SOLO_VIDEO_MS, NOW), true);
assert.equal(isStuck({ createdAt: ago(200 * MIN), updatedAt: ago(5 * MIN) }, STUCK_SOLO_VIDEO_MS, NOW), false);
assert.equal(isStuck({}, STUCK_SOLO_VIDEO_MS, NOW), false);
assert.equal(videoStuckLimit("digital-human"), STUCK_SOLO_VIDEO_MS);
assert.equal(videoStuckLimit("finished-video"), STUCK_SOLO_VIDEO_MS);
assert.equal(videoStuckLimit("ugc-finish"), STUCK_SOLO_VIDEO_MS);
assert.equal(videoStuckLimit("image-to-video"), STUCK_VIDEO_MS);
assert.ok(STUCK_VIDEO_MS > 60 * MIN, "一般影片含重試可能等到一小時，不能太早收掉");

type Row = { id: string; status: string; updatedAt: Date; type?: string; userId?: string; title?: string; scenes?: string };
function fake(images: Row[], videos: Row[], stories: Row[]) {
  const refunds: string[] = [];
  const failed: string[] = [];
  const inFlight = (r: Row) => r.status === "pending" || r.status === "processing";
  const fail = (rows: Row[], kind: string) => async (id: string, message: string) => {
    const r = rows.find(x => x.id === id)!;
    if (r.status === "failed" || r.status === "completed") return false;
    r.status = "failed"; r.updatedAt = new Date(NOW);
    failed.push(`${kind}:${id}:${message}`);
    return true;
  };
  const store: StuckStore = {
    listStuckImages: async before => images.filter(r => inFlight(r) && r.updatedAt < before),
    listStuckVideos: async before => videos.filter(r => inFlight(r) && r.updatedAt < before).map(r => ({ id: r.id, type: r.type ?? null, updatedAt: r.updatedAt })),
    listStuckStories: async before => stories
      .filter(r => (r.status === "pending" || r.status === "generating" || r.scenes!.includes('"status":"generating"')) && r.updatedAt < before)
      .map(r => ({ id: r.id, userId: r.userId!, title: r.title!, status: r.status, scenes: r.scenes! })),
    failImage: fail(images, "image"),
    failVideo: fail(videos, "video"),
    failStory: fail(stories, "story"),
    saveStoryScenes: async (id, before, scenes) => {
      const r = stories.find(x => x.id === id)!;
      if (!(r.updatedAt < before)) return false;
      r.scenes = scenes; r.updatedAt = new Date(NOW);
      return true;
    },
    addCredits: async (userId, amount, description) => { refunds.push(`${userId}+${amount} ${description}`); },
    sceneCost: 3,
  };
  return { store, refunds, failed };
}
const scenes = (...s: string[]) => JSON.stringify(s.map((status, i) => ({ id: `scene_${i}`, status })));

const images: Row[] = [
  { id: "i-old", status: "processing", updatedAt: ago(STUCK_IMAGE_MS + MIN) },
  { id: "i-new", status: "processing", updatedAt: ago(5 * MIN) },
  { id: "i-done", status: "completed", updatedAt: ago(500 * MIN) },
];
const videos: Row[] = [
  { id: "v-avatar", status: "processing", type: "digital-human", updatedAt: ago(50 * MIN) },
  { id: "v-normal-50", status: "processing", type: "image-to-video", updatedAt: ago(50 * MIN) },
  { id: "v-normal-old", status: "pending", type: "text-to-video", updatedAt: ago(STUCK_VIDEO_MS + MIN) },
  { id: "v-finish-new", status: "processing", type: "finished-video", updatedAt: ago(10 * MIN) },
];
const stories: Row[] = [
  { id: "s-whole", status: "generating", userId: "u1", title: "甲", scenes: scenes("completed", "generating"), updatedAt: ago(STUCK_STORY_MS + MIN) },
  { id: "s-scene", status: "completed", userId: "u2", title: "乙", scenes: scenes("generating", "completed", "generating"), updatedAt: ago(STUCK_STORY_MS + MIN) },
  { id: "s-oldfail", status: "failed", userId: "u3", title: "丙", scenes: scenes("generating"), updatedAt: ago(STUCK_STORY_MS + MIN) },
  { id: "s-active", status: "generating", userId: "u4", title: "丁", scenes: scenes("generating"), updatedAt: ago(2 * MIN) },
];

const f = fake(images, videos, stories);
const first = await sweepStuckJobs(f.store, NOW);
assert.deepEqual(first, { images: 1, videos: 2, stories: 1, scenes: 2, dramas: 0 });
assert.deepEqual(f.failed.sort(), [
  `image:i-old:${STUCK_IMAGE_MESSAGE}`,
  `story:s-whole:${STUCK_STORY_MESSAGE}`,
  `video:v-avatar:${STUCK_VIDEO_MESSAGE}`,
  `video:v-normal-old:${STUCK_VIDEO_MESSAGE}`,
].sort());
// 還在正常時間內的不能動。
assert.equal(images[1].status, "processing");
assert.equal(videos[1].status, "processing");
assert.equal(videos[3].status, "processing");
assert.equal(stories[3].status, "generating");
// 整個故事失敗：卡住的幕一起收掉，但不另外退單幕的錢（整筆已退）。
assert.ok(!stories[0].scenes!.includes("generating"));
// 做完的故事裡卡住的幕：照幕數退「重畫一幕」的錢。
assert.ok(!stories[1].scenes!.includes("generating"));
// 早就失敗的故事：只把幕收掉，不退錢（當時整筆退過）。
assert.ok(!stories[2].scenes!.includes("generating"));
assert.equal(f.refunds.length, 1);
assert.ok(f.refunds[0].startsWith("u2+6 "), f.refunds[0]);

// 再跑一次不會重複退款。
const second = await sweepStuckJobs(f.store, NOW + 11 * MIN);
assert.deepEqual(second, { images: 0, videos: 0, stories: 0, scenes: 0, dramas: 0 });
assert.equal(f.refunds.length, 1);

// 一筆出錯不影響其他筆。
const g = fake([{ id: "a", status: "processing", updatedAt: ago(100 * MIN) }, { id: "b", status: "processing", updatedAt: ago(100 * MIN) }], [], []);
const realFail = g.store.failImage;
g.store.failImage = async (id, m) => { if (id === "a") throw new Error("db down"); return realFail(id, m); };
const quiet = console.error; console.error = () => {};
const third = await sweepStuckJobs(g.store, NOW);
console.error = quiet;
assert.equal(third.images, 1);

// 影片失敗訊息：不把供應商的英文原文給客人看。
assert.equal(videoFailureMessage("Input may be related to copyright restrictions and was blocked by the provider policy."), VIDEO_COPYRIGHT_REFUNDED);
assert.equal(videoFailureMessage("content moderation: sensitive"), VIDEO_CONTENT_REFUNDED);
assert.equal(videoFailureMessage("AtlasCloud 任務輪詢逾時 (last status: processing)"), VIDEO_TIMEOUT_REFUNDED);
assert.equal(videoFailureMessage("ECONNRESET socket hang up"), VIDEO_FAILED_REFUNDED);
assert.equal(videoFailureMessage(undefined), VIDEO_FAILED_REFUNDED);

// 程式守門。
const read = (p: string) => readFileSync(p, "utf8");
const index = read("server/index.ts");
assert.ok(index.includes("startStuckJobSweep("), "啟動時要開始定時清理");
assert.ok(!index.includes("getAllStoryGenerations"), "啟動時不可以把所有進行中的故事直接標成失敗");
const routes = read("server/routes.ts");
assert.ok(!/failVideoGenerationAndRefund\([^)]*error\.message[^)]*\)/s.test(routes.replace(/videoFailureMessage\([^)]*\)/g, "MSG")), "影片失敗不可以把原始錯誤寫給客人看");
for (const file of ["server/avatarVideo.ts", "server/finishedVideo.ts"]) {
  assert.ok(read(file).includes("isStuck(r, STUCK_SOLO_VIDEO_MS)"), `${file} 卡住的舊工作不可以把客人鎖住`);
}
const storageSrc = read("server/storage.ts");
assert.ok(/storyGenerations\.status\} NOT IN \('failed', 'completed'\)/.test(storageSrc), "完成的故事不可以再整筆退款");

console.log("test-stuck-jobs: ok");
