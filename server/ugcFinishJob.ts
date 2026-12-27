// UGC 完片後製的工作紀錄。以前只記在記憶體：伺服器重啟就不見、成品也不會進作品庫。
// 現在每一支都存成 video_generations 的一筆（type = ugc-finish），不用新增資料表：
//   製作中 status = processing，creditsUsed = 預收的積分（卡住時定時檢查照這個數字退）
//   做好   status = completed，creditsUsed = 實收的積分，taskId 放封面與品管報告
//   失敗   status = failed，積分已退
import type { UgcQaItem } from "@shared/ugcFinish";

export const UGC_FINISH_TYPE = "ugc-finish";
export const UGC_FINISH_INTERRUPTED = "完片後製中斷了，積分已退回，請再送出一次。";
export const UGC_FINISH_FAILED = "完片後製失敗，積分已退回，請再試一次。";

export type UgcJobRow = {
  id: string; userId: string; type: string | null; status: string;
  taskId?: string | null; bunnyVideoUrl?: string | null; generatedVideoUrl?: string | null;
  errorMessage?: string | null; duration?: number | null; creditsUsed?: number | null;
};
export type UgcJobResult = { videoUrl: string; coverUrl: string | null; duration: number; qa: UgcQaItem[]; qaMarkdown: string; creditCost: number };
export type UgcJobView = { status: "running" | "completed" | "failed"; step: string; result?: UgcJobResult; error?: string };

/** 做好時要存進 taskId 的內容。 */
export function ugcJobDetails(result: { coverUrl: string | null; qa: UgcQaItem[]; qaMarkdown: string; duration: number }): string {
  return JSON.stringify({ coverUrl: result.coverUrl, qa: result.qa, qaMarkdown: result.qaMarkdown, seconds: result.duration });
}

/** 資料庫的一筆 → 前端查進度時看到的樣子。不是完片工作、或已被刪除的回 null。 */
export function ugcJobView(row: UgcJobRow | undefined | null, cdnUrl: (u: string | null | undefined) => string | null | undefined): UgcJobView | null {
  if (!row || row.type !== UGC_FINISH_TYPE) return null;
  if (row.status === "pending" || row.status === "processing") return { status: "running", step: "後製中" };
  if (row.status === "failed") return { status: "failed", step: "", error: row.errorMessage || UGC_FINISH_FAILED };
  if (row.status !== "completed") return null;
  const videoUrl = cdnUrl(row.bunnyVideoUrl) || row.generatedVideoUrl;
  if (!videoUrl) return null;
  let saved: any = {};
  try { saved = JSON.parse(row.taskId || "{}") ?? {}; } catch { saved = {}; }
  return {
    status: "completed", step: "",
    result: {
      videoUrl,
      coverUrl: typeof saved.coverUrl === "string" ? saved.coverUrl : null,
      duration: Number(saved.seconds) || row.duration || 0,
      qa: Array.isArray(saved.qa) ? saved.qa : [],
      qaMarkdown: typeof saved.qaMarkdown === "string" ? saved.qaMarkdown : "",
      creditCost: row.creditsUsed ?? 0,
    },
  };
}
