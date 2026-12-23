// 數字人（一張人像照 + 一段話 → 會開口說話的影片），前後端共用的規則與計價。
//
// 模型：AtlasCloud 上的 HeyGen Avatar 6 Turbo（image-to-video），輸入一張照片與一段語音，
// 影片長度跟語音一樣長。語音用網站現有的 ElevenLabs v4 配音（shared/dramaVoices.ts）。
//
// 計價（2026-12-23）：每秒 4 積分。HeyGen Turbo 成本 US$0.055／秒＝NT$1.76，
// 扣 8% 手續費後約 2.1 倍；語音一段約 US$0.006，已含在內。
//
// 影片要等語音做出來才知道幾秒，所以先照「預估秒數」扣，語音做好後照實際秒數結算，
// 多扣的退回。預估刻意抓得偏長，實際超過預估時不補扣。

/** 每秒積分。 */
export const AVATAR_COST_PER_SECOND = 4;
/** 最少算幾秒（很短的一句話也要這麼多）。 */
export const AVATAR_MIN_SECONDS = 3;
/** 一次最多幾個字。200 字約 1 分鐘。 */
export const AVATAR_MAX_CHARS = 200;
/** 語音超過這個長度就不做（全額退回）。 */
export const AVATAR_MAX_SECONDS = 120;
/** 影片紀錄（video_generations）裡的 type 與 model。 */
export const AVATAR_VIDEO_TYPE = "digital-human";
export const AVATAR_MODEL = "heygen/avatar-6-turbo/image-to-video";

/** 把使用者打的字整理成要唸的內容：去頭尾空白、把連續空白與換行併成一個空格。 */
export function cleanAvatarText(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
}

/**
 * 預估這段話唸出來幾秒（偏長）：中日韓文字一秒約 3 個字，英數單字一秒約 2 個，
 * 每個標點停頓 0.3 秒，前後再加 1 秒。
 */
export function estimateAvatarSeconds(text: string): number {
  const t = cleanAvatarText(text);
  const cjk = (t.match(/[぀-ヿ㐀-鿿豈-﫿]/g) ?? []).length;
  const words = (t.replace(/[぀-ヿ㐀-鿿豈-﫿]/g, " ").match(/[A-Za-z0-9]+/g) ?? []).length;
  const pauses = (t.match(/[，。！？、；：,.!?;:…]/g) ?? []).length;
  const seconds = Math.ceil(cjk / 3 + words / 2 + pauses * 0.3 + 1);
  return Math.max(AVATAR_MIN_SECONDS, Math.min(AVATAR_MAX_SECONDS, seconds));
}

/** 實際要算的秒數：語音長度無條件進位，至少 AVATAR_MIN_SECONDS。 */
export function billableAvatarSeconds(audioSeconds: number): number {
  return Math.max(AVATAR_MIN_SECONDS, Math.ceil(audioSeconds - 0.05));
}

export function avatarCost(seconds: number): number {
  return Math.round(seconds * AVATAR_COST_PER_SECOND);
}

/** 送出時先扣的積分（照預估秒數）。 */
export function avatarHoldCost(text: string): number {
  return avatarCost(estimateAvatarSeconds(text));
}

// ── 「要說什麼」的模板卡片、風格與 AI 寫稿 ────────────────────────────
// 卡片：分「精選」與「行業專屬」兩頁。使用者點一張卡、照輸入提示寫幾個字，
//       POST /api/avatar-videos/script 就用那張卡背後的寫稿指令（server/avatarScript.ts 的 CARD_RULES）寫成口語稿。
//       sample 是可以直接填進輸入框的範例（【】是要換掉的地方），只有部分卡片有。
// title、subtitle、placeholder、sample 都用 tr() 顯示；新增卡片時要補四種語言的翻譯，並在 CARD_RULES 加一條指令。

export const AVATAR_SCRIPT_TABS = [
  { id: "featured", label: "精選" },
  { id: "industry", label: "行業專屬" },
] as const;
export type AvatarScriptTab = typeof AVATAR_SCRIPT_TABS[number]["id"];

