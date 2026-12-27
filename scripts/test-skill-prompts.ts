// 第四批：把公司的寫法用進提示詞（不連 AI、不連資料庫）。
//   影片提示詞優化不再叫 AI 加空話、改圖有自己的寫法、給客人看的字去 AI 腔、商品帶貨圖照銷售路徑排。
//   npx tsx scripts/test-skill-prompts.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { videoEnhanceInstruction, VIDEO_BUZZWORDS } from "../server/videoPromptRules";
import { DE_AI_NOTE, scrubAiTells } from "../server/deAi";
import { ENHANCE_KINDS } from "../server/enhancePrompt";
import { PRODUCT_SALES_PATH, productSalesRoles } from "../server/photoset";

// ── 影片提示詞優化 ──
for (const step of ["ai", "claude"] as const) for (const mode of ["text-to-video", "image-to-video"] as const) {
  const text = videoEnhanceInstruction(step, mode);
  assert.ok(text.length > 200, `${step}/${mode} 要有內容`);
  assert.ok(!/Add quality (keywords|descriptors)/i.test(text), "不可以再叫 AI 加畫質關鍵字");
  if (step === "ai") for (const w of VIDEO_BUZZWORDS) assert.ok(!text.toLowerCase().includes(w.toLowerCase()), `中文那一步不該出現 ${w}`);
  else assert.ok(/No subjective adjectives.*no quality or style filler/s.test(text), "英文那一步要明講不用空話");
}
assert.ok(videoEnhanceInstruction("ai", "image-to-video").includes("不要重新描述畫面"), "讓照片動起來：不重述照片內容");
assert.ok(videoEnhanceInstruction("claude", "image-to-video").includes("Do not invent anything that is not in the image"));
assert.ok(videoEnhanceInstruction("ai", "text-to-video").includes("一個主要動作"));
assert.notEqual(videoEnhanceInstruction("claude", "text-to-video"), videoEnhanceInstruction("claude", "image-to-video"));

// ── 去 AI 腔 ──
assert.ok(DE_AI_NOTE.includes("不要開場套話") && DE_AI_NOTE.includes("一律不寫"));
assert.equal(scrubAiTells("好的，這款保溫杯早上裝的熱茶，下午還是熱的。"), "這款保溫杯早上裝的熱茶，下午還是熱的。");
assert.equal(scrubAiTells("以下是為您整理的賣點：輕、好握、不漏。"), "輕、好握、不漏。");
assert.equal(scrubAiTells("早上倒的茶到下午還燙口。希望這對你有幫助！"), "早上倒的茶到下午還燙口。");
assert.equal(scrubAiTells("我每天帶著它——通勤、開會、健身都用"), "我每天帶著它，通勤、開會、健身都用");
assert.equal(scrubAiTells("這支視頻的信息量很大，屏幕前的你記得存"), "這支影片的資訊量很大，螢幕前的你記得存");
assert.equal(scrubAiTells("原價 1,280 元，現在 999 元，只到 12/31。"), "原價 1,280 元，現在 999 元，只到 12/31。", "數字、價格、日期不能動");
assert.equal(scrubAiTells("  三天瘦兩公斤？我沒有。  "), "三天瘦兩公斤？我沒有。");
assert.equal(scrubAiTells(""), "");

// ── 改圖有自己的強化寫法 ──
assert.ok((ENHANCE_KINDS as readonly string[]).includes("edit"));
const enhance = readFileSync(new URL("../server/enhancePrompt.ts", import.meta.url), "utf8");
assert.ok(enhance.includes("改完之後整張圖看起來的樣子") && enhance.includes("保持不變"), "改圖要寫改完的樣子與不能動的地方");
assert.ok(enhance.includes("${DE_AI_NOTE}"), "賣點與字幕要帶去 AI 腔規則");
const home = readFileSync(new URL("../client/src/pages/home.tsx", import.meta.url), "utf8");
assert.ok(home.includes('kind="edit" testId="enhance-edit-prompt"'), "首頁改圖要用改圖的強化寫法");

// ── 商品帶貨圖的銷售路徑 ──
assert.deepEqual(PRODUCT_SALES_PATH.map(p => p.role), ["吸引", "共鳴", "價值", "功能", "細節", "購買理由"]);
assert.deepEqual(productSalesRoles(6), ["吸引", "共鳴", "價值", "功能", "細節", "購買理由"]);
assert.deepEqual(productSalesRoles(1), ["吸引"]);
assert.deepEqual(productSalesRoles(3), ["吸引", "功能", "細節"]);
assert.deepEqual(productSalesRoles(4), ["吸引", "共鳴", "功能", "細節"]);
const eight = productSalesRoles(8);
assert.equal(eight.length, 8);
assert.equal(eight[0], "吸引");
assert.equal(eight[7], "購買理由", "多拍的放在收尾之前");
for (let n = 1; n <= 12; n++) assert.equal(productSalesRoles(n).length, n);
const photoset = readFileSync(new URL("../server/photoset.ts", import.meta.url), "utf8");
assert.ok(photoset.includes("${productSalesBlock(req.count)}"), "商品規劃要帶銷售路徑");
assert.ok((photoset.match(/\$\{DE_AI_NOTE\}/g) ?? []).length >= 2, "商品與 UGC 的貼文都要帶去 AI 腔規則");

// ── 原始碼守門：舊的空話不可以回來；公司的寫法只在伺服器，不進前端 ──
const routes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
assert.ok(routes.includes("videoEnhanceInstruction("));
assert.ok(!/cinematic, 4K|cinematic, smooth motion/.test(routes), "舊的影片優化提示詞要拿掉");
assert.ok(readFileSync(new URL("../server/aiChat.ts", import.meta.url), "utf8").includes("${DE_AI_NOTE}"), "AI+ 的回覆要帶去 AI 腔規則");
for (const f of ["client/src/pages/home.tsx", "client/src/pages/product.tsx", "client/src/components/EnhancePromptButton.tsx"]) {
  const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.ok(!src.includes("deAi") && !src.includes("videoPromptRules"), `${f} 不可以引用伺服器的提示詞規則`);
}

console.log("test-skill-prompts: ok");
