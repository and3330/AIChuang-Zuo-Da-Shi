// 語音輸入的純函式：語言對應、接字、錯誤分類。
import assert from "node:assert/strict";
import { joinSpoken, voiceErrorKind, voiceLang } from "../client/src/hooks/use-voice-input";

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
assert.equal(voiceErrorKind("not-allowed"), "denied");
assert.equal(voiceErrorKind("service-not-allowed"), "denied");
assert.equal(voiceErrorKind("no-speech"), "silent");
assert.equal(voiceErrorKind("aborted"), null);
assert.equal(voiceErrorKind("network"), "failed");
console.log("test-voice-input: all good");
