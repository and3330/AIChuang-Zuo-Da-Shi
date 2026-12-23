// 作品庫刪除：只能刪自己的、用網址指定哪一張、公開在作品牆的要先下架。
// 跑法：npx tsx scripts/test-vault-delete.ts
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerVaultRoutes, videoPoster } from "../server/vault";

async function main() {
  // 影片封面：只收 https 圖片或本站 /objects/ 路徑。
  const id = (u: string | null | undefined) => u;
  assert.equal(videoPoster("/objects/uploads/abc-123", id), "/objects/uploads/abc-123");
  assert.equal(videoPoster("https://cdn/x/a.JPG?v=1", id), "https://cdn/x/a.JPG?v=1");
  for (const bad of ["/objects/../etc/passwd", "/objects/a b", "http://cdn/a.jpg", "https://cdn/a.mp4", "javascript:alert(1)", "//evil/a.jpg", "", null, 5]) assert.equal(videoPoster(bad, id), undefined, String(bad));
  const images: Record<string, any> = {
    multi: { id: "multi", userId: "u1", status: "completed", bunnyImageUrls: ["https://cdn/a.jpg", "https://cdn/b.jpg"], generatedImageUrls: ["https://p/a", "https://p/b"], bunnyImageUrl: "https://cdn/a.jpg", generatedImageUrl: "https://p/a" },
    single: { id: "single", userId: "u1", status: "completed", bunnyImageUrls: [], generatedImageUrls: [], bunnyImageUrl: "https://cdn/s.jpg", generatedImageUrl: "https://p/s" },
    other: { id: "other", userId: "u2", status: "completed", bunnyImageUrls: ["https://cdn/o.jpg"], generatedImageUrls: [] },
    wall: { id: "wall", userId: "u1", status: "completed", bunnyImageUrls: ["https://cdn/w.jpg"], generatedImageUrls: [] },
  };
  const videos: Record<string, any> = {
    v1: { id: "v1", userId: "u1", status: "completed", bunnyVideoUrl: "https://cdn/v.mp4", type: "digital-human" },
    v2: { id: "v2", userId: "u2", status: "completed", bunnyVideoUrl: "https://cdn/x.mp4" },
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.session = { userId: "u1" }; next(); });
  registerVaultRoutes(app, {
    requireAuth: (_req, _res, next) => next(),
    getUserImageGenerations: async (u) => Object.values(images).filter(g => g.userId === u),
    getUserVideoGenerations: async (u) => Object.values(videos).filter(g => g.userId === u),
    cdnUrl: (u) => u,
    getImageGeneration: async (id) => images[id],
    getVideoGeneration: async (id) => videos[id],
    updateImageGeneration: async (id, up) => { Object.assign(images[id], up); },
    updateVideoGeneration: async (id, up) => { Object.assign(videos[id], up); },
    isOnWall: async (_u, url) => url === "https://cdn/w.jpg",
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const del = (body: unknown) => fetch(`${base}/api/vault/items`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const list = async () => (await (await fetch(`${base}/api/vault?kind=all`)).json()).items as any[];
  try {
    assert.equal((await list()).find(i => i.id === "v1").source, "avatar");

    // 多張的一筆：序號給錯也照網址刪，只少那一張
    assert.equal((await del({ id: "multi:0", url: "https://cdn/b.jpg" })).status, 200);
    assert.deepEqual(images.multi.bunnyImageUrls, ["https://cdn/a.jpg"]);
    assert.deepEqual(images.multi.generatedImageUrls, ["https://p/a"]);
    assert.equal(images.multi.status, "completed");
    assert.equal((await del({ id: "multi:0", url: "https://cdn/a.jpg" })).status, 200);
    assert.equal(images.multi.status, "deleted");
    assert.equal(images.multi.bunnyImageUrl, null);

    assert.equal((await del({ id: "single:0", url: "https://cdn/s.jpg" })).status, 200);
    assert.equal(images.single.status, "deleted");

    // 網址不屬於這筆、別人的作品、已刪過的：都找不到
    assert.equal((await del({ id: "wall:0", url: "https://cdn/nope.jpg" })).status, 404);
    assert.equal((await del({ id: "other:0", url: "https://cdn/o.jpg" })).status, 404);
    assert.equal(images.other.status, "completed");
    assert.equal((await del({ id: "v2", url: "https://cdn/x.mp4" })).status, 404);
    assert.equal((await del({ id: "single:0", url: "https://cdn/s.jpg" })).status, 404);

    // 公開在作品牆的不能刪
    assert.equal((await del({ id: "wall:0", url: "https://cdn/w.jpg" })).status, 409);
    assert.equal(images.wall.status, "completed");

    assert.equal((await del({ id: "v1", url: "https://cdn/v.mp4" })).status, 200);
    assert.equal(videos.v1.status, "deleted");
    assert.equal((await del({ id: "v1" })).status, 400);

    assert.deepEqual((await list()).map(i => i.id), ["wall:0"]);
    console.log("vault delete: all checks passed");
  } finally { server.close(); }
}
main().catch(e => { console.error(e); process.exit(1); });
