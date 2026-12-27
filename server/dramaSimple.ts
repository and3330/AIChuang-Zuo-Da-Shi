// 漫劇簡單模式的伺服器端（/drama 四個步驟）：
//   POST /api/drama/projects/:projectId/write-episode   說故事 → 背景寫好整集（離開頁面也會寫完）
//   POST /api/drama/episodes/:episodeId/cast            換演員的名字、長相、聲音、照片，或整集畫風（免費）
//   POST /api/drama/projects/:projectId/portrait        請 AI 畫一位演員（PORTRAIT_COST 積分，失敗退回）
//   POST /api/drama/episodes/:episodeId/scenes/:sceneIdx/revise  用白話改一格（免費；重畫走原本的 regenerate-scene）
// 出圖、動畫、配音、合成都沿用原本的路由與計價。文字只用 AtlasCloud 的 Seed 模型。
import type { Express, Request, Response, NextFunction } from "express";
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { dramaEpisodes, dramaProjects, type DramaEpisode, type DramaScene } from "@shared/schema";
import { db } from "./db";
import { IMAGE_COST } from "@shared/pricing";
import { isDramaVoice } from "@shared/dramaVoices";
import { DIALOGUE_MAX_CHARS, dialogueSeconds } from "@shared/dramaMotion";
import {
  applyCast, castFlagsFromLocks, clearSceneVideo, dramaCast, dramaStyleLock, releaseStalled, sceneImage, simpleStage, PORTRAIT_COST, SIMPLE_NOVEL_CHARS, SIMPLE_PANELS, SIMPLE_PITCH_MAX, STALL_MS,
} from "@shared/dramaSimple";
import { storage } from "./storage";
import { outputLanguageNote } from "./lang";
import type { BunnyStorageService } from "./bunnyStorage";
import { atlasGenerateImage, atlasGenerateMusic, atlasIsConfigured } from "./atlasProvider";
import { assertPublicHttpsUrl } from "./ssrfGuard";
import { plainImagePrompt } from "./promptEnhancer";
import { extractJson, parseStoryOutline, storyOutlinePrompt } from "./dramaScript";
import { askSeed, scriptToScenes, writeDramaScript, type ImageLoader } from "./dramaWriter";
import { mediaToolsReady, MEDIA_TOOLS_MISSING } from "./mediaTools";
import { DRAMA_MUSIC_COST, DRAMA_MUSIC_SECONDS } from "@shared/pricing";
import { castIdeasPrompt, dramaMusicPrompt, lookFromPhotoPrompt, parseCastIdeas, parseLook, parseRevision, revisePrompt } from "./dramaSimplePrompts";

type Refusal = { status: number; body: unknown } | null;

const DEFAULT_A = "角色A";
const DEFAULT_B = "角色B";
const scenesOf = (ep: { scenes: string | null }): DramaScene[] => { try { return JSON.parse(ep.scenes || "[]"); } catch { return []; } };
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const busyDrawing = (scenes: DramaScene[]) => scenes.some(s => s.imageStatus === "generating" || s.videoStatus === "generating");

/**
 * 伺服器在製作途中重啟，作品會永遠停在「製作中」。太久沒進度就放開，並退回沒做出來的積分。
 * 用 updatedAt 當條件更新，兩個請求同時進來也只會退一次。太舊的作品（超過 7 天）只放開、不自動退款。
 */
export async function releaseStalledEpisode(ep: DramaEpisode, limitMs = STALL_MS): Promise<DramaEpisode | null> {
  const idleMs = Date.now() - new Date(ep.updatedAt ?? 0).getTime();
  if (idleMs < limitMs) return null;
  const released = releaseStalled(ep, scenesOf(ep));
  if (!released) return null;
  const [row] = await db.update(dramaEpisodes).set({
    scenes: JSON.stringify(released.scenes),
    status: "draft",
    animateAllInProgress: false,
    animateAllCancelRequested: false,
    ...(ep.status === "scripting" ? { errorMessage: "AI 這次沒有寫好，請再試一次。" } : {}),
    ...(ep.compiledStatus === "compiling" ? { compiledStatus: "failed", compiledError: "製作中斷了，請再試一次。" } : {}),
    updatedAt: new Date(),
  }).where(and(eq(dramaEpisodes.id, ep.id), lt(dramaEpisodes.updatedAt, new Date(Date.now() - limitMs)))).returning();
  if (!row) return null;
  if (released.credits > 0 && idleMs < 7 * 24 * 3600 * 1000) {
    await storage.atomicAddCredits(ep.userId, released.credits, `漫劇第 ${ep.episodeNumber} 集製作中斷退還 ${released.credits} 積分`).catch(console.error);
  }
  return row;
}

