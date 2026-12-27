import { tr, trServer } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useStoredString } from "@/lib/stored";
import { useUser } from "@/hooks/use-user";
import { NavigationHeader } from "@/components/AppNav";
import { VaultPicker } from "@/components/VaultPicker";
import { PICKABLE_VOICES } from "@shared/dramaVoices";
import { CUSTOM_VOICE_SURCHARGE, customVoiceId } from "@shared/customVoice";
import type { VoicesResponse } from "@/components/MyVoicesPanel";
import {
  AVATAR_COST_PER_SECOND, AVATAR_MAX_CHARS, AVATAR_SCRIPT_CARDS, AVATAR_SCRIPT_LENGTHS, AVATAR_SCRIPT_STYLES, AVATAR_SCRIPT_TABS, AVATAR_TOPIC_MAX_CHARS,
  avatarHoldCost, cleanAvatarText, estimateAvatarSeconds, type AvatarScriptCardId, type AvatarScriptLength, type AvatarScriptStyle, type AvatarScriptTab,
} from "@shared/avatarVideo";

// 數位人區：三步做出一支會說話的影片。
//   1 選一張人像（上傳照片，或直接用角色庫裡建立好的角色）
//   2 打要說的話：先點一張模板卡片（精選／行業專屬），照提示寫幾個字，按「AI 幫我寫」（免費，POST /api/avatar-videos/script）；
//     也可以填入卡片的範例，或完全自己打
//   3 選聲音
// 使用者多是小朋友與長輩：每一步一個大區塊、字大、按鈕大，一次只做一件事。
// 送出後每 4 秒問一次進度（GET /api/avatar-videos/:id），做好就在頁面上播放。

type AvatarVideo = { id: string; status: string; text: string; videoUrl: string | null; seconds: number | null; creditsUsed: number | null; error: string | null; createdAt: string | null };
type Character = { id: string; name: string; refImageUrls?: string[] | null; fourViewUrls?: { front?: string } | null };

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const IN_FLIGHT = ["pending", "processing"];

async function uploadToObjectStorage(file: File): Promise<string> {
  const uploadRes = await apiRequest("POST", "/api/objects/upload", {});
  const { uploadURL } = await uploadRes.json();
  const putRes = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
  if (!putRes.ok) throw new Error(tr("上傳失敗"));
  const pathRes = await apiRequest("PUT", "/api/objects/set-path", { imageURL: uploadURL });
  const { objectPath } = await pathRes.json();
  return objectPath as string;
}

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) {
    try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return j.error; } catch { /* fall through */ }
  }
  return msg;
}

