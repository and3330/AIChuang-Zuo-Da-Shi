/**
 * UGC 完片後製：把生成好的影片（1 到 3 段）做成可以直接上架的成片。
 *
 *  1. 下載各段影片（只收 Bunny CDN 等允許的網址），統一成 1080×1920、30fps 滿版（放大後置中裁切），接成一支。
 *  1b. 沒有聲音的片段（Kling 做的）可選擇用 Mirelo SFX 看畫面補環境音與動作音效。
 *  2. 旁白：每個鏡頭的 narration 用 ElevenLabs v4（舊聲線為 Gemini）配音，從該鏡頭開始的時間疊上去。人物不對嘴，是畫外音。
 *  3. 配樂：ElevenLabs 純音樂，音量壓低墊在底下。
 *  4. 燒入繁中字幕（libass，與漫劇同一套字型），整體響度標準化。
 *  5. 封面：取鉤子鏡頭的一格，上方加大字標題，輸出 1080×1920 PNG。
 *  6. 品管：量解析度、片長、音量、黑畫面、字幕句數、旁白與配樂是否成功，寫成報告。
 *
 * 生成只走 AtlasCloud；成品與封面轉存 Bunny。不發布到任何平台。
 */
import path from "path";
import os from "os";
import { promises as fs } from "fs";
import { randomUUID } from "crypto";
import type { BunnyStorageService } from "./bunnyStorage";
import { atlasGenerateMusic, atlasGenerateSoundFx, atlasGenerateSpeech } from "./atlasProvider";
import { assertPublicHttpsUrl } from "./ssrfGuard";
import { ensureFont, FONT_DIR, FONT_NAME, downloadVideo, hasAudioStream, probeDuration, execFileAsync } from "./dramaCompiler";
import { speechRequest } from "@shared/dramaVoices";
import { evaluateUgcQa, ugcCoverAss, ugcQaMarkdown, ugcSubtitleAss, type UgcFinishShot, type UgcQaItem } from "@shared/ugcFinish";

export type UgcFinishInput = {
  videoUrls: string[];
  shots: UgcFinishShot[];
  /** Voice id (shared/dramaVoices) for the narration; null = no voiceover. */
  voice: string | null;
  /** The person already speaks in the clips (the video model made voice and lips together): the music sits lower. */
  spoken?: boolean;
  /** Give silent clips (Kling) generated ambience and sound effects. */
  soundFx?: boolean;
  music: { prompt: string } | null;
  coverTitle: string;
  userFolder: string;
  bunny: BunnyStorageService;
  onProgress?: (step: string) => void;
  /** Tests only: sound-effects generator (default: Atlas Mirelo SFX). */
  soundFxGenerate?: (a: { videoUrl: string; seconds: number }) => Promise<string>;
  /** Tests only: how to fetch a clip (default: allow-listed download). */
  download?: (url: string, dest: string) => Promise<void>;
};
export type UgcFinishResult = {
  videoUrl: string; coverUrl: string | null; duration: number;
  qa: UgcQaItem[]; qaMarkdown: string;
  narrationVoiced: number; narrationFailed: number; musicAdded: boolean;
  /** Seconds of silent clips that got generated sound (caller charges/refunds by this). */
  soundFxSeconds: number;
};

const ff = (args: string[], timeout = 300_000) => execFileAsync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { maxBuffer: 32 * 1024 * 1024, timeout });

