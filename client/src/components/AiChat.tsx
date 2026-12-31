import { tr, trServer, getLang } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useUser } from "@/hooks/use-user";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { canSpeak, speak, stopSpeaking } from "@/lib/speak";
import { saveImage } from "@/lib/saveImage";
import { Model3D } from "@/components/Model3D";
import { useEmbed } from "@/components/EmbedBar";
import { apiRequest } from "@/lib/queryClient";
import { trackGenerationSubmission } from "@/lib/metaPixel";
import { uploadToObjectStorage } from "@/lib/uploadImage";
import { leaveBrief, onOpenAiChat, openAiChat } from "@/lib/aiChat";
import { readStored, writeStored } from "@/lib/stored";
import { CHAT_MAX_CHARS, CHAT_MAX_TURNS, CHAT_PAGES, chatActionCost, chatActionRequest, chatModelOptions, isChatScript, parseChatAction, type ChatAction } from "@shared/aiChat";
import { IMAGE_MODELS, VIDEO_MODELS } from "@shared/pricing";

// AI+ 對話框：喜歡用講的人，在這裡一句話就能做圖、做影片、做數位人，或被帶到對的頁面。
// 對話免費；AI 提議的動作先顯示成一張卡片（內容＋積分），使用者按「開始製作」才送出、才扣積分。
// 對話與進行中的工作留在這台裝置上（每個帳號分開），關掉再打開接得上。

type JobKind = "image" | "video" | "avatar" | "model";
/** media：模型市集的模型（kind＝model）做出來的是圖片、影片還是 3D 模型；urls 是 3D 模型的所有檔案。 */
type Job = { kind: JobKind; id: string; status: "running" | "done" | "failed"; url?: string; urls?: string[]; error?: string; media?: "image" | "video" | "3d" };
const isImageJob = (job: Job) => job.kind === "image" || (job.kind === "model" && job.media === "image");
type Msg = { id: string; role: "user" | "assistant"; text: string; image?: string; imageName?: string; action?: ChatAction | null; suggestions?: string[]; job?: Job; failed?: boolean };

const MAX_SAVED = 40;
/** 用說的講完後，倒數幾秒自動送出（可以取消）。 */
const AUTO_SEND_SECONDS = 3;
const READ_ALOUD_KEY = "ai-chat-read-aloud";
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const JOB_URL: Record<JobKind, string> = { image: "/api/image-generations/", video: "/api/video-generations/", avatar: "/api/avatar-videos/", model: "/api/ai-chat/model/" };
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const STARTERS = [
  { icon: "fa-image", title: tr("做一張圖"), say: tr("幫我畫一張有質感的早安圖，有花和陽光") },
  { icon: "fa-clapperboard", title: tr("做一段影片"), say: tr("做一段海邊日出的影片，要很療癒") },
  { icon: "fa-user-tie", title: tr("讓照片說話"), say: tr("我想讓照片裡的人開口說生日快樂") },
  { icon: "fa-bag-shopping", title: tr("幫商品做廣告"), say: tr("我想幫我賣的商品做廣告圖") },
];

/** 錯誤訊息：apiRequest 的格式是「狀態碼: {"error":"…"}」。 */
function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) { try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return trServer(j.error); } catch { /* 用下面的 */ } }
  return tr("連線不太順，請再試一次。");
}

/** 對話框一律在一般區：不帶黃金專區的標頭，價格與內容規則才會和卡片上寫的一樣。 */
async function postOrdinary(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "X-Lang": getLang() }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  void trackGenerationSubmission("POST", url, res);
  return res.json();
}

function loadMessages(key: string): Msg[] {
  try {
    const list = JSON.parse(readStored(key) || "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(m => m && typeof m.text === "string" && (m.role === "user" || m.role === "assistant"))
      .map(m => ({ ...m, action: parseChatAction(m.action, true) }));
  } catch { return []; }
}

/** 對話裡目前那張圖：最後上傳的，或最後做好的。 */
function currentImage(messages: Msg[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.job && isImageJob(m.job) && m.job.status === "done" && m.job.url) return m.job.url;
    if (m.image) return m.image;
  }
  return null;
}

/** 圓形閃耀的 AI+ 按鈕。手機在底部導覽列正中間，桌面在上方導覽列。 */
export function AiPlusButton({ size }: { size: "tab" | "bar" }) {
  return (
    <button type="button" onClick={openAiChat} aria-label={tr("打開 AI 對話")} aria-haspopup="dialog" title={tr("用說的就能創作")}
      className={`ai-plus ${size === "tab" ? "ai-plus-tab" : "ai-plus-bar"}`} data-testid={`button-ai-plus-${size}`}>
      <span className="ai-plus-face">AI<sup>+</sup></span>
      <i className="fas fa-star ai-plus-star ai-plus-star-a" aria-hidden="true" />
      <i className="fas fa-star ai-plus-star ai-plus-star-b" aria-hidden="true" />
    </button>
  );
}

