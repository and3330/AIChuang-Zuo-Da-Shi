// 「我的聲音」：錄音樣本的建立、列表、刪除，以及用它配音。規則見 shared/customVoice.ts。
import type { Express, Request, Response, NextFunction } from "express";
import {
  CUSTOM_VOICE_MAX, CUSTOM_VOICE_MAX_SECONDS, CUSTOM_VOICE_MIN_SECONDS, cleanVoiceName, customVoiceId, customVoiceRef,
  isVoicePhrase, pickVoicePhrase, type CustomVoicePublic,
} from "@shared/customVoice";

export type VoiceRow = {
  id: string; userId: string; name: string; sampleUrl: string; sampleSeconds: number | null;
  providerVoiceId: string | null; lastUsedAt: Date | null; createdAt: Date | null;
};

export type CustomVoiceDeps = {
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  getUser(id: string): Promise<{ id: string; username?: string | null } | undefined>;
  configured(): boolean;
  slots(): number;
  store: {
    list(userId: string): Promise<VoiceRow[]>;
    get(id: string): Promise<VoiceRow | undefined>;
    create(row: { userId: string; name: string; sampleUrl: string; sampleSeconds: number | null; consentPhrase: string }): Promise<VoiceRow>;
    update(id: string, patch: Partial<Pick<VoiceRow, "providerVoiceId" | "lastUsedAt">>): Promise<unknown>;
    remove(id: string): Promise<unknown>;
    /** 目前建在 ElevenLabs 上的聲音，最久沒用的排前面。 */
    synced(): Promise<VoiceRow[]>;
  };
  /** 把上傳的錄音（物件路徑）轉成 mp3 並量秒數；讀不了就丟錯。 */
  prepareSample(objectPath: string): Promise<{ mp3: Buffer; seconds: number | null }>;
  /** 存到 CDN，回傳網址。 */
  putFile(buf: Buffer, remotePath: string): Promise<string>;
  /** 從我們的 CDN 把樣本抓回來。 */
  fetchSample(url: string): Promise<Buffer>;
  deleteFile(url: string): Promise<unknown>;
  provider: {
    createVoice(name: string, sample: Buffer): Promise<string>;
    deleteVoice(voiceId: string): Promise<void>;
    speak(voiceId: string, text: string): Promise<Buffer>;
  };
};

const pub = (r: VoiceRow): CustomVoicePublic => ({ id: r.id, ref: customVoiceRef(r.id), name: r.name, seconds: r.sampleSeconds, createdAt: r.createdAt });
const status = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as any).status) : 0);

/** 確保這個聲音建在 ElevenLabs 上，回傳 voice_id。名額滿了先把最久沒用的讓出來。 */
async function ensureProviderVoice(row: VoiceRow, deps: CustomVoiceDeps): Promise<string> {
  if (row.providerVoiceId) return row.providerVoiceId;
  const synced = await deps.store.synced();
  for (const old of synced.slice(0, Math.max(0, synced.length - deps.slots() + 1))) {
    if (old.providerVoiceId) await deps.provider.deleteVoice(old.providerVoiceId);
    await deps.store.update(old.id, { providerVoiceId: null });
  }
  const sample = await deps.fetchSample(row.sampleUrl);
  // ElevenLabs 上的名稱只放我們的 id，不放使用者取的名字或帳號。
  const voiceId = await deps.provider.createVoice(`aicz-${row.id.slice(0, 8)}`, sample);
  await deps.store.update(row.id, { providerVoiceId: voiceId });
  return voiceId;
}

/** 數位人用的：這個 voice 是不是這個人的聲音。 */
export async function ownsCustomVoice(userId: string, ref: string, deps: CustomVoiceDeps): Promise<boolean> {
  const id = customVoiceId(ref);
  if (!id || !deps.configured()) return false;
  const row = await deps.store.get(id);
  return !!row && row.userId === userId;
}

/** 用「我的聲音」唸一段話，回傳 mp3。聲音不屬於這個人就丟錯。 */
export async function speakWithCustomVoice(userId: string, ref: string, text: string, deps: CustomVoiceDeps): Promise<Buffer> {
  const id = customVoiceId(ref);
  const row = id ? await deps.store.get(id) : undefined;
  if (!row || row.userId !== userId) throw new Error("找不到這個聲音");
  let voiceId = await ensureProviderVoice(row, deps);
  let audio: Buffer;
  try { audio = await deps.provider.speak(voiceId, text); }
  catch (e) {
    // 聲音在 ElevenLabs 那邊被刪了（人工清理、帳號換過）：重建一次再試。
    if (status(e) !== 404 && status(e) !== 400) throw e;
    await deps.store.update(row.id, { providerVoiceId: null });
    voiceId = await ensureProviderVoice({ ...row, providerVoiceId: null }, deps);
    audio = await deps.provider.speak(voiceId, text);
  }
  await deps.store.update(row.id, { lastUsedAt: new Date() });
  return audio;
}