function characterFace(c: Character): string | null {
  return c.fourViewUrls?.front || c.refImageUrls?.[0] || null;
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm">
      <h2 className="flex items-center gap-3 text-xl font-extrabold text-slate-900 mb-4">
        <span className="shrink-0 w-10 h-10 rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-white text-lg flex items-center justify-center">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function AvatarPage() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  // 選好的照片留在這台裝置上（只記網址形式的：角色、作品庫的圖），重新整理後還在。
  // 從作品庫按「做成數位人」帶 ?image= 進來時，直接用那張圖。
  const [storedImage, setStoredImage] = useStoredString("draft-avatar-image");
  const firstImage = (() => {
    try { const u = new URLSearchParams(window.location.search).get("image") ?? ""; if (/^https:\/\//.test(u)) return u; } catch { /* ignore */ }
    return /^https:\/\//.test(storedImage) ? storedImage : null;
  })();
  const [image, setImage] = useState<string | null>(firstImage);
  const [preview, setPreview] = useState<string | null>(firstImage);
  const [picking, setPicking] = useState(false);
  useEffect(() => { setStoredImage(image && /^https:\/\//.test(image) ? image : ""); }, [image]);
  const [uploading, setUploading] = useState(false);
  const [text, setText] = useStoredString("draft-avatar");
  const [voice, setVoice] = useState(PICKABLE_VOICES[0].id);
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 進行中的影片編號與打到一半的台詞留在這台裝置上：頁面跳掉再回來接得上（lib/stored.ts）。
  const [storedId, setStoredId] = useStoredString("job-avatar");
  const activeId = storedId || null;
  const setActiveId = (v: string | null) => setStoredId(v ?? "");
  const [tab, setTab] = useState<AvatarScriptTab>("featured");
  const [cardId, setCardId] = useState<AvatarScriptCardId | null>(null);
  const [style, setStyle] = useState<AvatarScriptStyle>("warm");
  const [length, setLength] = useState<AvatarScriptLength>("medium");
  const [writing, setWriting] = useState(false);
  const [before, setBefore] = useState<string | null>(null);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [justWrote, setJustWrote] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const { data: characters } = useQuery<Character[]>({ queryKey: ["/api/character-library"] });
  const { data: history } = useQuery<AvatarVideo[]>({ queryKey: ["/api/avatar-videos"] });
  const { data: active } = useQuery<AvatarVideo>({
    queryKey: [`/api/avatar-videos/${activeId}`],
    enabled: !!activeId,
    refetchInterval: q => (q.state.data && !IN_FLIGHT.includes(q.state.data.status) ? false : 4000),
  });

  // 重新整理頁面後，接回還在製作中的那一支。
  useEffect(() => {
    if (activeId || !history) return;
    const running = history.find(v => IN_FLIGHT.includes(v.status));
    if (running) setActiveId(running.id);
  }, [history, activeId]);

  // 做完（或失敗）後更新清單與積分。
  const finished = !!active && !IN_FLIGHT.includes(active.status);
  useEffect(() => {
    if (!finished) return;
    queryClient.invalidateQueries({ queryKey: ["/api/avatar-videos"] });
    queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
  }, [finished, queryClient]);

  const clean = cleanAvatarText(text);
  const seconds = clean ? estimateAvatarSeconds(clean) : 0;
  const { data: myVoices } = useQuery<VoicesResponse>({ queryKey: ["/api/voices"] });
  const hold = clean ? avatarHoldCost(clean) + (customVoiceId(voice) ? CUSTOM_VOICE_SURCHARGE : 0) : 0;
  const credits = user?.credits ?? 0;
  const working = !!active && IN_FLIGHT.includes(active.status);
  const faces = (characters ?? []).map(c => ({ c, face: characterFace(c) })).filter((x): x is { c: Character; face: string } => !!x.face);
  const missing = !image ? tr("請先選一張人像照片。") : !clean ? tr("請輸入要讓數位人說的話。") : /[【】]/.test(clean) ? tr("請把【】裡的字換成你自己的內容。") : !consent ? tr("請先勾選下面的確認。") : null;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { setError(tr("請選 JPG、PNG 或 WebP 圖片。")); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setError(tr("圖片太大了，請選 20MB 以下的圖片。")); return; }
    setUploading(true);
    try {
      const path = await uploadToObjectStorage(file);
      setImage(path);
      setPreview(URL.createObjectURL(file));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function replaceText(next: string) {
    setBefore(text);
    setText(next.slice(0, AVATAR_MAX_CHARS));
    setScriptError(null);
  }

  async function writeScript() {
    if (writing) return;
    if (!clean && !cardId) { setScriptError(tr("請先選一張卡片，或在上面寫幾個字，AI 才知道要寫什麼。")); return; }
    setScriptError(null);
    setWriting(true);
    try {
      const res = await apiRequest("POST", "/api/avatar-videos/script", { topic: clean.slice(0, AVATAR_TOPIC_MAX_CHARS), card: cardId ?? undefined, style, length });
      const data = await res.json() as { text: string };
      if (data.text) {
        replaceText(data.text);
        // 寫好的內容在上面的輸入框：捲回去讓人看得到，不然會以為按了沒反應。
        textRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        setJustWrote(true);
      }
    } catch (e) {
      setScriptError(errorText(e));
    } finally {
      setWriting(false);
    }
  }

  async function submit() {
    if (missing || submitting || working) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest("POST", "/api/avatar-videos", { image, text: clean, voice, consent: true });
      const created = await res.json() as AvatarVideo;
      setActiveId(created.id);
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      queryClient.invalidateQueries({ queryKey: ["/api/avatar-videos"] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSubmitting(false);
    }
  }

  const card = AVATAR_SCRIPT_CARDS.find(c => c.id === cardId) ?? null;
  const past = (history ?? []).filter(v => v.id !== activeId && v.status === "completed" && v.videoUrl);

  return (
    <div className="min-h-screen">
      <NavigationHeader />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-5 md:py-8 space-y-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 flex items-center gap-3">
            <span className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white text-2xl flex items-center justify-center"><i className="fas fa-user-tie" aria-hidden="true" /></span>
            {tr("數位人區")}
          </h1>
          <p className="text-base text-slate-600 mt-2">{tr("選一張人像、打一段話、選一個聲音，就能做出一支會開口說話的影片。")}</p>
        </div>

        {picking && <VaultPicker onPick={url => { setImage(url); setPreview(url); setError(null); setPicking(false); }} onClose={() => setPicking(false)} />}
        <Step n={1} title={tr("選一張人像")}>
          <div className="flex items-start gap-4 flex-wrap">
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading}
              className="relative w-36 h-36 sm:w-44 sm:h-44 rounded-3xl overflow-hidden border-2 border-dashed border-orange-300 bg-orange-50 text-orange-600 flex flex-col items-center justify-center gap-2 cursor-pointer hover:bg-orange-100 active:scale-[0.98]"
              data-testid="avatar-upload">
              {preview
                ? <img src={preview} alt={tr("已選的人像")} className="absolute inset-0 w-full h-full object-cover" />
                : <>
                    <i className={`fas ${uploading ? "fa-spinner fa-spin" : "fa-camera"} text-4xl`} aria-hidden="true" />
                    <span className="text-base font-bold">{uploading ? tr("上傳中…") : tr("上傳照片")}</span>
                  </>}
            </button>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => onFile(e.target.files?.[0])} data-testid="avatar-file" />
            <div className="flex-1 min-w-[12rem] text-sm text-slate-600 leading-relaxed">
              <p>{tr("請用正面、臉部清楚、光線充足的半身照，效果最好。")}</p>
              {preview && <button type="button" onClick={() => fileRef.current?.click()} className="mt-2 font-semibold text-indigo-600 underline underline-offset-4">{tr("換一張")}</button>}
              <button type="button" onClick={() => setPicking(true)} className="mt-3 flex items-center justify-center gap-2 min-h-12 px-4 rounded-xl border border-slate-200 bg-white text-base font-semibold text-slate-700 hover:border-indigo-300" data-testid="avatar-pick-vault">
                <i className="fas fa-images text-sm" aria-hidden="true" />{tr("從作品庫選一張")}
              </button>
            </div>
          </div>
          {faces.length > 0 && (
            <div className="mt-5">
              <p className="text-base font-bold text-slate-800 mb-2">{tr("或用我建立好的角色")}</p>
              <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1">
                {faces.map(({ c, face }) => (
                  <button key={c.id} type="button" onClick={() => { setImage(face); setPreview(face); setError(null); }}
                    className={`shrink-0 w-24 text-center ${image === face ? "" : "opacity-90"}`} data-testid={`avatar-character-${c.id}`} aria-pressed={image === face}>
                    <span className={`block w-24 h-24 rounded-2xl overflow-hidden border-4 ${image === face ? "border-orange-500" : "border-transparent"}`}>
                      <img src={face} alt="" loading="lazy" className="w-full h-full object-cover object-top" />
                    </span>
                    <span className="block text-sm font-semibold text-slate-800 mt-1 truncate">{c.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {characters && faces.length === 0 && (
            <p className="mt-4 text-sm text-slate-500">
              {tr("也可以先到角色庫建立自己的角色，之後直接在這裡選。")}
              <Link href="/character-library"><span className="ml-1 font-semibold text-indigo-600 underline underline-offset-4 cursor-pointer">{tr("前往角色庫")}</span></Link>
            </p>
          )}
        </Step>

        <Step n={2} title={tr("要說什麼？")}>
          <p className="text-base font-bold text-slate-800 mb-2">{tr("先選一種內容")}</p>
          <div className="inline-flex p-1 rounded-full bg-slate-100 mb-3" role="tablist">
            {AVATAR_SCRIPT_TABS.map(t => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={`min-h-11 px-5 rounded-full text-base font-bold ${tab === t.id ? "bg-white text-orange-600 shadow" : "text-slate-600"}`}
                data-testid={`avatar-tab-${t.id}`}>{tr(t.label)}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4" data-testid="avatar-cards">
            {AVATAR_SCRIPT_CARDS.filter(c => c.tab === tab).map(c => (
              <button key={c.id} type="button" aria-pressed={cardId === c.id} onClick={() => { setCardId(c.id); setScriptError(null); }}
                className={`flex flex-col items-start gap-1 p-3 rounded-2xl border-2 text-left active:scale-[0.98] ${cardId === c.id ? "border-orange-500 bg-orange-50" : "border-slate-200 bg-white hover:border-orange-300"}`}
                data-testid={`avatar-card-${c.id}`}>
                <span className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg ${cardId === c.id ? "bg-orange-500 text-white" : "bg-orange-100 text-orange-600"}`}><i className={`fas ${c.icon}`} aria-hidden="true" /></span>
                <span className="text-base font-extrabold text-slate-900 leading-tight">{tr(c.title)}</span>
                <span className="text-xs text-slate-500 leading-snug">{tr(c.subtitle)}</span>
              </button>
            ))}
          </div>
          {card && "sample" in card && (
            <button type="button" onClick={() => replaceText(tr(card.sample))} className="mb-2 text-sm font-semibold text-indigo-600 underline underline-offset-4" data-testid="avatar-use-sample">
              {tr("填入這張卡片的範例")}
            </button>
          )}
          {justWrote && <p className="mb-2 text-base font-bold text-emerald-700" role="status" data-testid="avatar-script-done"><i className="fas fa-circle-check mr-2" aria-hidden="true" />{tr("AI 寫好了，可以直接用，也可以再改。")}</p>}
          <textarea ref={textRef} value={text} onChange={e => { setText(e.target.value.slice(0, AVATAR_MAX_CHARS)); setJustWrote(false); }} rows={4}
            placeholder={card ? tr(card.placeholder) : tr("例如：大家好，我是小美，今天要跟大家分享一件開心的事。")}
            aria-label={tr("要讓數位人說的話")}
            className="w-full text-lg leading-relaxed border-2 border-slate-200 rounded-2xl px-4 py-3 focus:border-orange-400 focus:outline-none resize-none" data-testid="avatar-text" />
          <div className="flex items-center justify-between mt-1">
            {before !== null
              ? <button type="button" onClick={() => { setText(before); setBefore(null); }} className="text-sm font-semibold text-indigo-600 underline underline-offset-4" data-testid="avatar-undo">{tr("還原成剛才的內容")}</button>
              : <span />}
            <p className="text-sm text-slate-500 tabular-nums">{text.length} / {AVATAR_MAX_CHARS}</p>
          </div>

          <div className="mt-4 rounded-2xl bg-indigo-50 border border-indigo-100 p-4" data-testid="avatar-ai-writer">
            <p className="text-base font-bold text-slate-900"><i className="fas fa-wand-magic-sparkles text-indigo-500 mr-2" aria-hidden="true" />{tr("不知道怎麼寫？讓 AI 幫你")}</p>
            <p className="text-sm text-slate-600 mt-1">{tr("選一張卡片，在上面照提示寫幾個字，AI 會幫你寫成一段話。免費。")}</p>
            <p className="text-sm font-semibold text-slate-700 mt-3 mb-1.5">{tr("說話風格")}</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={tr("說話風格")}>
              {AVATAR_SCRIPT_STYLES.map(o => (
                <button key={o.id} type="button" role="radio" aria-checked={style === o.id} onClick={() => setStyle(o.id)}
                  className={`min-h-11 px-4 rounded-full border-2 text-base font-semibold ${style === o.id ? "border-indigo-500 bg-indigo-600 text-white" : "border-slate-200 bg-white text-slate-700"}`}
                  data-testid={`avatar-style-${o.id}`}>{tr(o.label)}</button>
              ))}
            </div>
            <p className="text-sm font-semibold text-slate-700 mt-3 mb-1.5">{tr("長度")}</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={tr("長度")}>
              {AVATAR_SCRIPT_LENGTHS.map(o => (
                <button key={o.id} type="button" role="radio" aria-checked={length === o.id} onClick={() => setLength(o.id)}
                  className={`min-h-11 px-4 rounded-full border-2 text-base font-semibold ${length === o.id ? "border-indigo-500 bg-indigo-600 text-white" : "border-slate-200 bg-white text-slate-700"}`}
                  data-testid={`avatar-length-${o.id}`}>{tr(o.label)}</button>
              ))}
            </div>
            {writing && <p className="text-base font-semibold text-indigo-700 mt-3" role="status">{tr("AI 正在寫，大約 5 秒，寫好會自動填到上面的框框。")}</p>}
            <button type="button" onClick={writeScript} disabled={writing}
              className="mt-4 w-full h-14 rounded-2xl bg-indigo-600 text-white text-lg font-extrabold active:scale-[0.99] disabled:opacity-60" data-testid="avatar-ai-write">
              <i className={`fas ${writing ? "fa-spinner fa-spin" : "fa-pen-nib"} mr-2`} aria-hidden="true" />
              {writing ? tr("AI 正在寫…") : tr("AI 幫我寫")}
            </button>
            {scriptError && <p className="text-sm font-semibold text-red-600 mt-2" role="alert" data-testid="avatar-script-error">{trServer(scriptError)}</p>}
          </div>
        </Step>

        <Step n={3} title={tr("選一個聲音")}>
          <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label={tr("選一個聲音")}>
            {PICKABLE_VOICES.map(v => (
              <button key={v.id} type="button" role="radio" aria-checked={voice === v.id} onClick={() => setVoice(v.id)}
                className={`flex items-center gap-2.5 min-h-[3.5rem] px-3 py-2 rounded-2xl border-2 text-left text-base font-semibold transition-colors ${voice === v.id ? "border-orange-500 bg-orange-50 text-orange-700" : "border-slate-200 bg-white text-slate-800 hover:border-orange-300"}`}
                data-testid={`avatar-voice-${v.id}`}>
                <i className={`fas ${v.gender === "female" ? "fa-person-dress" : "fa-person"} text-xl ${voice === v.id ? "text-orange-500" : "text-slate-400"}`} aria-hidden="true" />
                <span className="leading-snug">{tr(v.label)}</span>
              </button>
            ))}
            {(myVoices?.voices ?? []).map(v => (
              <button key={v.ref} type="button" role="radio" aria-checked={voice === v.ref} onClick={() => setVoice(v.ref)}
                className={`flex items-center gap-2.5 min-h-[3.5rem] px-3 py-2 rounded-2xl border-2 text-left text-base font-semibold transition-colors ${voice === v.ref ? "border-orange-500 bg-orange-50 text-orange-700" : "border-indigo-200 bg-indigo-50/60 text-slate-800"}`}
                data-testid={`avatar-voice-${v.ref}`}>
                <i className={`fas fa-microphone-lines text-xl ${voice === v.ref ? "text-orange-500" : "text-indigo-500"}`} aria-hidden="true" />
                <span className="leading-snug">{tr("我的聲音：{name}", { name: v.name })}</span>
              </button>
            ))}
          </div>
          {myVoices?.available && (
            <p className="mt-3 text-sm text-slate-600">
              {myVoices.voices.length > 0
                ? tr("用自己的聲音，每支影片多 {n} 積分。", { n: CUSTOM_VOICE_SURCHARGE })
                : tr("想用自己的聲音說話？")}{" "}
              <Link href="/account#voices" className="font-bold text-indigo-600 underline" data-testid="avatar-my-voice-link">
                {myVoices.voices.length > 0 ? tr("管理我的聲音") : tr("去錄我的聲音")}
              </Link>
            </p>
          )}
        </Step>

        <section className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm space-y-4">
          <label className="flex items-start gap-3 text-base text-slate-800 cursor-pointer">
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-1 w-6 h-6 shrink-0 accent-orange-500" data-testid="avatar-consent" />
            <span>{tr("我確認這是我本人的照片，或已經取得照片中人物的同意。")}</span>
          </label>
          <div className="text-sm text-slate-600 bg-slate-50 rounded-2xl px-4 py-3 leading-relaxed">
            <p>{tr("每秒 {n} 積分，照影片實際長度計算。", { n: AVATAR_COST_PER_SECOND })}</p>
            {clean && <p className="mt-1">{tr("這段話預估 {s} 秒，會先扣 {c} 積分，多扣的做完後自動退回。", { s: seconds, c: hold })}</p>}
            {clean && credits < hold && (
              <p className="mt-1 font-semibold text-amber-700">
                {tr("積分不夠，還差 {n} 積分。", { n: hold - credits })}
                <Link href="/store"><span className="ml-1 underline underline-offset-4 cursor-pointer">{tr("前往會員商城")}</span></Link>
              </p>
            )}
          </div>
          {error && <p className="text-base font-semibold text-red-600" role="alert" data-testid="avatar-error">{trServer(error)}</p>}
          <button type="button" onClick={submit} disabled={!!missing || submitting || working || uploading}
            className="w-full h-16 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 text-white text-xl font-extrabold shadow-lg active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="avatar-submit">
            <i className={`fas ${submitting || working ? "fa-spinner fa-spin" : "fa-wand-magic-sparkles"} mr-2`} aria-hidden="true" />
            {working ? tr("製作中，請稍等…") : submitting ? tr("送出中…") : tr("開始製作")}
          </button>
          {missing && !working && <p className="text-sm text-slate-500 text-center">{missing}</p>}
        </section>

        {active && (
          <section className="bg-white border-2 border-orange-200 rounded-3xl p-4 sm:p-6 shadow-sm" data-testid="avatar-result" aria-live="polite">
            {working && (
              <div className="text-center py-6">
                <i className="fas fa-spinner fa-spin text-4xl text-orange-500" aria-hidden="true" />
                <p className="text-lg font-bold text-slate-900 mt-3">{tr("數位人正在製作中")}</p>
                <p className="text-sm text-slate-500 mt-1">{tr("大約需要 1 到 3 分鐘，可以先離開這一頁，回來還看得到。")}</p>
              </div>
            )}
            {active.status === "completed" && active.videoUrl && (
              <div>
                <h2 className="text-xl font-extrabold text-slate-900 mb-3">{tr("做好了！")}</h2>
                <video src={active.videoUrl} controls playsInline className="w-full max-h-[70vh] rounded-2xl bg-black" data-testid="avatar-video" />
                <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-sm text-slate-600">{tr("影片 {s} 秒，共使用 {c} 積分。", { s: active.seconds ?? 0, c: active.creditsUsed ?? 0 })}</p>
                  <a href={active.videoUrl} download target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-2 min-h-12 px-5 rounded-full bg-indigo-600 text-white text-base font-bold" data-testid="avatar-download">
                    <i className="fas fa-download" aria-hidden="true" />{tr("下載")}
                  </a>
                </div>
                {/* 做完就問要不要做成成片（老闆 2026-12-23）。 */}
                <div className="mt-4 rounded-2xl border-2 border-fuchsia-200 bg-fuchsia-50 p-4" data-testid="avatar-finish-offer">
                  <p className="text-lg font-extrabold text-slate-900">{tr("要不要做成可以直接傳出去的成片？")}</p>
                  <p className="text-base text-slate-600 mt-1">{tr("加上大標題、字幕和穿插畫面，變成一支完整的直式影片。")}</p>
                  <Link href={`/finish?source=${active.id}`}>
                    <span className="mt-3 inline-flex items-center justify-center gap-2 min-h-14 px-6 rounded-full bg-gradient-to-r from-rose-500 to-fuchsia-600 text-white text-lg font-extrabold cursor-pointer" data-testid="avatar-finish-go">
                      <i className="fas fa-film" aria-hidden="true" />{tr("做成成片")}
                    </span>
                  </Link>
                </div>
                <a href="/vault" className="mt-3 inline-flex items-center gap-2 text-base font-semibold text-indigo-700 underline" data-testid="avatar-to-vault">
                  <i className="fas fa-photo-film" aria-hidden="true" />{tr("這支影片也收在「作品庫」")}
                </a>
              </div>
            )}
            {active.status === "failed" && (
              <div data-testid="avatar-failed-box">
                <p className="text-base font-semibold text-red-600" role="alert" data-testid="avatar-failed">{trServer(active.error) || tr("這次沒有做成功。")}</p>
                <p className="text-base text-slate-600 mt-1">{tr("積分已經退回，可以直接再試一次。")}</p>
                {/* 照片和要說的話還在上面，不用重填。 */}
                <button onClick={submit} disabled={!!missing || submitting}
                  className="mt-3 inline-flex items-center justify-center gap-2 min-h-14 px-6 rounded-full bg-indigo-600 text-white text-lg font-extrabold disabled:opacity-40" data-testid="avatar-retry">
                  <i className={`fas ${submitting ? "fa-spinner fa-spin" : "fa-rotate-right"}`} aria-hidden="true" />{tr("再試一次")}
                </button>
                {missing && <p className="text-sm text-slate-500 mt-2">{missing}</p>}
              </div>
            )}
          </section>
        )}

        {past.length > 0 && (
          <section data-testid="avatar-history">
            <h2 className="text-xl font-bold text-slate-900 mb-3">{tr("我做過的數位人影片")}</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {past.map(v => (
                <div key={v.id} className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <video src={v.videoUrl!} controls playsInline preload="metadata" className="w-full aspect-[3/4] object-cover bg-black" />
                  <p className="text-xs text-slate-600 px-2.5 py-2 line-clamp-2">{v.text}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
