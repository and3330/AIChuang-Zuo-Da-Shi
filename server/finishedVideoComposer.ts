// 成片的合成：一支來源影片 + 幾張配圖 + 標題 + 字幕 → 1080x1920 直式 mp4。只用 ffmpeg，不連外。
//
// 版面：來源影片放大模糊當背景，原影片完整置中；配圖時段整個畫面換成配圖（慢慢推近），
// 說話的人縮成小視窗留在左下角；標題在上方、字幕在下方。聲音全程用來源影片的。
// ffmpeg 在工作資料夾裡用相對檔名執行，避開 Windows 路徑的跳脫問題。
import { promises as fs } from "fs";
import path from "path";
import { execFileAsync, escapeAssText, formatAssTime, FONT_NAME } from "./dramaCompiler";
import type { FinishStyle, TimedLine } from "@shared/finishedVideo";

export type ComposeArgs = {
  /** 工作資料夾；裡面要有 source 檔與配圖檔。 */
  workDir: string;
  sourceFile: string;
  duration: number;
  hasAudio: boolean;
  broll: { file: string; start: number; end: number }[];
  title: string;
  lines: TimedLine[];
  /** 剪輯風格；沒給就是綜藝字卡。 */
  style?: FinishStyle;
  /** 字型資料夾（絕對路徑）；沒有就用系統字型。 */
  fontsDir?: string;
  outFile: string;
};

const W = 1080, H = 1920, FPS = 30;
/** 有標題時，畫面上方留給標題的高度。 */
const TITLE_BAND = 250;

const YELLOW = "&H0000E6FF&"; // ASS 顏色是 BGR：黃 #FFE600

/** 綜藝字卡的強調詞：數字、英文、「」裡的字變黃色（規格來自公司的 ai-university-short-edit）。 */
function highlight(escaped: string): string {
  return escaped.replace(/「[^」]{1,12}」|[A-Za-z0-9][A-Za-z0-9.%+]*/g, m => `{\\c${YELLOW}}${m}{\\c&H00FFFFFF&}`);
}

export function buildFinishAss(title: string, lines: TimedLine[], duration: number, style: FinishStyle = "variety"): string | null {
  const events: string[] = [];
  const v = style === "variety";
  // 綜藝字卡：標題彈出並微微歪斜，字幕每句輕彈一下。
  const titleFx = v ? "{\\frz3\\fscx55\\fscy55\\t(0,200,\\fscx108\\fscy108)\\t(200,320,\\fscx100\\fscy100)}" : "";
  const lineFx = v ? "{\\fscx86\\fscy86\\t(0,90,\\fscx100\\fscy100)}" : "";
  if (title) events.push(`Dialogue: 1,${formatAssTime(0)},${formatAssTime(duration)},Title,,0,0,0,,${titleFx}${escapeAssText(title)}`);
  for (const l of lines) events.push(`Dialogue: 0,${formatAssTime(l.start)},${formatAssTime(l.end)},Default,,0,0,0,,${lineFx}${v ? highlight(escapeAssText(l.text)) : escapeAssText(l.text)}`);
  if (!events.length) return null;
  const styles = v
    ? `Style: Default,${FONT_NAME},78,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,8,3,2,50,50,300,1
Style: Title,${FONT_NAME},104,&H0000E6FF,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,2,0,1,10,5,8,50,50,70,1`
    : `Style: Default,${FONT_NAME},64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,1,2,60,60,260,1
Style: Title,${FONT_NAME},76,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,5,2,8,60,60,90,1`;
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}