export default function AiChat() {
  const { user } = useUser();
  // 換帳號就整個重來，不會看到別人的對話。
  return user ? <ChatDialog key={user.id} userId={user.id} credits={user.credits ?? 0} /> : null;
}

function ChatDialog({ userId, credits }: { userId: string; credits: number }) {
  const storeKey = `ai-chat-${userId}`;
  const embed = useEmbed();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>(() => loadMessages(storeKey));
  const [input, setInput] = useState("");
  const [attached, setAttached] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inputValueRef = useRef("");
  inputValueRef.current = input;
  // 語音輸入：按麥克風說話，字會填進輸入框，看過沒問題再按送出。
  // 說完（自己停下來或按停止）就倒數幾秒自動送出，少按一次；倒數時可以取消。
  const [autoSend, setAutoSend] = useState(0);
  const voice = useVoiceInput({
    lang: getLang(), max: CHAT_MAX_CHARS, getBase: () => inputValueRef.current, onText: setInput,
    onEnd: ({ heard, reason }) => { if (heard && reason !== "error" && inputValueRef.current.trim()) setAutoSend(AUTO_SEND_SECONDS); },
  });
  /** 這個瀏覽器不能直接聽（多半是 LINE、FB 內建的）：提示改按手機鍵盤上的麥克風。 */
  const [keyboardHint, setKeyboardHint] = useState(false);
  const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  // 把 AI 的回覆唸出來：每則訊息可以單獨按，也可以打開「自動唸」。
  const speakable = canSpeak();
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [readAloud, setReadAloud] = useState(() => readStored(READ_ALOUD_KEY) === "1");
  const readAloudRef = useRef(readAloud);
  readAloudRef.current = readAloud;
  const openRef = useRef(open);
  openRef.current = open;
  const quiet = () => { stopSpeaking(); setSpeakingId(null); };
  const readOut = (id: string, text: string) => {
    voice.stop();
    setSpeakingId(id);
    speak(text, getLang(), () => setSpeakingId(cur => (cur === id ? null : cur)));
  };
  const toggleReadAloud = () => {
    const next = !readAloud;
    setReadAloud(next);
    writeStored(READ_ALOUD_KEY, next ? "1" : "");
    // 打開時先唸一句：使用者聽得到有開，手機也要先由按鈕觸發一次才會出聲。
    if (next) readOut("toggle", tr("好，之後我會把回覆唸給你聽。")); else quiet();
  };
  useEffect(() => { if (!open) { voice.stop(); stopSpeaking(); setSpeakingId(null); setAutoSend(0); } }, [open, voice.stop]);
  useEffect(() => () => stopSpeaking(), []);
  const [starting, setStarting] = useState<string | null>(null);
  const busyRef = useRef(false);
  /** 已經按過「開始製作」的卡片。用 ref 當場擋下連點，不等畫面更新，才不會送出兩次、扣兩次積分。 */
  const startedRef = useRef(new Set<string>());
  /** 「新對話」後，還在路上的回覆就不要再放進來。 */
  const sessionRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { writeStored(storeKey, messages.length ? JSON.stringify(messages.slice(-MAX_SAVED)) : ""); }, [messages, storeKey]);

  // 手機按「返回」是關掉對話框，不是離開頁面：打開時多放一筆瀏覽紀錄。
  useEffect(() => onOpenAiChat(() => {
    if (window.history.state?.aiChat !== true) window.history.pushState({ aiChat: true }, "");
    setOpen(true);
  }), []);
  useEffect(() => {
    if (!open) return;
    const onPop = () => setOpen(false);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [open]);
  const close = () => {
    if (window.history.state?.aiChat === true) window.history.back(); // popstate 會關掉
    else setOpen(false);
  };

  const toEnd = () => endRef.current?.scrollIntoView({ block: "end" });
  useEffect(() => { if (open) toEnd(); }, [open, messages.length, thinking]);
  /** 圖片載入後才有高度：最後幾則的圖載好時再捲一次，才看得到最新的內容。 */
  const onMediaLoad = (i: number) => { if (i >= messages.length - 2) toEnd(); };

  // 進行中的工作：打開對話框時每 4 秒問一次。
  const running = messages.filter(m => m.job?.status === "running").map(m => `${m.id}|${m.job!.kind}|${m.job!.id}`).join(",");
  useEffect(() => {
    if (!open || !running) return;
    let stopped = false;
    const check = async () => {
      for (const entry of running.split(",")) {
        const [msgId, kind, jobId] = entry.split("|") as [string, JobKind, string];
        try {
          const row = await (await apiRequest("GET", JOB_URL[kind] + jobId)).json();
          if (stopped) return;
          const url: string | undefined = kind === "model" ? row.url ?? undefined : kind === "image" ? row.generatedImageUrl ?? row.generatedImageUrls?.[0] : kind === "video" ? row.generatedVideoUrl : row.videoUrl;
          const status = row.status === "completed" && url ? "done" : row.status === "failed" ? "failed" : null;
          if (!status) continue;
          setMessages(list => list.map(m => (m.id === msgId && m.job ? { ...m, job: { ...m.job, status, url, ...(kind === "model" && Array.isArray(row.urls) ? { urls: row.urls.filter((u: unknown) => typeof u === "string").slice(0, 8) } : {}), error: status === "failed" ? row.error ?? row.errorMessage ?? undefined : undefined } } : m)));
          queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
        } catch (e) {
          // 查不到這筆（紀錄被刪）就停；其他當作一時斷線，下次再問。
          if (!stopped && e instanceof Error && e.message.startsWith("404")) {
            setMessages(list => list.map(m => (m.id === msgId && m.job ? { ...m, job: { ...m.job, status: "failed" } } : m)));
          }
        }
      }
    };
    void check();
    const timer = window.setInterval(check, 4000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [open, running, queryClient]);

  async function ask(history: Msg[]) {
    if (busyRef.current) return;
    busyRef.current = true;
    const session = sessionRef.current;
    setThinking(true);
    setNotice(null);
    try {
      const res = await apiRequest("POST", "/api/ai-chat", {
        hasImage: !!currentImage(history),
        imageUrl: currentImage(history) ?? undefined,
        messages: history.filter(m => !m.failed).slice(-CHAT_MAX_TURNS).map(m => ({ role: m.role, text: m.text, action: m.action ?? undefined })),
      });
      const data = await res.json() as { reply: string; action: unknown; suggestions?: string[]; image?: { url: string; name: string } };
      // AI 用了角色庫裡的角色：把角色照片當成這次要用的圖。
      const cast = data.image && typeof data.image.url === "string" && /^(https:\/\/|\/objects\/)/.test(data.image.url) ? data.image : null;
      if (session !== sessionRef.current) return;
      const replyId = newId();
      if (readAloudRef.current && openRef.current && data.reply) readOut(replyId, data.reply);
      setMessages(list => [...list, { id: replyId, role: "assistant", text: data.reply, action: parseChatAction(data.action, true), suggestions: data.suggestions ?? [], ...(cast ? { image: cast.url, imageName: String(cast.name ?? "").slice(0, 30) } : {}) }]);
    } catch (e) {
      if (session !== sessionRef.current) return;
      setMessages(list => [...list, { id: newId(), role: "assistant", text: errorText(e), failed: true }]);
    } finally {
      busyRef.current = false;
      setThinking(false);
    }
  }

  function send(raw: string) {
    const text = raw.trim().slice(0, CHAT_MAX_CHARS) || (attached ? tr("我上傳了一張照片。") : "");
    if (!text || busyRef.current || uploading) return;
    setAutoSend(0);
    quiet();
    const next: Msg[] = [...messages, { id: newId(), role: "user", text, image: attached ?? undefined }];
    setMessages(next);
    setInput("");
    setAttached(null);
    void ask(next);
  }

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (autoSend <= 0) return;
    const timer = window.setTimeout(() => {
      if (autoSend > 1) { setAutoSend(autoSend - 1); return; }
      setAutoSend(0);
      sendRef.current(inputValueRef.current);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoSend]);

  /** 麥克風按鈕：能聽就開始／停止；不能聽就點進輸入框，提示用鍵盤上的麥克風。 */
  function micPress() {
    setAutoSend(0);
    quiet();
    if (voice.supported) { setKeyboardHint(false); voice.toggle(); return; }
    setKeyboardHint(true);
    inputRef.current?.focus();
  }

  function retry() {
    const kept = messages.filter(m => !m.failed);
    setMessages(kept);
    if (kept[kept.length - 1]?.role === "user") void ask(kept);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setNotice(null);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { setNotice(tr("請選 JPG、PNG 或 WebP 圖片。")); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setNotice(tr("圖片太大了，請選 20MB 以下的圖片。")); return; }
    setUploading(true);
    try { setAttached(await uploadToObjectStorage(file)); }
    catch { setNotice(tr("照片沒有上傳成功，請再試一次。")); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  async function start(msg: Msg, image: string | null) {
    const action = msg.action;
    if (!action || action.type === "open" || msg.job || startedRef.current.has(msg.id)) return;
    startedRef.current.add(msg.id);
    setStarting(msg.id);
    setNotice(null);
    try {
      const { url, body } = chatActionRequest(action, image, msg.id);
      const row = await postOrdinary(url, body);
      setMessages(list => list.map(m => (m.id === msg.id ? { ...m, job: { kind: action.type, id: String(row.id), status: "running", ...(action.type === "model" ? { media: action.kind } : {}) } } : m)));
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    } catch (e) {
      startedRef.current.delete(msg.id);
      setNotice(errorText(e));
    } finally {
      setStarting(null);
    }
  }

  function goTo(action: Extract<ChatAction, { type: "open" }>) {
    const { href } = CHAT_PAGES[action.page];
    leaveBrief(action.page, action.brief);
    // 已經在那一頁：重新載入，帶過去的內容才讀得到。
    if (window.location.pathname === href.split("?")[0]) { window.location.replace(href); return; }
    setOpen(false);
    navigate(href, { replace: true });
  }

  function reset() {
    if (messages.length > 0 && !window.confirm(tr("要開始新的對話嗎？做好的作品都還在作品庫。"))) return;
    sessionRef.current += 1;
    voice.stop();
    quiet();
    setAutoSend(0);
    setInput("");
    setMessages([]);
    setNotice(null);
    setAttached(null);
    inputRef.current?.focus();
  }

  const last = messages[messages.length - 1];

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-sm" />
        <Dialog.Content aria-describedby={undefined} data-testid="ai-chat"
          onOpenAutoFocus={e => { toEnd(); if (window.matchMedia("(max-width: 767px)").matches) e.preventDefault(); }}
          className="fixed z-[60] inset-0 md:inset-auto md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[min(820px,calc(100vw-48px))] md:h-[min(820px,calc(100dvh-48px))] md:rounded-3xl overflow-hidden bg-[#f7f7ff] flex flex-col shadow-2xl outline-none">
          {/* 標題列 */}
          <header className="shrink-0 bg-[#0b0b16] text-white pt-[env(safe-area-inset-top)]">
            <div className="min-h-14 px-3 md:px-4 flex items-center gap-3">
              <span className="ai-plus ai-plus-logo" aria-hidden="true"><span className="ai-plus-face">AI<sup>+</sup></span></span>
              <Dialog.Title className="flex-1 min-w-0 text-[1.0625rem] font-bold truncate">{tr("AI 創作助手")}</Dialog.Title>
              {messages.length > 0 && (
                <button type="button" onClick={reset} className="min-h-10 px-3 rounded-full text-sm font-medium text-white/85 hover:bg-white/10 whitespace-nowrap" data-testid="ai-chat-reset">
                  <i className="fas fa-plus text-xs mr-1.5" />{tr("新對話")}
                </button>
              )}
              {speakable && (
                <button type="button" onClick={toggleReadAloud} aria-pressed={readAloud} aria-label={tr("自動唸出回覆")} title={tr("自動唸出回覆")}
                  className={`w-11 h-11 shrink-0 rounded-full flex items-center justify-center ${readAloud ? "bg-white text-[#0b0b16]" : "text-white/85 hover:bg-white/10"}`} data-testid="ai-chat-read-aloud">
                  <i className={`fas ${readAloud ? "fa-volume-high" : "fa-volume-xmark"} text-lg`} />
                </button>
              )}
              <button type="button" onClick={close} aria-label={tr("關閉")} className="w-11 h-11 rounded-full hover:bg-white/10 flex items-center justify-center" data-testid="ai-chat-close"><i className="fas fa-xmark text-xl" /></button>
            </div>
          </header>

          {/* 對話 */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 md:px-6 py-4 space-y-4" aria-live="polite">
            {messages.length === 0 && (
              <div className="pt-4 md:pt-10 max-w-xl mx-auto">
                <h2 className="text-[1.625rem] md:text-3xl font-extrabold text-slate-900 text-center leading-tight">{tr("想做什麼？用說的就好")}</h2>
                <p className="mt-2 text-base text-slate-600 text-center">{tr("圖片、影片、會說話的照片，一句話就能開始。聊天不用積分。")}</p>
                {(voice.supported || touch) && (
                  <button type="button" onClick={micPress} disabled={thinking}
                    className={`mt-5 w-full min-h-16 px-5 rounded-2xl text-white text-lg font-bold flex items-center justify-center gap-3 ${voice.listening ? "bg-red-500" : "bg-brand shadow-glow"}`} data-testid="ai-chat-speak-big">
                    <i className={`fas ${voice.listening ? "fa-stop" : "fa-microphone"} text-2xl`} />
                    {voice.listening ? tr("說完了，按這裡") : tr("按一下，用說的")}
                  </button>
                )}
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {STARTERS.map(s => (
                    <button key={s.title} type="button" onClick={() => send(s.say)} disabled={thinking}
                      className="text-left p-4 rounded-2xl bg-white border border-slate-200 hover:border-indigo-300 active:bg-indigo-50 flex gap-3 items-start" data-testid="ai-chat-starter">
                      <span className="w-11 h-11 shrink-0 rounded-xl bg-brand text-white flex items-center justify-center"><i className={`fas ${s.icon} text-lg`} /></span>
                      <span className="min-w-0">
                        <span className="block text-base font-bold text-slate-900">{s.title}</span>
                        <span className="block text-sm text-slate-600 leading-snug mt-0.5">{s.say}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m, i) => (
              <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`min-w-0 ${m.role === "user" ? "max-w-[85%]" : "w-full max-w-[560px]"}`}>
                  {m.image && m.role === "user" && <img src={m.image} alt={tr("你上傳的照片")} onLoad={() => onMediaLoad(i)} className="ml-auto mb-2 max-h-48 rounded-2xl border border-slate-200" />}
                  <div className={`inline-block px-4 py-2.5 rounded-2xl text-base leading-relaxed whitespace-pre-line break-words ${m.role === "user" ? "bg-brand text-white rounded-br-md float-right" : m.failed ? "bg-red-50 text-red-700 border border-red-200 rounded-bl-md" : "bg-white text-slate-800 border border-slate-200 rounded-bl-md"}`}>{m.text}</div>
                  {speakable && m.role === "assistant" && !m.failed && (
                    <div className="clear-both pt-1">
                      <button type="button" onClick={() => (speakingId === m.id ? quiet() : readOut(m.id, m.text))} aria-pressed={speakingId === m.id}
                        className={`min-h-11 px-3 rounded-full text-[0.9375rem] font-medium ${speakingId === m.id ? "bg-indigo-600 text-white" : "text-indigo-700 hover:bg-indigo-50"}`} data-testid="ai-chat-speak">
                        <i className={`fas ${speakingId === m.id ? "fa-stop" : "fa-volume-high"} mr-1.5`} />{speakingId === m.id ? tr("停止") : tr("唸給我聽")}
                      </button>
                    </div>
                  )}
                  {m.failed && i === messages.length - 1 && !thinking && (
                    <div className="mt-2"><button type="button" onClick={retry} className="min-h-11 px-5 rounded-full bg-white border border-slate-300 text-base font-semibold text-slate-700" data-testid="ai-chat-retry">{tr("再試一次")}</button></div>
                  )}
                  {m.role === "assistant" && m.image && (
                    <div className="clear-both pt-2 flex items-center gap-2 text-base text-slate-700" data-testid="ai-chat-character">
                      <img src={m.image} alt="" onLoad={() => onMediaLoad(i)} className="w-12 h-12 shrink-0 rounded-full object-cover border border-slate-200" />
                      <span className="min-w-0 break-words">{tr("使用角色：{0}", { 0: m.imageName || tr("我的角色") })}</span>
                    </div>
                  )}
                  {m.action && (
                    <ActionCard msg={m} action={m.action} image={m.image ?? currentImage(messages.slice(0, i))} credits={credits} embed={!!embed}
                      starting={starting === m.id} locked={starting !== null || thinking}
                      onStart={image => start(m, image)} onGo={goTo} onModel={action => setMessages(list => list.map(x => (x.id === m.id ? { ...x, action } : x)))} onUpload={() => fileRef.current?.click()} onStore={() => setOpen(false)}
                      attached={attached} onMedia={() => onMediaLoad(i)} />
                  )}
                </div>
              </div>
            ))}

            {thinking && (
              <div className="inline-flex items-center gap-1.5 px-4 py-3.5 rounded-2xl rounded-bl-md bg-white border border-slate-200" role="status" aria-label={tr("AI 正在想")}>
                {[0, 1, 2].map(n => <span key={n} className="w-2 h-2 rounded-full bg-indigo-400 motion-safe:animate-bounce" style={{ animationDelay: `${n * 140}ms` }} />)}
              </div>
            )}

            {!thinking && last?.role === "assistant" && !!last.suggestions?.length && (
              <div className="flex flex-wrap gap-2">
                {last.suggestions.map(s => (
                  <button key={s} type="button" onClick={() => send(s)} className="min-h-[44px] px-4 py-2 rounded-full bg-white border border-indigo-200 text-[0.9375rem] font-medium text-indigo-700 active:bg-indigo-50" data-testid="ai-chat-suggestion">{s}</button>
                ))}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* 輸入 */}
          <footer className="shrink-0 bg-white border-t border-slate-200 px-3 md:px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
            {notice && <p className="mb-2 px-3 py-2 rounded-xl bg-red-50 text-[0.9375rem] text-red-700" role="alert" data-testid="ai-chat-notice">{notice}</p>}
            {(attached || uploading) && (
              <div className="mb-2 flex items-center gap-3">
                {attached ? <img src={attached} alt={tr("你上傳的照片")} className="w-14 h-14 rounded-xl object-cover border border-slate-200" /> : <span className="w-14 h-14 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500"><i className="fas fa-spinner fa-spin" /></span>}
                <span className="flex-1 text-[0.9375rem] text-slate-600">{attached ? tr("照片放好了，說說想怎麼做") : tr("照片上傳中…")}</span>
                {attached && <button type="button" onClick={() => setAttached(null)} aria-label={tr("拿掉照片")} className="w-11 h-11 rounded-full text-slate-500 hover:bg-slate-100"><i className="fas fa-xmark" /></button>}
              </div>
            )}
            {voice.error && !voice.listening && (
              <p className="mb-2 px-3 py-2 rounded-xl bg-amber-50 text-[0.9375rem] text-amber-800" role="status" data-testid="ai-chat-voice-error">
                {voice.error === "denied" ? tr("麥克風沒有開。請在手機設定裡允許這個網站使用麥克風，再按一次。") : voice.error === "silent" ? tr("沒有聽到聲音，請再按一次麥克風，靠近一點說。") : tr("這裡不能直接聽你說話。請點輸入框，再按手機鍵盤上的麥克風說話，或改用打字。")}
              </p>
            )}
            {keyboardHint && !voice.supported && (
              <p className="mb-2 px-3 py-2 rounded-xl bg-amber-50 text-[0.9375rem] text-amber-800 flex items-start gap-2" role="status" data-testid="ai-chat-keyboard-hint">
                <i className="fas fa-keyboard mt-1" aria-hidden="true" />
                <span className="flex-1">{tr("這裡不能直接聽你說話。請點輸入框，再按手機鍵盤上的麥克風說話，或改用打字。")}</span>
                <button type="button" onClick={() => setKeyboardHint(false)} aria-label={tr("關閉")} className="w-8 h-8 -my-1 shrink-0 rounded-full hover:bg-amber-100"><i className="fas fa-xmark" /></button>
              </p>
            )}
            {voice.listening && (
              <div className="mb-2 px-4 py-3 rounded-2xl bg-red-50 border border-red-200 flex items-center gap-3" role="status" data-testid="ai-chat-listening">
                <span className="voice-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
                <span className="flex-1 min-w-0">
                  <span className="block text-base font-bold text-red-700">{tr("正在聽，請說話…")}</span>
                  <span className="block text-sm text-red-700/80">{tr("說完按紅色按鈕，或停一下就會自己結束。")}</span>
                </span>
              </div>
            )}
            {autoSend > 0 && !voice.listening && (
              <div className="mb-2 px-4 py-2.5 rounded-2xl bg-indigo-50 border border-indigo-200 flex items-center gap-3" role="status" data-testid="ai-chat-autosend">
                <span className="flex-1 min-w-0 text-base font-semibold text-indigo-900">{tr("{n} 秒後送出", { n: autoSend })}</span>
                <button type="button" onClick={() => setAutoSend(0)} className="min-h-11 px-5 shrink-0 rounded-full bg-white border border-indigo-300 text-base font-semibold text-indigo-700" data-testid="ai-chat-autosend-cancel">{tr("先不要送")}</button>
              </div>
            )}
            <form onSubmit={e => { e.preventDefault(); voice.stop(); send(input); }} className="flex items-end gap-2">
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => void onFile(e.target.files?.[0])} data-testid="ai-chat-file" />
              <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} aria-label={tr("上傳照片")} className="w-12 h-12 shrink-0 rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-50"><i className="fas fa-image text-xl" /></button>
              {(voice.supported || touch) && (
                <button type="button" onClick={micPress} aria-pressed={voice.listening} aria-label={voice.listening ? tr("停止語音輸入") : tr("語音輸入")}
                  className={`w-12 h-12 shrink-0 rounded-full ${voice.listening ? "bg-red-500 text-white animate-pulse" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`} data-testid="ai-chat-mic">
                  <i className={`fas ${voice.listening ? "fa-stop" : "fa-microphone"} text-xl`} />
                </button>
              )}
              <textarea ref={inputRef} value={input} rows={1} maxLength={CHAT_MAX_CHARS} onChange={e => { setAutoSend(0); setInput(e.target.value); }} onFocus={() => setAutoSend(0)}
                onKeyDown={e => {
                  // 注音、拼音選字時的 Enter 不是送出。
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send(input); }
                }}
                placeholder={voice.listening ? tr("正在聽，請說話…") : tr("想做什麼，直接說…")} aria-label={tr("想做什麼，直接說…")}
                className="flex-1 min-w-0 min-h-[48px] max-h-32 [field-sizing:content] resize-none rounded-3xl bg-slate-100 px-4 py-3 text-base leading-6 text-slate-900 placeholder:text-slate-500 outline-none focus:bg-white focus:ring-2 focus:ring-indigo-400" data-testid="ai-chat-input" />
              <button type="submit" disabled={thinking || uploading || (!input.trim() && !attached)} aria-label={tr("送出")} className="w-12 h-12 shrink-0 rounded-full bg-brand text-white shadow-glow disabled:opacity-40 disabled:shadow-none" data-testid="ai-chat-send"><i className="fas fa-arrow-up text-xl" /></button>
            </form>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type CardProps = {
  msg: Msg; action: ChatAction; image: string | null; attached: string | null; credits: number; embed: boolean; starting: boolean; locked: boolean;
  onStart: (image: string | null) => void; onGo: (a: Extract<ChatAction, { type: "open" }>) => void; onModel: (a: ChatAction) => void; onUpload: () => void; onStore: () => void; onMedia: () => void;
};

/** AI 提議的動作：寫清楚要做什麼、多少積分；做完就在同一張卡片裡顯示成品。 */
function ActionCard({ msg, action, image, attached, credits, embed, starting, locked, onStart, onGo, onModel, onUpload, onStore, onMedia }: CardProps) {
  const [consent, setConsent] = useState(false);
  const [full, setFull] = useState(false);
  const [picking, setPicking] = useState(false);
  const job = msg.job;

  if (action.type === "open") {
    if (embed && (action.page === "store" || action.page === "developer")) return null;
    const page = CHAT_PAGES[action.page];
    return (
      <div className="mt-2 p-4 rounded-2xl bg-white border border-slate-200" data-testid="ai-chat-card-open">
        {action.brief && <p className="mb-3 text-[0.9375rem] leading-relaxed text-slate-700 whitespace-pre-line">{action.brief}</p>}
        <button type="button" onClick={() => onGo(action)} className="w-full h-12 rounded-full bg-brand text-white text-base font-bold shadow-glow" data-testid="ai-chat-go">
          <i className={`fas ${page.icon} mr-2`} />{tr("前往{name}", { name: tr(page.label) })}
        </button>
      </div>
    );
  }

  const cost = chatActionCost(action);
  const needsImage = action.type === "avatar" || action.useImage;
  // 剛在輸入框放好、還沒送出的照片也算。
  const source = needsImage ? attached ?? image : null;
  const text = action.type === "avatar" ? action.text : action.prompt;
  const makes = action.type === "model" ? action.kind : action.type;
  const title = makes === "image" ? (needsImage ? tr("修改這張圖") : tr("做一張圖"))
    : makes === "video" ? (needsImage ? tr("讓這張圖動起來") : tr("做一段影片"))
    : makes === "3d" ? (needsImage ? tr("把這張圖變成 3D 模型") : tr("做一個 3D 模型")) : tr("讓照片說話");
  const options = job ? [] : chatModelOptions(action);
  const facts = action.type === "image" ? [IMAGE_MODELS[action.model].label, action.ratio]
    : action.type === "video" ? [VIDEO_MODELS[action.model].label, tr("{n} 秒", { n: action.seconds }), action.resolution, ...(action.useImage ? [] : [action.ratio])]
    : action.type === "model" && action.kind === "3d" ? [action.name, tr("可旋轉、可下載")]
    : action.type === "model" ? [action.name, ...(action.kind === "video" ? [tr("{n} 秒", { n: action.seconds })] : []), ...(action.useImage ? [] : [action.ratio])] : [];

  return (
    <div className="mt-2 rounded-2xl bg-white border border-slate-200 overflow-hidden" data-testid={`ai-chat-card-${action.type}`}>
      {job?.status === "done" && job.url && job.media === "3d" && <div className="p-3 pb-0"><Model3D urls={job.urls?.length ? job.urls : [job.url]} /></div>}
      {job?.status === "done" && job.url && job.media !== "3d" && (
        isImageJob(job)
          ? <a href={job.url} target="_blank" rel="noreferrer"><img src={job.url} alt={text} onLoad={onMedia} className="w-full max-h-[60vh] object-contain bg-slate-100" data-testid="ai-chat-result" /></a>
          : <video src={job.url} controls playsInline onLoadedMetadata={onMedia} className="w-full max-h-[60vh] bg-black" data-testid="ai-chat-result" />
      )}
      <div className="p-4">
        <div className="flex gap-3">
          {source && !job && <img src={source} alt={tr("會用這張圖")} className="w-16 h-16 shrink-0 rounded-xl object-cover border border-slate-200" />}
          <div className="min-w-0 flex-1">
            <p className="text-base font-bold text-slate-900">{title}</p>
            {facts.length > 0 && <p className="text-sm text-slate-600">{facts.join("・")}</p>}
          </div>
          {options.length > 1 && (
            <button type="button" onClick={() => setPicking(v => !v)} disabled={locked} aria-expanded={picking} className="min-h-11 px-4 shrink-0 rounded-full border border-slate-300 text-[0.9375rem] font-semibold text-slate-700 disabled:opacity-50" data-testid="ai-chat-models">{tr("換模型")}</button>
          )}
        </div>
        {picking && options.length > 1 && (
          <div className="mt-3 space-y-2" role="radiogroup" aria-label={tr("換模型")}>
            {options.map(o => {
              const on = "model" in action && action.model === o.key;
              return (
                <button key={o.key} type="button" role="radio" aria-checked={on} disabled={locked} onClick={() => { onModel(o.action); setPicking(false); }}
                  className={`w-full p-3 rounded-xl border text-left disabled:opacity-50 ${on ? "border-indigo-500 bg-indigo-50" : "border-slate-200 bg-white"}`} data-testid={`ai-chat-model-${o.key}`}>
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="text-base font-bold text-slate-900">{o.label}</span>
                    <span className="text-[0.9375rem] font-semibold text-indigo-700">{tr("{n} 積分", { n: o.cost })}</span>
                  </span>
                  <span className="mt-0.5 block text-sm text-slate-600">{tr(o.note)}</span>
                </button>
              );
            })}
          </div>
        )}
        {/* 劇本整份列出來（一幕一行），拍之前看得到每一幕要做什麼 */}
        <p className={`mt-2 text-[0.9375rem] leading-relaxed text-slate-700 break-words ${isChatScript(action) ? "whitespace-pre-line" : full || action.type === "avatar" ? "" : "line-clamp-3"}`} data-testid={isChatScript(action) ? "ai-chat-script" : undefined}>{text}</p>
        {action.type !== "avatar" && !isChatScript(action) && text.length > 70 && (
          <button type="button" onClick={() => setFull(v => !v)} className="mt-1 h-8 text-sm font-semibold text-indigo-700">{full ? tr("收起") : tr("看全部")}</button>
        )}

        {!job && (needsImage && !source ? (
          <button type="button" onClick={onUpload} className="mt-3 w-full h-12 rounded-full border-2 border-indigo-300 text-indigo-700 text-base font-bold" data-testid="ai-chat-need-image"><i className="fas fa-image mr-2" />{tr("先上傳一張照片")}</button>
        ) : (
          <>
            {action.type === "avatar" && (
              <label className="mt-3 flex items-start gap-3 text-[0.9375rem] text-slate-700 cursor-pointer">
                <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 w-6 h-6 shrink-0 accent-indigo-600" data-testid="ai-chat-consent" />
                {tr("這是我本人的照片，或已經取得照片中人物的同意。")}
              </label>
            )}
            {credits < cost ? (
              <div className="mt-3">
                <p className="text-[0.9375rem] text-red-700">{tr("需要 {cost} 積分，你目前有 {have} 積分。", { cost, have: credits })}</p>
                {!embed && <Link href="/store" replace onClick={onStore} className="mt-2 h-12 rounded-full bg-amber-400 text-amber-950 text-base font-bold flex items-center justify-center" data-testid="ai-chat-topup"><i className="fas fa-coins mr-2" />{tr("去儲值")}</Link>}
              </div>
            ) : (
              <button type="button" onClick={() => onStart(source)} disabled={locked || (action.type === "avatar" && !consent)} className="mt-3 w-full h-12 rounded-full bg-brand text-white text-base font-bold shadow-glow disabled:opacity-50 disabled:shadow-none" data-testid="ai-chat-start">
                {starting ? <><i className="fas fa-spinner fa-spin mr-2" />{tr("送出中…")}</> : <>{tr("開始製作")}・{action.type === "avatar" ? tr("約 {n} 積分", { n: cost }) : tr("{n} 積分", { n: cost })}</>}
              </button>
            )}
          </>
        ))}

        {job?.status === "running" && (
          <p className="mt-3 px-4 py-3 rounded-xl bg-indigo-50 text-[0.9375rem] text-indigo-800" role="status">
            <i className="fas fa-spinner fa-spin mr-2" />{isImageJob(job) ? tr("正在製作，大約一分鐘。關掉也會繼續做。") : tr("正在製作，要幾分鐘。關掉也會繼續做。")}
          </p>
        )}
        {job?.status === "failed" && <p className="mt-3 px-4 py-3 rounded-xl bg-red-50 text-[0.9375rem] text-red-700">{tr("這次沒有做成功，積分會退回。")}{job.error ? ` ${trServer(job.error)}` : ""}</p>}
        {job?.status === "done" && <p className="mt-3 text-[0.9375rem] text-slate-600"><i className="fas fa-circle-check text-emerald-600 mr-2" />{tr("做好了，也存進作品庫。想改哪裡，直接說。")}</p>}
        {job?.status === "done" && job.url && isImageJob(job) && (
          <button type="button" onClick={() => void saveImage(job.url!, `ai-${job.id}.png`)} className="mt-3 w-full h-12 rounded-full border-2 border-indigo-300 text-indigo-700 text-base font-bold" data-testid="ai-chat-save">
            <i className="fas fa-download mr-2" />{tr("儲存圖片")}
          </button>
        )}
      </div>
    </div>
  );
}
