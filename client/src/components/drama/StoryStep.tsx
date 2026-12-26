import { tr } from "@/lib/i18n";
import { takeBrief } from "@/lib/aiChat";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useStoredString } from "@/lib/stored";
import { SIMPLE_NOVEL_CHARS, SIMPLE_PANELS, SIMPLE_PITCH_MAX } from "@shared/dramaSimple";
import { Card, errorText, ErrorNote, MainButton, SoftButton } from "./shared";

// 第一步「說故事」：寫一句話、用說的、或貼一整篇小說。
// 短的：AI 先想三種拍法，選一種；長的：直接濃縮成一集。都不收費。

type Direction = { title: string; hook: string; template: string; logline: string };

const IDEAS = [
  tr("阿嬤的老麵店要收了，最後一天來了一位二十年沒見的客人"),
  tr("外送員每天送餐給同一棟空屋，今天門打開了"),
  tr("被看不起的新人，其實是公司真正的老闆"),
];

/** 瀏覽器內建的語音輸入；沒有就不顯示按鈕。 */
function useSpeech(onText: (t: string) => void) {
  const Ctor = typeof window === "undefined" ? null : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  const rec = useRef<any>(null);
  const latest = useRef(onText);
  latest.current = onText;
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => () => { try { rec.current?.abort(); } catch { /* 已經停了 */ } }, []);
  const toggle = () => {
    if (listening) { rec.current?.stop(); return; }
    setProblem(null);
    const r = new Ctor();
    r.lang = /^zh/i.test(document.documentElement.lang) ? "zh-TW" : document.documentElement.lang || "zh-TW";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e: any) => {
      let heard = "";
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) heard += e.results[i][0].transcript;
      if (heard) latest.current(heard);
    };
    r.onerror = (e: any) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setProblem(tr("麥克風沒有打開，請允許這個網站使用麥克風，或直接打字。"));
      else if (e.error !== "aborted" && e.error !== "no-speech") setProblem(tr("沒有聽清楚，再說一次，或直接打字。"));
    };
    r.onend = () => setListening(false);
    rec.current = r;
    try { r.start(); setListening(true); } catch { setListening(false); }
  };
  return { supported: !!Ctor, listening, toggle, problem };
}

