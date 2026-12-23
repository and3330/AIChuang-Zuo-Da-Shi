// 生成失敗的原因分類：把供應商（AtlasCloud）的原始錯誤轉成可以給用戶看的說明。
// 原始錯誤只寫進伺服器日誌，不直接給用戶看。

export type FailureKind = "copyright" | "content" | "timeout" | "other";

export function failureKind(message: string | null | undefined): FailureKind {
  const m = (message || "").toLowerCase();
  // 例：「Input may be related to copyright restrictions and was blocked by the provider policy.」
  if (/copyright|trademark|intellectual property|celebrity|public figure|版權|名人/.test(m)) return "copyright";
  if (/sensitive|moderation|safety|nsfw|審查|敏感/.test(m) || (m.includes("policy") && /content|input|output|block/.test(m))) return "content";
  if (/逾時|超時|timeout|timed out/.test(m)) return "timeout";
  return "other";
}

/** 找出最值得告訴用戶的原因：版權優先，其次安全審查，再來逾時。 */
export function worstFailure(messages: Array<string | null | undefined>): FailureKind {
  const kinds = messages.map(failureKind);
  for (const k of ["copyright", "content", "timeout"] as const) if (kinds.includes(k)) return k;
  return "other";
}

// 角色四視圖的失敗說明。「已退積分」版用在有扣積分、而且已經退回的時候。
export const FOUR_VIEW_COPYRIGHT = "照片可能是名人或有版權的角色，被生成服務擋下。請換成本人照片或自己創作的角色再試。";
export const FOUR_VIEW_CONTENT = "照片或描述沒有通過生成服務的安全審查。請更換照片或修改描述再試。";
export const FOUR_VIEW_COPYRIGHT_REFUNDED = "照片可能是名人或有版權的角色，被生成服務擋下，積分已退回。請換成本人照片或自己創作的角色再試。";
export const FOUR_VIEW_CONTENT_REFUNDED = "照片或描述沒有通過生成服務的安全審查，積分已退回。請更換照片或修改描述再試。";
export const FOUR_VIEW_FAILED_REFUNDED = "四視圖生成失敗，積分已退回，請稍後再試。";

/** 依原因挑四視圖的失敗說明；原因不明時用 fallback。 */
export function fourViewFailureMessage(kind: FailureKind, fallback: string, refunded: boolean): string {
  if (kind === "copyright") return refunded ? FOUR_VIEW_COPYRIGHT_REFUNDED : FOUR_VIEW_COPYRIGHT;
  if (kind === "content") return refunded ? FOUR_VIEW_CONTENT_REFUNDED : FOUR_VIEW_CONTENT;
  return fallback;
}

// 圖片生成（文字生圖、圖片編輯）的失敗說明。走到這裡時積分都已經退回。
export const IMAGE_COPYRIGHT_REFUNDED = "這段描述被生成服務判定可能和版權或名人有關而擋下，積分已退回。請換個說法，或換一個模型再試。";
export const IMAGE_CONTENT_REFUNDED = "描述或圖片沒有通過生成服務的安全審查，積分已退回。請修改內容再試。";
export const IMAGE_TIMEOUT_REFUNDED = "圖片生成逾時，積分已退回，請稍後再試。";
export const IMAGE_FAILED_REFUNDED = "圖片生成失敗，積分已退回，請稍後再試。";

/** 把供應商的原始錯誤換成給用戶看的說明（原文只留在伺服器日誌）。 */
export function imageFailureMessage(raw: string | null | undefined): string {
  const kind = failureKind(raw);
  return kind === "copyright" ? IMAGE_COPYRIGHT_REFUNDED : kind === "content" ? IMAGE_CONTENT_REFUNDED : kind === "timeout" ? IMAGE_TIMEOUT_REFUNDED : IMAGE_FAILED_REFUNDED;
}

/**
 * 版權誤擋自動再試。供應商的版權檢查會誤判，同一段文字再送一次常常就過
 * （2026-12-22 正式站：同一句「泰迪熊坐在咖啡廳」10 次被擋，同一批人重試多數成功）。
 * 只有「版權」這一種原因會再試，最多共 attempts 次；安全審查、逾時與其他錯誤不重試。
 */
export async function retryFalseCopyrightBlock<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i += 1) {
    try {
      return await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (i >= attempts || failureKind(message) !== "copyright") throw error;
      console.warn(`[generation] blocked as copyright, retrying (${i}/${attempts - 1})`);
    }
  }
}
