// 成片：切字幕、時間、配圖時段、計價，以及（有 ffmpeg 時）真的合成一支看規格。
// 跑法：npx tsx scripts/test-finished-video.ts [工作資料夾，裡面有 src.mp4 b0.jpg b1.jpg]
import assert from "node:assert/strict";
import path from "node:path";
import { brollWindows, cleanFinishTitle, finishCost, speechSpansFromSilence, splitSubtitleLines, timeSubtitleLines, timeSubtitleLinesOnSpeech } from "../shared/finishedVideo";
import { buildFinishAss, buildFinishFilter, composeFinishedVideo } from "../server/finishedVideoComposer";
import { execFileAsync, probeDuration } from "../server/dramaCompiler";

async function main() {
  assert.equal(finishCost(0), 5); assert.equal(finishCost(3), 14); assert.equal(finishCost(99), 14); assert.equal(finishCost(-1), 5);
  const lines = splitSubtitleLines("大家好，我是小美，很高興認識你。今天想跟大家介紹我們店裡最受歡迎的招牌牛肉麵！歡迎來坐坐");
  assert.ok(lines.length >= 4);
  assert.ok(lines.every(l => Array.from(l).length <= 14 && !/[，。]$/.test(l)), lines.join("|"));
  assert.equal(lines.join("").replace(/[，。！]/g, ""), "大家好我是小美很高興認識你今天想跟大家介紹我們店裡最受歡迎的招牌牛肉麵歡迎來坐坐");
  const timed = timeSubtitleLines(lines, 9);
  assert.ok(timed[0].start >= 0.1 && timed.at(-1)!.end <= 9);
  for (let i = 1; i < timed.length; i++) assert.ok(timed[i].start >= timed[i - 1].end);
  assert.deepEqual(timeSubtitleLines([], 9), []);

  // 字幕對著說話的時間走：開頭 1 秒空白、中間 2 秒停頓都要跳過。
  {
    const log = "[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 1.0 | silence_duration: 1.0\n[silencedetect @ 0x1] silence_start: 4.0\n[silencedetect @ 0x1] silence_end: 6.0 | silence_duration: 2.0\n[silencedetect @ 0x1] silence_start: 9.5\n";
    const spans = speechSpansFromSilence(log, 10);
    assert.deepEqual(spans, [{ start: 1, end: 4 }, { start: 6, end: 9.5 }]);
    const two = timeSubtitleLinesOnSpeech(["一二三四五六", "七八九十一二三"], 10, spans);
    assert.ok(Math.abs(two[0].start - 1) < 0.01, `第一句從開口的地方開始，不是 0 秒：${two[0].start}`);
    assert.ok(two[0].end <= 4.01, `第一句在停頓前結束：${two[0].end}`);
    assert.ok(two[1].start >= 5.99, `第二句等停頓過了才出現：${two[1].start}`);
    assert.ok(two[1].end <= 9.5 && two[1].end > 9, `第二句在說完時結束：${two[1].end}`);
    assert.ok(two.every((l, i) => l.end > l.start && (i === 0 || l.start >= two[i - 1].end - 0.01)), "字幕不重疊");
    // 偵測不到、或幾乎整支都被當成安靜：退回整支平均攤。
    assert.deepEqual(timeSubtitleLinesOnSpeech(["一二三", "四五六"], 9, []), timeSubtitleLines(["一二三", "四五六"], 9));
    assert.deepEqual(timeSubtitleLinesOnSpeech(["一二三", "四五六"], 9, [{ start: 0, end: 1 }]), timeSubtitleLines(["一二三", "四五六"], 9));
    assert.deepEqual(speechSpansFromSilence("", 9), [{ start: 0, end: 9 }], "沒有任何安靜：整支都在說話");
    assert.deepEqual(speechSpansFromSilence("silence_start: 0\n", 9), [], "整支都安靜");
    assert.deepEqual(timeSubtitleLinesOnSpeech([], 9, spans), []);
  }
  const w = brollWindows(2, 9);
  assert.equal(w.length, 2); assert.ok(w[0].start >= 1.2 && w[1].end < 9 && w[1].start > w[0].end);
  assert.equal(brollWindows(3, 3).length, 0); assert.equal(brollWindows(3, 5).length, 1);
  assert.equal(cleanFinishTitle("  招牌{牛肉}麵\n開賣  "), "招牌 牛肉 麵 開賣");
  assert.equal(Array.from(cleanFinishTitle("一二三四五六七八九十一二三四五六七八九十")).length, 16);
  assert.equal(buildFinishAss("", [], 9), null);
  assert.ok(buildFinishAss("標題", timed, 9, "clean")!.includes("Title,,0,0,0,,標題"));
  const variety = buildFinishAss("標題", timeSubtitleLines(["今天 3 折", "只到「星期五」"], 4), 4)!;
  assert.ok(variety.includes("\\frz3") && variety.includes("{\\c&H0000E6FF&}3{") && variety.includes("{\\c&H0000E6FF&}「星期五」"), variety);
  const pf = buildFinishFilter({ broll: [], ass: false, progress: 9 }).filter;
  assert.ok(pf.includes("[bar]overlay=x='-W+W*t/9.000'") && !pf.includes("drawbox")); // drawbox 在 ffmpeg 6 不會動
  assert.ok(buildFinishFilter({ broll: [], ass: false, titleBand: true }).filter.includes("scale=1080:1670"));
  assert.ok(buildFinishFilter({ broll: [], ass: false }).filter.includes("scale=1080:1920:force_original_aspect_ratio=decrease"));
  const f0 = buildFinishFilter({ broll: [], ass: false });
  assert.equal(f0.out, "v0"); assert.ok(!f0.filter.includes("pip"));
  const f2 = buildFinishFilter({ broll: w.map((x, i) => ({ file: `b${i}.jpg`, ...x })), ass: true, fontsDir: "C:\\fonts" });
  assert.equal(f2.out, "vs"); assert.ok(f2.filter.includes("fontsdir='C\\:/fonts'"));

  const dir = process.argv[2];
  if (dir) {
    const out = "out.mp4";
    await composeFinishedVideo({ workDir: dir, sourceFile: "src.mp4", duration: 9, hasAudio: true, title: "招牌牛肉麵開賣", lines: timed,
      broll: w.map((x, i) => ({ file: `b${i}.jpg`, ...x })), outFile: out });
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "csv=p=0", path.join(dir, out)]);
    assert.ok(stdout.includes("1080,1920"), stdout); assert.ok(stdout.includes("audio"), stdout);
    const d = await probeDuration(path.join(dir, out));
    assert.ok(d && Math.abs(d - 9) < 0.3, String(d));
    console.log("composed", stdout.trim().replace(/\s+/g, " "), d);
  }
  console.log("finished video: all checks passed");
}
main().catch(e => { console.error(e?.stderr?.slice?.(-1500) || e); process.exit(1); });
