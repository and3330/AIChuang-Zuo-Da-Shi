// UGC 完片後製的共用規則（前後端都用）：價格、字幕時間軸、品管報告的判斷。
// 實際剪接在 server/ugcFinish.ts。
import { UGC_FINISH_COST } from "./pricing";

/** 一次完片最多接幾段影片（一段一鏡的片通常 4–6 段）。 */
export const UGC_FINISH_MAX_CLIPS = 8;

export type UgcFinishShot = { start: number; seconds: number; subtitle?: string; narration?: string };

/** 完片的價格：要配音的旁白句數 × 每句價格，加上配樂。剪接、字幕、封面、品管不收費。 */
export function ugcFinishCost(shots: UgcFinishShot[], opts: { voiceover: boolean; music: boolean }): number {
  const lines = opts.voiceover ? shots.filter(s => s.narration?.trim()).length : 0;
  return lines * UGC_FINISH_COST.voiceLine + (opts.music ? UGC_FINISH_COST.music : 0);
}

/** 旁白講完要幾秒：每秒約 4 個字，加 0.4 秒起頭。 */
export function narrationSeconds(text?: string | null): number {
  const n = (text ?? "").replace(/[\s，。、！？；：「」『』（）…—～,.!?;:'"()]/g, "").length;
  return n ? n / 4 + 0.4 : 0;
}

function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}
function assText(t: string): string {
  return t.replace(/\\/g, "\\\\").replace(/\n/g, "\\N").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/** 9:16 字幕（1080×1920 座標），每個鏡頭一句，放在畫面下方三分之一、避開平台按鈕。 */
export function ugcSubtitleAss(shots: UgcFinishShot[], fontName: string, total: number): { ass: string; lines: number } {
  const events = shots
    .filter(s => s.subtitle?.trim())
    .map(s => {
      const start = Math.max(0, s.start);
      const end = Math.min(total, s.start + s.seconds) - 0.05;
      return end > start + 0.3 ? `Dialogue: 0,${assTime(start)},${assTime(end)},Sub,,0,0,0,,${assText(s.subtitle!.trim())}` : "";
    })
    .filter(Boolean);
  const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${fontName},68,&H00FFFFFF,&H000000FF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,1,5,2,2,90,90,420,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
  return { ass, lines: events.length };
}

/** 封面標題：畫面上方，大字、黃底黑字框，最多兩行。 */
export function ugcCoverAss(title: string, fontName: string): string {
  const t = title.trim().slice(0, 30);
  const wrapped = t.length > 12 ? `${t.slice(0, Math.ceil(t.length / 2))}\\N${t.slice(Math.ceil(t.length / 2))}` : t;
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Title,${fontName},120,&H00000000,&H000000FF,&H0000E5FF,&H00000000,-1,0,0,0,100,100,2,0,3,18,0,8,80,80,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:30.00,Title,,0,0,0,,${wrapped.replace(/\{/g, "\\{").replace(/\}/g, "\\}")}
`;
}

export type UgcQaMetrics = {
  width: number; height: number; duration: number; hasAudio: boolean;
  /** dB from ffmpeg volumedetect; null when unknown. */
  meanVolume: number | null;
  /** Seconds of black picture found by blackdetect. */
  blackSeconds: number;
  subtitleLines: number; narrationAsked: number; narrationVoiced: number;
  musicAsked: boolean; musicAdded: boolean; coverMade: boolean;
};
export type UgcQaItem = { check: string; ok: boolean; detail: string };

/** 品管報告：每一項都寫出量到的數字，讓人一眼知道哪裡要再看。 */
export function evaluateUgcQa(m: UgcQaMetrics, expected: { seconds: number; subtitles: number }): UgcQaItem[] {
  const items: UgcQaItem[] = [];
  items.push({ check: "9:16 滿版", ok: m.width === 1080 && m.height === 1920, detail: `${m.width}×${m.height}` });
  const drift = Math.abs(m.duration - expected.seconds);
  items.push({ check: "片長", ok: drift <= 1.5, detail: `${m.duration.toFixed(1)} 秒（腳本 ${expected.seconds} 秒）` });
  items.push({ check: "有聲音", ok: m.hasAudio && (m.meanVolume === null || m.meanVolume > -45), detail: m.hasAudio ? (m.meanVolume === null ? "有音軌" : `平均音量 ${m.meanVolume.toFixed(1)} dB`) : "沒有音軌" });
  items.push({ check: "沒有黑畫面", ok: m.blackSeconds < 0.5, detail: m.blackSeconds < 0.05 ? "沒有" : `黑畫面共 ${m.blackSeconds.toFixed(1)} 秒` });
  items.push({ check: "字幕", ok: m.subtitleLines === expected.subtitles, detail: `燒入 ${m.subtitleLines}／${expected.subtitles} 句` });
  if (m.narrationAsked > 0) items.push({ check: "旁白配音", ok: m.narrationVoiced === m.narrationAsked, detail: `${m.narrationVoiced}／${m.narrationAsked} 句` });
  if (m.musicAsked) items.push({ check: "配樂", ok: m.musicAdded, detail: m.musicAdded ? "已加入" : "沒有成功（積分已退回）" });
  items.push({ check: "封面圖", ok: m.coverMade, detail: m.coverMade ? "1080×1920" : "沒有產生" });
  return items;
}

/** 品管報告的 Markdown，給使用者下載或貼給同事。 */
export function ugcQaMarkdown(items: UgcQaItem[], extra: { title?: string; costCredits: number }): string {
  const pass = items.every(i => i.ok);
  return [
    `# UGC 完片品管報告${extra.title ? `：${extra.title}` : ""}`,
    "",
    `結果：${pass ? "全部通過，待人工驗收" : "有項目要再看，待人工驗收"}`,
    `後製花費：${extra.costCredits} 積分`,
    "",
    "| 項目 | 結果 | 說明 |",
    "|---|---|---|",
    ...items.map(i => `| ${i.check} | ${i.ok ? "通過" : "要看"} | ${i.detail} |`),
    "",
    "提醒：本站不會自動發布到任何社群平台，也不會建立廣告。請確認字幕、價格與功效說法符合商品實際情況與平台廣告規範後再發布。",
  ].join("\n");
}
