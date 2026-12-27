import { tr } from "@/lib/i18n";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { uploadToObjectStorage } from "@/lib/uploadImage";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import type { CharacterLibraryItem, FourViewUrls } from "@shared/schema";
import { DRAMA_STYLES, dramaCast, dramaStyleOf, drawQuote, PORTRAIT_COST, sceneImage, type CastMember, type DramaStyleId } from "@shared/dramaSimple";
import { PICKABLE_VOICES } from "@shared/dramaVoices";
import { Card, errorText, ErrorNote, MainButton, SHEET, SoftButton, type StepProps } from "./shared";

// 第二步「選演員」：AI 已經排好角色，不喜歡再換。前兩位主角可以放照片，每一格都照那張臉畫。

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const styleName = (id: DramaStyleId): string => ({ manhwa: tr("韓漫"), anime: tr("日漫"), real: tr("真人感"), cute3d: tr("3D 動畫") })[id];
const styleIcon: Record<DramaStyleId, string> = { manhwa: "fa-book-open", anime: "fa-star", real: "fa-camera", cute3d: "fa-cube" };

function libraryPhotos(c: CharacterLibraryItem): string[] {
  const v = (c.fourViewUrls ?? {}) as FourViewUrls;
  const views = [v.front, v.threeQuarter, v.side, v.back].filter((u): u is string => !!u);
  return (views.length ? views : c.refImageUrls ?? []).slice(0, 4);
}

