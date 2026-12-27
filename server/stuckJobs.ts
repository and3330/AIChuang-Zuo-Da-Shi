// 卡住的工作：伺服器重啟或當掉後，進行中的工作沒有人接手，積分被扣住、畫面一直轉圈。
// 這裡定時找出「太久沒有動靜」的工作，標成失敗並退回積分。
// 只看時間，不看是哪一台機器在做：正式站是多台機器，啟動時不能把別台正在做的工作標成失敗。

/** 圖片：正常幾分鐘內完成，含版權誤擋重試也不會超過這個時間。 */
export const STUCK_IMAGE_MS = 45 * 60 * 1000;
/** 一般影片：供應商最久等 20 分鐘，含重試。 */
export const STUCK_VIDEO_MS = 90 * 60 * 1000;
/** 數字人、成片：一次只能做一支，卡住會把客人鎖在外面，所以放得比較短。 */
export const STUCK_SOLO_VIDEO_MS = 45 * 60 * 1000;
/** 舊版故事：每做完一幕都會更新紀錄，這麼久沒更新就是停了。 */
export const STUCK_STORY_MS = 60 * 60 * 1000;
export const SWEEP_EVERY_MS = 10 * 60 * 1000;

export const STUCK_IMAGE_MESSAGE = "圖片製作中斷了，積分已退回，請再試一次。";
export const STUCK_VIDEO_MESSAGE = "影片製作中斷了，積分已退回，請再試一次。";
export const STUCK_STORY_MESSAGE = "故事製作中斷了，積分已退回，請再試一次。";

/** 漫劇：一幕影片含重試最久可能超過一小時沒有寫回紀錄，放寬一點免得把還在做的收掉。 */
export const STUCK_DRAMA_MS = 90 * 60 * 1000;

const SOLO_VIDEO_TYPES = new Set(["digital-human", "finished-video", "ugc-finish"]);

type Stamp = Date | string | null | undefined;
const time = (v: Stamp): number => (v ? new Date(v).getTime() : NaN);

/** 這筆紀錄最後一次有動靜，是不是已經超過 limitMs。沒有時間可看就當作還沒超過。 */
export function isStuck(row: { updatedAt?: Stamp; createdAt?: Stamp }, limitMs: number, now = Date.now()): boolean {
  const last = time(row.updatedAt) || time(row.createdAt);
  return Number.isFinite(last) && now - last > limitMs;
}

/** 影片依種類用不同的時間。 */
export function videoStuckLimit(type: string | null | undefined): number {
  return SOLO_VIDEO_TYPES.has(type || "") ? STUCK_SOLO_VIDEO_MS : STUCK_VIDEO_MS;
}

export type StuckStory = { id: string; userId: string; title: string; status: string; scenes: string };

export interface StuckStore {
  /** 還在進行中、而且在 before 之前就沒有動靜的紀錄。 */
  listStuckImages(before: Date): Promise<Array<{ id: string }>>;
  listStuckVideos(before: Date): Promise<Array<{ id: string; type: string | null; updatedAt?: Stamp; createdAt?: Stamp }>>;
  listStuckStories(before: Date): Promise<StuckStory[]>;
  /** 標成失敗並退款；已經結束的紀錄回傳 false，不會退兩次。 */
  failImage(id: string, message: string): Promise<boolean>;
  failVideo(id: string, message: string): Promise<boolean>;
  failStory(id: string, message: string): Promise<boolean>;
  /** 只有在 before 之後都沒人動過這筆故事時才寫入；寫入成功回傳 true。 */
  saveStoryScenes(id: string, before: Date, scenes: string): Promise<boolean>;
  addCredits(userId: string, amount: number, description: string): Promise<unknown>;
  /** 故事重畫一幕扣的積分。 */
  sceneCost: number;
  /** 漫劇：把 before 之前就沒有動靜、還卡在製作中的集數放開並退款，回傳放開幾集。沒接就不處理。 */
  releaseStalledDramas?(before: Date): Promise<number>;
}

