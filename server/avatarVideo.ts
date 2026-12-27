// 數位人：一張人像照 + 一段話 → 會開口說話的影片（HeyGen Avatar 6 Turbo，經 AtlasCloud）。
//
//   POST /api/avatar-videos        { image, text, voice, consent }  建立任務，先扣預估積分
//   GET  /api/avatar-videos        自己最近的數位人影片
//   GET  /api/avatar-videos/:id    查單一任務（只能查自己的）
//
// 流程：驗證輸入 → 扣預估積分 → 建立紀錄（video_generations，type = digital-human）→ 背景執行：
// 文字轉語音 → 語音轉存 CDN 並量秒數 → 照片轉成公開的 JPEG → HeyGen 生成 → 影片轉存 CDN →
// 完成後照實際秒數結算，多扣的退回。任何一步失敗都全額退回先扣的積分。
//
// 計價與字數上限在 shared/avatarVideo.ts。所有外部服務都由 deps 注入（測試用假的）。
import type { Express, Request, Response, NextFunction } from "express";
import { isStuck, STUCK_SOLO_VIDEO_MS } from "./stuckJobs";
import {
  AVATAR_COST_PER_SECOND, AVATAR_MAX_CHARS, AVATAR_MAX_SECONDS, AVATAR_MODEL, AVATAR_VIDEO_TYPE,
  avatarCost, avatarHoldCost, billableAvatarSeconds, cleanAvatarText, estimateAvatarSeconds,
} from "@shared/avatarVideo";
import { PICKABLE_VOICES, speechRequest } from "@shared/dramaVoices";
import { CUSTOM_VOICE_SURCHARGE, customVoiceId } from "@shared/customVoice";
import { failureKind } from "./generationFailure";

export const AVATAR_FAILED = "數位人影片生成失敗，積分已退回，請稍後再試。";
export const AVATAR_COPYRIGHT = "照片可能是名人或有版權的角色，被生成服務擋下，積分已退回。請換成本人照片再試。";
export const AVATAR_CONTENT = "照片或要說的話沒有通過生成服務的安全審查，積分已退回。請更換照片或修改內容再試。";
export const AVATAR_INTERRUPTED = "數位人影片製作中斷了，積分已退回，請再試一次。";
export const AVATAR_TIMEOUT = "數位人影片生成逾時，積分已退回，請稍後再試。";
export const AVATAR_TOO_LONG = "這段話唸出來太長了，積分已退回。請把內容縮短再試。";

/** 給使用者看的失敗原因。供應商的原始錯誤只寫進伺服器紀錄，不存進資料庫、不回給前端。 */
export function avatarFailureMessage(raw: string): string {
  if (raw === AVATAR_TOO_LONG) return raw;
  const kind = failureKind(raw);
  return kind === "copyright" ? AVATAR_COPYRIGHT : kind === "content" ? AVATAR_CONTENT : kind === "timeout" ? AVATAR_TIMEOUT : AVATAR_FAILED;
}

export type AvatarRow = {
  id: string;
  userId: string;
  type: string;
  status: string;
  prompt: string;
  originalImageUrl: string | null;
  referenceAudioUrl?: string | null;
  generatedVideoUrl?: string | null;
  bunnyVideoUrl?: string | null;
  duration?: number | null;
  creditsUsed?: number | null;
  errorMessage?: string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
};

export type AvatarUser = { id: string; username?: string | null; credits?: number | null; isAdmin?: boolean | null };

