// 漫劇「一次生成」：把相連的幾幕合成一段，影片模型一次拍完（一段最長 TAKE_MAX_SECONDS 秒），
// 拍好再照各幕的秒數切回每一幕。整集 30 秒內就是一段；更長就切成最少的段數，每段長度盡量平均。
// 這裡只做規劃和組文字，不呼叫任何服務。
import { DRAMA_SECONDS, cameraMovementZh, isMultiShotPrompt, type MotionScene } from "./dramaMotion";

/** 一段最長幾秒（WAN 3.0 一次生成的上限）。 */
export const TAKE_MAX_SECONDS = DRAMA_SECONDS.max;

type TakeScene = MotionScene & { videoPrompt?: string | null };

/**
 * 把要做動畫的幕（targets，由小到大的索引）分成幾段。相連的幕才會放在同一段；
 * 已經是「一幕多鏡頭」的幕（長鏡頭模式）自己一段。回傳每一段包含的索引。
 */
export function planTakes(scenes: TakeScene[], targets: number[], secondsOf: (i: number) => number, max: number = TAKE_MAX_SECONDS): number[][] {
  const takes: number[][] = [];
  let run: number[] = [];
  const flush = () => { if (run.length) takes.push(...splitRun(run, secondsOf, max)); run = []; };
  for (const i of targets) {
    const alone = isMultiShotPrompt(scenes[i]?.videoPrompt) || secondsOf(i) >= max;
    if (alone) { flush(); takes.push([i]); continue; }
    if (run.length && run[run.length - 1] !== i - 1) flush();
    run.push(i);
  }
  flush();
  return takes;
}

/** 一串相連的幕：切成最少段數（每段不超過 max 秒），並讓最長的那一段盡量短。 */
function splitRun(run: number[], secondsOf: (i: number) => number, max: number): number[][] {
  const secs = run.map(secondsOf);
  let groups = 1;
  let sum = 0;
  for (const s of secs) {
    if (sum + s > max && sum > 0) { groups += 1; sum = 0; }
    sum += s;
  }
  if (groups === 1) return [run];
  // best[g][n]：前 n 幕分成 g 段時，最長那一段的秒數；cut 記下最後一段從哪裡開始
  const n = secs.length;
  const prefix = [0];
  for (const s of secs) prefix.push(prefix[prefix.length - 1] + s);
  const best: number[][] = Array.from({ length: groups + 1 }, () => Array(n + 1).fill(Infinity));
  const cut: number[][] = Array.from({ length: groups + 1 }, () => Array(n + 1).fill(0));
  best[0][0] = 0;
  for (let g = 1; g <= groups; g++) {
    for (let end = g; end <= n; end++) {
      for (let start = g - 1; start < end; start++) {
        const longest = Math.max(best[g - 1][start], prefix[end] - prefix[start]);
        if (longest < best[g][end]) { best[g][end] = longest; cut[g][end] = start; }
      }
    }
  }
  const out: number[][] = [];
  let end = n;
  for (let g = groups; g >= 1; g--) {
    const start = cut[g][end];
    out.unshift(run.slice(start, end));
    end = start;
  }
  return out;
}

/** 句子太長就收在最後一個標點，免得一段提示詞塞不下。 */
function brief(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, " ");
  if (t.length <= max) return t.replace(/[，。、；,.;\s]+$/, "");
  const head = t.slice(0, max);
  const stop = Math.max(head.lastIndexOf("。"), head.lastIndexOf("，"), head.lastIndexOf("；"));
  return (stop > max * 0.5 ? head.slice(0, stop) : head).replace(/[，。、；,.;\s]+$/, "");
}

const TAKE_GUARD = "依序拍完以上鏡頭，鏡頭之間直接切換；每個角色的臉、髮型與服裝全程照固定外觀，畫風、色調與光線前後一致，畫面乾淨、只有人物與場景。";
const TAKE_PROMPT_BUDGET = 1400;

/**
 * 一段（多幕）的動態提示詞：先寫一次角色與畫風的固定外觀，再依序列出每個鏡頭的秒數、景別、畫面與運鏡。
 * 第一幕的分鏡圖就是影片的第一格。台詞不寫進去（配音另外疊上），只提示說話的人要開口。
 */
export function takePrompt(scenes: TakeScene[], seconds: number[]): string {
  const seen = new Set<string>();
  const cast: string[] = [];
  let style = "";
  for (const s of scenes) {
    for (const l of s.locks ?? []) {
      const lock = l?.lock?.trim();
      if (!lock || !l.id || seen.has(l.id)) continue;
      seen.add(l.id);
      if (l.id === "G1") style = lock;
      else if (l.id[0] === "S") cast.push(`${l.name?.trim() || l.id}：${lock}`);
    }
  }
  const head = `${style ? `畫風：${style}。` : ""}${cast.length ? `角色固定外觀：${cast.join("；")}。` : ""}`;
  const each = Math.max(40, Math.min(140, Math.floor((TAKE_PROMPT_BUDGET - head.length) / Math.max(1, scenes.length)) - 30));
  let at = 0;
  const shots = scenes.map((s, i) => {
    const from = at;
    at += seconds[i];
    const shot = [s.framing?.trim(), s.angle?.trim()].filter(Boolean).join("・");
    const camera = cameraMovementZh(s.cameraMovement) || "固定鏡頭";
    const speaking = s.dialogue?.trim() ? "，說話的人開口說話、口型自然" : "";
    return `鏡頭${i + 1}（${from}-${at}秒）${shot ? `${shot}，` : ""}${brief(s.description ?? "", each)}${speaking}，鏡頭${camera}。`;
  });
  return `${head}${shots.join("")}${TAKE_GUARD}`;
}

/**
 * 把規劃好的切點（秒）對到影片裡實際換鏡頭的位置：tolerance 秒內有偵測到換鏡頭就用它，沒有就照規劃。
 * 每一幕至少留 minLength 秒。
 */
export function snapCuts(planned: number[], detected: number[], total: number, tolerance = 1.2, minLength = 1.5): number[] {
  const used = new Set<number>();
  const out: number[] = [];
  let prev = 0;
  planned.forEach((p, k) => {
    const nextPlanned = planned[k + 1] ?? total;
    let pick = p;
    let bestGap = tolerance;
    for (const c of detected) {
      const gap = Math.abs(c - p);
      if (used.has(c) || gap > bestGap) continue;
      if (c < prev + minLength || c > nextPlanned - minLength) continue;
      pick = c; bestGap = gap;
    }
    if (pick !== p) used.add(pick);
    // 規劃的切點本身太靠近前一個（前一個被往後挪了）：往後推到最短長度
    if (pick < prev + minLength) pick = Math.min(prev + minLength, total - minLength);
    out.push(pick);
    prev = pick;
  });
  return out;
}

/** 這一幕和下一幕是不是同一段切出來的（接片時中間不用修剪、不用轉場）。 */
export function seamlessAfter(scenes: Array<{ videoTake?: string | null }>, i: number): boolean {
  const id = scenes[i]?.videoTake;
  return !!id && scenes[i + 1]?.videoTake === id;
}
