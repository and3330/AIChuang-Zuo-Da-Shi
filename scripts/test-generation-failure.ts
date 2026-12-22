// 生成失敗原因分類測試：npx tsx scripts/test-generation-failure.ts
import assert from "node:assert/strict";
import {
  failureKind, worstFailure, fourViewFailureMessage,
  FOUR_VIEW_COPYRIGHT, FOUR_VIEW_COPYRIGHT_REFUNDED, FOUR_VIEW_CONTENT_REFUNDED, FOUR_VIEW_FAILED_REFUNDED,
} from "../server/generationFailure";

// 2026-12-22 正式站真的出現過的錯誤
const real = "AtlasCloud 任務失敗：Input may be related to copyright restrictions and was blocked by the provider policy.";
assert.equal(failureKind(real), "copyright");
assert.equal(failureKind("InputImageSensitiveContentDetected"), "content");
assert.equal(failureKind("Output may contain sensitive content"), "content");
assert.equal(failureKind("blocked by content policy"), "content");
assert.equal(failureKind("AtlasCloud 任務輪詢逾時 (last status: processing)"), "timeout");
assert.equal(failureKind("fetch failed"), "other");
assert.equal(failureKind(null), "other");

assert.equal(worstFailure(["fetch failed", real, "timeout"]), "copyright");
assert.equal(worstFailure(["timeout", "sensitive"]), "content");
assert.equal(worstFailure([]), "other");

assert.equal(fourViewFailureMessage("copyright", "x", true), FOUR_VIEW_COPYRIGHT_REFUNDED);
assert.equal(fourViewFailureMessage("copyright", "x", false), FOUR_VIEW_COPYRIGHT);
assert.equal(fourViewFailureMessage("content", "x", true), FOUR_VIEW_CONTENT_REFUNDED);
assert.equal(fourViewFailureMessage("timeout", FOUR_VIEW_FAILED_REFUNDED, true), FOUR_VIEW_FAILED_REFUNDED);
assert.equal(fourViewFailureMessage("other", "全部視圖生成失敗", false), "全部視圖生成失敗");
// 給用戶看的說明不能帶供應商原文
for (const m of [FOUR_VIEW_COPYRIGHT, FOUR_VIEW_COPYRIGHT_REFUNDED, FOUR_VIEW_CONTENT_REFUNDED]) assert.ok(!/atlas|provider|policy/i.test(m));

console.log("test-generation-failure: all good");