export function StoryStep({ episode, initialPitch, note }: {
  /** 有帶就是替這一集重寫（上次沒寫成功，或還是空的）。 */
  episode?: { id: string; projectId: string };
  initialPitch?: string;
  note?: string | null;
}) {
  const [, navigate] = useLocation();
  const key = episode ? `drama-${episode.id}` : "drama-new";
  const [pitch, setPitch] = useStoredString(`${key}-pitch`, initialPitch ?? "");
  const [panels, setPanels] = useStoredString(`${key}-panels`, "6");
  const [draftProject, setDraftProject] = useStoredString(`${key}-project`);
  const [saved, setSaved] = useStoredString(`${key}-directions`);
  const [thinking, setThinking] = useState(false);
  const [sending, setSending] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const speech = useSpeech(t => change(`${pitch}${t}`));

  // AI+ 對話框帶過來的故事；已經有寫到一半的，先問過再換掉。
  useEffect(() => {
    const brief = episode ? "" : takeBrief("drama", SIMPLE_PITCH_MAX);
    if (brief && (!pitch.trim() || window.confirm(tr("要換成 AI+ 幫你想的故事嗎？你原本寫的會被取代。")))) change(brief);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const directions: Direction[] = (() => { try { return JSON.parse(saved || "[]"); } catch { return []; } })();
  const clean = pitch.trim();
  const novel = clean.length > SIMPLE_NOVEL_CHARS;
  const busy = thinking || sending !== null;

  function change(next: string) {
    setPitch(next.slice(0, SIMPLE_PITCH_MAX));
    if (saved) setSaved(""); // 故事改了，之前的拍法就不算數
  }

  async function projectId(title: string): Promise<string> {
    const id = episode?.projectId ?? draftProject;
    if (id) {
      try {
        await apiRequest("PATCH", `/api/drama/projects/${id}`, episode ? { description: clean } : { title, description: clean });
        return id;
      } catch (e) {
        if (episode) throw e; // 草稿的作品可能在別處刪掉了，往下重建一個
      }
    }
    const res = await apiRequest("POST", "/api/drama/projects", { title, description: clean, genre: "短劇", characterAName: "角色A", characterBName: "角色B", sceneSize: "9:16" });
    const p = await res.json();
    setDraftProject(p.id);
    return p.id;
  }

  async function think() {
    setError(null); setThinking(true); setSaved("");
    try {
      const id = await projectId(clean.replace(/\s+/g, " ").slice(0, 20));
      const res = await apiRequest("POST", "/api/drama/ai-script-directions", { pitch: clean, projectId: id, episodeId: episode?.id });
      setSaved(JSON.stringify((await res.json()).directions));
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } catch (e) { setError(errorText(e)); } finally { setThinking(false); }
  }

  async function write(d: Direction | null, index: number) {
    setError(null); setSending(index);
    try {
      const id = await projectId((d?.title || clean.replace(/\s+/g, " ")).slice(0, 20));
      const res = await apiRequest("POST", `/api/drama/projects/${id}/write-episode`, {
        pitch: clean, panels: Number(panels) || 6, style: "manhwa", title: d?.title, episodeId: episode?.id,
        direction: d ? `${d.title}｜鉤子：${d.hook}｜敘事模板：${d.template}｜${d.logline}` : undefined,
      });
      const { episode: created } = await res.json();
      setPitch(""); setDraftProject(""); setSaved("");
      navigate(`/drama/e/${created.id}`);
      if (episode) window.dispatchEvent(new Event("drama-refresh"));
    } catch (e) { setError(errorText(e)); } finally { setSending(null); }
  }

  return (
    <div className="space-y-4">
      {note && <ErrorNote text={note} />}
      <Card title={tr("你想拍什麼故事？")} hint={tr("寫一句話就可以，也可以貼上整篇小說。")}>
        <textarea value={pitch} onChange={e => change(e.target.value)} rows={5} disabled={busy} aria-label={tr("你想拍什麼故事？")}
          placeholder={tr("例如：阿嬤的老麵店要收了，最後一天來了一位二十年沒見的客人")}
          className="w-full rounded-2xl border border-slate-300 bg-white p-4 text-lg leading-relaxed text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500" data-testid="drama-pitch" />
        {speech.supported && (
          <button type="button" onClick={speech.toggle} disabled={busy} aria-pressed={speech.listening}
            className={`mt-3 w-full min-h-[52px] rounded-2xl text-base font-bold flex items-center justify-center gap-2 border ${speech.listening ? "bg-red-600 border-red-600 text-white" : "bg-white border-slate-300 text-slate-800"}`} data-testid="drama-mic">
            <i className={`fas ${speech.listening ? "fa-stop" : "fa-microphone"}`} aria-hidden />{speech.listening ? tr("正在聽，說完按這裡") : tr("用說的")}
          </button>
        )}
        {speech.problem && <p className="text-base text-red-700 mt-2" role="alert">{speech.problem}</p>}
        {!clean && (
          <div className="mt-4">
            <p className="text-base font-bold text-slate-700">{tr("沒有靈感？點一個來用：")}</p>
            <div className="mt-2 space-y-2">
              {IDEAS.map(t => <button key={t} type="button" onClick={() => change(t)} className="w-full text-left min-h-[48px] rounded-2xl bg-slate-50 border border-slate-200 px-4 py-3 text-base text-slate-800 hover:border-indigo-300">{t}</button>)}
            </div>
          </div>
        )}
        <fieldset className="mt-5">
          <legend className="text-base font-bold text-slate-700">{tr("要拍多長？")}</legend>
          <div className="grid grid-cols-3 gap-2 mt-2">
            {SIMPLE_PANELS.map((n, i) => (
              <button key={n} type="button" disabled={busy} onClick={() => setPanels(String(n))} aria-pressed={panels === String(n)}
                className={`min-h-[56px] rounded-2xl border text-base font-bold ${panels === String(n) ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-300 bg-white text-slate-700"}`} data-testid={`drama-panels-${n}`}>
                {[tr("短"), tr("一般"), tr("長")][i]}<span className="block text-sm font-medium">{tr("{0} 格", { 0: n })}</span>
              </button>
            ))}
          </div>
        </fieldset>
      </Card>
      <ErrorNote text={error} />
      {directions.length === 0 && (
        novel
          ? <MainButton onClick={() => write(null, 0)} busy={busy} testId="drama-write-novel">{sending !== null ? tr("送出中…") : tr("改編成一集漫劇（免費）")}</MainButton>
          : <MainButton onClick={think} busy={busy} disabled={!clean} testId="drama-think">{thinking ? tr("AI 正在想，約半分鐘…") : tr("幫我想三種拍法（免費）")}</MainButton>
      )}
      {directions.length > 0 && (
        <div ref={resultRef} className="space-y-3 scroll-mt-20">
          <h2 className="text-xl font-extrabold text-slate-900">{tr("選一種你喜歡的拍法")}</h2>
          {directions.map((d, i) => (
            <button key={i} type="button" onClick={() => write(d, i)} disabled={busy} data-testid={`drama-direction-${i}`}
              className="w-full text-left bg-white border-2 border-slate-200 hover:border-indigo-500 rounded-3xl p-5 shadow-sm disabled:opacity-60">
              <span className="block text-xl font-extrabold text-slate-900">{d.title}</span>
              <span className="block text-base text-slate-700 mt-2 leading-relaxed">{d.logline}</span>
              <span className="mt-3 inline-flex items-center gap-2 text-base font-bold text-indigo-700">{sending === i ? <><i className="fas fa-spinner fa-spin" aria-hidden />{tr("送出中…")}</> : <>{tr("就拍這個")}<i className="fas fa-arrow-right" aria-hidden /></>}</span>
            </button>
          ))}
          <SoftButton onClick={think} busy={thinking} disabled={busy} testId="drama-rethink">{tr("都不喜歡，再想三種（免費）")}</SoftButton>
        </div>
      )}
    </div>
  );
}
