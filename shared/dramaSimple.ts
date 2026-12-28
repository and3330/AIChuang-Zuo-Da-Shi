// 漫劇簡單模式（/drama）：說故事 → 選演員 → 看漫畫 → 出影片。
// 前後端共用的規則：現在走到哪一步、演員名單、換演員要改哪些幕、整集要多少積分。
// 資料還是同一份 drama_projects／drama_episodes，進階模式（/drama/pro）打得開同一部作品。
import type { DramaLock, DramaScene } from "./schema";
import { DRAMA_MUSIC_COST, IMAGE_COST, TEXT_IMAGE_COST } from "./pricing";
import { dramaFinishCost, dramaSceneSeconds, dramaVideoCost } from "./dramaMotion";
import { DRAMA_VOICE_COST, dramaSceneVoice, isDramaVoice, needsDramaVoice } from "./dramaVoices";

/** 一整集的格數：短、一般、長。 */
export const SIMPLE_PANELS = [4, 6, 8] as const;
export const SIMPLE_PITCH_MAX = 30000;
/** 超過這個字數就當成小說：先濃縮成一集，不走「三種拍法」。 */
export const SIMPLE_NOVEL_CHARS = 2000;
/** 請 AI 畫一位演員的價格，跟文字生圖一樣。 */
export const PORTRAIT_COST = TEXT_IMAGE_COST;

export const DRAMA_STYLES = [
  { id: "manhwa", lock: "彩色條漫插畫, 乾淨俐落線條, 柔和漸層上色, 電影感打光, 細緻五官" },
  { id: "anime", lock: "日系動畫風, 賽璐璐上色, 清晰線稿, 明亮通透光線, 細膩背景" },
  { id: "real", lock: "真人電影劇照, 自然膚質, 淺景深, 柔和自然光, 電影色調" },
  { id: "cute3d", lock: "3D 動畫電影風, 圓潤造型, 柔軟材質, 溫暖光線, 色彩飽滿" },
] as const;
export type DramaStyleId = typeof DRAMA_STYLES[number]["id"];

export function dramaStyleLock(id: unknown): string | null {
  return DRAMA_STYLES.find(s => s.id === id)?.lock ?? null;
}
/** 這一集現在是哪一種畫風（AI 自己寫的畫風回傳 null）。 */
export function dramaStyleOf(scenes: DramaScene[]): DramaStyleId | null {
  const lock = scenes.flatMap(s => s.locks ?? []).find(l => l.id === "G1")?.lock;
  return DRAMA_STYLES.find(s => s.lock === lock)?.id ?? null;
}

export type CastMember = { id: string; name: string; look: string; voice: string };

