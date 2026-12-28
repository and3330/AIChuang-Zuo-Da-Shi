// 漫劇「一次生成」的伺服器端：把一段拍好的影片照各幕的秒數切回每一幕（ffmpeg）。
// 規劃與提示詞在 shared/dramaTake.ts；這裡只處理檔案。
import path from "path";
import os from "os";
import { promises as fs } from "fs";
import { snapCuts } from "@shared/dramaTake";
import { downloadVideo, execFileAsync, probeDuration } from "./dramaCompiler";

/** 影片裡畫面突然換掉的時間點（秒）。偵測失敗就回傳空陣列，切點照規劃走。 */
export async function detectCuts(file: string): Promise<number[]> {
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner", "-i", file, "-an", "-vf", "select='gt(scene,0.3)',showinfo", "-f", "null", "-",
    ], { maxBuffer: 16 * 1024 * 1024, timeout: 120_000 });
    const cuts: number[] = [];
    const re = /pts_time:([0-9.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(String(stderr)))) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t > 0) cuts.push(t);
    }
    return cuts;
  } catch (e: any) {
    console.warn(`[DramaTake] cut detection skipped: ${e?.message?.slice(0, 120)}`);
    return [];
  }
}

/**
 * 下載一段影片，切成 seconds.length 個檔案（每一幕一個）。切點優先對到實際換鏡頭的位置。
 * 重新編碼，切點才會準；回傳每一幕的檔案內容。
 */
export async function splitTake(videoUrl: string, seconds: number[]): Promise<Buffer[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "drama-take-"));
  try {
    const source = path.join(dir, "take.mp4");
    await downloadVideo(videoUrl, source);
    return await splitFile(source, seconds, dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 把本機的一支影片切成 seconds.length 個檔案（寫在 dir 裡），回傳每個檔案的內容。 */
export async function splitFile(source: string, seconds: number[], dir: string): Promise<Buffer[]> {
  {
    const planned = seconds.reduce((t, s) => t + s, 0);
    const total = (await probeDuration(source)) ?? planned;
    // 實際長度和規劃差一點：切點照比例調整
    const scale = total / planned;
    const boundaries: number[] = [];
    let at = 0;
    for (let k = 0; k < seconds.length - 1; k++) { at += seconds[k]; boundaries.push(at * scale); }
    const cuts = snapCuts(boundaries, await detectCuts(source), total);
    const edges = [0, ...cuts, total];
    const parts: Buffer[] = [];
    for (let k = 0; k < seconds.length; k++) {
      const out = path.join(dir, `part_${k}.mp4`);
      const length = Math.max(0.5, edges[k + 1] - edges[k]);
      await execFileAsync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error", "-ss", edges[k].toFixed(3), "-i", source, "-t", length.toFixed(3),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out,
      ], { maxBuffer: 16 * 1024 * 1024, timeout: 180_000 });
      const buf = await fs.readFile(out);
      if (buf.length < 1000) throw new Error("切出來的影片是空的");
      parts.push(buf);
    }
    return parts;
  }
}
