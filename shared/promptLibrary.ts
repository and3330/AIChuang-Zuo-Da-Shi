// 提示詞模組庫：可以直接插進提示詞的短句（運鏡、景別、表情、動作、出場、光線、畫風、版型）。
// 這個檔案前後端共用，只放分類、工具函式與角色類型；詞句本身在 server/promptSnippets.ts，
// 只給開通的帳號（canUsePromptLibrary）：網站走 GET /api/prompt-library，MCP 走 search_prompt_library。
// 詞句是本站自己寫的繁體中文，分類方式參考公開的漫劇提示詞整理（運鏡／微表情／打鬥／出場／三視圖／宮格分鏡／畫風）。
// 「真實感」一類的做法（先決定是誰用什麼設備拍的、每段放一個不完美的小事件、用否定句關掉模型的預設審美）
// 參考 zhouwei713/seedance-prompt（MIT 授權），詞句為本站重寫。
// 「影片做法」一類（打鬥、對白、商品廣告、畫風鎖定這些類型各自的寫法重點）參考
// awesome-seedance / goodcase.ai 的分類整理（策展內容 CC BY 4.0）。只取做法，詞句為本站重寫；
// 該資料庫收錄的原始提示詞版權屬各原作者，沒有收進來。
// 新增一條：加在 server/promptSnippets.ts 的 PROMPT_SNIPPETS，id 不可重複；text 要能單獨接在別人的提示詞後面（不要用「這張圖」這類指代）。

export type PromptUse = "image" | "video" | "drama";

export type PromptCategory = { id: string; label: string; hint: string; uses: PromptUse[] };

export type PromptSnippet = { id: string; cat: string; label: string; text: string };

/** 現成流程：一步一步怎麼做、可以直接套的提示詞範本（【】裡換成自己的內容）、對應的 MCP 工具。 */
export type PromptFlow = {
  id: string; label: string; hint: string; uses: PromptUse[];
  steps: { title: string; how: string; tools?: string[] }[];
  template?: string;
};

const ALL: PromptUse[] = ["image", "video", "drama"];
const MOVING: PromptUse[] = ["video", "drama"];

export const PROMPT_CATEGORIES: PromptCategory[] = [
  { id: "camera", label: "運鏡", hint: "鏡頭怎麼動。一段影片挑一種就好。", uses: MOVING },
  { id: "shot", label: "景別與構圖", hint: "拍多近、從哪個角度拍。", uses: ALL },
  { id: "expression", label: "表情與眼神", hint: "臉上的細微變化，人物才不會像假人。", uses: ALL },
  { id: "action", label: "動作與打鬥", hint: "身體的動作。一段影片只放一個清楚的動作。", uses: MOVING },
  { id: "entrance", label: "人物出場", hint: "角色第一次出現的方式。", uses: MOVING },
  { id: "real", label: "真實感", hint: "讓影片像真的拍出來的，不像 AI 做的。挑一種拍攝設備，再加一兩個小意外。", uses: MOVING },
  { id: "recipe", label: "影片做法", hint: "打鬥、對白、商品廣告這些類型各有訣竅，挑一條接在提示詞後面。", uses: MOVING },
  { id: "mood", label: "情緒畫面", hint: "把「溫暖」「孤單」這種抽象的感覺，換成鏡頭拍得到的東西。", uses: ALL },
  { id: "light", label: "光線與氛圍", hint: "時間、光的方向與整體感覺。", uses: ALL },
  { id: "style", label: "畫風", hint: "整體的美術風格。一個作品從頭到尾用同一種。", uses: ["image", "drama"] },
  { id: "layout", label: "版型", hint: "角色設定圖、多格分鏡這類有固定排版的圖。", uses: ["image", "drama"] },
  { id: "genre", label: "圖片類型", hint: "海報、商品圖、資訊圖這類成品的做法。", uses: ["image"] },
  { id: "imgex", label: "圖片範例", hint: "二十種圖片的完整提示詞，可以直接用，或把主角、商品換成自己的。", uses: ["image"] },
  { id: "videx", label: "影片範例", hint: "二十七種影片的完整提示詞，可以直接用，或把人物、場景換成自己的。", uses: MOVING },
];


const byCat = new Map(PROMPT_CATEGORIES.map(c => [c.id, c]));

export function promptCategory(id: string): PromptCategory | undefined {
  return byCat.get(id);
}

