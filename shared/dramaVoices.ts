// 漫劇台詞配音與 UGC 旁白：預設用 AtlasCloud 上的 ElevenLabs v4（較自然、不做作）；
// 舊專案存的 Gemini 3.1 Flash TTS 聲線照樣能用。
// 每個角色資產（S1、S2…）帶一個 voice，說話的角色是那一幕 locks 的第一個角色。

export const ELEVEN_TTS_MODEL = "elevenlabs/v4/text-to-speech";
export const GEMINI_TTS_MODEL = "google/gemini-3.1-flash-tts";
/** @deprecated 用 speechRequest() 依聲線決定模型。 */
export const DRAMA_TTS_MODEL = GEMINI_TTS_MODEL;
/** 每一句台詞配音的積分（ElevenLabs v4 一句 60 字約 US$0.005，Gemini 約 US$0.003）。 */
export const DRAMA_VOICE_COST = 1;

export type DramaVoice = { id: string; gender: "female" | "male"; label: string; engine: "eleven" | "gemini" };

/** ElevenLabs v4 在前（預設）；River、Charlie 是中文母語聲線，其他是多語聲線。label 是給使用者看的說明。 */
export const DRAMA_VOICES: DramaVoice[] = [
  { id: "River", gender: "female", label: "女聲・自然（中文，推薦）", engine: "eleven" },
  { id: "Sarah", gender: "female", label: "年輕女聲・柔和", engine: "eleven" },
  { id: "Jessica", gender: "female", label: "女聲・活潑溫暖", engine: "eleven" },
  { id: "Lily", gender: "female", label: "女聲・知性", engine: "eleven" },
  { id: "Charlie", gender: "male", label: "男聲・自然（中文，推薦）", engine: "eleven" },
  { id: "Brian", gender: "male", label: "男聲・低沉", engine: "eleven" },
  { id: "Daniel", gender: "male", label: "男聲・沉穩", engine: "eleven" },
  { id: "Roger", gender: "male", label: "男聲・隨性", engine: "eleven" },
  { id: "Leda", gender: "female", label: "舊版 Gemini・年輕女聲", engine: "gemini" },
  { id: "Kore", gender: "female", label: "舊版 Gemini・女聲堅定", engine: "gemini" },
  { id: "Aoede", gender: "female", label: "舊版 Gemini・女聲輕快", engine: "gemini" },
  { id: "Vindemiatrix", gender: "female", label: "舊版 Gemini・女聲溫柔", engine: "gemini" },
  { id: "Sulafat", gender: "female", label: "舊版 Gemini・女聲溫暖", engine: "gemini" },
  { id: "Gacrux", gender: "female", label: "舊版 Gemini・熟齡女聲", engine: "gemini" },
  { id: "Puck", gender: "male", label: "舊版 Gemini・年輕男聲", engine: "gemini" },
  { id: "Charon", gender: "male", label: "舊版 Gemini・男聲沉穩", engine: "gemini" },
  { id: "Orus", gender: "male", label: "舊版 Gemini・男聲堅定", engine: "gemini" },
  { id: "Fenrir", gender: "male", label: "舊版 Gemini・男聲激動", engine: "gemini" },
  { id: "Algenib", gender: "male", label: "舊版 Gemini・男聲沙啞", engine: "gemini" },
  { id: "Iapetus", gender: "male", label: "舊版 Gemini・男聲清晰", engine: "gemini" },
];
/** 新的選單只列 ElevenLabs 聲線；舊專案的 Gemini 聲線仍可讀、可配。 */
export const PICKABLE_VOICES = DRAMA_VOICES.filter(v => v.engine === "eleven");

const IDS = new Set(DRAMA_VOICES.map(v => v.id));
export function isDramaVoice(v: unknown): v is string {
  return typeof v === "string" && IDS.has(v);
}

/** 給寫腳本的 AI 看的聲線清單。 */
export function dramaVoiceMenu(): string {
  return PICKABLE_VOICES.map(v => `${v.id}（${v.gender === "female" ? "女" : "男"}，${v.label}）`).join("、");
}

/** 沒指定聲線時：依 lock 裡的性別字眼猜，猜不到用 index 輪流。 */
export function guessDramaVoice(lock: string, index: number): string {
  const female = /女|她|少女|女孩|女子|女性|小姐|阿姨|奶奶|媽|姐|妹|woman|girl|female/i.test(lock);
  const male = /男|他|少年|男孩|男子|男性|先生|叔|爺|爸|哥|弟|man|boy|male/i.test(lock);
  if (female && !male) return index % 2 ? "Sarah" : "River";
  if (male && !female) return index % 2 ? "Brian" : "Charlie";
  return index % 2 ? "Charlie" : "River";
}

