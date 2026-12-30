// 語音輸入的純函式：語言對應、接字、錯誤分類。
import assert from "node:assert/strict";
import { joinSpoken, voiceErrorKind, voiceLang } from "../client/src/hooks/use-voice-input";
import { speakable, speakChunks } from "../client/src/lib/speak";

assert.equal(voiceLang("zh"), "zh-TW");
assert.equal(voiceLang("zh-TW"), "zh-TW");
assert.equal(voiceLang("zh-CN"), "zh-CN");
assert.equal(voiceLang("en"), "en-US");
assert.equal(voiceLang("ja"), "ja-JP");
assert.equal(voiceLang("vi"), "vi-VN");
assert.equal(joinSpoken("", " 做一張早安圖 ", 100), "做一張早安圖");
assert.equal(joinSpoken("幫我 ", "做動畫", 100), "幫我 做動畫");
assert.equal(joinSpoken("已經打的字", "", 100), "已經打的字");
assert.equal(joinSpoken("abc", "defgh", 5), "abc d");
// 停一下再說：中文接中文用逗號，已經有標點或空格就直接接。
assert.equal(joinSpoken("做一張早安圖", "要有花", 100), "做一張早安圖，要有花");
assert.equal(joinSpoken("做一張早安圖，", "要有花", 100), "做一張早安圖，要有花");
assert.equal(joinSpoken("make a card", "with flowers", 100), "make a card with flowers");
assert.equal(joinSpoken("用 AI", "做圖", 100), "用 AI 做圖");
// 唸出來之前的整理與切句。
assert.equal(speakable("好的 😀 **馬上做**"), "好的 馬上做");
assert.deepEqual(speakChunks("第一句。第二句！第三句"), ["第一句。", "第二句！", "第三句"]);
assert.deepEqual(speakChunks("a".repeat(250), 120).map(s => s.length), [120, 120, 10]);
assert.deepEqual(speakChunks(" 😀 "), []);
assert.equal(voiceErrorKind("not-allowed"), "denied");
assert.equal(voiceErrorKind("service-not-allowed"), "denied");
assert.equal(voiceErrorKind("no-speech"), "silent");
assert.equal(voiceErrorKind("aborted"), null);
assert.equal(voiceErrorKind("network"), "failed");
console.log("test-voice-input: all good");
