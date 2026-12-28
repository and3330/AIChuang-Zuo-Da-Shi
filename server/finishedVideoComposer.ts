// 成片的合成：一支來源影片 + 幾張配圖 + 標題 + 字幕 → 1080x1920 直式 mp4。只用 ffmpeg，不連外。
//
// 版面：來源影片放大模糊當背景，原影片完整置中；配圖時段整個畫面換成配圖（慢慢推近），
// 說話的人縮成小視窗留在左下角；標題在上方、字幕在下方。聲音全程用來源影片的。
// 範本（shared/finishedVideo.ts 的 FINISH_STYLES）決定字幕樣子、標題動畫、調色與鏡頭動態；
// 人名條、重點標籤、步驟、編號、金句都畫在同一份 ASS 字幕裡，不另外疊圖層。
// ffmpeg 在工作資料夾裡用相對檔名執行，避開 Windows 路徑的跳脫問題。
import { promises as fs } from "fs";
import path from "path";
import { execFileAsync, escapeAssText, formatAssTime, FONT_NAME } from "./dramaCompiler";
import { finishTemplate, titleChunks, type FinishPoint, type FinishStyle, type FinishTemplate, type TimedLine } from "@shared/finishedVideo";

export type FinishExtras = {
  /** 下方人名條；name 空的就不放。 */
  lower?: { name: string; role: string };
  /** 重點（標籤、步驟或編號，看範本）。 */
  points?: FinishPoint[];
  /** 金句字卡。 */
  quote?: FinishPoint | null;
};

export type ComposeArgs = {
  /** 工作資料夾；裡面要有 source 檔與配圖檔。 */
  workDir: string;
  sourceFile: string;
  duration: number;
  hasAudio: boolean;
  broll: { file: string; start: number; end: number }[];
  title: string;
  lines: TimedLine[];
  /** 範本；沒給就是綜藝字卡。 */
  style?: FinishStyle;
  extras?: FinishExtras;
  /** 來源影片的寬高；沒給會自己量。量不到時鏡頭動態就不做（其他照常）。 */
  sourceSize?: { width: number; height: number } | null;
  /** 字型資料夾（絕對路徑）；沒有就用系統字型。 */
  fontsDir?: string;
  outFile: string;
};

const W = 1080, H = 1920, FPS = 30;
/** 有標題時，畫面上方留給標題的高度。 */
const TITLE_BAND = 250;

/** "#RRGGBB" → ASS 的 BGR 六碼。 */
function bgr(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `${m[3]}${m[2]}${m[1]}`.toUpperCase() : "FFFFFF";
}
const DARK = "141414";

/** 綜藝字卡的強調詞：數字、英文、「」裡的字換成範本的重點色（規格來自公司的 ai-university-short-edit）。 */
function highlight(escaped: string, accent: string): string {
  return escaped.replace(/「[^」]{1,12}」|[A-Za-z0-9][A-Za-z0-9.%+]*/g, m => `{\\c&H00${accent}&}${m}{\\c&H00FFFFFF&}`);
}

const ms = (s: number) => Math.round(s * 1000);

/** 標題的字幕事件：照範本的動畫。 */
function titleEvents(title: string, duration: number, tpl: FinishTemplate): string[] {
  const text = escapeAssText(title);
  const line = (layer: number, from: number, to: number, fx: string, body: string) => `Dialogue: ${layer},${formatAssTime(from)},${formatAssTime(to)},Title,,0,0,0,,${fx}${body}`;
  const pop = "{\\frz3\\fscx55\\fscy55\\t(0,200,\\fscx108\\fscy108)\\t(200,320,\\fscx100\\fscy100)}";
  if (tpl.title === "pop") return [line(1, 0, duration, pop, text)];
  if (tpl.title === "hook" && duration > 4) {
    // 開頭兩秒多：標題放到最大、壓在畫面中間；之後縮回上方。
    const n = Array.from(title).length;
    const size = n <= 5 ? 190 : n <= 8 ? 150 : n <= 12 ? 124 : 104;
    const big = `{\\an5\\pos(${W / 2},${Math.round(H * 0.44)})\\fs${size}\\bord14\\frz-3\\fscx40\\fscy40\\t(0,170,\\fscx110\\fscy110)\\t(170,290,\\fscx100\\fscy100)\\fad(0,180)}`;
    return [line(2, 0, 2.3, big, text), line(1, 2.2, duration, "{\\fad(220,0)}", text)];
  }
  if (tpl.title === "words" || tpl.title === "hook") {
    // 一個詞一個詞跳出來：每一段先透明、壓扁，輪到它時彈開。只動高度，寬度不變，整行才不會左右晃。
    const body = titleChunks(title).map((c, i) => {
      const a = 80 + i * 150;
      return `{\\alpha&HFF&\\fscy35\\t(${a},${a + 1},\\alpha&H00&)\\t(${a},${a + 130},\\fscy112)\\t(${a + 130},${a + 210},\\fscy100)}${escapeAssText(c)}`;
    }).join("");
    return [line(1, 0, duration, "", body)];
  }
  return [line(1, 0, duration, "", text)];
}