export type AvatarDeps = {
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  getUser(id: string): Promise<AvatarUser | undefined>;
  /** 餘額不足要丟錯（訊息不會回給使用者）。 */
  deductCredits(userId: string, amount: number, description: string): Promise<unknown>;
  addCredits(userId: string, amount: number, description: string): Promise<unknown>;
  createRow(row: { userId: string; image: string; text: string; voice: string; seconds: number; credits: number }): Promise<AvatarRow>;
  getRow(id: string): Promise<AvatarRow | undefined>;
  updateRow(id: string, updates: Partial<AvatarRow> & Record<string, unknown>): Promise<unknown>;
  listRows(userId: string): Promise<AvatarRow[]>;
  /** 標成失敗並退回 creditsUsed；已經是失敗就不重複退。 */
  failAndRefund(id: string, message: string): Promise<unknown>;
  /** 圖片來源能不能用：自己上傳的物件路徑，或白名單內的 https 網址。不能用就丟錯。 */
  checkImage(image: string): void;
  /** 這段話能不能生成（站內的內容規則）；可以就回 null。 */
  refuse(text: string, user: AvatarUser, req: Request): { status: number; body: { error: string; code?: string } } | null;
  configured(): boolean;
  /** 文字轉語音，回傳供應商的音檔網址。 */
  speech(req: { model: string; text: string; voice: string; extra: Record<string, unknown> }): Promise<string>;
  /** 把語音轉存成公開、長期有效的網址，並量出秒數（量不到回 null）。 */
  storeAudio(providerUrl: string, userFolder: string, id: string): Promise<{ url: string; seconds: number | null }>;
  /** 把照片變成公開的 JPEG 網址。 */
  publicImage(image: string, userFolder: string, id: string): Promise<string>;
  generate(args: { image: string; audio: string; seconds: number }): Promise<{ videoUrl: string; predictionId: string; processingTime: number }>;
  /** 影片轉存 CDN；失敗回 undefined（保留供應商網址）。 */
  storeVideo(providerUrl: string, userFolder: string, id: string): Promise<string | undefined>;
  /** 把存在資料庫的網址整理成給前端用的網址。 */
  fixUrl?(url: string | null | undefined): string | null | undefined;
  /** 「我的聲音」（shared/customVoice.ts）。沒接就只能用內建聲線。 */
  customVoice?: {
    owns(userId: string, voice: string): Promise<boolean>;
    /** 用這個人的聲音唸，存好後回傳公開網址與秒數。 */
    speech(userId: string, voice: string, text: string, userFolder: string, id: string): Promise<{ url: string; seconds: number | null }>;
  };
};

const VOICE_IDS = new Set(PICKABLE_VOICES.map(v => v.id));
const IN_FLIGHT = new Set(["pending", "processing"]);

function publicRow(r: AvatarRow, deps: AvatarDeps) {
  const video = (deps.fixUrl ? deps.fixUrl(r.bunnyVideoUrl) : r.bunnyVideoUrl) || r.generatedVideoUrl || null;
  return {
    id: r.id,
    status: r.status,
    text: r.prompt,
    videoUrl: r.status === "completed" ? video : null,
    seconds: r.duration ?? null,
    creditsUsed: r.creditsUsed ?? null,
    error: r.status === "failed" ? (r.errorMessage || AVATAR_FAILED) : null,
    createdAt: r.createdAt ?? null,
  };
}

/** 背景執行一個數位人任務。不丟錯：失敗時退回積分並把紀錄標成失敗。 */
export async function processAvatarVideo(id: string, voice: string, deps: AvatarDeps): Promise<void> {
  try {
    const row = await deps.getRow(id);
    if (!row || row.status !== "pending") return;
    await deps.updateRow(id, { status: "processing" });
    const user = await deps.getUser(row.userId);
    const folder = user?.username || row.userId;
    const hold = row.creditsUsed ?? 0;

    const custom = customVoiceId(voice) !== null;
    const extra = custom ? CUSTOM_VOICE_SURCHARGE : 0;
    const audio = custom
      ? await deps.customVoice!.speech(row.userId, voice, row.prompt, folder, id)
      : await deps.storeAudio(await deps.speech(speechRequest(voice, row.prompt, { style: "ugc" })), folder, id);
    const audioSeconds = audio.seconds ?? estimateAvatarSeconds(row.prompt);
    if (audioSeconds > AVATAR_MAX_SECONDS) throw new Error(AVATAR_TOO_LONG);
    const seconds = billableAvatarSeconds(audioSeconds);
    await deps.updateRow(id, { referenceAudioUrl: audio.url });

    const image = await deps.publicImage(row.originalImageUrl || "", folder, id);
    const result = await deps.generate({ image, audio: audio.url, seconds });
    await deps.updateRow(id, { taskId: result.predictionId });
    const stored = await deps.storeVideo(result.videoUrl, folder, id);

    // 結算：照實際秒數，最多就是先扣的那筆；多扣的退回。
    const finalCost = Math.min(hold, avatarCost(seconds) + extra);
    await deps.updateRow(id, {
      status: "completed",
      generatedVideoUrl: result.videoUrl,
      bunnyVideoUrl: stored ?? null,
      processingTime: result.processingTime,
      duration: seconds,
      creditsUsed: finalCost,
    });
    if (hold > finalCost) {
      await deps.addCredits(row.userId, hold - finalCost, `數位人影片實際 ${seconds} 秒，退回多扣的 ${hold - finalCost} 積分`)
        .catch(e => console.error(`[Avatar] settlement refund failed for ${id}:`, e instanceof Error ? e.message : e));
    }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    console.error(`[Avatar] ${id} failed:`, raw.slice(0, 300));
    try { await deps.failAndRefund(id, avatarFailureMessage(raw)); }
    catch (refundError) { console.error(`[Avatar] refund failed for ${id}:`, refundError instanceof Error ? refundError.message : refundError); }
  }
}

