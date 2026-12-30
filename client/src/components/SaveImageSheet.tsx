import { useEffect, useState } from "react";
import { tr } from "@/lib/i18n";
import { useToast } from "@/hooks/use-toast";
import { onSaveEvent, shareFiles, type SheetItem } from "@/lib/saveImage";

/** 全站共用的「存圖片」畫面：不能直接下載的手機（LINE、FB 內建瀏覽器等）
 *  會看到這個，長按圖片就能存進相簿。掛在 App 最外層一次即可。 */
export function SaveImageSheet() {
  const { toast } = useToast();
  const [items, setItems] = useState<SheetItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => onSaveEvent(e => {
    if (e.type === "sheet") setItems(e.items);
    else if (e.type === "busy") setBusy(e.on);
    else toast({ title: tr("已下載 {0} 張圖片", { 0: e.count }), description: tr("請到手機相簿的「下載」資料夾查看。") });
  }), [toast]);

  if (!items) {
    return busy ? (
      <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[90] px-4 py-2.5 rounded-full bg-slate-900/90 text-white text-base shadow-lg" role="status" data-testid="save-image-busy">
        <i className="fas fa-spinner fa-spin mr-2" aria-hidden="true" />{tr("準備圖片中…")}
      </div>
    ) : null;
  }

  const files = items.map(i => i.file).filter((f): f is File => !!f);
  const canShare = files.length === items.length && !!navigator.canShare?.({ files });
  const share = async () => {
    const r = await shareFiles(files);
    if (r === "ok") setItems(null);
    else if (r === "fail") toast({ title: tr("這支手機不支援直接儲存"), description: tr("請長按圖片，選「儲存圖片」。") });
  };

  return (
    <div className="fixed inset-0 z-[95] bg-black/90 flex flex-col" role="dialog" aria-modal="true" aria-label={tr("儲存圖片")} data-testid="save-image-sheet">
      <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-3 text-white">
        <p className="text-lg font-semibold leading-snug">
          <i className="fas fa-hand-pointer mr-2" aria-hidden="true" />{tr("長按圖片，選「儲存圖片」")}
        </p>
        <button onClick={() => setItems(null)} className="shrink-0 w-11 h-11 rounded-full bg-white/15 text-2xl leading-none" aria-label={tr("關閉")} data-testid="save-image-close">×</button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-4">
        {items.map((it, i) => (
          <img key={i} src={it.url} alt={it.name} className="w-full rounded-xl bg-white/5" style={{ WebkitTouchCallout: "default", userSelect: "auto" } as any} />
        ))}
      </div>
      {canShare && (
        <div className="p-4 pt-0">
          <button onClick={share} className="w-full min-h-12 rounded-xl bg-white text-slate-900 text-lg font-semibold" data-testid="save-image-share">
            <i className="fas fa-arrow-up-from-bracket mr-2" aria-hidden="true" />{tr("存到相簿")}
          </button>
        </div>
      )}
    </div>
  );
}