export function registerCustomVoiceRoutes(app: Express, deps: CustomVoiceDeps): void {
  app.get("/api/voices", deps.requireAuth, async (req, res) => {
    try {
      const rows = deps.configured() ? await deps.store.list((req as any).session.userId) : [];
      res.json({
        available: deps.configured(), max: CUSTOM_VOICE_MAX, phrase: pickVoicePhrase(),
        minSeconds: CUSTOM_VOICE_MIN_SECONDS, maxSeconds: CUSTOM_VOICE_MAX_SECONDS, voices: rows.map(pub),
      });
    } catch (e) {
      console.error("[Voice] list failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "讀取我的聲音失敗。" });
    }
  });

  app.post("/api/voices", deps.requireAuth, async (req, res) => {
    const userId = (req as any).session.userId as string;
    try {
      const user = await deps.getUser(userId);
      if (!user) return res.status(404).json({ error: "找不到使用者。" });
      if (!deps.configured()) return res.status(503).json({ error: "我的聲音功能還沒開通，請稍後再試。", code: "unavailable" });
      const body = req.body ?? {};
      const name = cleanVoiceName(body.name);
      if (!name) return res.status(400).json({ error: "請幫這個聲音取個名字。", code: "name_required" });
      const audio = typeof body.audio === "string" ? body.audio.trim() : "";
      if (!audio.startsWith("/objects/")) return res.status(400).json({ error: "請先錄音或上傳一段錄音。", code: "audio_required" });
      if (!isVoicePhrase(body.phrase)) return res.status(400).json({ error: "請照著畫面上的句子唸。", code: "phrase_invalid" });
      if (body.consent !== true) return res.status(400).json({ error: "請先確認這是你本人的聲音，或已經取得聲音主人的同意。", code: "consent_required" });
      if ((await deps.store.list(userId)).length >= CUSTOM_VOICE_MAX) {
        return res.status(409).json({ error: `最多只能存 ${CUSTOM_VOICE_MAX} 個聲音，請先刪掉一個。`, code: "too_many" });
      }

      let sample: { mp3: Buffer; seconds: number | null };
      try { sample = await deps.prepareSample(audio); }
      catch { return res.status(400).json({ error: "這段錄音讀不了，請重新錄一次。", code: "audio_invalid" }); }
      if (sample.seconds == null) return res.status(400).json({ error: "這段錄音讀不了，請重新錄一次。", code: "audio_invalid" });
      if (sample.seconds < CUSTOM_VOICE_MIN_SECONDS) return res.status(400).json({ error: `錄音太短了，至少要 ${CUSTOM_VOICE_MIN_SECONDS} 秒。`, code: "audio_too_short" });
      if (sample.seconds > CUSTOM_VOICE_MAX_SECONDS) return res.status(400).json({ error: `錄音太長了，最多 ${CUSTOM_VOICE_MAX_SECONDS} 秒。`, code: "audio_too_long" });

      const folder = user.username || userId;
      const sampleUrl = await deps.putFile(sample.mp3, `users/${folder}/voices/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.mp3`);
      const row = await deps.store.create({ userId, name, sampleUrl, sampleSeconds: sample.seconds, consentPhrase: body.phrase });
      // 馬上建到 ElevenLabs，建不起來就整個收掉，不要留一個不能用的聲音。
      try { await ensureProviderVoice(row, deps); }
      catch (e) {
        console.error("[Voice] provider create failed:", e instanceof Error ? e.message.slice(0, 300) : e);
        await deps.store.remove(row.id).catch(console.error);
        await Promise.resolve(deps.deleteFile(sampleUrl)).catch(console.error);
        return res.status(502).json({ error: "這段錄音沒辦法做成聲音，請在安靜的地方重新錄一次。", code: "provider_failed" });
      }
      res.json(pub(row));
    } catch (e) {
      console.error("[Voice] create failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "建立聲音失敗，請稍後再試。" });
    }
  });

  app.delete("/api/voices/:id", deps.requireAuth, async (req, res) => {
    try {
      const row = await deps.store.get(req.params.id);
      if (!row || row.userId !== (req as any).session.userId) return res.status(404).json({ error: "找不到這個聲音。" });
      if (row.providerVoiceId && deps.configured()) {
        try { await deps.provider.deleteVoice(row.providerVoiceId); }
        catch (e) {
          // ElevenLabs 那邊沒刪掉就不要說刪好了：聲音是個資，要真的刪乾淨。
          console.error("[Voice] provider delete failed:", e instanceof Error ? e.message.slice(0, 300) : e);
          return res.status(502).json({ error: "刪除失敗，請稍後再試一次。", code: "provider_failed" });
        }
      }
      await Promise.resolve(deps.deleteFile(row.sampleUrl)).catch(e => console.error("[Voice] sample delete failed:", e instanceof Error ? e.message : e));
      await deps.store.remove(row.id);
      res.json({ ok: true });
    } catch (e) {
      console.error("[Voice] delete failed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "刪除失敗，請稍後再試一次。" });
    }
  });
}
