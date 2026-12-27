// 一組圖裡有幾張失敗時，只重做失敗的那幾張，做好的直接補回原本的位置。
// 重做是一個新的批次（POST /api/image-generations 帶 prompts），所以扣積分、失敗退款都照原本的規則。
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

type Row = { id: string; status: string };
export type BatchLike<G extends Row> = { batchId: string; generations: G[]; totalCount: number; completedCount: number; failedCount: number };

/** 原本那一格的位置 → 最新一次重做的結果。 */
export function mergeRetries<G extends Row>(batch: BatchLike<G> | undefined, fixes: Record<string, G>): BatchLike<G> | undefined {
  if (!batch) return undefined;
  const generations = batch.generations.map(g => fixes[g.id] ?? g);
  return {
    batchId: batch.batchId,
    generations,
    totalCount: generations.length,
    completedCount: generations.filter(g => g.status === "completed").length,
    failedCount: generations.filter(g => g.status === "failed").length,
  };
}

export function useBatchRetry<G extends Row>(original: BatchLike<G> | undefined) {
  const [fixes, setFixes] = useState<Record<string, G>>({});
  const [run, setRun] = useState<{ batchId: string; slots: string[] } | null>(null);
  const originalId = original?.batchId ?? "";

  // 換了一組（重新生成或重新規劃）就把補圖的紀錄清掉。
  useEffect(() => { setFixes({}); setRun(null); }, [originalId]);

  const { data } = useQuery<BatchLike<G>>({
    queryKey: ["/api/batch-generations", run?.batchId],
    queryFn: async () => (await apiRequest("GET", `/api/batch-generations/${run!.batchId}`)).json(),
    enabled: !!run,
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.completedCount + d.failedCount >= d.totalCount ? false : 3000;
    },
  });

  useEffect(() => {
    if (!run || !data || data.batchId !== run.batchId) return;
    setFixes(prev => {
      const next = { ...prev };
      run.slots.forEach((slot, i) => { if (data.generations[i]) next[slot] = data.generations[i]; });
      return next;
    });
  }, [run, data]);

  const batch = useMemo(() => mergeRetries(original, fixes), [original, fixes]);
  /** 目前還是失敗的格子：slot 是原本那一格的 id，row 是那一格現在顯示的內容。 */
  const failed = (original?.generations ?? [])
    .map((g, index) => ({ slot: g.id, index, row: fixes[g.id] ?? g }))
    .filter(x => x.row.status === "failed");

  /** 重做的批次送出後呼叫：created 是伺服器回的新批次，順序和 slots 相同。 */
  function started(created: { batchId: string; generations?: G[] }, slots: string[]) {
    setRun({ batchId: created.batchId, slots });
    if (created.generations) {
      const rows = created.generations;
      setFixes(prev => {
        const next = { ...prev };
        slots.forEach((slot, i) => { if (rows[i]) next[slot] = rows[i]; });
        return next;
      });
    }
  }

  return { batch, failed, started };
}