/** 有底色的字塊（Box 樣式：字的外框就是底色塊）。 */
function box(layer: number, from: number, to: number, fx: string, fill: string, ink: string, size: number, text: string, alpha = "00"): string {
  return `Dialogue: ${layer},${formatAssTime(from)},${formatAssTime(to)},Box,,0,0,0,,{${fx}\\fs${size}\\c&H00${ink}&\\3c&H00${fill}&\\3a&H${alpha}&}${escapeAssText(text)}`;
}

/** 人名條、重點、金句的字幕事件。top＝標題佔掉的高度。 */
function extraEvents(x: FinishExtras, duration: number, tpl: FinishTemplate, top: number): string[] {
  const out: string[] = [];
  const accent = bgr(tpl.accent);
  const y = top + 26;
  const pop = "\\fscx82\\fscy82\\t(0,130,\\fscx100\\fscy100)\\fad(0,160)";

  const name = x.lower?.name.trim();
  if (name && duration > 2) {
    // 開頭滑進來，停幾秒就收掉。放在字幕上面、靠左。
    const from = Math.min(0.6, duration / 4), to = Math.min(duration - 0.1, from + 5);
    const [fill, ink, sub, subInk] = tpl.lower === "blue" ? ["EB6325", "FFFFFF", "FFFFFF", DARK] : tpl.lower === "white" ? ["FFFFFF", DARK, DARK, "FFFFFF"] : [accent, DARK, DARK, "FFFFFF"];
    const role = x.lower?.role.trim();
    const yName = role ? 1296 : 1380;
    out.push(box(3, from, to, `\\an1\\move(-520,${yName},64,${yName},0,280)\\fad(0,240)\\bord16`, fill, ink, 72, name));
    if (role) out.push(box(3, from, to, `\\an1\\move(-520,1396,64,1396,70,350)\\fad(0,240)\\bord12`, sub, subInk, 48, role, "20"));
  }

  const points = x.points ?? [];
  points.forEach((p, i) => {
    if (tpl.extras === "numbers") {
      out.push(box(4, p.start, p.end, `\\an9\\pos(${W - 56},${y + 8})\\bord24\\fscx50\\fscy50\\t(0,160,\\fscx114\\fscy114)\\t(160,260,\\fscx100\\fscy100)\\fad(0,120)`, accent, DARK, 124, String(i + 1)));
      out.push(box(4, p.start, p.end, `\\an7\\pos(48,${y + 24})\\bord14${pop}`, "FFFFFF", DARK, 60, p.text, "10"));
    } else if (tpl.extras === "steps") {
      out.push(box(4, p.start, p.end, `\\an7\\pos(48,${y})\\bord16${pop}`, accent, DARK, 62, `${i + 1}｜${p.text}`));
    } else {
      out.push(box(4, p.start, p.end, `\\an7\\pos(48,${y})\\bord14${pop}`, accent, DARK, 58, `# ${p.text}`));
    }
  });

  if (x.quote) {
    const q = x.quote;
    out.push(`Dialogue: 4,${formatAssTime(q.start)},${formatAssTime(q.end)},Box,,90,90,0,,{\\an8\\pos(${W / 2},${y + 6})\\fs68\\bord20\\c&H00FFFFFF&\\3c&H00${DARK}&\\3a&H28&\\fad(260,260)}{\\c&H00${accent}&}「{\\c&H00FFFFFF&}${escapeAssText(q.text)}{\\c&H00${accent}&}」`);
  }
  return out.filter(e => { const m = /^Dialogue: \d+,([^,]+),([^,]+),/.exec(e); return !!m && m[1] < m[2]; });
}