/** 舊的 Gemini 聲線（較做作）自動換成同性別的 ElevenLabs 聲線。 */
export function upgradeVoice(voice: string, lock = ""): string {
  const v = DRAMA_VOICES.find(x => x.id === voice);
  if (!v || v.engine === "eleven") return voice;
  const deep = /沉|低|熟|沙啞|Charon|Gacrux|Algenib|Orus/i.test(`${v.label}${voice}${lock}`);
  return v.gender === "female" ? (deep ? "Lily" : "River") : (deep ? "Brian" : "Charlie");
}

/** 一幕台詞用的聲線：說話的角色是那一幕 locks 的第一個角色（S…）。 */
export function dramaSceneVoice(scene: { locks?: Array<{ id?: string; lock?: string; voice?: string }> | null; useCharA?: boolean; useCharB?: boolean } | null | undefined): string {
  const speaker = (scene?.locks ?? []).find(l => typeof l?.id === "string" && l.id.startsWith("S"));
  if (speaker && isDramaVoice(speaker.voice)) return upgradeVoice(speaker.voice, speaker.lock ?? "");
  const idx = speaker?.id ? Math.max(0, parseInt(speaker.id.slice(1), 10) - 1 || 0) : scene?.useCharA === false && scene?.useCharB !== false ? 1 : 0;
  return guessDramaVoice(speaker?.lock ?? "", idx);
}

/** 這一幕的台詞還要不要配音（沒配過，或台詞、聲線改過）。 */
export function needsDramaVoice(scene: { dialogue?: string | null; dialogueAudioUrl?: string; dialogueAudioText?: string; dialogueAudioVoice?: string; locks?: any; useCharA?: boolean; useCharB?: boolean }): boolean {
  if (!scene.dialogue?.trim()) return false;
  return !(scene.dialogueAudioUrl && scene.dialogueAudioText === scene.dialogue && scene.dialogueAudioVoice === dramaSceneVoice(scene));
}

/** 送給 TTS 的文字（Gemini 用）：英文指令讓它用台灣華語、帶情緒地唸，指令本身不會被唸出來。 */
export function dramaSpeechText(line: string, emotion?: string): string {
  const tone = emotion?.trim() ? `, sounding ${emotion.trim()}` : ", with the emotion that fits the line";
  return `Say this line in natural Taiwanese Mandarin as a drama actor${tone}: ${line.trim()}`;
}

/** 常見情緒 → ElevenLabs v4 的語氣標籤（方括號內的英文標籤不會被唸出來）。 */
const EMOTION_TAGS: Array<[RegExp, string]> = [
  [/生氣|憤怒|怒|angry/i, "angry"], [/開心|高興|興奮|雀躍|happy|excited/i, "excited"],
  [/難過|傷心|悲|哀|sad/i, "sad"], [/哭|哽咽|cry/i, "crying"], [/害怕|恐懼|驚恐|scared|afraid/i, "scared"],
  [/驚訝|吃驚|surprised/i, "surprised"], [/溫柔|輕聲|柔|gentle|soft/i, "softly"],
  [/小聲|低語|耳語|whisper/i, "whispers"], [/冷淡|冷漠|冷|cold/i, "coldly"], [/嘲|諷|sarcastic/i, "sarcastic"],
  [/緊張|焦急|nervous/i, "nervous"], [/笑|playful/i, "laughing"], [/疲|累|tired/i, "tired"],
];
export function emotionTag(emotion?: string | null): string | null {
  const e = (emotion ?? "").trim();
  if (!e) return null;
  return EMOTION_TAGS.find(([re]) => re.test(e))?.[1] ?? null;
}

export function voiceEngine(voice: string): "eleven" | "gemini" {
  return DRAMA_VOICES.find(v => v.id === voice)?.engine ?? "eleven";
}

/**
 * 一句配音要送給 AtlasCloud 的內容。ElevenLabs 會把整段文字唸出來，所以只加方括號語氣標籤；
 * Gemini 吃英文指令。style：drama（短劇台詞）或 ugc（帶貨旁白，口語、輕快）。
 */
export function speechRequest(voice: string, line: string, opts: { emotion?: string | null; style?: "drama" | "ugc" } = {}): { model: string; text: string; voice: string; extra: Record<string, unknown> } {
  const text = line.trim();
  if (voiceEngine(voice) === "gemini") {
    const said = opts.style === "ugc"
      ? `Say this in natural Taiwanese Mandarin, warm and casual like sharing with a friend, at a lively pace: ${text}`
      : dramaSpeechText(text, opts.emotion ?? undefined);
    return { model: GEMINI_TTS_MODEL, text: said, voice, extra: {} };
  }
  const tag = opts.style === "ugc" ? "warmly" : emotionTag(opts.emotion);
  return {
    model: ELEVEN_TTS_MODEL, voice,
    text: tag ? `[${tag}] ${text}` : text,
    extra: { language_code: "zh", stability: opts.style === "ugc" ? 0.45 : 0.4, similarity_boost: 0.75 },
  };
}
