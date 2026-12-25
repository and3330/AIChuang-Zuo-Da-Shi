// 漫劇編劇流程（伺服器端，三個入口共用）：
//   - 「AI 智慧腳本助手」寫目前這一集
//   - 「AI 規劃下一集」：整理前情 → 下一集劇情概念 → 寫腳本 → 存成新的一集
//   - 「從故事匯入」：故事 → 分集大綱 → 每集用同一套導演模式寫腳本
// 寫腳本時會把角色 A／B 的參考圖與畫風參考圖一起給 AI 看，固定外觀以參考圖為準；
// 前幾集的固定外觀（含配音聲線）與前情也會帶進來。只用 AtlasCloud 的 Seed 模型（文字）。

import { randomUUID } from "crypto";
import { ATLAS_SEED_MODEL, createAtlasSeedClient } from "./atlasSeed";
import { storage } from "./storage";
import { assertAllowedRemoteUrl } from "./ssrfGuard";
import type { ObjectStorageService } from "./objectStorage";
import type { DramaLock, DramaScene } from "@shared/schema";
import {
  dramaScriptPrompt, comicMinLines, parseDramaScript, dramaDirectionsPrompt, parseDramaDirections, storySoFarText,
  nextEpisodePrompt, parseNextEpisode, extractJson, type DramaCast, type DramaScript, type DramaDirection, type NextEpisodePlan,
} from "./dramaScript";

type Project = NonNullable<Awaited<ReturnType<typeof storage.getDramaProject>>>;
type Episode = NonNullable<Awaited<ReturnType<typeof storage.getDramaEpisode>>>;
/** Loads an object-storage path or an allowed CDN URL as a data URI (null when it can't). */
export type ImageLoader = (url: string) => Promise<string | null>;

/** Image loader for stored paths (object storage) and allow-listed CDN URLs. */
export function makeImageLoader(objectStorage: ObjectStorageService): ImageLoader {
  return async (url: string) => {
    try {
      if (!url) return null;
      if (url.startsWith("data:")) return url;
      if (url.startsWith("/objects/") || url.startsWith("/object-entities/")) {
        const file = await objectStorage.getObjectEntityFile(url);
        const chunks: Buffer[] = [];
        for await (const chunk of file.createReadStream()) chunks.push(Buffer.from(chunk));
        return `data:image/jpeg;base64,${Buffer.concat(chunks).toString("base64")}`;
      }
      const resp = await fetch(assertAllowedRemoteUrl(url).toString(), { redirect: "error" });
      if (!resp.ok) return null;
      return `data:image/jpeg;base64,${Buffer.from(await resp.arrayBuffer()).toString("base64")}`;
    } catch {
      return null;
    }
  };
}

const parseScenes = (ep: { scenes: string | null }): any[] => { try { return JSON.parse(ep.scenes || "[]"); } catch { return []; } };

export async function askSeed(text: string, images: string[] = [], maxTokens = 4000): Promise<string> {
  const content: any[] = [
    ...images.map(data => {
      const m = data.match(/^data:([^;]+);base64,(.*)$/);
      return m
        ? { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } }
        : { type: "image", source: { type: "url", url: data } };
    }),
    { type: "text", text },
  ];
  const msg = await createAtlasSeedClient().messages.create({ model: ATLAS_SEED_MODEL, max_tokens: maxTokens, messages: [{ role: "user", content }] });
  return msg.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
}

/** Other episodes of the project, oldest first (optionally only those before `beforeNumber`). */
async function otherEpisodes(projectId: string, exceptId?: string, beforeNumber?: number): Promise<Episode[]> {
  return (await storage.getDramaEpisodesByProject(projectId))
    .filter(ep => ep.id !== exceptId && (beforeNumber === undefined || (ep.episodeNumber ?? 0) < beforeNumber))
    .sort((a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0));
}

/** Locked assets already used in the project's other episodes (newest wins), voices included. */
export function seriesAssetsOf(episodes: Episode[]): DramaLock[] {
  const out: DramaLock[] = [];
  const seen = new Set<string>();
  for (const ep of episodes.slice().sort((a, b) => (b.episodeNumber ?? 0) - (a.episodeNumber ?? 0))) {
    for (const l of parseScenes(ep).flatMap((x: any) => (Array.isArray(x?.locks) ? x.locks : []))) {
      if (typeof l?.id !== "string" || typeof l?.lock !== "string" || seen.has(l.id)) continue;
      seen.add(l.id);
      out.push({ id: l.id, name: String(l.name ?? l.id).slice(0, 30), lock: l.lock.slice(0, 240), ...(typeof l.voice === "string" ? { voice: l.voice } : {}) });
    }
  }
  return out.slice(0, 16);
}

export function storySoFarOf(episodes: Episode[]): string {
  const withContent = episodes
    .map(ep => ({ episodeNumber: ep.episodeNumber ?? 0, title: ep.title, scenes: parseScenes(ep) }))
    .filter(ep => ep.scenes.some((s: any) => s?.description));
  return withContent.length ? storySoFarText(withContent) : "";
}

/** Reference images for the script AI: up to 2 of 角色 A, 2 of 角色 B, 1 style image. */
async function castImages(project: Project, load: ImageLoader): Promise<{ images: string[]; cast: DramaCast }> {
  const take = async (urls: string[] | null | undefined, n: number) =>
    (await Promise.all((urls ?? []).slice(0, n).map(u => load(u).catch(() => null)))).filter((x): x is string => !!x);
  const a = await take(project.characterAUrls, 2);
  const b = await take(project.characterBUrls, 2);
  const style = await take(project.styleImageUrls, 1);
  return { images: [...a, ...b, ...style], cast: { aImages: a.length, bImages: b.length, styleImages: style.length } };
}

