// 漫劇台詞配音：AtlasCloud 上的 Gemini 3.1 Flash TTS。
// 每個角色資產（S1、S2…）帶一個 voice，說話的角色是那一幕 locks 的第一個角色。

export const DRAMA_TTS_MODEL = "google/gemini-3.1-flash-tts";
/** 每一句台詞配音的積分（Atlas 牌價約 US$0.003／句）。 */
export const DRAMA_VOICE_COST = 1;

export type DramaVoice = { id: string; gender: "female" | "male"; label: string };

/** Gemini 預設聲線，挑適合短劇的幾個，label 是給使用者看的說明。 */
export const DRAMA_VOICES: DramaVoice[] = [
  { id: "Leda", gender: "female", label: "年輕女聲・清亮" },
  { id: "Kore", gender: "female", label: "女聲・堅定" },
  { id: "Aoede", gender: "female", label: "女聲・輕快" },
  { id: "Vindemiatrix", gender: "female", label: "女聲・溫柔" },
  { id: "Sulafat", gender: "female", label: "女聲・溫暖" },
  { id: "Gacrux", gender: "female", label: "熟齡女聲・沉穩" },
  { id: "Puck", gender: "male", label: "年輕男聲・開朗" },
  { id: "Charon", gender: "male", label: "男聲・沉穩" },
  { id: "Orus", gender: "male", label: "男聲・堅定" },
  { id: "Fenrir", gender: "male", label: "男聲・激動" },
  { id: "Algenib", gender: "male", label: "男聲・沙啞" },
  { id: "Iapetus", gender: "male", label: "男聲・清晰" },
];

const IDS = new Set(DRAMA_VOICES.map(v => v.id));
export function isDramaVoice(v: unknown): v is string {
  return typeof v === "string" && IDS.has(v);
}

/** 給寫腳本的 AI 看的聲線清單。 */
export function dramaVoiceMenu(): string {
  return DRAMA_VOICES.map(v => `${v.id}（${v.gender === "female" ? "女" : "男"}，${v.label}）`).join("、");
}

/** 沒指定聲線時：依 lock 裡的性別字眼猜，猜不到用 index 輪流。 */
export function guessDramaVoice(lock: string, index: number): string {
  const female = /女|她|少女|女孩|女子|女性|小姐|阿姨|奶奶|媽|姐|妹|woman|girl|female/i.test(lock);
  const male = /男|他|少年|男孩|男子|男性|先生|叔|爺|爸|哥|弟|man|boy|male/i.test(lock);
  if (female && !male) return index % 2 ? "Kore" : "Leda";
  if (male && !female) return index % 2 ? "Charon" : "Puck";
  return index % 2 ? "Puck" : "Leda";
}

/** 一幕台詞用的聲線：說話的角色是那一幕 locks 的第一個角色（S…）。 */
export function dramaSceneVoice(scene: { locks?: Array<{ id?: string; lock?: string; voice?: string }> | null; useCharA?: boolean; useCharB?: boolean } | null | undefined): string {
  const speaker = (scene?.locks ?? []).find(l => typeof l?.id === "string" && l.id.startsWith("S"));
  if (speaker && isDramaVoice(speaker.voice)) return speaker.voice;
  const idx = speaker?.id ? Math.max(0, parseInt(speaker.id.slice(1), 10) - 1 || 0) : scene?.useCharA === false && scene?.useCharB !== false ? 1 : 0;
  return guessDramaVoice(speaker?.lock ?? "", idx);
}

/** 這一幕的台詞還要不要配音（沒配過，或台詞、聲線改過）。 */
export function needsDramaVoice(scene: { dialogue?: string | null; dialogueAudioUrl?: string; dialogueAudioText?: string; dialogueAudioVoice?: string; locks?: any; useCharA?: boolean; useCharB?: boolean }): boolean {
  if (!scene.dialogue?.trim()) return false;
  return !(scene.dialogueAudioUrl && scene.dialogueAudioText === scene.dialogue && scene.dialogueAudioVoice === dramaSceneVoice(scene));
}

/** 送給 TTS 的文字：英文指令讓它用台灣華語、帶情緒地唸，指令本身不會被唸出來。 */
export function dramaSpeechText(line: string, emotion?: string): string {
  const tone = emotion?.trim() ? `, sounding ${emotion.trim()}` : ", with the emotion that fits the line";
  return `Say this line in natural Taiwanese Mandarin as a drama actor${tone}: ${line.trim()}`;
}
