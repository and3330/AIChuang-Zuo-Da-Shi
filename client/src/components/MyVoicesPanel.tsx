import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { tr, trServer } from "@/lib/i18n";
import { uploadToObjectStorage } from "@/lib/uploadImage";
import { CUSTOM_VOICE_MAX_BYTES, CUSTOM_VOICE_NAME_MAX, CUSTOM_VOICE_SURCHARGE, type CustomVoicePublic } from "@shared/customVoice";

export type VoicesResponse = { available: boolean; max: number; phrase: string; minSeconds: number; maxSeconds: number; voices: CustomVoicePublic[] };

/** 伺服器的錯誤訊息（apiRequest 丟出的格式是「狀態碼: JSON」）。 */
function serverError(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : "";
  try { const j = JSON.parse(raw.replace(/^\d+:\s*/, "")); if (typeof j?.error === "string") return trServer(j.error); } catch { /* 不是 JSON */ }
  return fallback;
}

/** 帳戶設定裡的「我的聲音」：錄一段話 → 存成自己的聲音，數位人可以用。 */
export function MyVoicesPanel() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery<VoicesResponse>({ queryKey: ["/api/voices"] });
  const [adding, setAdding] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string } | null>(null);
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [phrase, setPhrase] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => { if (data?.phrase && !phrase) setPhrase(data.phrase); }, [data?.phrase, phrase]);
  const stopTimer = () => { if (timer.current != null) { window.clearInterval(timer.current); timer.current = null; } };
  useEffect(() => () => { stopTimer(); recorder.current?.stream.getTracks().forEach(t => t.stop()); }, []);
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  const reset = () => { setAdding(false); setClip(null); setName(""); setConsent(false); setError(""); setElapsed(0); };

  async function startRecording() {
    setError(""); setClip(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        stopTimer(); setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        if (blob.size) setClip({ blob, url: URL.createObjectURL(blob) });
      };
      recorder.current = rec;
      rec.start();
      setElapsed(0); setRecording(true);
      const began = Date.now();
      timer.current = window.setInterval(() => {
        const s = Math.floor((Date.now() - began) / 1000);
        setElapsed(s);
        if (data && s >= data.maxSeconds) rec.stop();
      }, 250);
    } catch {
      setError(tr("沒辦法使用麥克風。請允許這個網站使用麥克風，或改用上傳錄音檔。"));
    }
  }

  function pickFile(file: File | undefined) {
    if (!file) return;
    setError("");
    if (file.size > CUSTOM_VOICE_MAX_BYTES) { setError(tr("錄音檔太大了，請選 15MB 以內的檔案。")); return; }
    setClip({ blob: file, url: URL.createObjectURL(file) });
  }

  async function save() {
    if (!clip || busy) return;
    setBusy(true); setError("");
    try {
      const type = clip.blob.type || "audio/webm";
      const path = await uploadToObjectStorage(new File([clip.blob], "voice", { type }));
      await apiRequest("POST", "/api/voices", { audio: path, name: name.trim(), phrase, consent: true });
      await queryClient.invalidateQueries({ queryKey: ["/api/voices"] });
      reset();
    } catch (e) {
      setError(serverError(e, tr("建立聲音失敗，請稍後再試。")));
    } finally { setBusy(false); }
  }

  async function remove(v: CustomVoicePublic) {
    if (!window.confirm(tr("確定要刪除「{name}」嗎？刪除後無法復原。", { name: v.name }))) return;
    setError("");
    try {
      await apiRequest("DELETE", `/api/voices/${v.id}`);
      await queryClient.invalidateQueries({ queryKey: ["/api/voices"] });
    } catch (e) { setError(serverError(e, tr("刪除失敗，請稍後再試一次。"))); }
  }

  if (isLoading) return <p className="text-sm text-slate-400">{tr("載入中…")}</p>;
  if (!data?.available) return <p className="text-sm text-slate-500" data-testid="voices-unavailable">{tr("這個功能還沒開通，開通後就能錄自己的聲音給數位人用。")}</p>;

  const full = data.voices.length >= data.max;
  const tooShort = !!clip && !recording && elapsed > 0 && elapsed < data.minSeconds;
  return (
    <div className="space-y-4" data-testid="my-voices">
      <p className="text-sm text-slate-600 leading-relaxed">
        {tr("錄一段自己的聲音，數位人就能用你的聲音說話。每支影片多 {n} 積分。", { n: CUSTOM_VOICE_SURCHARGE })}
      </p>

      {data.voices.length > 0 && (
        <ul className="space-y-2">
          {data.voices.map(v => (
            <li key={v.id} className="flex items-center gap-3 rounded-2xl border border-slate-200 px-4 py-3" data-testid={`voice-item-${v.id}`}>
              <i className="fas fa-microphone-lines text-indigo-500 text-lg" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-slate-900 truncate">{v.name}</p>
                {v.seconds != null && <p className="text-xs text-slate-400">{tr("錄音 {n} 秒", { n: Math.round(v.seconds) })}</p>}
              </div>
              <button type="button" onClick={() => remove(v)} className="min-h-11 px-4 rounded-xl border border-red-200 text-red-600 text-sm font-semibold" data-testid={`voice-delete-${v.id}`}>
                {tr("刪除")}
              </button>
            </li>
          ))}
        </ul>
      )}

      {!adding && (
        <button type="button" disabled={full} onClick={() => { setAdding(true); setPhrase(data.phrase); }}
          className="w-full h-14 rounded-2xl bg-indigo-600 text-white text-base font-bold disabled:opacity-40" data-testid="voice-add">
          <i className="fas fa-plus mr-2" aria-hidden="true" />
          {full ? tr("最多 {n} 個聲音，請先刪掉一個", { n: data.max }) : tr("錄一個新的聲音")}
        </button>
      )}

      {adding && (
        <div className="rounded-2xl border-2 border-indigo-200 bg-indigo-50/50 p-4 space-y-4" data-testid="voice-form">
          <div>
            <p className="text-sm font-bold text-slate-900 mb-1.5">{tr("第 1 步：照著下面這段話唸")}</p>
            <p className="text-lg leading-relaxed text-slate-900 bg-white rounded-xl border border-indigo-100 p-3.5" data-testid="voice-phrase">{tr(phrase)}</p>
            <p className="text-xs text-slate-500 mt-1.5">{tr("找安靜的地方，用平常說話的速度唸完，大約 {a} 到 {b} 秒。", { a: data.minSeconds, b: 20 })}</p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {!recording ? (
              <button type="button" onClick={startRecording} className="flex-1 min-w-[10rem] h-14 rounded-2xl bg-red-500 text-white text-base font-bold" data-testid="voice-record">
                <i className="fas fa-microphone mr-2" aria-hidden="true" />{clip ? tr("重新錄") : tr("開始錄音")}
              </button>
            ) : (
              <button type="button" onClick={() => recorder.current?.stop()} className="flex-1 min-w-[10rem] h-14 rounded-2xl bg-slate-900 text-white text-base font-bold" data-testid="voice-stop">
                <i className="fas fa-stop mr-2" aria-hidden="true" />{tr("錄好了（{n} 秒）", { n: elapsed })}
              </button>
            )}
            <label className="min-h-14 px-4 rounded-2xl border-2 border-slate-200 bg-white text-slate-700 text-sm font-semibold flex items-center cursor-pointer">
              <i className="fas fa-upload mr-2" aria-hidden="true" />{tr("上傳錄音檔")}
              <input type="file" accept="audio/*" className="sr-only" onChange={e => { pickFile(e.target.files?.[0]); e.target.value = ""; }} data-testid="voice-file" />
            </label>
          </div>

          {clip && !recording && (
            <>
              <audio controls src={clip.url} className="w-full" data-testid="voice-preview" />
              {tooShort && <p className="text-sm font-semibold text-amber-700">{tr("錄音太短了，至少要 {n} 秒，請再錄一次。", { n: data.minSeconds })}</p>}
              <div>
                <label htmlFor="voice-name" className="block text-sm font-bold text-slate-900 mb-1.5">{tr("第 2 步：幫這個聲音取個名字")}</label>
                <input id="voice-name" value={name} maxLength={CUSTOM_VOICE_NAME_MAX} onChange={e => setName(e.target.value)} placeholder={tr("例如：我的聲音")}
                  className="w-full min-h-12 px-3.5 rounded-xl border border-slate-300 text-base" data-testid="voice-name" />
              </div>
              <label className="flex items-start gap-3 text-base text-slate-800 cursor-pointer">
                <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-1 w-6 h-6 shrink-0" data-testid="voice-consent" />
                <span>{tr("這是我本人的聲音，或我已經取得聲音主人的同意。")}</span>
              </label>
            </>
          )}

          {error && <p className="text-sm font-semibold text-red-600" role="alert" data-testid="voice-error">{error}</p>}

          <div className="flex gap-2.5">
            <button type="button" onClick={reset} disabled={busy} className="min-h-12 px-5 rounded-xl border border-slate-300 text-slate-700 font-semibold">{tr("取消")}</button>
            <button type="button" onClick={save} disabled={!clip || recording || tooShort || !name.trim() || !consent || busy}
              className="flex-1 h-12 rounded-xl bg-indigo-600 text-white font-bold disabled:opacity-40" data-testid="voice-save">
              {busy ? tr("正在建立聲音…") : tr("存成我的聲音")}
            </button>
          </div>
        </div>
      )}
      {!adding && error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
      <p className="text-xs text-slate-400 leading-relaxed">{tr("錄音只用來做你自己的聲音，不會公開。刪除後，錄音和聲音都會一起刪掉。")}</p>
    </div>
  );
}