export async function writeDramaScript(input: {
  project: Project; episodeId?: string; episodeNumber?: number; pitch: string; count: number;
  genre?: string; direction?: string; load: ImageLoader; outputNote?: string;
  castNotes?: { aNotes?: string; bNotes?: string };
  longTakes?: boolean;
  /** 使用者選好的畫風：G1 照抄這一段。 */
  styleLock?: string;
  /** 漫畫（簡單模式）：至少一半的幕有台詞，不夠就重寫一次。 */
  comic?: boolean;
}): Promise<DramaScript> {
  const { project } = input;
  const before = await otherEpisodes(project.id, input.episodeId, input.episodeNumber);
  const all = input.episodeNumber === undefined ? before : await otherEpisodes(project.id, input.episodeId);
  const seriesAssets = seriesAssetsOf(all);
  const { images, cast } = await castImages(project, input.load);
  Object.assign(cast, input.castNotes ?? {});
  const charA = project.characterAName?.trim() || "角色A";
  const charB = project.characterBName?.trim() || "角色B";
  const prompt = dramaScriptPrompt({
    pitch: input.pitch, genre: input.genre?.trim() || project.genre?.trim() || "短劇", charA, charB, count: input.count,
    seriesAssets, cast, storySoFar: storySoFarOf(before), direction: input.direction, longTakes: input.longTakes, styleLock: input.styleLock, comic: input.comic,
  });
  // 一次重試：模型偶爾回傳壞掉的 JSON；漫畫的台詞太少也重寫一次，兩次裡留台詞多的
  const lines = (s: DramaScript) => s.scenes.filter(x => x.dialogue).length;
  let best: DramaScript | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await askSeed(prompt + (input.outputNote ?? "") + (best ? `\n上一版只有 ${lines(best)} 幕有台詞，太少了。這次至少 ${comicMinLines(input.count)} 幕要有台詞。` : ""), images, 12000)
      .catch(e => { if (best) return ""; throw e; });
    const raw = extractJson(text, "scenes");
    if (raw && Array.isArray(raw.scenes)) {
      const script = parseDramaScript(raw, input.count, seriesAssets, { castMapped: true, longTakes: input.longTakes });
      if (script.scenes.length && (!input.comic || lines(script) >= comicMinLines(input.count))) return script;
      if (script.scenes.length) {
        console.warn(`[DramaWriter] only ${lines(script)} of ${script.scenes.length} scenes have a line, attempt ${attempt + 1}`);
        if (!best || lines(script) > lines(best)) best = script;
        continue;
      }
    }
    console.error("[DramaWriter] script JSON unusable, attempt", attempt + 1, text.slice(0, 300));
  }
  if (best) return best;
  throw new Error("AI 回應格式錯誤，請再試一次");
}

export async function dramaDirections(input: { project: Project; episodeId?: string; pitch: string; genre?: string }): Promise<DramaDirection[]> {
  const before = await otherEpisodes(input.project.id, input.episodeId);
  const text = await askSeed(dramaDirectionsPrompt({
    pitch: input.pitch, genre: input.genre?.trim() || input.project.genre?.trim() || "短劇",
    charA: input.project.characterAName || "角色A", charB: input.project.characterBName || "角色B",
    storySoFar: storySoFarOf(before),
  }), [], 2000);
  return parseDramaDirections(extractJson(text, "directions"));
}

export async function planNextEpisode(project: Project): Promise<NextEpisodePlan & { episodeNumber: number }> {
  const eps = await otherEpisodes(project.id);
  const story = storySoFarOf(eps);
  if (!story) throw new Error("前面的集數還沒有腳本，請先完成至少一集。");
  const nextNumber = Math.max(0, ...eps.map(e => e.episodeNumber ?? 0)) + 1;
  const text = await askSeed(nextEpisodePrompt({
    projectTitle: project.title, genre: project.genre || "短劇", description: project.description ?? "",
    charA: project.characterAName || "角色A", charB: project.characterBName || "角色B", storySoFar: story, nextNumber,
  }), [], 2000);
  const plan = parseNextEpisode(extractJson(text, "pitch"));
  if (!plan) throw new Error("AI 沒有規劃出下一集，請再試一次");
  return { ...plan, episodeNumber: nextNumber };
}

/** Turn a written script into stored scenes (the same mapping the editor uses when applying a script). */
export function scriptToScenes(script: DramaScript, episodeNumber: number): DramaScene[] {
  return script.scenes.map((s, i) => ({
    id: `${Date.now()}-${episodeNumber}-${i}-${randomUUID().slice(0, 6)}`,
    sceneNumber: i + 1,
    title: s.title,
    description: s.description,
    dialogue: s.dialogue,
    cameraMovement: s.cameraMovement,
    useCharA: s.useCharA,
    useCharB: s.useCharB,
    imageStatus: "pending",
    ...(s.plannedSeconds ? { plannedSeconds: s.plannedSeconds } : {}),
    ...(s.videoPrompt ? { videoPrompt: s.videoPrompt } : {}),
    ...(s.framing ? { framing: s.framing } : {}),
    ...(s.angle ? { angle: s.angle } : {}),
    ...(s.sound ? { sound: s.sound } : {}),
    ...(s.purpose ? { purpose: s.purpose } : {}),
    ...(s.locks ? { locks: s.locks } : {}),
    ...(s.endOnNext ? { endOnNext: true } : {}),
    ...(s.dialogueEmotion ? { dialogueEmotion: s.dialogueEmotion } : {}),
    ...(i === 0 && script.intent ? { directorIntent: script.intent } : {}),
  }));
}