/** Download a provider (Atlas) audio file; any public https host, redirects refused. */
async function downloadProviderFile(url: string, dest: string): Promise<void> {
  const r = await fetch(assertPublicHttpsUrl(url).toString(), { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`下載音檔失敗 (${r.status})`);
  await fs.writeFile(dest, Buffer.from(await r.arrayBuffer()));
}

async function probeSize(file: string): Promise<{ width: number; height: number }> {
  try {
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", file], { timeout: 15_000 });
    const [w, h] = stdout.trim().split("x").map(Number);
    return { width: w || 0, height: h || 0 };
  } catch { return { width: 0, height: 0 }; }
}

async function measure(file: string): Promise<{ meanVolume: number | null; blackSeconds: number }> {
  let meanVolume: number | null = null;
  let blackSeconds = 0;
  try {
    const { stderr } = await execFileAsync("ffmpeg", ["-hide_banner", "-i", file, "-vf", "blackdetect=d=0.2:pix_th=0.08", "-af", "volumedetect", "-f", "null", "-"], { maxBuffer: 32 * 1024 * 1024, timeout: 180_000 });
    const mv = stderr.match(/mean_volume:\s*(-?[\d.]+) dB/);
    if (mv) meanVolume = parseFloat(mv[1]);
    for (const m of Array.from(stderr.matchAll(/black_duration:([\d.]+)/g))) blackSeconds += parseFloat(m[1]);
  } catch { /* metrics stay unknown */ }
  return { meanVolume, blackSeconds };
}

export async function finishUgcVideo(input: UgcFinishInput): Promise<UgcFinishResult> {
  const work = path.join(os.tmpdir(), `ugc-${randomUUID()}`);
  await fs.mkdir(work, { recursive: true });
  const step = (s: string) => input.onProgress?.(s);
  try {
    await ensureFont();

    // 1. 下載並接成 1080×1920 滿版
    step("下載影片");
    const clips: { file: string; audio: boolean; dur: number }[] = [];
    for (let i = 0; i < input.videoUrls.length; i++) {
      const file = path.join(work, `clip_${i}.mp4`);
      await (input.download ?? downloadVideo)(input.videoUrls[i].split("?")[0], file);
      clips.push({ file, audio: await hasAudioStream(file), dur: (await probeDuration(file)) ?? 5 });
    }
    // 1b. 無聲片段補音效（失敗就維持無聲，呼叫端退積分）
    let soundFxSeconds = 0;
    const silent = input.soundFx ? clips.map((c, i) => ({ c, i })).filter(x => !x.c.audio) : [];
    if (silent.length) {
      step("補環境音效");
      await Promise.all(silent.map(async ({ c, i }) => {
        try {
          const url = await (input.soundFxGenerate ?? atlasGenerateSoundFx)({ videoUrl: input.videoUrls[i].split("?")[0], seconds: c.dur });
          const sfx = path.join(work, `sfx_${i}.audio`);
          await (input.download ? input.download(url, sfx) : downloadProviderFile(url, sfx));
          const out = path.join(work, `clip_${i}_sfx.mp4`);
          await ff(["-i", c.file, "-i", sfx, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", out]);
          if (await hasAudioStream(out)) { c.file = out; c.audio = true; soundFxSeconds += Math.max(1, Math.round(c.dur)); }
        } catch (e: any) {
          console.warn("[UGC finish] sound fx failed:", e?.message?.slice(0, 120));
        }
      }));
    }
    step("統一成 9:16 滿版");
    const parts: string[] = [];
    const filters: string[] = [];
    clips.forEach((c, i) => {
      parts.push("-i", c.file);
      filters.push(`[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30,format=yuv420p[v${i}]`);
      filters.push(c.audio
        ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${c.dur.toFixed(3)}[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=0:${c.dur.toFixed(3)}[a${i}]`);
    });
    filters.push(`${clips.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${clips.length}:v=1:a=1[v][a]`);
    const base = path.join(work, "base.mp4");
    await ff([...parts, "-filter_complex", filters.join(";"), "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k", base]);
    const total = (await probeDuration(base)) ?? clips.reduce((t, c) => t + c.dur, 0);

    // 2. 旁白（失敗的句子跳過，呼叫端退積分）
    const asked = input.voice ? input.shots.filter(s => s.narration?.trim()) : [];
    const voiced: { file: string; at: number }[] = [];
    if (input.voice && asked.length) {
      step("旁白配音");
      for (let k = 0; k < asked.length; k += 3) {
        const batch = await Promise.all(asked.slice(k, k + 3).map(async (s, j) => {
          try {
            const url = await atlasGenerateSpeech(speechRequest(input.voice!, s.narration!, { style: "ugc" }));
            const file = path.join(work, `vo_${k + j}.audio`);
            await downloadProviderFile(url, file);
            return { file, at: Math.max(0, s.start + 0.15) };
          } catch (e: any) {
            console.warn("[UGC finish] narration line failed:", e?.message?.slice(0, 120));
            return null;
          }
        }));
        for (const b of batch) if (b && b.at < total) voiced.push(b);
      }
    }

    // 3. 配樂
    let musicFile: string | null = null;
    if (input.music) {
      step("配樂");
      try {
        // 配樂最長 40 秒（定價以 40 秒算）；片子更長時音樂提早淡出
        const url = await atlasGenerateMusic({ prompt: input.music.prompt, seconds: Math.min(40, total + 1) });
        musicFile = path.join(work, "music.audio");
        await downloadProviderFile(url, musicFile);
      } catch (e: any) {
        console.warn("[UGC finish] music failed:", e?.message?.slice(0, 120));
        musicFile = null;
      }
    }

    // 4. 混音＋燒字幕＋響度
    step("混音與燒字幕");
    const { ass, lines } = ugcSubtitleAss(input.shots, FONT_NAME, total);
    const assPath = path.join(work, "subs.ass");
    await fs.writeFile(assPath, ass, "utf8");
    const inputs = ["-i", base];
    const af: string[] = [`[0:a]volume=${voiced.length ? 0.45 : 1}[bg]`];
    const mixLabels = ["[bg]"];
    voiced.forEach((v, i) => {
      inputs.push("-i", v.file);
      const ms = Math.round(v.at * 1000);
      af.push(`[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=1.7[vo${i}]`);
      mixLabels.push(`[vo${i}]`);
    });
    if (musicFile) {
      inputs.push("-i", musicFile);
      const idx = voiced.length + 1;
      af.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},afade=t=out:st=${Math.max(0, Math.min(total, 40) - 1.5).toFixed(2)}:d=1.5,volume=${voiced.length ? 0.16 : input.spoken ? 0.18 : 0.35}[mu]`);
      mixLabels.push("[mu]");
    }
    af.push(`${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
    // Same quoting as the drama compiler (paths are POSIX on the server).
    // Forward slashes and an escaped drive colon keep Windows paths working too (Linux paths are unchanged).
    const esc = (p: string) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
    const vf = lines > 0 ? `[0:v]ass='${esc(assPath)}':fontsdir='${esc(FONT_DIR)}'[vout]` : `[0:v]null[vout]`;
    const finalPath = path.join(work, "final.mp4");
    await ff([...inputs, "-filter_complex", [vf, ...af].join(";"), "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-t", total.toFixed(3), finalPath], 600_000);

    // 5. 封面：鉤子鏡頭中間的一格＋標題
    step("封面");
    let coverPath: string | null = path.join(work, "cover.png");
    try {
      const hook = input.shots[0];
      const at = hook ? Math.min(total - 0.1, hook.start + Math.min(1.2, hook.seconds / 2)) : 0.5;
      const coverAss = path.join(work, "cover.ass");
      await fs.writeFile(coverAss, ugcCoverAss(input.coverTitle || input.shots[0]?.subtitle || "", FONT_NAME), "utf8");
      const cvf = input.coverTitle.trim() || input.shots[0]?.subtitle?.trim() ? `ass='${esc(coverAss)}':fontsdir='${esc(FONT_DIR)}'` : "null";
      // 用沒燒字幕的版本取格，封面只有標題
      await ff(["-ss", Math.max(0, at).toFixed(2), "-i", base, "-frames:v", "1", "-vf", cvf, coverPath], 60_000);
    } catch (e: any) {
      console.warn("[UGC finish] cover failed:", e?.message?.slice(0, 120));
      coverPath = null;
    }

    // 6. 品管
    step("品管檢查");
    const size = await probeSize(finalPath);
    const duration = (await probeDuration(finalPath)) ?? total;
    const { meanVolume, blackSeconds } = await measure(finalPath);
    const expectedSeconds = Math.round(input.shots.reduce((t, s) => Math.max(t, s.start + s.seconds), 0));
    const qa = evaluateUgcQa({
      width: size.width, height: size.height, duration, hasAudio: await hasAudioStream(finalPath), meanVolume, blackSeconds,
      subtitleLines: lines, narrationAsked: asked.length, narrationVoiced: voiced.length,
      musicAsked: !!input.music, musicAdded: !!musicFile, coverMade: !!coverPath,
    }, { seconds: expectedSeconds, subtitles: input.shots.filter(s => s.subtitle?.trim()).length });

    step("上傳");
    const stamp = `${Date.now()}`;
    const videoUrl = await input.bunny.uploadBuffer(await fs.readFile(finalPath), `users/${input.userFolder}/ugc/ugc_${stamp}.mp4`);
    const coverUrl = coverPath ? await input.bunny.uploadBuffer(await fs.readFile(coverPath), `users/${input.userFolder}/ugc/ugc_${stamp}_cover.png`) : null;
    return {
      videoUrl, coverUrl, duration, qa,
      qaMarkdown: ugcQaMarkdown(qa, { title: input.coverTitle, costCredits: 0 }),
      narrationVoiced: voiced.length, narrationFailed: asked.length - voiced.length, musicAdded: !!musicFile, soundFxSeconds,
    };
  } finally {
    fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
