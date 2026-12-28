import { tr } from "@/lib/i18n";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { textToImageCost } from "@shared/pricing";
import { imageSizeFor } from "@shared/imageSizes";
import { CHARACTER_DESIGN_MAX_CHARS, CHARACTER_KINDS, characterDesignPrompt, characterKind } from "@shared/promptLibrary";
import type { ImageGeneration } from "@shared/schema";

// 用文字生成角色：不需要照片。選類型（寫實人物、動漫、3D、Q 版、動物、吉祥物、奇幻生物）加一段描述，
// 先做一張定妝圖（文字生圖，照一般價格扣積分），滿意再存進角色庫；之後一樣可以做四視圖、用在漫劇和寫真。
const SIZE = imageSizeFor("3:4", "1.5k");
const COST = textToImageCost(false, false, "seedream", SIZE);

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) { try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return j.error; } catch { /* fall through */ } }
  return msg;
}

export function CharacterFromText({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState(CHARACTER_KINDS[1].id);
  const [description, setDescription] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);

  const { data: job } = useQuery<ImageGeneration>({
    queryKey: ["/api/image-generations", jobId],
    queryFn: async () => (await apiRequest("GET", `/api/image-generations/${jobId}`)).json(),
    enabled: !!jobId,
    refetchInterval: q => (q.state.data?.status === "completed" || q.state.data?.status === "failed" ? false : 2500),
  });
  const image = job?.status === "completed" ? ((job as any).generatedImageUrl ?? (job as any).generatedImageUrls?.[0] ?? null) as string | null : null;
  const failed = job?.status === "failed";
  const working = !!jobId && !image && !failed;

  const generate = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/image-generations", {
        type: "text-to-image", prompt: characterDesignPrompt(kind, description), size: SIZE, watermark: false,
      });
      return await res.json() as ImageGeneration;
    },
    onSuccess: row => { setJobId(row.id); queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] }); },
    onError: e => toast({ title: tr("生成失敗"), description: errorText(e), variant: "destructive" }),
  });

  const save = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/character-library", {
      name: name.trim(), description: description.trim(), styleHint: characterKind(kind).styleHint, refImageUrls: [image],
    })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/character-library"] });
      toast({ title: tr("角色已建立"), description: tr("可以在角色卡片上接著生成四視圖。") });
      onClose();
    },
    onError: e => toast({ title: tr("儲存失敗"), description: errorText(e), variant: "destructive" }),
  });

  const ready = name.trim().length > 0 && description.trim().length >= 4;
  const hint = characterKind(kind).hint;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3" onClick={onClose}>
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" />
      <div className="relative bg-white rounded-2xl p-5 sm:p-6 w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-2xl" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={tr("用文字生成角色")}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-slate-900">{tr("用文字生成角色")}</h3>
          <button onClick={onClose} aria-label={tr("關閉")} className="min-h-11 min-w-11 text-2xl text-slate-500">×</button>
        </div>
        <p className="text-sm text-slate-600 mb-4">{tr("不需要照片。動漫、3D、動物、吉祥物都可以，先做一張定妝圖，滿意再存成角色。")}</p>

        <div className="space-y-4">
          <div>
            <label htmlFor="cft-name" className="text-sm font-semibold text-slate-800 block mb-1.5">{tr("名稱")}</label>
            <input id="cft-name" value={name} onChange={e => setName(e.target.value.slice(0, 60))} placeholder={tr("例：小橘")}
              className="w-full min-h-11 rounded-xl border border-slate-300 px-3 text-base" data-testid="cft-name" />
          </div>
          <div>
            <span className="text-sm font-semibold text-slate-800 block mb-1.5">{tr("角色類型")}</span>
            <div className="flex flex-wrap gap-2">
              {CHARACTER_KINDS.map(k => (
                <button key={k.id} type="button" disabled={working} onClick={() => setKind(k.id)} aria-pressed={kind === k.id}
                  className={`min-h-11 px-3 rounded-full border text-sm font-medium ${kind === k.id ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-300 text-slate-700"}`}
                  data-testid={`cft-kind-${k.id}`}>{tr(k.label)}</button>
              ))}
            </div>
            <p className="text-sm text-slate-600 mt-1.5">{tr(hint)}</p>
          </div>
          <div>
            <label htmlFor="cft-desc" className="text-sm font-semibold text-slate-800 block mb-1.5">{tr("長什麼樣子")}</label>
            <textarea id="cft-desc" value={description} onChange={e => setDescription(e.target.value.slice(0, CHARACTER_DESIGN_MAX_CHARS))} rows={4} disabled={working}
              placeholder={tr("例：一隻橘色的胖貓，圓臉、綠眼睛，戴紅色小領巾，個性懶洋洋")}
              className="w-full rounded-xl border border-slate-300 p-3 text-base leading-relaxed" data-testid="cft-description" />
          </div>

          {working && <p className="text-base text-slate-700" role="status"><i className="fas fa-spinner fa-spin mr-2" aria-hidden="true" />{tr("定妝圖生成中，大約半分鐘…")}</p>}
          {failed && <p className="text-base text-red-600" role="alert">{tr("這次沒有生成成功，積分已退回，請再試一次。")}</p>}
          {image && <img src={image} alt={tr("角色定妝圖")} className="w-full max-h-[50vh] object-contain rounded-xl border border-slate-200 bg-slate-50" data-testid="cft-image" />}

          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" disabled={!ready || working || generate.isPending} onClick={() => { setJobId(null); generate.mutate(); }}
              className={`flex-1 min-h-12 rounded-xl text-base font-semibold disabled:opacity-50 ${image ? "border border-slate-300 bg-white text-slate-800" : "bg-indigo-600 text-white"}`}
              data-testid="cft-generate">
              {image || failed ? tr("重新生成（{0} 積分）", { 0: COST }) : tr("生成定妝圖（{0} 積分）", { 0: COST })}
            </button>
            {image && (
              <button type="button" disabled={save.isPending || !name.trim()} onClick={() => save.mutate()}
                className="flex-1 min-h-12 rounded-xl bg-indigo-600 text-white text-base font-semibold disabled:opacity-50" data-testid="cft-save">
                {save.isPending ? tr("處理中…") : tr("存成角色")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
