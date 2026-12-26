import type { ChatPageId } from "@shared/aiChat";

// AI+ 對話框和其他頁面之間的小橋：
//   openAiChat()          任何地方都能打開對話框（導覽列的 AI+ 按鈕用）。
//   leaveBrief/takeBrief  AI 整理好的需求，帶到寫真、商品、UGC 頁面，填進該頁的說明欄。讀過就清掉。

const OPEN_EVENT = "ai-chat:open";
const BRIEF_KEY = "ai-chat-brief";

export function openAiChat(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onOpenAiChat(handler: () => void): () => void {
  window.addEventListener(OPEN_EVENT, handler);
  return () => window.removeEventListener(OPEN_EVENT, handler);
}

export function leaveBrief(page: ChatPageId, brief: string): void {
  try {
    if (brief) window.sessionStorage.setItem(BRIEF_KEY, JSON.stringify({ page, brief }));
    else window.sessionStorage.removeItem(BRIEF_KEY);
  } catch { /* 存不了就算了：需求在對話裡還看得到 */ }
}

export function takeBrief(page: ChatPageId, max: number): string {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(BRIEF_KEY) || "null");
    if (saved?.page !== page || typeof saved.brief !== "string") return "";
    window.sessionStorage.removeItem(BRIEF_KEY);
    return saved.brief.slice(0, max);
  } catch { return ""; }
}