export function registerAvatarVideoRoutes(app: Express, deps: AvatarDeps): void {
  app.post("/api/avatar-videos", deps.requireAuth, async (req, res) => {
    const userId = (req as any).session.userId as string;
    try {
      const user = await deps.getUser(userId);
      if (!user) return res.status(404).json({ error: "找不到使用者。" });

      // 先把所有輸入驗完，才扣積分。
      const body = req.body ?? {};
      const text = cleanAvatarText(body.text);
      if (!text) return res.status(400).json({ error: "請輸入要讓數位人說的話。", code: "text_required" });
      if (text.length > AVATAR_MAX_CHARS) return res.status(400).json({ error: `內容太長了，最多 ${AVATAR_MAX_CHARS} 個字。`, code: "text_too_long" });
      const voice = typeof body.voice === "string" ? body.voice : "";
      const custom = customVoiceId(voice) !== null;
      if (custom ? !(await deps.customVoice?.owns(userId, voice)) : !VOICE_IDS.has(voice)) {
        return res.status(400).json({ error: "請選一個聲音。", code: "voice_invalid" });
      }
      const image = typeof body.image === "string" ? body.image.trim() : "";
      if (!image) return res.status(400).json({ error: "請先上傳一張人像照片。", code: "image_required" });
      try { deps.checkImage(image); }
      catch { return res.status(400).json({ error: "這張照片無法使用，請重新上傳。", code: "image_invalid" }); }
      if (body.consent !== true) return res.status(400).json({ error: "請先確認這是你本人的照片，或已經取得照片中人物的同意。", code: "consent_required" });
      const refusal = deps.refuse(text, user, req);
      if (refusal) return res.status(refusal.status).json(refusal.body);
      if (!deps.configured()) return res.status(503).json({ error: "數位人功能暫時無法使用，請稍後再試。", code: "unavailable" });
      // 卡太久的不算「還在做」：先收掉並退款，不然這個人就再也不能用這個功能。
      let running = false;
      for (const r of await deps.listRows(userId)) {
        if (r.type !== AVATAR_VIDEO_TYPE || !IN_FLIGHT.has(r.status)) continue;
        if (isStuck(r, STUCK_SOLO_VIDEO_MS)) await deps.failAndRefund(r.id, AVATAR_INTERRUPTED).catch(console.error);
        else running = true;
      }
      if (running) return res.status(409).json({ error: "上一支數位人影片還在製作中，請等它完成再做下一支。", code: "in_progress" });

      const seconds = estimateAvatarSeconds(text);
      const hold = avatarHoldCost(text) + (custom ? CUSTOM_VOICE_SURCHARGE : 0);
      if ((user.credits ?? 0) < hold) {
        return res.status(402).json({ error: `積分不足，這段話預估需要 ${hold} 積分。`, code: "insufficient_credits", required: hold, current: user.credits ?? 0 });
      }
      try { await deps.deductCredits(userId, hold, `數位人影片預扣 ${hold} 積分（預估 ${seconds} 秒）`); }
      catch { return res.status(402).json({ error: `積分不足，這段話預估需要 ${hold} 積分。`, code: "insufficient_credits", required: hold }); }

      let row: AvatarRow;
      try { row = await deps.createRow({ userId, image, text, voice, seconds, credits: hold }); }
      catch (e) {
        await deps.addCredits(userId, hold, `數位人影片建立失敗退還 ${hold} 積分`).catch(console.error);
        throw e;
      }
      processAvatarVideo(row.id, voice, deps).catch(console.error);
      res.json({ ...publicRow(row, deps), estimatedSeconds: seconds, heldCredits: hold, costPerSecond: AVATAR_COST_PER_SECOND, model: AVATAR_MODEL });
    } catch (e) {
      console.error("[Avatar] create failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "數位人影片建立失敗，請稍後再試。" });
    }
  });

  app.get("/api/avatar-videos", deps.requireAuth, async (req, res) => {
    try {
      const rows = (await deps.listRows((req as any).session.userId)).filter(r => r.type === AVATAR_VIDEO_TYPE).slice(0, 20);
      res.json(rows.map(r => publicRow(r, deps)));
    } catch (e) {
      console.error("[Avatar] list failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "讀取數位人影片失敗。" });
    }
  });

  app.get("/api/avatar-videos/:id", deps.requireAuth, async (req, res) => {
    try {
      const row = await deps.getRow(req.params.id);
      if (!row || row.userId !== (req as any).session.userId || row.type !== AVATAR_VIDEO_TYPE) return res.status(404).json({ error: "找不到這支影片。" });
      res.json(publicRow(row, deps));
    } catch (e) {
      console.error("[Avatar] get failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "讀取數位人影片失敗。" });
    }
  });
}
