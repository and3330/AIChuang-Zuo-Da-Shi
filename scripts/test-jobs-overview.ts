// 第二批其餘項目（不連資料庫）：
//   B3 UGC 完片的工作紀錄、B5 漫劇卡住定時放開、B6 失敗的段落自動再試、B9 作品庫的進行中總覽。
//   npx tsx scripts/test-jobs-overview.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { vaultJobs } from "../server/vault";
import { ugcJobDetails, ugcJobView, UGC_FINISH_FAILED, UGC_FINISH_TYPE } from "../server/ugcFinishJob";
import { clipWorthRetry } from "../server/generationFailure";
import { sweepStuckJobs, STUCK_DRAMA_MS, type StuckStore } from "../server/stuckJobs";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms);
const HOUR = 3600_000;

// ── B9 進行中總覽 ──
const img = (o: any) => ({ id: "i", status: "completed", type: "text-to-image", batchId: null, prompt: "一隻貓", errorMessage: null, createdAt: ago(HOUR), updatedAt: ago(HOUR), sensitive: false, ...o });
const vid = (o: any) => ({ id: "v", status: "completed", type: "image-to-video", prompt: "海邊", errorMessage: null, createdAt: ago(HOUR), updatedAt: ago(HOUR), ...o });
const jobs = vaultJobs([
  img({ id: "i-done" }),
  img({ id: "i-run", status: "processing", createdAt: ago(60_000) }),
  img({ id: "i-set", status: "pending", batchId: "b1", createdAt: ago(120_000) }),
  img({ id: "i-adult", status: "processing", sensitive: true, prompt: "不該出現的描述", createdAt: ago(180_000) }),
  img({ id: "i-fail", status: "failed", type: "edit", errorMessage: "圖片生成失敗，積分已退回，請稍後再試。", updatedAt: ago(2 * HOUR) }),
  img({ id: "i-old-fail", status: "failed", updatedAt: ago(72 * HOUR), createdAt: ago(72 * HOUR) }),
  img({ id: "i-deleted", status: "deleted" }),
], [
  vid({ id: "v-run", status: "processing", type: "digital-human", createdAt: ago(30_000) }),
  vid({ id: "v-ugc", status: "processing", type: UGC_FINISH_TYPE, createdAt: ago(240_000) }),
  vid({ id: "v-fail", status: "failed", type: "finished-video", errorMessage: "Error: provider 500 internal", updatedAt: ago(HOUR) }),
], NOW);
assert.deepEqual(jobs.running.map(j => j.id), ["v-run", "i-run", "i-set", "i-adult", "v-ugc"], "還在做的，新的在上面");
assert.deepEqual(jobs.running.map(j => j.source), ["avatar", "image", "photoset", "image", "ugc"]);
assert.equal(jobs.running.find(j => j.id === "i-adult")!.prompt, "", "成人內容的描述不列出來");
assert.deepEqual(jobs.failed.map(j => j.id).sort(), ["i-fail", "v-fail"], "只列最近 48 小時沒做成功的");
assert.equal(jobs.failed.find(j => j.id === "i-fail")!.message, "圖片生成失敗，積分已退回，請稍後再試。");
assert.equal(jobs.failed.find(j => j.id === "v-fail")!.message, undefined, "供應商的英文原文不給客人看");
assert.equal(vaultJobs(Array.from({ length: 50 }, (_, k) => img({ id: `r${k}`, status: "processing" })), [], NOW).running.length, 30, "最多列 30 筆");

