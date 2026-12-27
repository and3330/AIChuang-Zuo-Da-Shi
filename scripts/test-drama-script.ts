// npx tsx --tsconfig tsconfig.json scripts/test-drama-script.ts
// 漫劇腳本：角色參考圖對應 S1／S2、畫風 G1、配音聲線、自檢提醒、前情、下一集、故事大綱。不呼叫任何 AI。
import assert from "node:assert/strict";
import { parseDramaScript, speakerFirst, storySoFarText, parseNextEpisode, parseStoryOutline, parseDramaDirections, extractJson, dramaScriptPrompt } from "../server/dramaScript";
import { dramaSceneVoice, needsDramaVoice, dramaSpeechText, isDramaVoice } from "../shared/dramaVoices";
import { sceneSpeakingNote } from "../shared/dramaMotion";

const raw = {
  intent: "鉤子｜誤會\n故事節拍｜相遇→誤會→和解",
  assets: [
    { id: "S1", name: "小雨", lock: "二十多歲女子，黑色長髮", voice: "Kore" },
    { id: "S2", name: "阿哲", lock: "三十歲男子，短髮西裝", voice: "不存在的聲線" },
    { id: "L1", name: "咖啡店", lock: "木質裝潢的咖啡店" },
    { id: "G1", name: "畫風", lock: "日系動畫，柔和光線" },
  ],
  scenes: [
    { title: "相遇", description: "小雨在咖啡店門口背影", dialogue: "", assetIds: ["S1", "L1"], purpose: "鉤子｜製造疑問", framing: "遠景" },
    { title: "誤會", description: "阿哲看著小雨", dialogue: "妳怎麼在這裡？", emotion: "驚訝", assetIds: ["S2", "S1", "L1"], purpose: "衝突｜誤會", framing: "近景" },
    { title: "獨白", description: "阿哲一個人", dialogue: "算了。", assetIds: ["S2"], purpose: "收尾｜懸念", framing: "特寫" },
  ],
};

// 角色參考圖對應：S1＝A、S2＝B，出場以 assetIds 為準；G1 每幕都有；說話的角色排第一
const s = parseDramaScript(raw, 3, [], { castMapped: true });
assert.equal(s.scenes.length, 3);
assert.deepEqual(s.scenes.map(x => [x.useCharA, x.useCharB]), [[true, false], [true, true], [false, true]]);
assert.ok(s.scenes.every(x => x.locks?.some(l => l.id === "G1")), "every scene carries the style lock");
assert.deepEqual(s.scenes[1].locks?.map(l => l.id), ["S2", "S1", "G1", "L1"]);
assert.equal(s.scenes[1].dialogueEmotion, "驚訝");
assert.equal(s.scenes[0].dialogueEmotion, undefined, "no emotion without a line");
// 聲線：合法的保留，不合法的猜（男性 → 男聲）
// 舊的 Gemini 聲線換成同性別的 ElevenLabs 聲線
assert.equal(s.assets.find(a => a.id === "S1")?.voice, "River");
const v2 = s.assets.find(a => a.id === "S2")?.voice;
assert.ok(isDramaVoice(v2) && ["Charlie", "Brian"].includes(v2!), `guessed male voice, got ${v2}`);

// 沒有角色圖對應時沿用模型給的旗標
const loose = parseDramaScript({ ...raw, scenes: [{ ...raw.scenes[2], useCharA: true }] }, 1);
assert.equal(loose.scenes[0].useCharA, true);

// 系列沿用：模型漏了 G1 與聲線，從前幾集補回
const series = [{ id: "G1", name: "畫風", lock: "日系動畫" }, { id: "S1", name: "小雨", lock: "女子", voice: "Jessica" }];
const s2 = parseDramaScript({ intent: "鉤子｜x", assets: [{ id: "S1", name: "小雨", lock: "女子" }], scenes: [{ description: "a", assetIds: ["S1"] }] }, 1, series, { castMapped: true });
assert.equal(s2.assets.find(a => a.id === "S1")?.voice, "Jessica");
assert.ok(s2.scenes[0].locks?.some(l => l.id === "G1"));

// 自檢提醒
assert.ok(!s.warnings.some(w => w.includes("G1")));
const bad = parseDramaScript({ intent: "", assets: [], scenes: [{ description: "招牌寫著大字", dialogue: "這是一句".padEnd(80, "很長") }] }, 3);
const joined = bad.warnings.join("\n");
for (const k of ["只寫出 1 幕", "鉤子", "G1", "敘事目的", "台詞超過", "文字"]) assert.ok(joined.includes(k), `warning about ${k}: ${joined}`);

// 腳本提示詞：附圖時寫明哪張是 A、B、畫風
const prompt = dramaScriptPrompt({ pitch: "p", count: 3, genre: "愛情", charA: "小雨", charB: "阿哲", cast: { aImages: 2, bImages: 1, styleImages: 1 } } as any);
assert.ok(prompt.includes("第 1–2 張是角色 A") && prompt.includes("第 3 張是角色 B") && prompt.includes("G1"), prompt.slice(0, 600));

// 圖片提示詞不再放台詞原文
assert.ok(!sceneSpeakingNote("妳怎麼在這裡？").includes("妳怎麼在這裡"));
assert.equal(sceneSpeakingNote(""), "");

