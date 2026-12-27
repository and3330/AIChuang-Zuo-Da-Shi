// 手機把字放大時的保護（client/src/lib/textZoom.ts）：超過上限才調整，調整後字剛好落在上限。
import assert from "node:assert/strict";
import { TEXT_ZOOM_CAP, rootPercentForTextZoom } from "../client/src/lib/textZoom";

assert.equal(rootPercentForTextZoom(1), 100, "沒放大不動");
assert.equal(rootPercentForTextZoom(1.3), 100, "上限以內不動");
assert.equal(rootPercentForTextZoom(TEXT_ZOOM_CAP), 100, "剛好在上限不動");
assert.equal(rootPercentForTextZoom(2), 70, "放大 2 倍：根字級 70%，字是原本的 1.4 倍");
for (const z of [1.5, 1.7, 2, 2.5, 3]) {
  const shown = (rootPercentForTextZoom(z) / 100) * z;
  assert.ok(Math.abs(shown - TEXT_ZOOM_CAP) < 0.01, `放大 ${z} 倍後字應該是 ${TEXT_ZOOM_CAP} 倍，實際 ${shown}`);
}
assert.equal(rootPercentForTextZoom(NaN), 100, "量不到就不動");
assert.equal(rootPercentForTextZoom(0), 100);
console.log("text zoom: all good");
