// 成片：切字幕、時間、配圖時段、計價，以及（有 ffmpeg 時）真的合成一支看規格。
// 跑法：npx tsx scripts/test-finished-video.ts [工作資料夾，裡面有 src.mp4 b0.jpg b1.jpg]
import assert from "node:assert/strict";
import path from "node:path";
import { FINISH_STYLES, brollWindows, cleanFinishLabel, cleanFinishTitle, finishCost, finishTemplate, isFinishStyle, placeFinishPoints, placeFinishQuote, speechSpansFromSilence, splitSubtitleLines, timeSubtitleLines, timeSubtitleLinesOnSpeech, titleChunks } from "../shared/finishedVideo";
import { buildFinishAss, buildFinishFilter, composeFinishedVideo, fitBox } from "../server/finishedVideoComposer";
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

  // ── 範本（2026-12-27）：八個範本、人名條、重點、金句、調色與鏡頭動態 ──
  assert.equal(FINISH_STYLES.length, 8);
  assert.equal(new Set(FINISH_STYLES.map(s => s.id)).size, 8);
  assert.ok(isFinishStyle("hook") && isFinishStyle("interview") && !isFinishStyle("nope"));
  assert.equal(finishTemplate(undefined).id, "variety");
  assert.equal(cleanFinishLabel("  王{小}美\n老闆  ", 10), "王 小 美 老闆");
  assert.equal(cleanFinishLabel(123, 10), "");
  assert.deepEqual(titleChunks("招牌牛肉麵開賣"), ["招牌牛", "肉麵開", "賣"]);
  assert.deepEqual(titleChunks("Big sale today"), ["Big", " sale", " today"]);
  assert.deepEqual(titleChunks(""), []);
  {
    const ls = timeSubtitleLines(["一一一一", "二二二二", "三三三三", "四四四四", "五五五五"], 10);
    // 行號不對、倒退、重複、空字的都丟掉；最多五個。
    const pts = placeFinishPoints([{ line: 2, text: "第一點" }, { line: 2, text: "重複" }, { line: 1, text: "倒退" }, { line: 9, text: "超出" }, { line: 4, text: "" }, { line: 4, text: "第二點{\\b1}太長太長太長太長" }], ls, 10, "next");
    assert.equal(pts.length, 2);
    assert.equal(pts[0].text, "第一點"); assert.ok(Math.abs(pts[0].start - ls[1].start) < 1e-6);
    assert.ok(Math.abs(pts[0].end - (ls[3].start - 0.05)) < 1e-6, "留到下一個重點出現");
    assert.ok(Array.from(pts[1].text).length <= 10 && !/[{}\\]/.test(pts[1].text), pts[1].text);
    assert.ok(pts[1].end <= 10);
    const tags = placeFinishPoints([{ line: 1, text: "賣點" }], ls, 10, 3.5);
    assert.ok(Math.abs(tags[0].end - tags[0].start - 3.45) < 1e-6, "標籤最多留三秒半");
    assert.deepEqual(placeFinishPoints("亂給", ls, 10, "next"), []);
    assert.deepEqual(placeFinishPoints([{ line: 1, text: "x" }], [], 10, "next"), []);
    // 金句一定要是講稿裡有的話。
    const script = "大家好。這碗麵，有家的味道！歡迎來坐坐";
    const q = placeFinishQuote({ line: 2, text: "「這碗麵有家的味道」" }, ls, 10, script)!;
    assert.equal(q.text, "這碗麵有家的味道"); assert.ok(q.end - q.start >= 2.5 && q.end < 10);
    assert.equal(placeFinishQuote({ line: 2, text: "全世界最好吃的麵" }, ls, 10, script), null, "AI 自己編的句子不放");
    assert.equal(placeFinishQuote({ line: 99, text: "這碗麵有家的味道" }, ls, 10, script), null);
    assert.equal(placeFinishQuote(null, ls, 10, script), null);
    const late = placeFinishQuote({ line: 5, text: "歡迎來坐坐" }, ls, 10, script)!;
    assert.ok(late.start <= 7.2 + 1e-6, "片尾才說的金句提早出現");
  }
  {
    const ls = timeSubtitleLines(["今天 3 折", "只到星期五"], 8);
    const hook = buildFinishAss("招牌開賣", ls, 8, "hook")!;
    assert.ok(hook.includes("\\an5\\pos(540,845)\\fs190") && hook.includes(",0:00:02.20,"), "首秒大標題：先放大在中間，再回到上方");
    assert.ok(buildFinishAss("招牌開賣", ls, 3, "hook")!.includes("\\alpha&HFF&"), "太短的影片不做大標題，改成逐詞");
    const list = buildFinishAss("三個重點", ls, 8, "list", { points: [{ text: "便宜", start: 1, end: 3 }, { text: "好吃", start: 3, end: 6 }] })!;
    assert.ok(list.includes("\\alpha&HFF&") && list.includes("{\\c&H0035E6A3&}3{"), "逐詞標題、重點字用範本的顏色");
    assert.equal((list.match(/,Box,/g) ?? []).length, 4, "兩個編號＋兩個重點");
    assert.ok(list.includes("\\an9") && /\}1\n/.test(list) && /\}2\n/.test(list));
    const tut = buildFinishAss("", ls, 8, "tutorial", { points: [{ text: "打開設定", start: 1, end: 3 }] })!;
    assert.ok(tut.includes("1｜打開設定") && tut.includes("\\pos(48,26)"), "沒標題時重點貼著上緣");
    assert.ok(buildFinishAss("標題", ls, 8, "product", { points: [{ text: "手工", start: 1, end: 3 }] })!.includes("\\pos(48,276)"), "有標題時重點在標題下面");
    const iv = buildFinishAss("", ls, 8, "interview", { quote: { text: "有家的味道", start: 2, end: 5 }, lower: { name: "王小美", role: "老闆" } })!;
    assert.ok(iv.includes("「{\\c&H00FFFFFF&}有家的味道") && iv.includes("\\move(-520,1296,64,1296") && iv.includes("}王小美") && iv.includes("}老闆"));
    assert.ok(buildFinishAss("", [], 8, "clean", { lower: { name: "王小美", role: "" } })!.includes("\\move(-520,1380"), "只有名字時放低一點");
    assert.equal(buildFinishAss("", [], 8, "clean", { lower: { name: " ", role: "老闆" } }), null, "沒名字就不放人名條");
    assert.ok(!buildFinishAss("x", ls, 8, "interview", { lower: { name: "a{\\b1}", role: "" } })!.includes("{\\b1}"), "名字裡的控制符號要跳脫");
    // 舊的兩個範本輸出不變。
    assert.ok(!buildFinishAss("標題", ls, 8, "variety")!.includes(",Box,,"));
  }
  assert.deepEqual(fitBox({ width: 720, height: 1280 }, 0), { w: 1080, h: 1920 });
  assert.deepEqual(fitBox({ width: 720, height: 1280 }, 250), { w: 938, h: 1670 });
  assert.deepEqual(fitBox({ width: 1920, height: 1080 }, 0), { w: 1080, h: 606 });
  {
    const src = { width: 720, height: 1280 };
    const g = buildFinishFilter({ broll: [], ass: false, grade: "film", motion: "push", source: src, duration: 9 }).filter;
    assert.ok(g.startsWith("[0:v]fps=30,eq=contrast=1.07:saturation=0.88,noise=alls=8:allf=t,split=2") && g.includes("(1+0.06*min(t/9.000,1))") && g.includes("eval=frame"));
    const fl = buildFinishFilter({ broll: [], ass: false, motion: "floatIn", source: src, duration: 9 }).filter;
    assert.ok(fl.includes("fade=t=in:st=0:d=0.35:alpha=1") && fl.includes("if(lt(t,0.38)"));
    const fr = buildFinishFilter({ broll: [], ass: false, motion: "frame", source: src, duration: 9, titleBand: true });
    assert.ok(fr.filter.includes("s=806x1436") && fr.filter.includes("loop=loop=-1:size=1") && fr.filter.includes("[fgs][mask]alphamerge[fg]") && fr.filter.includes("sin(2*PI*t/4.1)"));
    assert.equal(fr.out, "v0");
    // 量不到來源大小：動態不做，其他照常。
    assert.ok(buildFinishFilter({ broll: [], ass: false, motion: "frame", source: null }).filter.includes("scale=1080:1920:force_original_aspect_ratio=decrease[fg]"));
    assert.ok(buildFinishFilter({ broll: [], ass: false, progress: 9, accent: "#38BDF8" }).filter.includes("color=c=0x38BDF8:s=1080x12"));
    assert.ok(buildFinishFilter({ broll: [], ass: false, grade: "none" }).filter.startsWith("[0:v]fps=30,split=2"));
  }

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