export function buildFinishAss(title: string, lines: TimedLine[], duration: number, style: FinishStyle = "variety", extras: FinishExtras = {}): string | null {
  const tpl = finishTemplate(style);
  const v = tpl.caption === "variety";
  const accent = bgr(tpl.accent);
  const events: string[] = [];
  // 綜藝字卡：字幕每句輕彈一下。
  const lineFx = v ? "{\\fscx86\\fscy86\\t(0,90,\\fscx100\\fscy100)}" : "";
  if (title) events.push(...titleEvents(title, duration, tpl));
  for (const l of lines) events.push(`Dialogue: 0,${formatAssTime(l.start)},${formatAssTime(l.end)},Default,,0,0,0,,${lineFx}${v ? highlight(escapeAssText(l.text), accent) : escapeAssText(l.text)}`);
  events.push(...extraEvents(extras, duration, tpl, title.trim() ? TITLE_BAND : 0));
  if (!events.length) return null;
  const styles = (v
    ? `Style: Default,${FONT_NAME},78,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,8,3,2,50,50,300,1
Style: Title,${FONT_NAME},104,&H00${accent},&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,2,0,1,10,5,8,50,50,70,1`
    : `Style: Default,${FONT_NAME},64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,1,2,60,60,260,1
Style: Title,${FONT_NAME},76,&H00${accent},&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,5,2,8,60,60,90,1`)
    + `\nStyle: Box,${FONT_NAME},52,&H00${DARK},&H000000FF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,3,14,0,7,40,40,40,1`;
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
ScaledBorderAndShadow: yes
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}

/** 調色（在來源影片的原尺寸上做，比在 1080x1920 上做省很多）。 */
const GRADES: Record<Exclude<FinishTemplate["grade"], "none">, string> = {
  bright: "eq=brightness=0.035:contrast=1.05:saturation=1.14",
  warm: "colorbalance=rm=0.07:bm=-0.07:rh=0.04:bh=-0.05,eq=saturation=1.06:gamma=1.03",
  film: "eq=contrast=1.07:saturation=0.88,noise=alls=8:allf=t",
};

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/** 來源影片完整放進 1080 x (1920-top) 之後的寬高。 */
export function fitBox(src: { width: number; height: number }, top: number): { w: number; h: number } {
  const k = Math.min(W / src.width, (H - top) / src.height);
  return { w: even(src.width * k), h: even(src.height * k) };
}

type FilterArgs = Pick<ComposeArgs, "broll" | "fontsDir"> & {
  ass: boolean; progress?: number; titleBand?: boolean;
  /** 進度條顏色（#RRGGBB），沒給就是黃色。 */
  accent?: string;
  grade?: FinishTemplate["grade"]; motion?: FinishTemplate["motion"];
  /** 來源寬高與影片長度：鏡頭動態要用；沒有就不做動態。 */
  source?: { width: number; height: number } | null; duration?: number;
};