type Card = { id: string; tab: AvatarScriptTab; icon: string; title: string; subtitle: string; placeholder: string; sample?: string };
export const AVATAR_SCRIPT_CARDS = [
  { id: "hello", tab: "featured", icon: "fa-hand", title: "自我介紹", subtitle: "讓大家認識你", placeholder: "寫下名字、做什麼、喜歡什麼。例如：我是小美，退休老師，喜歡種花", sample: "大家好，我是【名字】。我平常喜歡【興趣】，很高興認識大家，以後請多多指教。" },
  { id: "birthday", tab: "featured", icon: "fa-cake-candles", title: "生日祝福", subtitle: "送上一段心意", placeholder: "寫下要祝福誰、想說的事。例如：祝孫子小安八歲生日快樂", sample: "【名字】，生日快樂！謝謝你一直陪在我身邊，祝你新的一歲平安健康，天天開心。" },
  { id: "festival", tab: "featured", icon: "fa-gift", title: "節日問候", subtitle: "過節問候親友", placeholder: "寫下節日和對象。例如：中秋節問候老同學", sample: "【節日】快樂！好久不見，很想念大家。祝你們全家平安健康，有空記得回來坐坐。" },
  { id: "thanks", tab: "featured", icon: "fa-heart", title: "感謝的話", subtitle: "好好說聲謝謝", placeholder: "寫下要謝誰、謝什麼。例如：謝謝王老師這學期的照顧", sample: "【名字】，謝謝你這段時間的照顧。有你幫忙，事情才能這麼順利，真的很感謝你。" },
  { id: "story", tab: "featured", icon: "fa-book-open", title: "說故事", subtitle: "講給小朋友聽", placeholder: "寫下主角和想教的事。例如：小兔子學會分享", sample: "從前從前，森林裡住著一隻愛唱歌的小兔子。有一天，牠遇見了一隻不敢開口的小鳥，於是決定教牠唱第一首歌。" },
  { id: "hook", tab: "featured", icon: "fa-bolt", title: "黃金三秒口播", subtitle: "開頭就抓住人", placeholder: "寫下主題和要給誰看。例如：教上班族五分鐘做便當" },
  { id: "product", tab: "featured", icon: "fa-bag-shopping", title: "商品介紹", subtitle: "講出最有感的一點", placeholder: "寫下商品、特色、適合誰。例如：手工鳳梨酥，不加香精，適合送禮" },
  { id: "event", tab: "featured", icon: "fa-calendar-check", title: "活動邀請", subtitle: "邀大家來參加", placeholder: "寫下活動、時間、地點。例如：週六下午兩點社區中心手作課" },
  { id: "food", tab: "industry", icon: "fa-utensils", title: "餐飲美食", subtitle: "招牌菜、新菜單", placeholder: "寫下店名、招牌、特色。例如：阿香麵店，紅燒牛肉麵，湯頭熬八小時" },
  { id: "beauty", tab: "industry", icon: "fa-spa", title: "美業美容", subtitle: "美髮、美甲、美容", placeholder: "寫下店名、服務、特色。例如：小安髮廊，燙髮，一對一設計" },
  { id: "insurance", tab: "industry", icon: "fa-shield-heart", title: "保險理財", subtitle: "觀念分享、預約諮詢", placeholder: "寫下想提醒的觀念和對象。例如：提醒新手爸媽檢查醫療保障" },
  { id: "realty", tab: "industry", icon: "fa-house", title: "房產仲介", subtitle: "介紹物件、約看屋", placeholder: "寫下地點、格局、特色。例如：板橋三房，近捷運，採光好" },
  { id: "course", tab: "industry", icon: "fa-graduation-cap", title: "教育課程", subtitle: "招生、試聽邀請", placeholder: "寫下課程、對象、學到什麼。例如：兒童畫畫班，五到八歲，週末上課" },
  { id: "shop", tab: "industry", icon: "fa-cart-shopping", title: "電商導購", subtitle: "直播、帶貨開場", placeholder: "寫下商品、賣點、活動。例如：保溫瓶，保冰十二小時，本週免運" },
  { id: "fitness", tab: "industry", icon: "fa-dumbbell", title: "健身運動", subtitle: "課程、體驗邀請", placeholder: "寫下課程、對象、特色。例如：銀髮族肌力班，小班教學" },
  { id: "travel", tab: "industry", icon: "fa-mountain-sun", title: "旅遊民宿", subtitle: "行程、住宿介紹", placeholder: "寫下地點、特色、適合誰。例如：花蓮民宿，看得到海，適合家庭" },
] as const satisfies readonly Card[];
export type AvatarScriptCardId = typeof AVATAR_SCRIPT_CARDS[number]["id"];

export const AVATAR_SCRIPT_STYLES = [
  { id: "warm", label: "溫暖親切" },
  { id: "lively", label: "活潑有趣" },
  { id: "pro", label: "專業穩重" },
  { id: "kids", label: "說給小朋友聽" },
  { id: "sell", label: "介紹推薦" },
] as const;
export type AvatarScriptStyle = typeof AVATAR_SCRIPT_STYLES[number]["id"];

/** 長度選項：目標字數與大約秒數（中文口語約每秒 3 個字）。 */
export const AVATAR_SCRIPT_LENGTHS = [
  { id: "short", label: "短（約 10 秒）", chars: 30 },
  { id: "medium", label: "中（約 20 秒）", chars: 60 },
  { id: "long", label: "長（約 40 秒）", chars: 120 },
] as const;
export type AvatarScriptLength = typeof AVATAR_SCRIPT_LENGTHS[number]["id"];

export const AVATAR_TOPIC_MAX_CHARS = 300;