export type SweepResult = { images: number; videos: number; stories: number; scenes: number; dramas: number };

function failStuckScenes(json: string): { scenes: string; count: number } | null {
  try {
    const scenes = JSON.parse(json);
    if (!Array.isArray(scenes)) return null;
    let count = 0;
    for (const s of scenes) if (s && s.status === "generating") { s.status = "failed"; count += 1; }
    return count > 0 ? { scenes: JSON.stringify(scenes), count } : null;
  } catch { return null; }
}

/** 找出卡住的工作，標成失敗並退款。單筆出錯不影響其他筆。 */
export async function sweepStuckJobs(store: StuckStore, now = Date.now()): Promise<SweepResult> {
  const result: SweepResult = { images: 0, videos: 0, stories: 0, scenes: 0, dramas: 0 };
  const guard = async (label: string, run: () => Promise<void>) => {
    try { await run(); } catch (e) { console.error(`[StuckJobs] ${label} failed:`, e instanceof Error ? e.message : e); }
  };

  await guard("images", async () => {
    for (const row of await store.listStuckImages(new Date(now - STUCK_IMAGE_MS))) {
      await guard(`image ${row.id}`, async () => { if (await store.failImage(row.id, STUCK_IMAGE_MESSAGE)) result.images += 1; });
    }
  });

  await guard("videos", async () => {
    // 先用較短的時間撈，再依種類判斷。
    for (const row of await store.listStuckVideos(new Date(now - STUCK_SOLO_VIDEO_MS))) {
      if (!isStuck(row, videoStuckLimit(row.type), now)) continue;
      await guard(`video ${row.id}`, async () => { if (await store.failVideo(row.id, STUCK_VIDEO_MESSAGE)) result.videos += 1; });
    }
  });

  await guard("stories", async () => {
    const before = new Date(now - STUCK_STORY_MS);
    for (const story of await store.listStuckStories(before)) {
      await guard(`story ${story.id}`, async () => {
        const stuck = failStuckScenes(story.scenes);
        if (story.status === "pending" || story.status === "generating") {
          // 整個故事沒做完：退整筆，並把還在「生成中」的幕一起收掉。
          if (!(await store.failStory(story.id, STUCK_STORY_MESSAGE))) return;
          result.stories += 1;
          if (stuck) await store.saveStoryScenes(story.id, new Date(now + 60_000), stuck.scenes);
          return;
        }
        if (!stuck) return;
        if (!(await store.saveStoryScenes(story.id, before, stuck.scenes))) return;
        // 只有做完的故事，卡住的幕才是「重畫一幕」扣的錢；失敗的故事已經整筆退過。
        if (story.status !== "completed") return;
        result.scenes += stuck.count;
        const amount = stuck.count * store.sceneCost;
        if (amount > 0) await store.addCredits(story.userId, amount, `故事「${story.title}」重畫中斷，退還 ${amount} 積分`);
      });
    }
  });

  await guard("dramas", async () => {
    if (store.releaseStalledDramas) result.dramas = await store.releaseStalledDramas(new Date(now - STUCK_DRAMA_MS));
  });

  return result;
}

/** 啟動時跑一次，之後定時跑。 */
export function startStuckJobSweep(store: StuckStore, log: (message: string) => void = console.log): NodeJS.Timeout {
  const run = () => {
    sweepStuckJobs(store).then(r => {
      if (r.images + r.videos + r.stories + r.scenes + r.dramas > 0) {
        log(`♻️  卡住的工作已退款：圖片 ${r.images}、影片 ${r.videos}、故事 ${r.stories}、故事單幕 ${r.scenes}、漫劇 ${r.dramas} 集`);
      }
    }).catch(e => console.error("[StuckJobs] sweep failed:", e instanceof Error ? e.message : e));
  };
  run();
  const timer = setInterval(run, SWEEP_EVERY_MS);
  timer.unref();
  return timer;
}