/**
 * 定時檢查用：客人沒有打開那一集，卡住的也要放開並退款。
 * 只撈 before 之前就沒有動靜、而且還標著製作中的集數；一次最多 200 集，其餘下一輪再做。
 */
export async function releaseStalledEpisodes(before: Date): Promise<number> {
  const rows = await db.select().from(dramaEpisodes).where(and(
    lt(dramaEpisodes.updatedAt, before),
    or(
      eq(dramaEpisodes.status, "scripting"),
      eq(dramaEpisodes.compiledStatus, "compiling"),
      eq(dramaEpisodes.animateAllInProgress, true),
      sql`${dramaEpisodes.scenes} LIKE '%"imageStatus":"generating"%'`,
      sql`${dramaEpisodes.scenes} LIKE '%"videoStatus":"generating"%'`,
    ),
  )).limit(200);
  const limitMs = Math.max(STALL_MS, Date.now() - before.getTime());
  let released = 0;
  for (const ep of rows) {
    try { if (await releaseStalledEpisode(ep, limitMs)) released += 1; }
    catch (e: any) { console.error(`[DramaSimple] release stalled episode ${ep.id} failed:`, e?.message); }
  }
  return released;
}

export function registerDramaSimpleRoutes(app: Express, deps: {
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  bunnyStorage: BunnyStorageService;
  loadImage: ImageLoader;
  /** 一般區的內容檢查，跟文字生圖同一套。 */
  refuse: (promptText: string) => Refusal;
  /** 重新接片（字幕、配音、配樂），在背景做。 */
  compile: (episode: DramaEpisode, scenes: DramaScene[]) => Promise<void>;
}) {
  const { requireAuth, bunnyStorage, loadImage, refuse, compile } = deps;

  const ownProject = async (req: Request) => {
    const p = await storage.getDramaProject(req.params.projectId);
    return p && p.userId === req.session.userId ? p : null;
  };
  const ownEpisode = async (req: Request) => {
    const e = await storage.getDramaEpisode(req.params.episodeId);
    return e && e.userId === req.session.userId ? e : null;
  };

  // ─── 我的漫劇：每一集一張卡片（封面、走到哪一步），不傳整份劇本 ───
  app.get("/api/drama/works", requireAuth, async (req, res) => {
    try {
      const rows = await db.select({ episode: dramaEpisodes, projectTitle: dramaProjects.title })
        .from(dramaEpisodes).innerJoin(dramaProjects, eq(dramaEpisodes.projectId, dramaProjects.id))
        .where(eq(dramaEpisodes.userId, req.session.userId!)).orderBy(desc(dramaEpisodes.updatedAt)).limit(60);
      res.json(rows.map(({ episode, projectTitle }) => {
        const scenes = scenesOf(episode);
        return {
          id: episode.id, projectId: episode.projectId, projectTitle, title: episode.title, episodeNumber: episode.episodeNumber,
          panels: scenes.length, cover: scenes.map(sceneImage).find(Boolean) ?? null, stage: simpleStage(episode, scenes),
        };
      }));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── 說故事：先建好這一集（寫腳本中），背景寫完再填進去 ───
  app.post("/api/drama/projects/:projectId/write-episode", requireAuth, async (req, res) => {
    try {
      const project = await ownProject(req);
      if (!project) return res.status(404).json({ error: "找不到漫劇" });
      const pitch = text(req.body?.pitch, SIMPLE_PITCH_MAX + 1);
      if (!pitch) return res.status(400).json({ error: "請先寫一句話，說說你想拍什麼故事。" });
      if (pitch.length > SIMPLE_PITCH_MAX) return res.status(400).json({ error: `故事太長了，最多 ${SIMPLE_PITCH_MAX} 個字。` });
      const direction = text(req.body?.direction, 600);
      const refusal = refuse(`${pitch}\n${direction}`);
      if (refusal) return res.status(refusal.status).json(refusal.body);
      if (!atlasIsConfigured()) return res.status(500).json({ error: "ATLASCLOUD_API_KEY 未設定" });
      const count = (SIMPLE_PANELS as readonly number[]).includes(Number(req.body?.panels)) ? Number(req.body.panels) : 6;
      const styleLock = dramaStyleLock(req.body?.style);
      const directionTitle = text(req.body?.title, 40);

      const episodes = await storage.getDramaEpisodesByProject(project.id);
      const again = typeof req.body?.episodeId === "string" ? episodes.find(e => e.id === req.body.episodeId) : undefined;
      if (typeof req.body?.episodeId === "string" && !again) return res.status(404).json({ error: "找不到集數" });
      // 重寫只給還沒有內容的集數，免得蓋掉已經花積分畫好的漫畫
      if (again && scenesOf(again).some(s => s.imageStatus === "completed" || s.imageStatus === "generating")) {
        return res.status(409).json({ error: "這一集已經有畫好的漫畫，不能整集重寫。" });
      }
      const number = again?.episodeNumber ?? Math.max(0, ...episodes.map(e => e.episodeNumber ?? 0)) + 1;
      const title = (directionTitle || again?.title || `第 ${number} 集`).slice(0, 60);
      const episode = again
        ? await storage.updateDramaEpisode(again.id, { status: "scripting", errorMessage: null, title })
        : await storage.createDramaEpisode({
          projectId: project.id, userId: req.session.userId!, episodeNumber: number, title,
          scenes: "[]", sceneCount: 0, status: "scripting", errorMessage: null,
        } as any);
      if (!episode) return res.status(500).json({ error: "建立失敗，請再試一次" });
      await storage.updateDramaProject(project.id, { episodeCount: Math.max(project.episodeCount ?? 0, number) } as any);
      const outputNote = outputLanguageNote(req, ["description", "videoPrompt", "assets 的 lock", "dialogue"]);
      res.json({ episode });

      void (async () => {
        try {
          let story = pitch;
          let castNotes: { aNotes?: string; bNotes?: string } | undefined;
          let fresh = project;
          if (pitch.length > SIMPLE_NOVEL_CHARS) {
            const outline = parseStoryOutline(extractJson(await askSeed(storyOutlinePrompt(pitch, 1), [], 6000), "episodes"), 1);
            if (!outline.episodes[0]) throw new Error("AI 沒有整理出故事重點");
            story = outline.episodes[0].pitch;
            castNotes = { aNotes: outline.characters[0]?.description, bNotes: outline.characters[1]?.description };
            const names: Record<string, string> = {};
            if (outline.characters[0] && isDefaultName(project.characterAName, DEFAULT_A)) names.characterAName = outline.characters[0].name;
            if (outline.characters[1] && isDefaultName(project.characterBName, DEFAULT_B)) names.characterBName = outline.characters[1].name;
            if (Object.keys(names).length) fresh = (await storage.updateDramaProject(project.id, names as any)) ?? project;
          }
          const script = await writeDramaScript({
            project: fresh, episodeId: episode.id, episodeNumber: number, pitch: story, count,
            direction: direction || undefined, load: loadImage, outputNote, castNotes, styleLock: styleLock ?? undefined, comic: true,
          });
          const scenes = castFlagsFromLocks(applyCast(scriptToScenes(script, number), null, styleLock).scenes);
          const cast = dramaCast(scenes);
          const names: Record<string, string> = {};
          const a = cast.find(c => c.id === "S1")?.name;
          const b = cast.find(c => c.id === "S2")?.name;
          if (a && a !== "S1" && isDefaultName(fresh.characterAName, DEFAULT_A)) names.characterAName = a;
          if (b && b !== "S2" && isDefaultName(fresh.characterBName, DEFAULT_B)) names.characterBName = b;
          if (Object.keys(names).length) await storage.updateDramaProject(project.id, names as any);
          await storage.updateDramaEpisode(episode.id, { scenes: JSON.stringify(scenes), sceneCount: scenes.length, status: "draft", errorMessage: null });
        } catch (e: any) {
          console.error(`[DramaSimple] episode ${episode.id} not written:`, e?.message);
          await storage.updateDramaEpisode(episode.id, { status: "draft", errorMessage: "AI 這次沒有寫好，請再試一次。" }).catch(() => undefined);
        }
      })();
    } catch (e: any) {
      if (!res.headersSent) res.status(500).json({ error: e.message || "寫故事失敗" });
    }
  });

  // ─── 選演員：S1、S2 可以換照片；放了照片就照照片重寫長相 ───
  app.post("/api/drama/episodes/:episodeId/cast", requireAuth, async (req, res) => {
    try {
      const episode = await ownEpisode(req);
      if (!episode) return res.status(404).json({ error: "找不到集數" });
      const before = scenesOf(episode);
      if (busyDrawing(before) || episode.status === "scripting") return res.status(409).json({ error: "正在製作中，等它做完再換。" });

      const styleLock = req.body?.style === undefined ? null : dramaStyleLock(req.body.style);
      if (req.body?.style !== undefined && !styleLock) return res.status(400).json({ error: "沒有這種畫風" });
      const id = text(req.body?.id, 4);
      const member = id ? dramaCast(before).find(c => c.id === id) : undefined;
      if (id && !member) return res.status(400).json({ error: "找不到這位演員" });
      if (!id && !styleLock) return res.status(400).json({ error: "沒有要改的內容" });

      const name = text(req.body?.name, 30);
      let look = text(req.body?.look, 240);
      const voice = req.body?.voice;
      if (voice !== undefined && !isDramaVoice(voice)) return res.status(400).json({ error: "沒有這個聲音" });
      const refusal = name || look ? refuse(`${name}\n${look}`) : null;
      if (refusal) return res.status(refusal.status).json(refusal.body);

      let photos: string[] | null = null;
      if (Array.isArray(req.body?.imageUrls)) {
        if (id !== "S1" && id !== "S2") return res.status(400).json({ error: "只有前兩位主角可以放照片" });
        photos = req.body.imageUrls.filter((u: unknown): u is string => typeof u === "string" && !!u).slice(0, 4);
        const images = (await Promise.all(photos!.slice(0, 2).map(u => loadImage(u)))).filter((x): x is string => !!x);
        if (images.length === 0) return res.status(400).json({ error: "這張照片讀不到，請換一張再試。" });
        const read = parseLook(extractJson(await askSeed(lookFromPhotoPrompt(member!.name), images, 600), "look"));
        if (read) look = read;
      }

      // 讀照片要幾秒，期間可能有別的改動：用最新的內容再套一次
      const latest = (await storage.getDramaEpisode(episode.id)) ?? episode;
      if (busyDrawing(scenesOf(latest))) return res.status(409).json({ error: "正在製作中，等它做完再換。" });
      const { scenes, redraw } = applyCast(scenesOf(latest), id ? { id, name, look, voice, newPhoto: !!photos } : null, styleLock);
      const project: Record<string, unknown> = {};
      const slot = id === "S1" ? "A" : id === "S2" ? "B" : null;
      if (slot && name) project[`character${slot}Name`] = name;
      if (slot && photos) project[`character${slot}Urls`] = photos;
      if (Object.keys(project).length) await storage.updateDramaProject(episode.projectId, project as any);
      const updated = await storage.updateDramaEpisode(episode.id, {
        scenes: JSON.stringify(scenes),
        ...(redraw ? { compiledStatus: "idle", compiledVideoUrl: null } : {}),
      });
      res.json({ episode: updated, redraw });
    } catch (e: any) {
      console.error("[DramaSimple] cast failed:", e?.message);
      res.status(500).json({ error: "換演員失敗，請再試一次" });
    }
  });

  // ─── 幫一位演員想三個不一樣的版本（名字、長相與衣服）。只給建議，不存檔、不扣積分 ───
  app.post("/api/drama/episodes/:episodeId/cast-ideas", requireAuth, async (req, res) => {
    try {
      const episode = await ownEpisode(req);
      if (!episode) return res.status(404).json({ error: "找不到集數" });
      const cast = dramaCast(scenesOf(episode));
      const member = cast.find(c => c.id === text(req.body?.id, 4));
      if (!member) return res.status(400).json({ error: "找不到這位演員" });
      const project = await storage.getDramaProject(episode.projectId);
      const prompt = castIdeasPrompt({
        pitch: text(project?.description, 600), name: member.name, look: member.look,
        others: cast.filter(c => c.id !== member.id).slice(0, 4).map(c => ({ name: c.name, look: c.look })),
      });
      const ideas = parseCastIdeas(extractJson(await askSeed(prompt + outputLanguageNote(req, ["name", "look", "note"]), [], 1500), "ideas"))
        .filter(i => !refuse(`${i.name}\n${i.look}`));
      if (ideas.length === 0) return res.status(502).json({ error: "AI 這次沒有想出來，請再試一次。" });
      res.json({ ideas });
    } catch (e: any) {
      console.error("[DramaSimple] cast ideas failed:", e?.message);
      res.status(500).json({ error: "AI 這次沒有想出來，請再試一次。" });
    }
  });

  // ─── 請 AI 畫演員：畫好就是這位演員的參考圖，之後每一格都照這張臉畫 ───
  app.post("/api/drama/projects/:projectId/portrait", requireAuth, async (req, res) => {
    const userId = req.session.userId!;
    let charged = false;
    try {
      const project = await ownProject(req);
      if (!project) return res.status(404).json({ error: "找不到漫劇" });
      const episode = await storage.getDramaEpisode(String(req.body?.episodeId ?? ""));
      if (!episode || episode.projectId !== project.id) return res.status(404).json({ error: "找不到集數" });
      const id = req.body?.id;
      if (id !== "S1" && id !== "S2") return res.status(400).json({ error: "只有前兩位主角可以畫" });
      const scenes = scenesOf(episode);
      const member = dramaCast(scenes).find(c => c.id === id);
      if (!member) return res.status(400).json({ error: "找不到這位演員" });
      if (busyDrawing(scenes)) return res.status(409).json({ error: "正在製作中，等它做完再換。" });
      const refusal = refuse(member.look);
      if (refusal) return res.status(refusal.status).json(refusal.body);
      if (!atlasIsConfigured() || !bunnyStorage.isConfigured()) return res.status(500).json({ error: "圖片服務未設定" });

      const style = scenes.flatMap(s => s.locks ?? []).find(l => l.id === "G1")?.lock ?? "";
      try {
        await storage.atomicDeductCredits(userId, PORTRAIT_COST, `漫劇「${project.title}」畫演員：${member.name}`);
      } catch {
        return res.status(400).json({ error: `積分不足，需要 ${PORTRAIT_COST} 積分` });
      }
      charged = true;
      const url = await atlasGenerateImage({
        prompt: plainImagePrompt(`${style ? `${style}。` : ""}角色定裝照，一位成年人：${member.look}。正面半身，臉部清楚，表情自然，眼睛看鏡頭，雙手自然放下，素色淺灰背景，光線均勻。畫面裡只有這一個人。`),
        size: "1440x2560",
      });
      const r = await fetch(assertPublicHttpsUrl(url).toString(), { redirect: "error" });
      if (!r.ok) throw new Error(`下載圖片失敗 (${r.status})`);
      const user = await storage.getUser(userId);
      const cdnUrl = await bunnyStorage.uploadBuffer(Buffer.from(await r.arrayBuffer()), `users/${user?.username || userId}/drama/${project.id}_cast_${id}_${Date.now()}.jpg`);
      const slot = id === "S1" ? "A" : "B";
      // 已經畫好的格子用的是舊的臉：標成要重畫
      const latest = await storage.getDramaEpisode(episode.id);
      const hadPhoto = ((slot === "A" ? project.characterAUrls : project.characterBUrls) ?? []).length > 0;
      const applied = applyCast(scenesOf(latest ?? episode), { id, newPhoto: true });
      if (hadPhoto || applied.redraw) {
        await storage.updateDramaEpisode(episode.id, {
          scenes: JSON.stringify(applied.scenes),
          ...(applied.redraw ? { compiledStatus: "idle", compiledVideoUrl: null } : {}),
        });
      }
      await storage.updateDramaProject(project.id, { [`character${slot}Urls`]: [cdnUrl] } as any);
      charged = false;
      res.json({ url: cdnUrl, creditCost: PORTRAIT_COST, redraw: applied.redraw });
    } catch (e: any) {
      console.error("[DramaSimple] portrait failed:", String(e?.message ?? e).slice(0, 200));
      if (charged) await storage.atomicAddCredits(userId, PORTRAIT_COST, `漫劇畫演員失敗退還 ${PORTRAIT_COST} 積分`).catch(console.error);
      res.status(500).json({ error: charged ? "演員沒有畫成功，積分已退回，請再試一次。" : "演員沒有畫成功，請再試一次。" });
    }
  });

  // ─── 整集配樂：做好的影片加一段背景音樂。一集收一次，之後重新接片都會帶著；做不出來就退積分 ───
  app.post("/api/drama/episodes/:episodeId/music", requireAuth, async (req, res) => {
    const userId = req.session.userId!;
    try {
      const episode = await ownEpisode(req);
      if (!episode) return res.status(404).json({ error: "找不到集數" });
      const scenes = scenesOf(episode);
      // 先把所有條件檢查完，才扣積分
      if (episode.compiledStatus !== "completed" || !episode.compiledVideoUrl || scenes.length === 0) return res.status(400).json({ error: "影片做好之後才能加配樂。" });
      if (busyDrawing(scenes) || episode.animateAllInProgress || scenes[0].bgmStatus === "generating") return res.status(409).json({ error: "正在製作中，等它做完再加。" });
      if (scenes[0].bgmUrl) return res.status(400).json({ error: "這一集已經有配樂了。" });
      if (!mediaToolsReady()) return res.status(503).json({ error: MEDIA_TOOLS_MISSING });
      if (!atlasIsConfigured() || !bunnyStorage.isConfigured()) return res.status(500).json({ error: "配樂服務未設定" });
      const project = await storage.getDramaProject(episode.projectId);
      const prompt = dramaMusicPrompt(project?.genre, project?.description);

      try {
        await storage.atomicDeductCredits(userId, DRAMA_MUSIC_COST, `漫劇「${project?.title ?? ""}」第 ${episode.episodeNumber} 集配樂`);
      } catch {
        return res.status(400).json({ error: `積分不足，需要 ${DRAMA_MUSIC_COST} 積分` });
      }
      const mark = (list: DramaScene[], patch: Partial<DramaScene>) => list.map((s, i) => (i === 0 ? { ...s, ...patch } : s));
      await storage.updateDramaEpisode(episode.id, { scenes: JSON.stringify(mark(scenes, { bgmStatus: "generating" })), compiledStatus: "compiling", compiledError: null });
      res.json({ ok: true, cost: DRAMA_MUSIC_COST });

      (async () => {
        try {
          const total = scenes.reduce((n, s) => n + (Number(s.videoDuration) || 5), 0);
          const providerUrl = await atlasGenerateMusic({ prompt, seconds: Math.min(DRAMA_MUSIC_SECONDS, total + 1) });
          const r = await fetch(assertPublicHttpsUrl(providerUrl).toString(), { redirect: "error", signal: AbortSignal.timeout(120_000) });
          if (!r.ok) throw new Error(`下載配樂失敗 (${r.status})`);
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 1000 || buf.length > 40 * 1024 * 1024) throw new Error("配樂檔案大小不對");
          const user = await storage.getUser(userId);
          const bgmUrl = await bunnyStorage.uploadBuffer(buf, `users/${user?.username || userId}/audio/drama_bgm_${episode.id}_${Date.now()}.mp3`);
          const latest = (await storage.getDramaEpisode(episode.id)) ?? episode;
          const withMusic = mark(scenesOf(latest), { bgmUrl, bgmStatus: "completed" });
          const saved = await storage.updateDramaEpisode(episode.id, { scenes: JSON.stringify(withMusic) });
          await compile(saved ?? latest, withMusic);
        } catch (e: any) {
          console.error("[DramaSimple] music failed:", e?.message?.slice(0, 200));
          const latest = await storage.getDramaEpisode(episode.id).catch(() => undefined);
          // 中途被「卡住的工作」清掉的話，那邊已經退過了，這裡不再退
          if (latest && scenesOf(latest)[0]?.bgmStatus === "generating") {
            await storage.updateDramaEpisode(episode.id, { scenes: JSON.stringify(mark(scenesOf(latest), { bgmStatus: "failed" })), compiledStatus: "completed" });
            await storage.atomicAddCredits(userId, DRAMA_MUSIC_COST, `漫劇第 ${episode.episodeNumber} 集配樂失敗退還 ${DRAMA_MUSIC_COST} 積分`).catch(console.error);
          }
        }
      })().catch(console.error);
    } catch (e: any) {
      console.error("[DramaSimple] music request failed:", e?.message);
      if (!res.headersSent) res.status(500).json({ error: "配樂沒有做成功，請再試一次。" });
    }
  });

  // ─── 看漫畫：用白話改一格。只改台詞不用重畫；改畫面會先確認積分夠重畫 ───
  app.post("/api/drama/episodes/:episodeId/scenes/:sceneIdx/revise", requireAuth, async (req, res) => {
    try {
      const episode = await ownEpisode(req);
      if (!episode) return res.status(404).json({ error: "找不到集數" });
      const idx = Number(req.params.sceneIdx);
      const scenes = scenesOf(episode);
      if (!Number.isInteger(idx) || !scenes[idx]) return res.status(400).json({ error: "幕索引超出範圍" });
      if (busyDrawing(scenes)) return res.status(409).json({ error: "正在製作中，等它做完再改。" });
      const instruction = text(req.body?.instruction, 300);
      const dialogue = typeof req.body?.dialogue === "string" ? text(req.body.dialogue, DIALOGUE_MAX_CHARS + 20) : undefined;
      if (!instruction && dialogue === undefined) return res.status(400).json({ error: "想怎麼改？寫一句話就可以。" });
      const refusal = refuse(`${instruction}\n${dialogue ?? ""}`);
      if (refusal) return res.status(refusal.status).json(refusal.body);

      let next: DramaScene = { ...scenes[idx] };
      if (instruction) {
        const user = await storage.getUser(req.session.userId!);
        if ((user?.credits ?? 0) < IMAGE_COST) return res.status(400).json({ error: `積分不足，需要 ${IMAGE_COST} 積分` });
        const revised = parseRevision(extractJson(await askSeed(revisePrompt(next, instruction) + outputLanguageNote(req, ["description", "dialogue"]), [], 1200), "description"));
        if (!revised) return res.status(502).json({ error: "AI 沒聽懂這個改法，換句話說說看。" });
        // 新描述還沒畫出來：先標成要重畫，重畫那一步沒送成功也補得回來
        next = { ...clearSceneVideo(next), ...revised, imageStatus: "pending" };
      }
      if (dialogue !== undefined) next.dialogue = dialogue;
      if (!next.dialogue) delete next.dialogueEmotion;
      next.plannedSeconds = Math.max(next.plannedSeconds ?? 0, dialogueSeconds(next.dialogue)) || undefined;

      const latest = (await storage.getDramaEpisode(episode.id)) ?? episode;
      const fresh = scenesOf(latest);
      if (!fresh[idx] || fresh[idx].id !== next.id || busyDrawing(fresh)) return res.status(409).json({ error: "這一集剛剛有更新，請再試一次。" });
      fresh[idx] = next;
      const updated = await storage.updateDramaEpisode(episode.id, { scenes: JSON.stringify(fresh), compiledStatus: "idle", compiledVideoUrl: null });
      res.json({ episode: updated, redraw: !!instruction });
    } catch (e: any) {
      console.error("[DramaSimple] revise failed:", e?.message);
      res.status(500).json({ error: "修改失敗，請再試一次" });
    }
  });
}

function isDefaultName(name: string | null | undefined, fallback: string): boolean {
  const n = (name ?? "").trim();
  return !n || n === fallback;
}
