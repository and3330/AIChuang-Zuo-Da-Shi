import { createElement, useEffect, useState } from "react";
import { tr } from "@/lib/i18n";
import { relayFileKind } from "@shared/modelRelay";

// 3D 模型成品：可以旋轉的預覽，加上每個檔案的下載按鈕。
// 預覽用 Google 的 <model-viewer>（只讀 GLB／glTF），看到 3D 成品時才載入，平常不佔流量。
// 載入失敗或檔案不是 GLB 時，改顯示預覽圖，下載按鈕照常能用。

const VIEWER_SRC = "https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js";
let loading: Promise<void> | null = null;

function loadViewer(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.customElements?.get("model-viewer")) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.type = "module";
    s.src = VIEWER_SRC;
    s.onload = () => resolve();
    s.onerror = () => { loading = null; s.remove(); reject(new Error("viewer failed to load")); };
    document.head.appendChild(s);
  });
  return loading;
}

/** 一組成品網址裡：能預覽的模型檔、預覽圖、要給下載的檔案。 */
export function split3dFiles(urls: string[]): { model: string | null; poster: string | null; files: { url: string; label: string }[] } {
  const model = urls.find(u => relayFileKind(u) === "model") ?? null;
  const images = urls.filter(u => relayFileKind(u) === "image");
  const files = urls.filter(u => { const k = relayFileKind(u); return k === "model" || k === "file"; })
    .map(url => ({ url, label: (url.split("?")[0].split(".").pop() ?? "").toUpperCase().slice(0, 5) || "3D" }));
  return { model, poster: images[images.length - 1] ?? null, files };
}

export function Model3D({ urls, className = "", compact = false }: { urls: string[]; className?: string; compact?: boolean }) {
  const { model, poster, files } = split3dFiles(urls);
  const [state, setState] = useState<"loading" | "ready" | "failed">(model ? "loading" : "failed");

  useEffect(() => {
    if (!model) { setState("failed"); return; }
    let alive = true;
    setState("loading");
    loadViewer().then(() => alive && setState("ready"), () => alive && setState("failed"));
    return () => { alive = false; };
  }, [model]);

  return (
    <div className={className} data-testid="model-3d">
      <div className={`relative w-full ${compact ? "aspect-video" : "aspect-square max-h-[70vh]"} rounded-2xl overflow-hidden bg-gradient-to-b from-slate-100 to-slate-200`}>
        {state === "ready" && model
          ? createElement("model-viewer", {
              src: model, poster: poster ?? undefined, alt: tr("3D 模型預覽"),
              "camera-controls": "", "auto-rotate": "", "touch-action": "pan-y", "shadow-intensity": "0.7", "interaction-prompt": "none",
              style: { width: "100%", height: "100%", background: "transparent" },
              onError: () => setState("failed"),
              "data-testid": "model-3d-viewer",
            })
          : poster ? <img src={poster} alt={tr("3D 模型預覽")} className="absolute inset-0 w-full h-full object-contain" />
          : <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-500"><i className={`fas ${state === "loading" ? "fa-spinner fa-spin motion-reduce:animate-none" : "fa-cube"} text-3xl`} /></div>}
        {state === "ready" && model && !compact && (
          <span className="absolute left-3 bottom-3 text-xs bg-black/55 text-white rounded-full px-2.5 py-1 pointer-events-none">{tr("用手指拖曳可以旋轉")}</span>
        )}
      </div>
      {state === "failed" && model && <p className="text-xs text-slate-500 mt-2">{tr("這個裝置沒辦法直接預覽，請下載檔案後開啟。")}</p>}
      {!model && files.length > 0 && <p className="text-xs text-slate-500 mt-2">{tr("這種檔案格式不能在網頁上預覽，請下載後開啟。")}</p>}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {files.map(f => (
            <a key={f.url} href={f.url} download target="_blank" rel="noreferrer"
              className={`inline-flex items-center gap-2 font-medium rounded-xl border border-slate-200 bg-white text-slate-800 ${compact ? "text-xs px-3 py-1.5" : "text-sm px-4 py-2.5 min-h-11"}`} data-testid="model-3d-download">
              <i className="fas fa-download text-xs" />{tr("下載 {0}", { 0: f.label })}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
