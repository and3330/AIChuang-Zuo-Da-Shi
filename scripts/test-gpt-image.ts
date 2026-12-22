// GPT Image 文字生圖測試：npx tsx scripts/test-gpt-image.ts
import assert from "node:assert/strict";
import { imageCost, GPT_IMAGE_COST, IMAGE_COST } from "../shared/pricing";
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

// 價格
assert.equal(imageCost(true, false, "gpt"), GPT_IMAGE_COST);
assert.equal(imageCost(false, false, "gpt"), GPT_IMAGE_COST + 1);
assert.equal(imageCost(true), IMAGE_COST);
assert.equal(imageCost(true, false, "seedream"), IMAGE_COST);

// 利潤（匯率 32、扣 8% 手續費）：老闆 2026-12-22 定 5 積分，2K 低於 2.5 倍原則是已知決定；
// 這裡只擋「賠錢」（低於 1.5 倍），並印出 1024 級與 2K 的倍數。
const cost = estimateUsd({ kind: "image", model: ATLAS_GPT_T2I_MODEL, images: 1, inputImages: 0 });
assert.equal(cost, 0.061);
const margin = (GPT_IMAGE_COST * 0.92) / (cost * 32);
const margin1k = (GPT_IMAGE_COST * 0.92) / (0.0315 * 32);
assert.ok(margin >= 1.5, `margin ${margin.toFixed(2)}`);
console.log(`test-gpt-image: all good (margin ${margin1k.toFixed(2)}x at 1024, ${margin.toFixed(2)}x at 2K)`);