/** 組出 ffmpeg 的 filter_complex；分開成函式方便測試。 */
export function buildFinishFilter(a: Pick<ComposeArgs, "broll" | "fontsDir"> & { ass: boolean; progress?: number; titleBand?: boolean }): { filter: string; out: string } {
  const n = a.broll.length;
  // 有大標題時，人像往下縮一點，上方留一條模糊背景放標題，標題才不會壓到臉（2026-12-23 實測：直式來源會整個填滿畫面）。
  const top = a.titleBand ? TITLE_BAND : 0;
  const parts: string[] = [
    `[0:v]fps=${FPS},split=${n ? 3 : 2}[s0][s1]${n ? "[s2]" : ""}`,
    // 先縮到 1/4 再模糊、再放大：看起來一樣，計算量少很多。直接在 1080x1920 上模糊，長一點的影片在主機上會超過時間上限而失敗。
    `[s0]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=6:4,eq=brightness=-0.12,scale=${W}:${H}:flags=bilinear[bg]`,
    `[s1]scale=${W}:${H - top}:force_original_aspect_ratio=decrease[fg]`,
    `[bg][fg]overlay=(W-w)/2:${top}+(H-${top}-h)/2[v0]`,
  ];
  let last = "v0";
  a.broll.forEach((b, i) => {
    const t = (x: number) => x.toFixed(3);
    // 配圖只讀進來一格，由 zoompan 展開成整段：放大只做一次，不用每一格重做。
    const frames = Math.ceil((b.end - b.start + 0.2) * FPS);
    parts.push(`[${i + 1}:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(zoom+0.0007,1.12)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=${FPS},setpts=PTS-STARTPTS+${t(b.start)}/TB[b${i}]`);
    parts.push(`[${last}][b${i}]overlay=0:0:eof_action=pass:enable='between(t,${t(b.start)},${t(b.end)})'[v${i + 1}]`);
    last = `v${i + 1}`;
  });
  if (n) {
    const on = a.broll.map(b => `between(t,${b.start.toFixed(3)},${b.end.toFixed(3)})`).join("+");
    parts.push(`[s2]scale=340:460:force_original_aspect_ratio=decrease,pad=iw+12:ih+12:6:6:white[pip]`);
    parts.push(`[${last}][pip]overlay=40:H-h-470:enable='${on}'[vp]`);
    last = "vp";
  }
  if (a.ass) {
    const fonts = a.fontsDir ? `:fontsdir='${a.fontsDir.replace(/\\/g, "/").replace(/:/g, "\\:")}'` : "";
    parts.push(`[${last}]ass=subs.ass${fonts}[vs]`);
    last = "vs";
  }
  if (a.progress && a.progress > 0) {
    // 頂端黃色進度條（綜藝字卡風格）。
    // 用一條黃色色塊從左邊滑進來，不用 drawbox：ffmpeg 6 的 drawbox 不會每一格重算寬度，進度條會一直是滿的（Replit 實測）。
    parts.push(`color=c=0xFFE600:s=${W}x12:r=${FPS}[bar]`);
    parts.push(`[${last}][bar]overlay=x='-W+W*t/${a.progress.toFixed(3)}':y=0:shortest=1[vb]`);
    last = "vb";
  }
  return { filter: parts.join(";"), out: last };
}

export async function composeFinishedVideo(a: ComposeArgs): Promise<void> {
  const style = a.style ?? "variety";
  const ass = buildFinishAss(a.title, a.lines, a.duration, style);
  if (ass) await fs.writeFile(path.join(a.workDir, "subs.ass"), ass, "utf8");
  const { filter, out } = buildFinishFilter({ broll: a.broll, fontsDir: a.fontsDir, ass: !!ass, progress: style === "variety" ? a.duration : 0, titleBand: !!a.title.trim() });
  const args = ["-y", "-i", a.sourceFile];
  for (const b of a.broll) args.push("-i", b.file);
  args.push("-filter_complex", filter, "-map", `[${out}]`);
  if (a.hasAudio) args.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "160k");
  args.push("-t", a.duration.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart", a.outFile);
  await execFileAsync("ffmpeg", args, { cwd: a.workDir, maxBuffer: 32 * 1024 * 1024, timeout: 300_000 });
}