// ── B3 UGC 完片紀錄 ──
const cdn = (u: string | null | undefined) => u;
const base = { id: "j1", userId: "u1", type: UGC_FINISH_TYPE, status: "processing" };
assert.deepEqual(ugcJobView(base, cdn), { status: "running", step: "後製中" });
assert.deepEqual(ugcJobView({ ...base, status: "failed", errorMessage: null }, cdn), { status: "failed", step: "", error: UGC_FINISH_FAILED });
const details = ugcJobDetails({ coverUrl: "https://x.b-cdn.net/c.png", qa: [{ id: "a" } as any], qaMarkdown: "# 報告", duration: 14.6 });
const done = ugcJobView({ ...base, status: "completed", bunnyVideoUrl: "https://x.b-cdn.net/v.mp4", taskId: details, creditsUsed: 7, duration: 15 }, cdn)!;
assert.equal(done.status, "completed");
assert.deepEqual(done.result, { videoUrl: "https://x.b-cdn.net/v.mp4", coverUrl: "https://x.b-cdn.net/c.png", duration: 14.6, qa: [{ id: "a" }], qaMarkdown: "# 報告", creditCost: 7 });
const bare = ugcJobView({ ...base, status: "completed", bunnyVideoUrl: "https://x.b-cdn.net/v.mp4", taskId: "不是 JSON", creditsUsed: 0, duration: 15 }, cdn)!;
assert.deepEqual(bare.result, { videoUrl: "https://x.b-cdn.net/v.mp4", coverUrl: null, duration: 15, qa: [], qaMarkdown: "", creditCost: 0 }, "附帶資料壞了也要能開");
assert.equal(ugcJobView({ ...base, type: "image-to-video" }, cdn), null, "別種影片不能當成完片工作讀");
assert.equal(ugcJobView({ ...base, status: "deleted" }, cdn), null);
assert.equal(ugcJobView({ ...base, status: "completed" }, cdn), null, "沒有影片網址就不算做好");
assert.equal(ugcJobView(undefined, cdn), null);

// ── B6 失敗的段落要不要自動再試 ──
assert.equal(clipWorthRetry("影片生成逾時，請稍後再試"), true);
assert.equal(clipWorthRetry("provider 500 internal error"), true);
assert.equal(clipWorthRetry(""), true);
assert.equal(clipWorthRetry("參考圖片可能是名人或有版權的角色，被生成服務擋下，請更換圖片後重試"), false);
assert.equal(clipWorthRetry("提示詞包含敏感內容被系統攔截，請修改用詞後重試"), false);
assert.equal(clipWorthRetry("請求參數錯誤，請檢查輸入內容"), false);

// ── B5 漫劇卡住：定時檢查會叫到，而且用 90 分鐘前當界線；出錯不影響其他項目 ──
const empty: StuckStore = {
  listStuckImages: async () => [], listStuckVideos: async () => [], listStuckStories: async () => [],
  failImage: async () => false, failVideo: async () => false, failStory: async () => false,
  saveStoryScenes: async () => false, addCredits: async () => undefined, sceneCost: 2,
};
let asked: Date | null = null;
const swept = await sweepStuckJobs({ ...empty, releaseStalledDramas: async before => { asked = before; return 3; } }, NOW);
assert.equal(swept.dramas, 3);
assert.equal(asked!.getTime(), NOW - STUCK_DRAMA_MS);
assert.equal((await sweepStuckJobs(empty, NOW)).dramas, 0, "沒接漫劇也能跑");
assert.equal((await sweepStuckJobs({ ...empty, releaseStalledDramas: async () => { throw new Error("db down"); } }, NOW)).dramas, 0);

// ── 原始碼守門 ──
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const routes = read("server/routes.ts");
const index = read("server/index.ts");
const drama = read("server/dramaSimple.ts");
const storageSrc = read("server/storage.ts");
assert.ok(index.includes("releaseStalledDramas"), "定時檢查要接上漫劇");
assert.ok(drama.includes("export async function releaseStalledEpisodes(before: Date)"));
assert.ok(drama.includes("lt(dramaEpisodes.updatedAt, new Date(Date.now() - limitMs))"), "放開漫劇要用時間當條件，才不會退兩次");
assert.ok(routes.includes("clipWorthRetry(sc[i].videoError)"), "整集動畫要自動重試失敗的段落");
assert.ok(routes.includes("type: UGC_FINISH_TYPE"), "UGC 完片要存成資料庫紀錄");
assert.ok(routes.includes("failVideoGenerationAndRefund(jobId, UGC_FINISH_FAILED, 0)"), "UGC 完片失敗要走有防重複的退款");
assert.ok(!routes.includes("UGC 完片後製失敗退還"), "UGC 完片不可以再用沒有防重複的退款");
assert.ok(routes.indexOf('status: "completed", bunnyVideoUrl: result.videoUrl') < routes.indexOf("UGC 完片未用到的部分退還"), "先存好紀錄再退差額");
assert.ok(storageSrc.includes('updated.type === "ugc-finish"'), "免費的完片失敗不可以照秒數退款");
assert.ok(read("server/vault.ts").includes('app.get("/api/vault/jobs", requireAuth'), "進行中總覽要登入才看得到");

console.log("test-jobs-overview: ok");
