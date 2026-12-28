// 成片：把自己一支已完成的影片（多半是數位人）加上標題、字幕、模糊背景與 AI 配圖，輸出直式成片。
//
//   POST /api/finished-videos      { sourceId, style?, title?, text?, subtitles?, broll?, name?, role? }  建立任務，先扣積分
//   GET  /api/finished-videos/:id  查單一任務（只能查自己的）
//
// 紀錄存在 video_generations（type = finished-video），沒有新資料表：originalImageUrl 放來源影片網址，
// prompt 放字幕文字，taskId 放選項（JSON：title、broll、subtitles、sourceId、style、name、role）。
// 流程：驗證 → 扣積分 → 建立紀錄 → 背景執行：下載來源 → 規劃並生成配圖 → ffmpeg 合成 → 上傳 CDN。
// 失敗全額退回；配圖有幾張沒做出來就退幾張的錢，影片照樣完成。所有外部服務由 deps 注入。
import type { Express, Request, Response, NextFunction } from "express";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import {
  FINISH_BASE_COST, FINISH_BROLL_COST, FINISH_MAX_BROLL, FINISH_MAX_SOURCE_SECONDS, FINISH_TEXT_MAX, FINISH_VIDEO_TYPE,
  FINISH_NAME_MAX, FINISH_POINT_CHARS, FINISH_QUOTE_CHARS, FINISH_ROLE_MAX,
  brollWindows, cleanFinishLabel, cleanFinishTitle, finishCost, finishTemplate, isFinishStyle, placeFinishPoints, placeFinishQuote, splitSubtitleLines, timeSubtitleLinesOnSpeech,
  type FinishPick, type FinishStyle, type SpeechSpan,
} from "@shared/finishedVideo";
import { composeFinishedVideo, type FinishExtras } from "./finishedVideoComposer";
import { isStuck, STUCK_SOLO_VIDEO_MS } from "./stuckJobs";

export const FINISH_INTERRUPTED = "成片製作中斷了，積分已退回，請再試一次。";
export const FINISH_FAILED = "成片製作失敗，積分已退回，請稍後再試。";
export const FINISH_TOO_LONG = `來源影片超過 ${FINISH_MAX_SOURCE_SECONDS} 秒，目前做不了，積分已退回。`;

export type FinishRow = {
  id: string; userId: string; type: string; status: string; prompt: string;
  originalImageUrl?: string | null; taskId?: string | null;
  generatedVideoUrl?: string | null; bunnyVideoUrl?: string | null;
  duration?: number | null; creditsUsed?: number | null; errorMessage?: string | null; createdAt?: Date | string | null; updatedAt?: Date | string | null;
};
type Options = { title: string; broll: number; subtitles: boolean; sourceId: string; style: FinishStyle; name: string; role: string };

export type FinishDeps = {
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  getUser(id: string): Promise<{ id: string; username?: string | null; credits?: number | null; isAdmin?: boolean | null } | undefined>;
  deductCredits(userId: string, amount: number, description: string): Promise<unknown>;
  addCredits(userId: string, amount: number, description: string): Promise<unknown>;
  createRow(row: { userId: string; sourceUrl: string; text: string; options: string; credits: number }): Promise<FinishRow>;
  getRow(id: string): Promise<FinishRow | undefined>;
  updateRow(id: string, updates: Record<string, unknown>): Promise<unknown>;
  listRows(userId: string): Promise<FinishRow[]>;
  failAndRefund(id: string, message: string): Promise<unknown>;
  /** 標題與字幕能不能用（站內內容規則）；可以就回 null。 */
  refuse(text: string, user: { isAdmin?: boolean | null }, req: Request): { status: number; body: { error: string; code?: string } } | null;
  configured(): boolean;
  /** 整理成 CDN 網址；不是我們 CDN 的回 null／undefined。 */
  cdnUrl(url: string | null | undefined): string | null | undefined;
  /** 下載來源影片到本機（只允許我們自己的 CDN）。 */
  downloadSource(url: string, dest: string): Promise<void>;
  probe(file: string): Promise<{ seconds: number | null; hasAudio: boolean }>;
  /** 影片裡有人在說話的時段，用來對字幕時間。偵測不到就回空陣列（字幕退回平均攤）。 */
  detectSpeech?(file: string, duration: number): Promise<SpeechSpan[]>;
  /**
   * 從字幕行裡挑出要標在畫面上的重點（kind＝tags 賣點、steps 步驟、numbers 清單重點）或一句金句（quote）。
   * lines 是字幕一行一行的文字；回傳的 line 是第幾行（從 1 算）。挑不出來就回空的，成片照樣做。
   */
  planHighlights?(lines: string[], kind: "tags" | "steps" | "numbers" | "quote"): Promise<{ points?: FinishPick[]; quote?: FinishPick | null }>;
  /** 依講稿想 n 個配圖畫面的描述。失敗或數量不對時回空陣列。 */
  planBroll(text: string, n: number): Promise<string[]>;
  /** 生成一張直式配圖並存到 dest。 */
  makeImage(prompt: string, dest: string): Promise<void>;
  fontsDir(): Promise<string | undefined>;
  /** 上傳成片，回 CDN 網址。 */
  upload(file: string, userFolder: string, id: string): Promise<string>;
  compose?: typeof composeFinishedVideo;
};

