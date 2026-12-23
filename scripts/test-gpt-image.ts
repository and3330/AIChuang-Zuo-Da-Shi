// GPT Image 文字生圖測試：npx tsx scripts/test-gpt-image.ts
import assert from "node:assert/strict";
import { imageCost, textToImageCost, isLargeImageSize, GPT_IMAGE_COST, GPT_IMAGE_2K_COST, TEXT_IMAGE_COST, IMAGE_COST } from "../shared/pricing";
import { IMAGE_RATIOS } from "../shared/imageSizes";
// costs.ts 會載入資料庫模組；給一個不會真的連線的網址（測試不碰資料庫）。
process.env.DATABASE_URL ||= "postgres://test:test@127.0.0.1:1/test";
const { toGptSize, ATLAS_GPT_T2I_MODEL } = await import("../server/atlasProvider");
const { estimateUsd } = await import("../server/costs");

// 尺寸：比例優先，最大 2K
assert.equal(toGptSize("2048x2048"), "2048x2048");
assert.equal(toGptSize("1:1"), "2048x2048");
assert.equal(toGptSize("1024x1024"), "1024x1024");
assert.equal(toGptSize("2560x1440"), "2048x1152");
assert.equal(toGptSize("1440x2560"), "1152x2048");
assert.equal(toGptSize("4096x4096"), "2048x2048");
assert.equal(toGptSize("1024x1536"), "1024x1536");
assert.equal(toGptSize(null), "2048x2048");

// 價格：一般區文字生圖 Seedream 3（不分尺寸）、GPT 1K／1.5K 3、2K 5，去浮水印 +1
for (const r of IMAGE_RATIOS) {
  assert.equal(isLargeImageSize(`${r.sizes["2k"][0]}x${r.sizes["2k"][1]}`), true, r.id);
  assert.equal(isLargeImageSize(`${r.sizes["1.5k"][0]}x${r.sizes["1.5k"][1]}`), false, r.id);
  assert.equal(isLargeImageSize(`${r.sizes["1k"][0]}x${r.sizes["1k"][1]}`), false, r.id);
}
assert.equal(isLargeImageSize(null), true);
assert.equal(isLargeImageSize("1:1"), true);
assert.equal(TEXT_IMAGE_COST, 3);
assert.equal(textToImageCost(true, false, "seedream", "2048x2048"), 3);
assert.equal(textToImageCost(false, false, "seedream", "1024x1024"), 4);
assert.equal(textToImageCost(true, false, "gpt", "1024x1024"), GPT_IMAGE_COST);
assert.equal(textToImageCost(true, false, "gpt", "1536x1536"), 3);
assert.equal(textToImageCost(true, false, "gpt", "2048x2048"), GPT_IMAGE_2K_COST);
assert.equal(textToImageCost(false, false, "gpt", "2048x2048"), 6);
assert.equal(textToImageCost(true, false, "gpt"), 5);
// Gemini 跟 GPT 同一套價格；尺寸對應到比例與 1k／2k
assert.equal(textToImageCost(true, false, "gemini", "1024x1024"), 3);
assert.equal(textToImageCost(true, false, "gemini", "2048x2048"), 5);
assert.equal(textToImageCost(false, false, "gemini", "2048x2048"), 6);
{
  const { toGeminiShape, ATLAS_GEMINI_T2I_MODEL } = await import("../server/atlasProvider");
  assert.deepEqual(toGeminiShape("1024x1024"), { aspect_ratio: "1:1", resolution: "1k" });
  assert.deepEqual(toGeminiShape("2048x1152"), { aspect_ratio: "16:9", resolution: "1k" });
  assert.deepEqual(toGeminiShape("1152x2048"), { aspect_ratio: "9:16", resolution: "1k" });
  assert.equal(toGeminiShape("2048x2048").resolution, "2k");
  const usd = estimateUsd({ kind: "image", model: ATLAS_GEMINI_T2I_MODEL, images: 1, inputImages: 0 });
  assert.equal(usd, 0.04875);
  assert.ok((3 * 0.92) / (0.03675 * 32) >= 1.5 && (5 * 0.92) / (usd * 32) >= 1.5);
}
// 黃金專區文字生圖、圖片編輯等不變
assert.equal(textToImageCost(true, true, "seedream", "1024x1024"), IMAGE_COST);
assert.equal(textToImageCost(false, true), IMAGE_COST + 3);
assert.equal(imageCost(true), 5);
assert.equal(imageCost(false), 6);

// 利潤（匯率 32、扣 8% 手續費）：只擋賠錢（低於 1.5 倍），印出倍數
const cost = estimateUsd({ kind: "image", model: ATLAS_GPT_T2I_MODEL, images: 1, inputImages: 0 });
assert.equal(cost, 0.061);
const m = (credits: number, usd: number) => (credits * 0.92) / (usd * 32);
const gpt2k = m(GPT_IMAGE_2K_COST, cost), gpt1k = m(GPT_IMAGE_COST, 0.0315), sd = m(TEXT_IMAGE_COST, 0.028);
for (const x of [gpt2k, gpt1k, sd]) assert.ok(x >= 1.5, `margin ${x.toFixed(2)}`);
console.log(`test-gpt-image: all good (Seedream ${sd.toFixed(2)}x, GPT 1K ${gpt1k.toFixed(2)}x, GPT 2K ${gpt2k.toFixed(2)}x)`);
