// ElevenLabs 直連：只給「我的聲音」（聲音複製）用。其他生成一律走 AtlasCloud。
// 金鑰在環境變數 ELEVENLABS_API_KEY，不寫進紀錄、回應或前端。
//
// API（2026-12-27 對照官方文件）：
//   POST   /v1/voices/add                multipart：name、files → { voice_id, requires_verification }
//   DELETE /v1/voices/{voice_id}         → { status: "ok" }
//   POST   /v1/text-to-speech/{voice_id} JSON：text、model_id、voice_settings → 音檔

const BASE = "https://api.elevenlabs.io";

export class ElevenLabsError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function key(): string {
  const k = process.env.ELEVENLABS_API_KEY?.trim();
  if (!k) throw new ElevenLabsError("ElevenLabs 尚未設定", 503);
  return k;
}

export function elevenLabsConfigured(): boolean {
  return !!process.env.ELEVENLABS_API_KEY?.trim();
}

/** 帳號方案能放幾個複製聲音；留一點空間給人工在後台建的。 */
export function elevenLabsVoiceSlots(): number {
  const n = Number(process.env.ELEVENLABS_VOICE_SLOTS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 8;
}

function ttsModel(): string {
  return process.env.ELEVENLABS_TTS_MODEL?.trim() || "eleven_multilingual_v2";
}

async function fail(what: string, r: Response): Promise<never> {
  // 回應內容只留一小段做除錯；裡面不會有金鑰。
  const body = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
  throw new ElevenLabsError(`ElevenLabs ${what}失敗 (${r.status}) ${body}`, r.status);
}

export async function elevenCreateVoice(name: string, sample: Buffer): Promise<string> {
  const form = new FormData();
  form.append("name", name);
  form.append("files", new Blob([sample], { type: "audio/mpeg" }), "sample.mp3");
  const r = await fetch(`${BASE}/v1/voices/add`, { method: "POST", headers: { "xi-api-key": key() }, body: form, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) await fail("建立聲音", r);
  const data = await r.json() as { voice_id?: string; requires_verification?: boolean };
  if (!data.voice_id) throw new ElevenLabsError("ElevenLabs 建立聲音沒有回傳 voice_id", 502);
  if (data.requires_verification) {
    // 這個聲音跟公開聲音庫裡的某個聲音太像，ElevenLabs 要另外驗證才能用：不留著佔名額。
    await elevenDeleteVoice(data.voice_id).catch(() => {});
    throw new ElevenLabsError("ElevenLabs 要求額外驗證這個聲音", 409);
  }
  return data.voice_id;
}

/** 刪掉 ElevenLabs 上的聲音；本來就不在（404）也算成功。 */
export async function elevenDeleteVoice(voiceId: string): Promise<void> {
  const r = await fetch(`${BASE}/v1/voices/${encodeURIComponent(voiceId)}`, { method: "DELETE", headers: { "xi-api-key": key() }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok && r.status !== 404 && r.status !== 400) await fail("刪除聲音", r);
}

/** 用指定聲音唸一段話，回傳 mp3。 */
export async function elevenSpeak(voiceId: string, text: string): Promise<Buffer> {
  const r = await fetch(`${BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key(), "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: ttsModel(), voice_settings: { stability: 0.45, similarity_boost: 0.8 } }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) await fail("配音", r);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1000) throw new ElevenLabsError("ElevenLabs 配音回傳的音檔是空的", 502);
  return buf;
}
