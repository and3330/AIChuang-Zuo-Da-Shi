// 只重做失敗的那幾張：補回原本的位置、張數重新算。
//   npx tsx scripts/test-batch-retry.ts
import assert from "node:assert/strict";
import { mergeRetries } from "../client/src/hooks/use-batch-retry";

type Row = { id: string; status: string; prompt: string };
const row = (id: string, status: string): Row => ({ id, status, prompt: `p-${id}` });
const batch = { batchId: "b1", generations: [row("a", "completed"), row("b", "failed"), row("c", "failed")], totalCount: 3, completedCount: 1, failedCount: 2 };

assert.equal(mergeRetries(undefined, {}), undefined);

// 沒有重做過：照原樣。
const same = mergeRetries(batch, {})!;
assert.deepEqual(same.generations.map(g => g.id), ["a", "b", "c"]);
assert.deepEqual([same.completedCount, same.failedCount, same.totalCount], [1, 2, 3]);

// 重做中：那兩格變成處理中，整組還沒做完。
const running = mergeRetries(batch, { b: row("b2", "pending"), c: row("c2", "pending") })!;
assert.deepEqual(running.generations.map(g => g.id), ["a", "b2", "c2"]);
assert.ok(running.completedCount + running.failedCount < running.totalCount, "重做中不算做完");

// 重做完：一張成功、一張又失敗；位置不變，做好的那一張沒被動到。
const done = mergeRetries(batch, { b: row("b2", "completed"), c: row("c2", "failed") })!;
assert.deepEqual(done.generations.map(g => `${g.id}:${g.status}`), ["a:completed", "b2:completed", "c2:failed"]);
assert.deepEqual([done.completedCount, done.failedCount, done.totalCount], [2, 1, 3]);
assert.equal(done.batchId, "b1");
assert.equal(batch.generations[1].id, "b", "原本的資料不能被改到");

console.log("batch retry: all good");
