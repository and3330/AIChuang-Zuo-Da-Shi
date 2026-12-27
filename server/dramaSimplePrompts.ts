// 漫劇簡單模式用到的 AI 提示詞與回覆整理（不碰資料庫，可以單獨測試）。
import type { DramaScene } from "@shared/schema";
import { DIALOGUE_MAX_CHARS } from "@shared/dramaMotion";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** 看照片寫固定外觀：跟腳本裡角色的 lock 同一種寫法。 */
export function lookFromPhotoPrompt(name: string): string {
  return `附圖是短劇角色「${name}」的參考照片。把鏡頭看得到的外觀寫成固定外觀：年齡感（一律寫成年人）、臉部特徵、髮型髮色、體型、服裝與配色、明顯標記。
用逗號分隔的關鍵詞，不寫句子，30 個詞以內；不要猜身分、名字、種族或健康狀況，也不要寫背景。
只回傳 JSON：{"look":""}`;
}

export function parseLook(raw: any): string | null {
  return str(raw?.look, 240) || null;
}

/** 使用者用白話說想怎麼改，AI 改寫這一格的畫面描述。 */
export function revisePrompt(scene: DramaScene, instruction: string): string {
  const looks = (scene.locks ?? []).map(l => `${l.id} ${l.name}：${l.lock}`).join("\n");
  return `你是漫畫分鏡師。下面是一格漫畫現在的內容，使用者想改它。照使用者的意思改，沒提到的地方保持原樣。
【畫面】${scene.description}
【台詞】${scene.dialogue?.trim() || "（沒有台詞）"}
【語氣】${scene.dialogueEmotion || "（沒有）"}
【景別】${scene.framing || "（沒有）"}
【角度】${scene.angle || "（沒有）"}
${looks ? `【固定外觀，不能改】\n${looks}\n` : ""}【使用者想改】${instruction}

規則：
- description：60 到 120 字，只寫看得見的東西，用肯定句；不寫鏡子、招牌字或任何文字；角色都是成年人；不寫血腥與性暗示。使用者想改的地方要明顯看得出來。
- dialogue：只有使用者要求改台詞才改，否則原文照抄；${DIALOGUE_MAX_CHARS} 字以內；沒有台詞就空字串。
- framing 從「大遠景、遠景、全景、中景、近景、特寫、大特寫」選；angle 從「平視、俯拍、仰拍、頂拍、微俯、微仰」選。
只回傳 JSON：{"description":"","dialogue":"","emotion":"","framing":"","angle":""}`;
}

const GENRE_MUSIC: Array<[RegExp, string]> = [
  [/愛情|戀|甜|romance/i, "warm romantic piano and soft strings, gentle and hopeful"],
  [/懸疑|推理|驚悚|恐怖|suspense|thriller/i, "tense low strings and sparse piano, slow pulse, uneasy"],
  [/喜劇|搞笑|comedy/i, "light playful pizzicato strings and marimba, bouncy and cheerful"],
  [/復仇|霸總|商戰|逆襲/i, "dramatic cinematic strings with steady low drums, determined and rising"],
  [/古裝|武俠|仙俠|宮/i, "traditional Chinese instruments, guzheng and bamboo flute, flowing and cinematic"],
  [/科幻|未來|sci/i, "atmospheric synth pads with soft pulsing bass, wide and mysterious"],
  [/家庭|親情|療癒|溫馨/i, "tender acoustic guitar and piano, warm and heartfelt"],
];
/** 漫劇整集配樂的提示詞（英文，給音樂模型）：只看類型挑樂器與情緒，不把使用者寫的故事原文送出去。 */
export function dramaMusicPrompt(genre?: string | null, description?: string | null): string {
  const hay = `${genre ?? ""} ${description ?? ""}`;
  const mood = GENRE_MUSIC.find(([re]) => re.test(hay))?.[1] ?? "emotional cinematic piano and strings, gentle build";
  return `Instrumental background score for a short vertical drama: ${mood}. No vocals, no lyrics. Soft dynamics that stay under spoken dialogue, steady tempo, seamless loop, no sudden hits.`;
}