/** 組出 ffmpeg 的 filter_complex；分開成函式方便測試。 */
export function buildFinishFilter(a: FilterArgs): { filter: string; out: string } {
  const n = a.broll.length;
  // 有大標題時，人像往下縮一點，上方留一條模糊背景放標題，標題才不會壓到臉（2026-12-23 實測：直式來源會整個填滿畫面）。
  const top = a.titleBand ? TITLE_BAND : 0;
  const grade = a.grade && a.grade !== "none" ? `,${GRADES[a.grade]}` : "";
  const src = a.source && a.source.width > 0 && a.source.height > 0 ? a.source : null;
  const motion = src && a.motion && a.motion !== "none" ? a.motion : "none";
  const parts: string[] = [
    `[0:v]fps=${FPS}${grade},split=${n ? 3 : 2}[s0][s1]${n ? "[s2]" : ""}`,
    // 先縮到 1/4 再模糊、再放大：看起來一樣，計算量少很多。直接在 1080x1920 上模糊，長一點的影片在主機上會超過時間上限而失敗。
    `[s0]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=6:4,eq=brightness=-0.12,scale=${W}:${H}:flags=bilinear[bg]`,
  ];
  const cy = `${top}+(H-${top}-h)/2`;
  if (motion === "none" || !src) {
    parts.push(`[s1]scale=${W}:${H - top}:force_original_aspect_ratio=decrease[fg]`);
    parts.push(`[bg][fg]overlay=(W-w)/2:${cy}[v0]`);
  } else if (motion === "frame") {
    // 浮動影片框：影片縮小一點、切圓角、底下墊一塊柔和的陰影，整個框慢慢上下左右飄。
    // 圓角遮罩與陰影只算一格，之後重複用同一格（loop），不然每一格都重算會很慢。
    const b = fitBox(src, top);
    const fw = even(b.w * 0.86), fh = even(b.h * 0.86), r = 44, pad = 48;
    const sway = `x='(W-w)/2+7*sin(2*PI*t/5.3)':y='${cy}+13*sin(2*PI*t/4.1)'`;
    parts.push(`color=c=white:s=${fw}x${fh}:r=${FPS}:d=0.1,format=gray,geq=lum='255*lte(hypot(max(abs(X-W/2)-(W/2-${r}),0),max(abs(Y-H/2)-(H/2-${r}),0)),${r})',split[m1][m2]`);
    parts.push(`[m1]loop=loop=-1:size=1:start=0[mask]`);
    parts.push(`[m2]pad=${fw + pad * 2}:${fh + pad * 2}:${pad}:${pad}:black,boxblur=16:2,lutyuv=y=val*0.6[sa]`);
    parts.push(`color=c=black:s=${fw + pad * 2}x${fh + pad * 2}:r=${FPS}:d=0.1[blk]`);
    parts.push(`[blk][sa]alphamerge,loop=loop=-1:size=1:start=0[shadow]`);
    parts.push(`[s1]scale=${fw}:${fh}[fgs]`);
    parts.push(`[fgs][mask]alphamerge[fg]`);
    parts.push(`[bg][shadow]overlay=${sway.replace(`${cy}`, `${cy}+14`)}:shortest=1[bgs]`);
    parts.push(`[bgs][fg]overlay=${sway}:shortest=1[v0]`);
  } else {
    // 浮空入場：前 0.6 秒淡入、放大到略超過再回彈。緩推鏡頭：整段慢慢放大 6%。
    // 每一格算一次大小，疊上去時置中；超出畫面的部分自然被切掉，看起來就是鏡頭往前推。
    const b = fitBox(src, top);
    const d = Math.max(1, a.duration ?? 10).toFixed(3);
    const z = motion === "floatIn" ? "if(lt(t,0.38),0.9+0.135*t/0.38,if(lt(t,0.6),1.035-0.035*(t-0.38)/0.22,1))" : `(1+0.06*min(t/${d},1))`;
    const fade = motion === "floatIn" ? ",format=yuva420p,fade=t=in:st=0:d=0.35:alpha=1" : "";
    parts.push(`[s1]scale=w='trunc(${b.w}*${z}/2)*2':h='trunc(${b.h}*${z}/2)*2':eval=frame${fade}[fg]`);
    parts.push(`[bg][fg]overlay=(W-w)/2:${cy}[v0]`);
  }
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
    // 頂端進度條（顏色跟範本）。
    // 用一條色塊從左邊滑進來，不用 drawbox：ffmpeg 6 的 drawbox 不會每一格重算寬度，進度條會一直是滿的（Replit 實測）。
    parts.push(`color=c=0x${(a.accent ?? "#FFE600").replace("#", "")}:s=${W}x12:r=${FPS}[bar]`);
    parts.push(`[${last}][bar]overlay=x='-W+W*t/${a.progress.toFixed(3)}':y=0:shortest=1[vb]`);
    last = "vb";
  }
  return { filter: parts.join(";"), out: last };
}

/** 量來源影片的寬高；量不到回 null。 */
async function probeSize(workDir: string, file: string): Promise<{ width: number; height: number } | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", file], { cwd: workDir, timeout: 20_000 });
    const m = /(\d+)x(\d+)/.exec(String(stdout));
    return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? { width: Number(m[1]), height: Number(m[2]) } : null;
  } catch { return null; }
}

export async function composeFinishedVideo(a: ComposeArgs): Promise<void> {
  const style = a.style ?? "variety";
  const tpl = finishTemplate(style);
  const ass = buildFinishAss(a.title, a.lines, a.duration, style, a.extras);
  if (ass) await fs.writeFile(path.join(a.workDir, "subs.ass"), ass, "utf8");
  const source = tpl.motion === "none" ? null : a.sourceSize === undefined ? await probeSize(a.workDir, a.sourceFile) : a.sourceSize;
  const { filter, out } = buildFinishFilter({
    broll: a.broll, fontsDir: a.fontsDir, ass: !!ass, progress: tpl.progress ? a.duration : 0, titleBand: !!a.title.trim(),
    accent: tpl.accent, grade: tpl.grade, motion: tpl.motion, source, duration: a.duration,
  });
  const args = ["-y", "-i", a.sourceFile];
  for (const b of a.broll) args.push("-i", b.file);
  args.push("-filter_complex", filter, "-map", `[${out}]`);
  if (a.hasAudio) args.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "160k");
  args.push("-t", a.duration.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart", a.outFile);
  await execFileAsync("ffmpeg", args, { cwd: a.workDir, maxBuffer: 32 * 1024 * 1024, timeout: 300_000 });
}
