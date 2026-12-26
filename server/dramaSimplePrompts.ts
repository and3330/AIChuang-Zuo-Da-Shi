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