/**
 * 替一個角色想三個「真的不一樣」的版本（名字、長相與衣服）。
 * 做法整理自公司的人物、服裝與命名方法：先定這個人要什麼、怕什麼，再讓外表看得出來。
 */
export function castIdeasPrompt(input: { pitch: string; name: string; look: string; others: Array<{ name: string; look: string }> }): string {
  const others = input.others.map(o => `${o.name}：${o.look}`).join("\n");
  return `你是短劇的選角與造型指導。下面這部短劇裡有一個角色，請替他想三個「真的不一樣」的版本，讓使用者挑。
【故事】${input.pitch || "（沒有提供）"}
【這個角色現在的設定】${input.name}：${input.look || "（還沒有）"}
${others ? `【同一部戲的其他角色，要跟他們分得出來】\n${others}\n` : ""}
怎麼想：
1. 三個版本要是三種人，不是同一個人換衣服。每一個先在心裡決定：他在這個故事裡最想要什麼、最怕什麼、平常靠什麼過日子。三個人的答案要不同（例如一個強勢主動、一個壓抑退讓、一個看起來不在乎）。
2. 性格要從外表看得出來：年齡感、身形輪廓、髮型、衣服的款式與新舊、顏色、有沒有一樣隨身的東西。三個版本之間，年齡感、輪廓、主色至少各有兩項不同；也要跟其他角色分得出來。
3. 衣服要合理：配得上他的工作、家境與故事發生的場合，寫出款式、材質與顏色，不要只寫「時尚」「帥氣」。
4. 名字：符合故事的年代、地區與他的出身，兩到三個字，好唸；三個名字不同姓、不同音，也不要跟其他角色同一個字開頭。不用名人或知名角色的名字。
5. 角色一律是成年人，維持原本設定的性別。不寫種族、健康狀況、性暗示。
每個版本給：name（名字）、look（固定外觀：年齡感、臉部特徵、髮型髮色、體型、服裝與配色、明顯標記，用逗號分隔的關鍵詞，30 個詞以內，只寫鏡頭看得到的）、note（一句話說這是怎樣的人，20 字以內，給使用者看）。
只回傳 JSON：{"ideas":[{"name":"","look":"","note":""},{"name":"","look":"","note":""},{"name":"","look":"","note":""}]}`;
}

export type CastIdea = { name: string; look: string; note: string };
export function parseCastIdeas(raw: any): CastIdea[] {
  const seen = new Set<string>();
  return (Array.isArray(raw?.ideas) ? raw.ideas : [])
    .map((x: any) => ({ name: str(x?.name, 30), look: str(x?.look, 240), note: str(x?.note, 60) }))
    .filter((x: CastIdea) => x.name && x.look && !seen.has(x.name) && !!seen.add(x.name))
    .slice(0, 3);
}

const FRAMINGS = ["大遠景", "遠景", "全景", "中景", "近景", "特寫", "大特寫"];
const ANGLES = ["平視", "俯拍", "仰拍", "頂拍", "微俯", "微仰"];

export function parseRevision(raw: any): Partial<DramaScene> | null {
  const description = str(raw?.description, 500);
  if (!description) return null;
  const framing = str(raw?.framing, 10);
  const angle = str(raw?.angle, 10);
  const emotion = str(raw?.emotion, 30);
  return {
    description,
    ...(typeof raw?.dialogue === "string" ? { dialogue: str(raw.dialogue, 100).replace(/^（沒有台詞）$/, "") } : {}),
    ...(emotion && !/^（沒有）$/.test(emotion) ? { dialogueEmotion: emotion } : {}),
    ...(FRAMINGS.includes(framing) ? { framing } : {}),
    ...(ANGLES.includes(angle) ? { angle } : {}),
  };
}