/** 從一份詞句清單裡找：可以給分類、用途（image／video／drama）和關鍵字（比對名稱與內容）。 */
export function filterPromptSnippets(list: PromptSnippet[], o: { q?: string; cat?: string; use?: PromptUse; limit?: number } = {}): PromptSnippet[] {
  const words = (o.q ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = list.filter(p => {
    const c = byCat.get(p.cat);
    if (!c) return false;
    if (o.cat && p.cat !== o.cat) return false;
    if (o.use && !c.uses.includes(o.use)) return false;
    const hay = `${p.label} ${p.text} ${c.label}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
  return o.limit ? hits.slice(0, o.limit) : hits;
}

/** 第三方原文（照授權收錄的完整範本與參考手冊）。清單只帶 PromptDocInfo，全文另外拿。 */
export type PromptDoc = { id: string; kind: "template" | "guide"; title: string; summary: string; source: string; url: string; license: string; text: string };
export type PromptDocInfo = Omit<PromptDoc, "text"> & { chars: number };

/** 從流程清單裡找：用途與關鍵字（比對名稱、說明與步驟）。 */
export function filterPromptFlows(list: PromptFlow[], o: { q?: string; use?: PromptUse } = {}): PromptFlow[] {
  const words = (o.q ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(f => {
    if (o.use && !f.uses.includes(o.use)) return false;
    const hay = `${f.label} ${f.hint} ${f.steps.map(x => x.title).join(" ")}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

/** 誰可以用模組庫：管理員在後台開通的帳號、標記為 AI 大學會員的帳號，以及管理員自己。 */
export function canUsePromptLibrary(u: { isAdmin?: boolean | null; promptLibrary?: boolean | null; isAiUniversity?: boolean | null } | null | undefined): boolean {
  return !!u && (u.isAdmin === true || u.promptLibrary === true || u.isAiUniversity === true);
}

/** 模板庫頁面給「還沒開通」的人看的目錄：只有名稱和開頭幾個字，全文要開通才拿得到。 */
export type PromptCatalogItem = { id: string; cat: string; label: string; preview: string };
export const PROMPT_PREVIEW_CHARS = 24;

export function promptCatalog(list: PromptSnippet[]): PromptCatalogItem[] {
  return list.map(p => ({
    id: p.id, cat: p.cat, label: p.label,
    preview: p.text.length > PROMPT_PREVIEW_CHARS ? `${p.text.slice(0, PROMPT_PREVIEW_CHARS)}…` : p.text,
  }));
}

/** 「提示詞撰寫機」：把幾個填空欄位組成一句給 AI 的主題。空的欄位不寫。 */
export type PromptBrief = { subject?: string; place?: string; action?: string; feel?: string; extra?: string };

export function briefTopic(use: PromptUse, b: PromptBrief): string {
  const part = (label: string, v: string | undefined) => (v?.trim() ? `${label}：${v.trim()}` : "");
  const kind = use === "image" ? "一張圖片" : use === "video" ? "一支短影片" : "一段漫劇鏡頭";
  const lines = [part("主角或商品", b.subject), part("地點", b.place), part("在做什麼", b.action), part("想要的感覺", b.feel), part("其他要求", b.extra)].filter(Boolean);
  return lines.length ? `我要做${kind}。${lines.join("；")}` : "";
}

/** 把一條詞句接到現有的提示詞後面（中間補一個逗號；超過上限就不加）。 */
export function appendSnippet(current: string, text: string, max = Infinity): string {
  const base = current.trim().replace(/[，,、。.\s]+$/, "");
  const next = base ? `${base}，${text}` : text;
  return next.length > max ? current : next;
}

// ─── 用文字生成角色（不需要照片；真人以外的角色也可以） ─────────────────────────────

export type CharacterKind = { id: string; label: string; hint: string; prompt: string; styleHint: string };

export const CHARACTER_KINDS: CharacterKind[] = [
  { id: "realistic", label: "寫實人物", hint: "像真人，但不是任何真實的人。", styleHint: "realistic", prompt: "寫實攝影風格的虛構人物，真實的皮膚紋理與布料質感，不是任何真實存在的人" },
  { id: "anime", label: "2D 動漫", hint: "日系動畫或漫畫角色。", styleHint: "anime", prompt: "日系二次元動畫風格的角色，乾淨的線條與賽璐璐上色" },
  { id: "3d", label: "3D 卡通", hint: "像動畫電影的立體角色。", styleHint: "3d", prompt: "3D 動畫電影風格的角色，圓潤的造型、柔和的皮膚光影與細緻材質" },
  { id: "chibi", label: "Q 版", hint: "大頭小身體的可愛版。", styleHint: "anime", prompt: "Q 版二頭身比例的角色，大頭小身體、圓圓的臉與簡化的五官" },
  { id: "animal", label: "動物／寵物", hint: "貓、狗、兔子，或會站會說話的動物角色。", styleHint: "3d", prompt: "動物角色，保留這種動物的毛色、耳朵與尾巴特徵，表情生動" },
  { id: "mascot", label: "吉祥物", hint: "品牌或活動用的造型角色。", styleHint: "3d", prompt: "品牌吉祥物造型角色，輪廓簡單好認、配色不超過三種、表情親切" },
  { id: "creature", label: "奇幻生物／機器人", hint: "龍、精靈、怪物、機器人。", styleHint: "3d", prompt: "奇幻或科幻的非人類角色，造型有明確的辨識特徵" },
];

export const CHARACTER_DESIGN_MAX_CHARS = 400;

export function characterKind(id: string | undefined): CharacterKind {
  return CHARACTER_KINDS.find(k => k.id === id) ?? CHARACTER_KINDS[0];
}

/** 角色定妝圖的提示詞：單一角色、正面全身、中性背景，方便之後做四視圖與當參考圖。 */
export function characterDesignPrompt(kindId: string | undefined, description: string): string {
  const kind = characterKind(kindId);
  return `角色定妝圖：${description.trim().slice(0, CHARACTER_DESIGN_MAX_CHARS)}。${kind.prompt}。畫面裡只有這一個角色，正面全身站姿、從頭到腳完整入鏡、站在畫面正中央，表情自然，直視鏡頭。中性淺灰的純色背景，正面均勻的柔和平光，沒有環境色偏與濃重陰影。造型的辨識特徵（髮型或毛色、配色、服裝或配件）清楚可見。不要文字、不要標籤、不要邊框、不要其他角色、不要浮水印。`;
}