export function CastStep({ episode, project, scenes, refresh, go }: StepProps) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const cast = dramaCast(scenes);
  const style = dramaStyleOf(scenes);
  const quote = drawQuote(scenes);
  const started = scenes.some(sceneImage);
  const photosOf = (id: string) => (id === "S1" ? project.characterAUrls : id === "S2" ? project.characterBUrls : null) ?? [];

  async function run(key: string, work: () => Promise<unknown>): Promise<boolean> {
    setError(null); setBusy(key);
    try { await work(); await refresh(); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally { setBusy(null); }
  }
  const change = (key: string, body: Record<string, unknown>) => run(key, () => apiRequest("POST", `/api/drama/episodes/${episode.id}/cast`, body));

  async function draw() {
    if (quote.panels === 0) { go("comic"); return; }
    if (await run("draw", () => apiRequest("POST", `/api/drama/episodes/${episode.id}/generate-images`, {}))) {
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      go("comic");
    }
  }

  const member = cast.find(c => c.id === editing);
  return (
    <div className="space-y-4">
      <Card title={tr("畫風")} hint={tr("整集都用同一種畫風。")}>
        <div className="grid grid-cols-2 gap-2">
          {DRAMA_STYLES.map(s => (
            <button key={s.id} type="button" disabled={!!busy} onClick={() => style !== s.id && change(`style-${s.id}`, { style: s.id })} aria-pressed={style === s.id}
              className={`min-h-[64px] rounded-2xl border-2 px-3 text-lg font-bold flex items-center justify-center gap-2 disabled:opacity-60 ${style === s.id ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-200 bg-white text-slate-800"}`} data-testid={`drama-style-${s.id}`}>
              <i className={`fas ${busy === `style-${s.id}` ? "fa-spinner fa-spin" : style === s.id ? "fa-circle-check" : styleIcon[s.id]}`} aria-hidden />{styleName(s.id)}
            </button>
          ))}
        </div>
      </Card>

      <Card title={tr("演員")} hint={cast.length ? tr("AI 幫你排好了，不喜歡再換。") : tr("這部作品沒有演員名單，角色照片請到進階模式設定。")}>
        <ul className="space-y-3">
          {cast.map(c => {
            const photo = photosOf(c.id)[0];
            return (
              <li key={c.id} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-3" data-testid={`drama-cast-${c.id}`}>
                {photo
                  ? <img src={photo} alt={c.name} className="w-24 h-28 rounded-xl object-cover object-top bg-slate-100 shrink-0" />
                  : <span className="w-24 h-28 rounded-xl bg-indigo-50 text-indigo-400 flex items-center justify-center text-4xl shrink-0" aria-hidden><i className="fas fa-user" /></span>}
                <div className="min-w-0 flex-1">
                  <p className="text-xl font-extrabold text-slate-900">{c.name}</p>
                  <p className="text-base text-slate-600 leading-snug line-clamp-2 mt-0.5">{c.look}</p>
                  <button type="button" onClick={() => { setError(null); setEditing(c.id); }} disabled={!!busy} className="mt-2 min-h-[44px] px-5 rounded-full bg-slate-900 text-white text-base font-bold disabled:opacity-60" data-testid={`drama-cast-edit-${c.id}`}>{tr("換一下")}</button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      <details className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm">
        <summary className="text-lg font-bold text-slate-900 cursor-pointer min-h-[44px] flex items-center gap-2"><i className="fas fa-align-left text-slate-500" aria-hidden />{tr("先看故事內容")}</summary>
        <ol className="mt-3 space-y-3">
          {scenes.map((s, i) => (
            <li key={s.id ?? i} className="text-base leading-relaxed text-slate-700">
              <strong className="text-slate-900">{i + 1}. {s.title}</strong>
              <span className="block">{s.description}</span>
              {s.dialogue && <span className="block text-indigo-800 font-semibold">「{s.dialogue}」</span>}
            </li>
          ))}
        </ol>
      </details>

      {!editing && <ErrorNote text={error} />}
      <MainButton onClick={draw} busy={busy === "draw"} disabled={!!busy} cost={quote.credits} testId="drama-draw">
        {quote.panels === 0 ? tr("看漫畫") : started ? tr("重畫 {0} 格", { 0: quote.panels }) : tr("畫成漫畫，共 {0} 格", { 0: quote.panels })}
      </MainButton>

      <Sheet open={!!member} onOpenChange={o => { if (!o && !busy) setEditing(null); }}>
        <SheetContent side="bottom" className={SHEET}>
          {member && (
            <MemberEditor key={member.id} member={member} photos={photosOf(member.id)} busy={busy} error={error} drawn={started}
              onClose={() => setEditing(null)}
              onIdeas={async () => (await (await apiRequest("POST", `/api/drama/episodes/${episode.id}/cast-ideas`, { id: member.id })).json()).ideas ?? []}
              onSave={async body => { if (await change("save", { id: member.id, ...body })) setEditing(null); }}
              onPhoto={urls => change("photo", { id: member.id, imageUrls: urls })}
              onFile={file => run("photo", async () => {
                if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error(tr("請選 JPG、PNG 或 WebP 圖片。"));
                if (file.size > MAX_UPLOAD_BYTES) throw new Error(tr("圖片太大了，請選 20MB 以下的圖片。"));
                await apiRequest("POST", `/api/drama/episodes/${episode.id}/cast`, { id: member.id, imageUrls: [await uploadToObjectStorage(file)] });
              })}
              onPortrait={look => run("portrait", async () => {
                if (look && look !== member.look) await apiRequest("POST", `/api/drama/episodes/${episode.id}/cast`, { id: member.id, look });
                await apiRequest("POST", `/api/drama/projects/${project.id}/portrait`, { episodeId: episode.id, id: member.id });
                queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
              })} />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

type CastIdea = { name: string; look: string; note: string };

function MemberEditor({ member, photos, busy, error, drawn, onClose, onSave, onPhoto, onFile, onPortrait, onIdeas }: {
  onIdeas: () => Promise<CastIdea[]>;
  member: CastMember; photos: string[]; busy: string | null; error: string | null; drawn: boolean;
  onClose: () => void; onSave: (b: { name: string; look: string; voice: string }) => void;
  onPhoto: (urls: string[]) => Promise<boolean>; onFile: (f: File) => Promise<boolean>; onPortrait: (look: string) => Promise<boolean>;
}) {
  const [name, setName] = useState(member.name);
  const [look, setLook] = useState(member.look);
  // 換了照片，AI 會照照片重寫長相：把欄位跟著換掉
  const [seenLook, setSeenLook] = useState(member.look);
  if (seenLook !== member.look) { setSeenLook(member.look); setLook(member.look); }
  const [voice, setVoice] = useState(member.voice);
  const [picking, setPicking] = useState(false);
  // 幫我想三個版本：只把名字和長相填進下面的欄位，按「存起來」才會換
  const [ideas, setIdeas] = useState<CastIdea[] | null>(null);
  const [thinking, setThinking] = useState(false);
  const [ideaError, setIdeaError] = useState<string | null>(null);
  const think = async () => {
    setThinking(true); setIdeaError(null);
    try { setIdeas(await onIdeas()); } catch (e) { setIdeaError(errorText(e)); } finally { setThinking(false); }
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const lead = member.id === "S1" || member.id === "S2";
  const { data: characters = [] } = useQuery<CharacterLibraryItem[]>({ queryKey: ["/api/character-library"], enabled: lead });
  const usable = (characters ?? []).filter(c => libraryPhotos(c).length > 0);
  const changed = name.trim() !== member.name || look.trim() !== member.look || voice !== member.voice;

  return (
    <>
      <SheetHeader className="text-left">
        <SheetTitle className="text-2xl font-extrabold">{member.name}</SheetTitle>
        <SheetDescription className="text-base">{drawn ? tr("換了長相或照片，有這位演員的格子要重畫。") : tr("改名字、長相和聲音都不用積分。")}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 mt-4">
        {lead && (
          <div>
            <div className="flex gap-4 items-start">
              {photos[0]
                ? <img src={photos[0]} alt={member.name} className="w-28 h-36 rounded-2xl object-cover object-top bg-slate-100 shrink-0" />
                : <span className="w-28 h-36 rounded-2xl bg-indigo-50 text-indigo-400 flex items-center justify-center text-5xl shrink-0" aria-hidden><i className="fas fa-user" /></span>}
              <div className="flex-1 space-y-2">
                <SoftButton onClick={() => fileRef.current?.click()} busy={busy === "photo"} disabled={!!busy} testId="drama-photo"><i className="fas fa-image" aria-hidden />{tr("用照片")}</SoftButton>
                {usable.length > 0 && <SoftButton onClick={() => setPicking(p => !p)} disabled={!!busy} testId="drama-library"><i className="fas fa-users" aria-hidden />{tr("從角色庫選")}</SoftButton>}
                <SoftButton onClick={() => { void onPortrait(look.trim()); }} busy={busy === "portrait"} disabled={!!busy} testId="drama-portrait">
                  {busy !== "portrait" && <i className="fas fa-wand-magic-sparkles" aria-hidden />}{busy === "portrait" ? tr("正在畫…") : tr("AI 畫一張（{0} 積分）", { 0: PORTRAIT_COST })}
                </SoftButton>
              </div>
            </div>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void onFile(f); }} />
            <p className="text-sm text-slate-600 mt-2">{tr("請只用你自己的，或對方同意你使用的照片，而且要是成年人。")}</p>
            {picking && (
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mt-3">
                {usable.map(c => (
                  <button key={c.id} type="button" disabled={!!busy} onClick={async () => { if (await onPhoto(libraryPhotos(c))) setPicking(false); }} className="rounded-2xl border border-slate-200 overflow-hidden text-center disabled:opacity-60">
                    <img src={libraryPhotos(c)[0]} alt="" className="w-full aspect-[3/4] object-cover object-top" loading="lazy" />
                    <span className="block text-base font-bold py-1.5 truncate px-1">{c.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div data-testid="drama-cast-ideas">
          <SoftButton onClick={() => { void think(); }} busy={thinking} disabled={!!busy || thinking} testId="drama-ideas">
            {!thinking && <i className="fas fa-lightbulb" aria-hidden />}{thinking ? tr("正在想…") : ideas ? tr("再想三個") : tr("幫我想三個不一樣的版本（免費）")}
          </SoftButton>
          <ErrorNote text={ideaError} />
          {ideas && (
            <ul className="mt-3 space-y-2">
              {ideas.map((it, i) => {
                const on = name === it.name && look === it.look;
                return (
                  <li key={i}>
                    <button type="button" onClick={() => { setName(it.name); setLook(it.look); }} aria-pressed={on}
                      className={`w-full text-left rounded-2xl border-2 p-3 ${on ? "border-indigo-600 bg-indigo-50" : "border-slate-200 bg-white"}`} data-testid={`drama-idea-${i}`}>
                      <span className="block text-lg font-extrabold text-slate-900">{it.name}{it.note && <span className="ml-2 text-base font-medium text-indigo-700">{it.note}</span>}</span>
                      <span className="block text-base text-slate-600 leading-snug mt-0.5">{it.look}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {ideas && <p className="text-sm text-slate-600 mt-2">{tr("點一個會填進下面的欄位，按「存起來」才會換。")}</p>}
        </div>
        <label className="block"><span className="text-base font-bold text-slate-800">{tr("名字")}</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={30} className="mt-1 w-full h-14 rounded-2xl border border-slate-300 px-4 text-lg" data-testid="drama-name" /></label>
        <label className="block"><span className="text-base font-bold text-slate-800">{tr("長相和衣服")}</span>
          <textarea value={look} onChange={e => setLook(e.target.value)} maxLength={240} rows={3} className="mt-1 w-full rounded-2xl border border-slate-300 p-4 text-lg leading-relaxed" data-testid="drama-look" /></label>
        <label className="block"><span className="text-base font-bold text-slate-800">{tr("聲音")}</span>
          <select value={voice} onChange={e => setVoice(e.target.value)} className="mt-1 w-full h-14 rounded-2xl border border-slate-300 bg-white px-4 text-lg" data-testid="drama-voice">
            {PICKABLE_VOICES.map(v => <option key={v.id} value={v.id}>{tr(v.label)}</option>)}
          </select></label>
        <div className="sticky bottom-0 -mx-6 px-6 pt-3 pb-4 bg-background/95 space-y-2">
        <ErrorNote text={error} />
        {changed
          ? <MainButton onClick={() => onSave({ name: name.trim(), look: look.trim(), voice })} busy={busy === "save"} disabled={!!busy || !name.trim() || !look.trim()} testId="drama-cast-save">{tr("存起來")}</MainButton>
          : <MainButton onClick={onClose} disabled={!!busy} testId="drama-cast-close">{tr("好了")}</MainButton>}
        </div>
      </div>
    </>
  );
}