// 配音：說話的人是第一個 S 鎖定；台詞或聲線改了就要重配
const scene = { dialogue: "妳怎麼在這裡？", locks: s.scenes[1].locks };
const voice = dramaSceneVoice(scene);
assert.equal(voice, v2);
assert.equal(needsDramaVoice(scene), true);
assert.equal(needsDramaVoice({ ...scene, dialogueAudioUrl: "https://x.b-cdn.net/a.mp3", dialogueAudioText: scene.dialogue, dialogueAudioVoice: voice }), false);
assert.equal(needsDramaVoice({ ...scene, dialogueAudioUrl: "https://x.b-cdn.net/a.mp3", dialogueAudioText: "舊台詞", dialogueAudioVoice: voice }), true);
assert.equal(needsDramaVoice({ dialogue: "" }), false);
assert.ok(dramaSpeechText("你好", "生氣").includes("sounding 生氣"));

// 前情：照集數排、帶節拍與台詞，太長時留最近的
const eps = [
  { episodeNumber: 2, title: "第二集", scenes: [{ title: "重逢", purpose: "衝突｜再見面", dialogue: "又是你" }] },
  { episodeNumber: 1, title: "第一集", scenes: [{ title: "相遇", directorIntent: raw.intent, dialogue: "你好" }] },
];
const sofar = storySoFarText(eps);
assert.ok(sofar.indexOf("第 1 集") < sofar.indexOf("第 2 集"));
assert.ok(sofar.includes("相遇→誤會→和解") && sofar.includes("「又是你」"));
const short = storySoFarText(eps, 40);
assert.ok(short.includes("第 2 集") && !short.includes("第 1 集") && short.length <= 40);

// 下一集、方向、故事大綱、JSON 擷取
assert.equal(parseNextEpisode({ title: "t", pitch: "" }), null);
assert.equal(parseNextEpisode({ title: "t", pitch: "p", recap: "r" })?.pitch, "p");
assert.equal(parseDramaDirections({ directions: [{ title: "a", hook: "h" }, {}, { logline: "l" }, { logline: "x" }] }).length, 2);
const outline = parseStoryOutline({ characters: [{ name: "A", description: "d" }, { name: "" }], episodes: [{ pitch: "1" }, { title: "二", pitch: "2" }, { pitch: "3" }] }, 2);
assert.equal(outline.characters.length, 1);
assert.deepEqual(outline.episodes.map(e => e.title), ["第 1 集", "二"]);
assert.equal(extractJson('好的：\n```json\n{"episodes":[1]}\n```', "episodes").episodes[0], 1);
assert.equal(extractJson('前言 {"title":"x","pitch":"y"} 結尾', "pitch").title, "x");
assert.equal(extractJson("沒有 JSON"), null);

// 漫畫（簡單模式）：至少一半的幕要有台詞；進階模式的規則不變（2026-12-25 實測 4 格都沒有台詞）
{
  const base = { pitch: "麵店最後一天", genre: "短劇", charA: "阿嬤", charB: "阿明", count: 4 };
  assert.match(dramaScriptPrompt({ ...base, comic: true }), /4 幕裡至少 2 幕要有台詞/);
  assert.doesNotMatch(dramaScriptPrompt({ ...base, comic: true }), /最多一半的幕有台詞/);
  assert.match(dramaScriptPrompt(base), /最多一半的幕有台詞/);
}

// 誰在說話：模型把說話的人列在後面時，照 speaker 排到最前面，聲線才不會配錯人。
{
  const known = (id: string) => ["S1", "S2", "L1"].includes(id);
  assert.deepEqual(speakerFirst(["S1", "S2", "L1"], "S2", known), ["S2", "S1", "L1"]);
  assert.deepEqual(speakerFirst(["S1", "L1"], "S2", known), ["S2", "S1", "L1"], "說話的人沒列進畫面時補進去");
  assert.deepEqual(speakerFirst(["S1", "S2"], "", known), ["S1", "S2"]);
  assert.deepEqual(speakerFirst(["S1", "S2"], "S9", known), ["S1", "S2"], "不認識的角色不理");
  assert.deepEqual(speakerFirst(["S1", "S2"], "L1", known), ["S1", "S2"], "場景不會說話");

  const wrongOrder = { ...raw, scenes: [
    { title: "誤會", description: "阿哲看著小雨", dialogue: "妳怎麼在這裡？", speaker: "S2", assetIds: ["S1", "S2", "L1"] },
    { title: "沒台詞", description: "小雨轉身", dialogue: "", speaker: "S2", assetIds: ["S1", "S2"] },
  ] };
  const fixed = parseDramaScript(wrongOrder, 2, [], { castMapped: true });
  assert.equal(fixed.scenes[0].locks?.[0].id, "S2", "說話的角色排第一");
  assert.equal(dramaSceneVoice(fixed.scenes[0]), fixed.assets.find(a => a.id === "S2")?.voice, "配音用說話那個人的聲線");
  assert.equal(fixed.scenes[1].locks?.[0].id, "S1", "沒有台詞時不動順序");
  assert.match(dramaScriptPrompt({ ...({} as any), pitch: "x", genre: "愛情", charA: "a", charB: "b", sceneCount: 4 } as any), /speaker/);
}
console.log("drama script tests passed");