/** 這一集的演員，S1、S2… 依編號排；S1＝角色 A、S2＝角色 B，其他沒有參考圖。 */
export function dramaCast(scenes: DramaScene[]): CastMember[] {
  const seen = new Map<string, CastMember>();
  for (const l of scenes.flatMap(s => s.locks ?? [])) {
    if (!/^S\d/.test(l.id) || seen.has(l.id)) continue;
    seen.set(l.id, { id: l.id, name: l.name, look: l.lock, voice: dramaSceneVoice({ locks: [l] }) });
  }
  return Array.from(seen.values()).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

const VIDEO_FIELDS = ["videoUrl", "videoBunnyUrl", "videoError", "videoDuration", "videoResolution", "videoDraftId", "videoTake", "sfxUrl", "sfxFor"] as const;

/** 畫面要換了：舊的動態提示詞和影片都對不上，一起清掉。 */
export function clearSceneVideo(scene: DramaScene): DramaScene {
  const next: any = { ...scene, videoStatus: "pending" };
  delete next.videoPrompt;
  for (const k of VIDEO_FIELDS) delete next[k];
  return next;
}

export type CastChange = {
  id: string; name?: string; look?: string; voice?: string;
  /** 換了參考照片：長相的字沒變也要重畫。 */
  newPhoto?: boolean;
};

/**
 * 改一位演員或整集畫風。固定外觀在每一幕都要一字不差，所以用到的幕一起改；
 * 已經畫好的幕會標成要重畫（只改名字或聲音不用重畫）。
 */
export function applyCast(scenes: DramaScene[], change: CastChange | null, styleLock?: string | null): { scenes: DramaScene[]; redraw: number } {
  let redraw = 0;
  const next = scenes.map(scene => {
    let looksChanged = false;
    let locks: DramaLock[] = (scene.locks ?? []).map(l => {
      if (change && l.id === change.id) {
        const look = change.look?.trim() || l.lock;
        if (look !== l.lock || change.newPhoto) looksChanged = true;
        return { ...l, name: change.name?.trim() || l.name, lock: look, ...(isDramaVoice(change.voice) ? { voice: change.voice } : {}) };
      }
      if (styleLock && l.id === "G1") {
        if (l.lock !== styleLock) looksChanged = true;
        return { ...l, lock: styleLock };
      }
      return l;
    });
    if (styleLock && !locks.some(l => l.id === "G1")) {
      locks = [...locks, { id: "G1", name: "畫風", lock: styleLock }];
      looksChanged = true;
    }
    const base: DramaScene = { ...scene, ...(locks.length ? { locks } : {}) };
    if (!looksChanged) return base;
    if (scene.imageStatus === "completed") redraw++;
    return { ...clearSceneVideo(base), imageStatus: "pending" as const };
  });
  return { scenes: next, redraw };
}

/** 有列出固定外觀的幕，角色 A／B 出不出場以名單為準（之後放了照片，才不會每一格都塞進兩張臉）。 */
export function castFlagsFromLocks(scenes: DramaScene[]): DramaScene[] {
  return scenes.map(s => {
    const ids = (s.locks ?? []).map(l => l.id);
    return ids.length ? { ...s, useCharA: ids.includes("S1"), useCharB: ids.includes("S2") } : s;
  });
}

/** 這麼久沒有任何進度＝伺服器中途重啟過（單支影片最多等 20 分鐘）。 */
export const STALL_MS = 45 * 60 * 1000;

/**
 * 卡在「製作中」的作品：把卡住的幕放開，並算出已經收了、但沒做出來的積分。
 * 沒有東西卡住就回傳 null。
 */
export function releaseStalled(ep: StageEpisode, scenes: DramaScene[]): { scenes: DramaScene[]; credits: number } | null {
  let credits = 0;
  let stuck = ep.status === "scripting" || ep.compiledStatus === "compiling" || !!ep.animateAllInProgress;
  const next = scenes.map(s => {
    let out: any = s;
    if (s.bgmStatus === "generating") {
      // 配樂做到一半就中斷：退回配樂的積分
      stuck = true; credits += DRAMA_MUSIC_COST;
      out = { ...out, bgmStatus: "failed" };
    }
    if (s.imageStatus === "generating") {
      stuck = true; credits += IMAGE_COST;
      out = { ...out, imageStatus: "failed" };
    }
    if (s.videoStatus === "generating") {
      stuck = true;
      const old = s as any;
      const upgrading = !!old.videoDraftId && old.videoResolution === "draft" && !!sceneVideo(s);
      const seconds = Number(s.videoDuration) || dramaSceneSeconds(s);
      credits += upgrading ? dramaFinishCost(Math.max(3, seconds)) : dramaVideoCost(seconds, old.videoResolution ?? "720p");
      out = { ...out, videoStatus: sceneVideo(s) ? "completed" : "failed" };
    }
    return out as DramaScene;
  });
  return stuck ? { scenes: next, credits } : null;
}

export const sceneImage = (s: DramaScene): string | null => s.bunnyUrl || s.imageUrl || null;
export const sceneVideo = (s: DramaScene): string | null => s.videoBunnyUrl || s.videoUrl || null;

export type SimpleStage = "writing" | "failed" | "cast" | "comic" | "video" | "done";
type StageEpisode = {
  status?: string | null; compiledStatus?: string | null; compiledVideoUrl?: string | null; animateAllInProgress?: boolean | null;
};

/** 作品現在走到哪一步（重新打開作品時就停在這裡）。 */
export function simpleStage(ep: StageEpisode, scenes: DramaScene[]): SimpleStage {
  if (ep.status === "scripting") return "writing";
  if (scenes.length === 0) return "failed";
  const drawing = scenes.some(s => s.imageStatus === "generating");
  if (drawing) return "comic";
  if (scenes.every(s => !sceneImage(s))) return "cast";
  if (scenes.some(s => s.imageStatus !== "completed")) return "comic";
  if (ep.animateAllInProgress || ep.compiledStatus === "compiling") return "video";
  if (scenes.every(sceneVideo) && ep.compiledStatus === "completed" && ep.compiledVideoUrl) return "done";
  return scenes.some(s => sceneVideo(s) || s.videoStatus === "generating") ? "video" : "comic";
}

/** 先試哪一格：優先挑有台詞的，才看得出說話的樣子。 */
export function trialScene(scenes: DramaScene[]): number {
  return Math.max(0, scenes.findIndex(s => s.dialogue?.trim()));
}

/** 還要畫幾格、多少積分。 */
export function drawQuote(scenes: DramaScene[]): { panels: number; credits: number } {
  const panels = scenes.filter(s => s.imageStatus !== "completed").length;
  return { panels, credits: panels * IMAGE_COST };
}

/** 做完整集還要多少積分：沒有動畫的幕 ＋ 還沒配音的台詞。接片與字幕不收費。 */
export function filmQuote(scenes: DramaScene[]): { clips: number; seconds: number; videoCredits: number; lines: number; credits: number; totalSeconds: number } {
  const missing = scenes.filter(s => !sceneVideo(s));
  const seconds = missing.reduce((t, s) => t + dramaSceneSeconds(s), 0);
  const videoCredits = missing.reduce((t, s) => t + dramaVideoCost(dramaSceneSeconds(s), "720p"), 0);
  const lines = scenes.filter(needsDramaVoice).length;
  return {
    clips: missing.length, seconds, videoCredits, lines,
    credits: videoCredits + lines * DRAMA_VOICE_COST,
    totalSeconds: scenes.reduce((t, s) => t + (sceneVideo(s) && s.videoDuration ? s.videoDuration : dramaSceneSeconds(s)), 0),
  };
}