const IN_FLIGHT = new Set(["pending", "processing"]);

function readOptions(row: FinishRow): Options {
  try { const o = JSON.parse(row.taskId || "{}"); return { title: String(o.title || ""), broll: Number(o.broll) || 0, subtitles: o.subtitles !== false, sourceId: String(o.sourceId || ""), style: isFinishStyle(o.style) ? o.style : "variety", name: cleanFinishLabel(o.name, FINISH_NAME_MAX), role: cleanFinishLabel(o.role, FINISH_ROLE_MAX) }; }
  catch { return { title: "", broll: 0, subtitles: true, sourceId: "", style: "variety", name: "", role: "" }; }
}

function publicRow(r: FinishRow, deps: FinishDeps) {
  const o = readOptions(r);
  return {
    id: r.id, status: r.status, title: o.title, broll: o.broll, sourceId: o.sourceId,
    videoUrl: r.status === "completed" ? (deps.cdnUrl(r.bunnyVideoUrl) || r.generatedVideoUrl || null) : null,
    seconds: r.duration ?? null, creditsUsed: r.creditsUsed ?? null,
    error: r.status === "failed" ? (r.errorMessage || FINISH_FAILED) : null,
    createdAt: r.createdAt ?? null,
  };
}

/** 背景執行一個成片任務。不丟錯：失敗時退回積分並把紀錄標成失敗。 */
export async function processFinishedVideo(id: string, deps: FinishDeps): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "finish-"));
  try {
    const row = await deps.getRow(id);
    if (!row || row.status !== "pending") return;
    await deps.updateRow(id, { status: "processing" });
    const o = readOptions(row);
    const user = await deps.getUser(row.userId);
    const folder = user?.username || row.userId;

    await deps.downloadSource(row.originalImageUrl || "", path.join(dir, "src.mp4"));
    const info = await deps.probe(path.join(dir, "src.mp4"));
    const duration = info.seconds ?? 0;
    if (duration < 1) throw new Error("source has no duration (empty file, or ffprobe could not run)");
    if (duration > FINISH_MAX_SOURCE_SECONDS + 1) throw new Error(FINISH_TOO_LONG);

    // 字幕對著「有人在說話」的時間走，開頭的空白和句子間的停頓都跳過；偵測失敗就照舊平均攤。
    // 沒開字幕但有講稿時也算時間：畫面上的重點要對著說到的地方出現。
    const speech = row.prompt.trim() && info.hasAudio && deps.detectSpeech
      ? await deps.detectSpeech(path.join(dir, "src.mp4"), duration).catch(() => [] as SpeechSpan[])
      : [];
    const spoken = timeSubtitleLinesOnSpeech(splitSubtitleLines(row.prompt), duration, speech);
    const lines = o.subtitles ? spoken : [];

    // 範本要的重點、步驟、編號或金句：AI 從講稿挑。挑不出來或出錯就不放，不影響成片。
    const tpl = finishTemplate(o.style);
    const extras: FinishExtras = { lower: o.name ? { name: o.name, role: o.role } : undefined };
    if (tpl.extras !== "none" && spoken.length >= 2 && deps.planHighlights) {
      try {
        const picked = await deps.planHighlights(spoken.map(l => l.text), tpl.extras);
        if (tpl.extras === "quote") extras.quote = placeFinishQuote(picked.quote, spoken, duration, row.prompt);
        else extras.points = placeFinishPoints(picked.points, spoken, duration, tpl.extras === "tags" ? 3.5 : "next");
      } catch (e) { console.error(`[Finish] ${id} highlights skipped:`, e instanceof Error ? e.message.slice(0, 200) : e); }
    }

    // 配圖：規劃不出來就用講稿的句子當描述；個別失敗就少一張，不讓整支失敗。
    const windows = brollWindows(o.broll, duration);
    const broll: { file: string; start: number; end: number }[] = [];
    if (windows.length) {
      let prompts = await deps.planBroll(row.prompt || o.title, windows.length).catch(() => [] as string[]);
      if (prompts.length !== windows.length) {
        const fallback = splitSubtitleLines(row.prompt || o.title, 40);
        prompts = windows.map((_, i) => fallback[Math.min(fallback.length - 1, Math.floor((i + 0.5) * fallback.length / windows.length))] || o.title).filter(Boolean);
      }
      const made = await Promise.all(prompts.slice(0, windows.length).map(async (p, i) => {
        const file = `b${i}.jpg`;
        try { await deps.makeImage(p, path.join(dir, file)); return file; }
        catch (e) { console.error(`[Finish] ${id} b-roll ${i} failed:`, e instanceof Error ? e.message.slice(0, 200) : e); return null; }
      }));
      made.forEach((file, i) => { if (file) broll.push({ file, ...windows[i] }); });
    }

    await (deps.compose ?? composeFinishedVideo)({
      workDir: dir, sourceFile: "src.mp4", duration, hasAudio: info.hasAudio, broll, title: o.title, lines, style: o.style, extras,
      fontsDir: await deps.fontsDir().catch(() => undefined), outFile: "out.mp4",
    });
    const url = await deps.upload(path.join(dir, "out.mp4"), folder, id);

    const hold = row.creditsUsed ?? 0;
    const finalCost = Math.min(hold, finishCost(broll.length));
    await deps.updateRow(id, { status: "completed", bunnyVideoUrl: url, generatedVideoUrl: url, duration: Math.round(duration), creditsUsed: finalCost });
    if (hold > finalCost) {
      await deps.addCredits(row.userId, hold - finalCost, `成片配圖少做 ${o.broll - broll.length} 張，退回 ${hold - finalCost} 積分`)
        .catch(e => console.error(`[Finish] settlement refund failed for ${id}:`, e instanceof Error ? e.message : e));
    }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    console.error(`[Finish] ${id} failed:`, raw.slice(0, 300));
    try { await deps.failAndRefund(id, raw === FINISH_TOO_LONG ? raw : FINISH_FAILED); }
    catch (refundError) { console.error(`[Finish] refund failed for ${id}:`, refundError instanceof Error ? refundError.message : refundError); }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function registerFinishedVideoRoutes(app: Express, deps: FinishDeps) {
  app.post("/api/finished-videos", deps.requireAuth, async (req, res) => {
    const userId = (req as any).session.userId as string;
    try {
      const user = await deps.getUser(userId);
      if (!user) return res.status(404).json({ error: "找不到使用者。" });

      // 先把所有輸入驗完，才扣積分。
      const body = req.body ?? {};
      const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
      if (!sourceId) return res.status(400).json({ error: "請先選一支要做成成片的影片。", code: "source_required" });
      const source = await deps.getRow(sourceId);
      if (!source || source.userId !== userId || source.status !== "completed") return res.status(404).json({ error: "找不到這支影片。", code: "source_not_found" });
      if (source.type === FINISH_VIDEO_TYPE) return res.status(400).json({ error: "這支已經是成片了，請選原本的影片。", code: "source_is_finished" });
      const sourceUrl = deps.cdnUrl(source.bunnyVideoUrl);
      if (!sourceUrl) return res.status(400).json({ error: "這支影片還沒存到作品庫，暫時不能做成片。", code: "source_unavailable" });

      const style: FinishStyle = isFinishStyle(body.style) ? body.style : "variety";
      const title = cleanFinishTitle(body.title);
      // 下方人名條：有名字才放，頭銜可不填。超過長度直接截掉，不擋。
      const name = cleanFinishLabel(body.name, FINISH_NAME_MAX);
      const role = name ? cleanFinishLabel(body.role, FINISH_ROLE_MAX) : "";
      const subtitles = body.subtitles !== false;
      const text = typeof body.text === "string" ? body.text.replace(/[\r\t]/g, " ").trim() : "";
      if (text.length > FINISH_TEXT_MAX) return res.status(400).json({ error: `字幕內容太長了，最多 ${FINISH_TEXT_MAX} 個字。`, code: "text_too_long" });
      if (subtitles && !text) return res.status(400).json({ error: "要上字幕的話，請填影片裡說的話。", code: "text_required" });
      const broll = Number.isInteger(body.broll) ? body.broll : 0;
      if (broll < 0 || broll > FINISH_MAX_BROLL) return res.status(400).json({ error: "穿插畫面的張數不正確。", code: "broll_invalid" });
      if (broll > 0 && !text && !title) return res.status(400).json({ error: "要配畫面的話，請至少填標題或影片裡說的話。", code: "text_required" });
      const refusal = deps.refuse(`${title}\n${name} ${role}\n${text}`, user, req);
      if (refusal) return res.status(refusal.status).json(refusal.body);
      if (!deps.configured()) return res.status(503).json({ error: "成片功能暫時無法使用，請稍後再試。", code: "unavailable" });
      // 卡太久的不算「還在做」：先收掉並退款，不然這個人就再也不能用這個功能。
      let running = false;
      for (const r of await deps.listRows(userId)) {
        if (r.type !== FINISH_VIDEO_TYPE || !IN_FLIGHT.has(r.status)) continue;
        if (isStuck(r, STUCK_SOLO_VIDEO_MS)) await deps.failAndRefund(r.id, FINISH_INTERRUPTED).catch(console.error);
        else running = true;
      }
      if (running) {
        return res.status(409).json({ error: "上一支成片還在製作中，請等它完成再做下一支。", code: "in_progress" });
      }

      const cost = finishCost(broll);
      const short = { error: `積分不足，這支成片需要 ${cost} 積分。`, code: "insufficient_credits", required: cost };
      if ((user.credits ?? 0) < cost) return res.status(402).json({ ...short, current: user.credits ?? 0 });
      try { await deps.deductCredits(userId, cost, `成片製作 ${cost} 積分（配圖 ${broll} 張）`); }
      catch { return res.status(402).json(short); }

      let row: FinishRow;
      try { row = await deps.createRow({ userId, sourceUrl, text, options: JSON.stringify({ title, broll, subtitles, sourceId, style, name, role }), credits: cost }); }
      catch (e) {
        await deps.addCredits(userId, cost, `成片建立失敗退還 ${cost} 積分`).catch(console.error);
        throw e;
      }
      processFinishedVideo(row.id, deps).catch(console.error);
      res.json({ ...publicRow(row, deps), heldCredits: cost, baseCost: FINISH_BASE_COST, brollCost: FINISH_BROLL_COST });
    } catch (e) {
      console.error("[Finish] create failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "成片建立失敗，請稍後再試。" });
    }
  });

  app.get("/api/finished-videos/:id", deps.requireAuth, async (req, res) => {
    try {
      const row = await deps.getRow(req.params.id);
      if (!row || row.userId !== (req as any).session.userId || row.type !== FINISH_VIDEO_TYPE) return res.status(404).json({ error: "找不到這支成片。" });
      res.json(publicRow(row, deps));
    } catch (e) {
      console.error("[Finish] read failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "讀取成片失敗。" });
    }
  });
}
