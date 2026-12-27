// 「我的聲音」：使用者錄一段自己的聲音，之後數位人可以用這個聲音說話。
//
// 聲音複製直連 ElevenLabs（Instant Voice Cloning）。AtlasCloud 上的 ElevenLabs 只收預設聲線
// 或公開聲音庫，私人複製的聲音用不了，所以這一塊例外，不走 AtlasCloud（老闆 2026-12-27 同意）。
//
// 錄音樣本存在我們自己的 CDN；ElevenLabs 帳號的聲音名額有限，所以只在要配音時才把聲音建上去，
// 名額滿了就把最久沒用的那個從 ElevenLabs 刪掉（樣本還在，下次用再重建）。

/** 一個帳號最多存幾個聲音。 */
export const CUSTOM_VOICE_MAX = 3;
/** 錄音長度限制（秒）。 */
export const CUSTOM_VOICE_MIN_SECONDS = 10;
export const CUSTOM_VOICE_MAX_SECONDS = 60;
/** 錄音檔大小上限。 */
export const CUSTOM_VOICE_MAX_BYTES = 15 * 1024 * 1024;
export const CUSTOM_VOICE_NAME_MAX = 12;
/** 用自己的聲音做一支數位人，另外加收的積分（ElevenLabs 配音約 US$0.02／支，另含月費攤提）。 */
export const CUSTOM_VOICE_SURCHARGE = 2;

/** 數位人 voice 欄位裡代表「我的聲音」的寫法：my:<id>。 */
export const CUSTOM_VOICE_PREFIX = "my:";
export function customVoiceRef(id: string): string { return `${CUSTOM_VOICE_PREFIX}${id}`; }
export function customVoiceId(ref: unknown): string | null {
  if (typeof ref !== "string" || !ref.startsWith(CUSTOM_VOICE_PREFIX)) return null;
  const id = ref.slice(CUSTOM_VOICE_PREFIX.length);
  return /^[A-Za-z0-9-]{8,64}$/.test(id) ? id : null;
}

/** 錄音時要照著唸的句子（隨機出一句）。每句約 12 到 15 秒，唸完剛好夠長。 */
export const CUSTOM_VOICE_PHRASES = [
  "大家好，這是我本人的聲音。今天天氣很好，我想錄一段話，讓我的數位人也能用我的聲音說話。我平常喜歡散步、喝茶，也喜歡跟朋友聊天。",
  "你好，現在說話的是我本人。我同意用這段錄音來做我自己的聲音。早上我會先喝一杯溫開水，再出門走走，看看花，也看看路上的人。",
  "嗨，這段錄音是我自己錄的。我想讓影片裡的我，用我真正的聲音跟大家打招呼。希望你今天過得順利，吃得好，睡得好，心情也很好。",
  "哈囉，我正在錄自己的聲音。這個聲音只會用在我自己的作品裡。我最喜歡的季節是秋天，天氣涼涼的，很適合出門走走，也很適合拍照。",
] as const;

export function pickVoicePhrase(seed = Math.random()): string {
  return CUSTOM_VOICE_PHRASES[Math.min(CUSTOM_VOICE_PHRASES.length - 1, Math.floor(seed * CUSTOM_VOICE_PHRASES.length))];
}
export function isVoicePhrase(p: unknown): p is string {
  return typeof p === "string" && (CUSTOM_VOICE_PHRASES as readonly string[]).includes(p);
}

export function cleanVoiceName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, CUSTOM_VOICE_NAME_MAX) : "";
}

export type CustomVoicePublic = { id: string; ref: string; name: string; seconds: number | null; createdAt: string | Date | null };
