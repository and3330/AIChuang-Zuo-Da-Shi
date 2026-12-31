/**
 * 作品庫 (Vault): every finished image and video of the signed-in user in one
 * list, whichever feature produced it (image tools, photo sets, the editor,
 * videos). Read-only — it derives everything from the existing generation
 * tables, so there is nothing to migrate.
 *
 * Also hosts a small same-origin image proxy for the editor: drawing a CDN
 * image onto a <canvas> and reading it back needs a same-origin (or CORS
 * enabled) source. Only our own CDN can be proxied.
 */

import type { Express, Request, Response, NextFunction } from "express";
import { z } from "zod";
import type { ImageGeneration, VideoGeneration } from "@shared/schema";
import { relayFileKind } from "@shared/modelRelay";
import { Readable } from "node:stream";
import archiver from "archiver";
import sharp from "sharp";
import { assertAllowedRemoteUrl, fetchImageWithLimits } from "./ssrfGuard";

/**
 * 影片的封面圖：做影片時用的那張照片。只接受兩種——https 的圖片網址，或本站自己存的 /objects/… 路徑
 * （數位人的來源照片是這種，由本站的 /objects 路由送出）。其他一律不給，前端就改載影片第一格。
 */
export function videoPoster(src: unknown, cdnUrl: (u: string | null | undefined) => string | null | undefined): string | undefined {
  if (typeof src !== "string" || !src || src.length > 600) return undefined;
  if (/^\/objects\/[A-Za-z0-9_\-./]+$/.test(src) && !src.includes("..")) return src;
  if (/^https:\/\/[^?#\s]+\.(jpe?g|png|webp)(\?|#|$)/i.test(src)) return cdnUrl(src) || src;
  return undefined;
}

export type VaultItem = {
  /** Stable within the vault: generation id plus image index. */
  id: string;
  kind: "image" | "video" | "3d";
  url: string;
  /** 3D 模型的所有檔案（模型檔、預覽圖）。 */
  files?: string[];
  /** 影片的封面圖（做影片時用的那張照片），沒有就不給；列表用它當縮圖，不必把每支影片都載下來。 */
  poster?: string;
  prompt: string;
  /** Adult prompt: blur until the user asks to see it. */
  sensitive?: boolean;
  /** Which feature made it, for the filter chips. */
  source: "image" | "edit" | "photoset" | "video" | "avatar" | "finished" | "model3d";
  generationId: string;
  createdAt: string | null;
};

/** 作品庫最上面的「正在做的」與「最近沒做成功的」。 */
export type VaultJob = {
  id: string;
  kind: "image" | "video";
  /** 哪一種工作，前端依這個顯示名稱。 */
  source: "image" | "edit" | "photoset" | "video" | "avatar" | "finished" | "ugc";
  state: "running" | "failed";
  /** 失敗時給客人看的說明；只放中文說明，供應商的英文原文不給。 */
  message?: string;
  prompt: string;
  createdAt: string | null;
};

const DOWNLOAD_MAX_BYTES = 500 * 1024 * 1024;
const ZIP_MAX_FILES = 20;
const THUMB_SIZE = 480;
const THUMB_CACHE_MAX = 300;
const thumbCache = new Map<string, Buffer>();
/** 整組下載收到的網址：只留字串、去掉重複、最多 20 個。 */
export function zipUrls(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  return Array.from(new Set(list.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 600))).slice(0, ZIP_MAX_FILES);
}
/** 下載時的檔名：只留英數字，避免標頭被塞進奇怪的字。 */
export function downloadName(pathname: string, ext: string): string {
  const base = (pathname.split("/").pop() ?? "").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]/g, "").slice(-40);
  return `aichuang-${base || "work"}.${ext.replace(/[^a-z0-9]/g, "")}`;
}

const JOB_FAILED_WINDOW_MS = 48 * 3600 * 1000;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const plainMessage = (m: string | null | undefined) => (m && /[\u4e00-\u9fff]/.test(m) ? m.slice(0, 200) : undefined);

/**
 * 從使用者的圖片、影片紀錄挑出還在做的，以及最近 48 小時沒做成功的。
 * 還在做的排前面（新的在上），各最多 30 筆與 10 筆。
 */
export function vaultJobs(
  images: Array<Pick<ImageGeneration, "id" | "status" | "type" | "batchId" | "prompt" | "errorMessage" | "createdAt" | "updatedAt" | "sensitive">>,
  videos: Array<Pick<VideoGeneration, "id" | "status" | "type" | "prompt" | "errorMessage" | "createdAt" | "updatedAt">>,
  now = Date.now(),
): { running: VaultJob[]; failed: VaultJob[] } {
  const all: VaultJob[] = [];
  const state = (status: string, at: Date | string | null | undefined): VaultJob["state"] | null => {
    if (status === "pending" || status === "processing") return "running";
    if (status === "failed" && at && now - new Date(at).getTime() < JOB_FAILED_WINDOW_MS) return "failed";
    return null;
  };
  for (const g of images) {
    const s = state(g.status, g.updatedAt ?? g.createdAt);
    if (!s) continue;
    all.push({
      // 成人內容的描述不列在清單上
      id: g.id, kind: "image", state: s, prompt: g.sensitive ? "" : (g.prompt ?? "").slice(0, 80), createdAt: iso(g.createdAt),
      source: g.batchId ? "photoset" : g.type === "text-to-image" ? "image" : "edit",
      ...(s === "failed" ? { message: plainMessage(g.errorMessage) } : {}),
    });
  }
  for (const v of videos) {
    const s = state(v.status, v.updatedAt ?? v.createdAt);
    if (!s) continue;
    all.push({
      id: v.id, kind: "video", state: s, prompt: (v.prompt ?? "").slice(0, 80), createdAt: iso(v.createdAt),
      source: v.type === "digital-human" ? "avatar" : v.type === "finished-video" ? "finished" : v.type === "ugc-finish" ? "ugc" : "video",
      ...(s === "failed" ? { message: plainMessage(v.errorMessage) } : {}),
    });
  }
  all.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { running: all.filter(j => j.state === "running").slice(0, 30), failed: all.filter(j => j.state === "failed").slice(0, 10) };
}

const listQuery = z.object({
  kind: z.enum(["all", "image", "video", "3d"]).default("all"),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(120).default(60),
});

export function registerVaultRoutes(
  app: Express,
  deps: {
    requireAuth: (req: Request, res: Response, next: NextFunction) => void;
    getUserImageGenerations: (userId: string) => Promise<ImageGeneration[]>;
    getUserVideoGenerations: (userId: string) => Promise<VideoGeneration[]>;
    cdnUrl: (url: string | null | undefined) => string | null | undefined;
    /** 以下四個給「刪除作品」用；沒接就不開放刪除。 */
    getImageGeneration?: (id: string) => Promise<ImageGeneration | undefined>;
    getVideoGeneration?: (id: string) => Promise<VideoGeneration | undefined>;
    updateImageGeneration?: (id: string, updates: Partial<ImageGeneration>) => Promise<unknown>;
    updateVideoGeneration?: (id: string, updates: Partial<VideoGeneration>) => Promise<unknown>;
    /** 做好的 3D 模型（開發者專區與 AI+ 的中轉站任務）；沒接就不列。 */
    list3dJobs?: (userId: string) => Promise<Array<{ id: string; model: string; outputs: string[] | null; createdAt: Date | string | null }>>;
    /** 這個網址是否已公開在作品牆（公開中的要先下架才能刪）。 */
    isOnWall?: (userId: string, url: string) => Promise<boolean>;
  },
) {
  const { requireAuth, cdnUrl } = deps;

  app.get("/api/vault", requireAuth, async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: "查詢參數有誤。" });
    const { kind, page, pageSize } = parsed.data;
    const userId = req.session.userId!;
    try {
      const items: VaultItem[] = [];

      if (kind !== "video" && kind !== "3d") {
        for (const g of await deps.getUserImageGenerations(userId)) {
          if (g.status !== "completed") continue;
          const urls = (g.bunnyImageUrls?.length ? g.bunnyImageUrls
            : g.bunnyImageUrl ? [g.bunnyImageUrl]
            : g.generatedImageUrls?.length ? g.generatedImageUrls
            : g.generatedImageUrl ? [g.generatedImageUrl] : [])
            .map(u => cdnUrl(u))
            .filter((u): u is string => !!u);
          const source: VaultItem["source"] = g.batchId ? "photoset" : g.type === "text-to-image" ? "image" : "edit";
          urls.forEach((url, i) => items.push({
            id: `${g.id}:${i}`, kind: "image", url, prompt: g.prompt ?? "", source, sensitive: !!g.sensitive,
            generationId: g.id, createdAt: g.createdAt ? new Date(g.createdAt).toISOString() : null,
          }));
        }
      }
      if (kind !== "image" && kind !== "3d") {
        for (const v of await deps.getUserVideoGenerations(userId)) {
          if (v.status !== "completed") continue;
          const url = cdnUrl(v.bunnyVideoUrl) || v.generatedVideoUrl;
          if (!url) continue;
          const still = v.type === "finished-video" ? undefined : videoPoster(v.originalImageUrl, cdnUrl);
          items.push({
            id: v.id, kind: "video", url, poster: still, prompt: v.prompt ?? "", source: v.type === "digital-human" ? "avatar" : v.type === "finished-video" ? "finished" : "video",
            generationId: v.id, createdAt: v.createdAt ? new Date(v.createdAt).toISOString() : null,
          });
        }
      }

      if (kind !== "image" && kind !== "video" && deps.list3dJobs) {
        // 讀不到不擋作品庫，只是少了 3D 這一類。
        for (const j of await deps.list3dJobs(userId).catch(() => [])) {
          const files = (j.outputs ?? []).filter(u => /^https:\/\//.test(u)).slice(0, 8);
          if (!files.length) continue;
          const images = files.filter(u => relayFileKind(u) === "image");
          items.push({
            id: `3d:${j.id}`, kind: "3d", url: files.find(u => relayFileKind(u) === "model") ?? files[0], files, poster: images[images.length - 1],
            prompt: "", source: "model3d", generationId: j.id, createdAt: j.createdAt ? new Date(j.createdAt).toISOString() : null,
          });
        }
      }

      items.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
      res.json({
        items: items.slice((page - 1) * pageSize, page * pageSize),
        total: items.length,
        counts: { image: items.filter(i => i.kind === "image").length, video: items.filter(i => i.kind === "video").length, model3d: items.filter(i => i.kind === "3d").length },
        page, pageSize,
      });
    } catch (e) {
      console.error("Vault listing failed:", e instanceof Error ? e.message : "unknown");
      res.status(500).json({ error: "讀取作品庫失敗。" });
    }
  });

  // 正在做的、最近沒做成功的：離開製作頁面後，回作品庫就看得到進度與退款說明。
  app.get("/api/vault/jobs", requireAuth, async (req, res) => {
    const userId = req.session.userId!;
    try {
      const [images, videos] = await Promise.all([deps.getUserImageGenerations(userId), deps.getUserVideoGenerations(userId)]);
      res.json(vaultJobs(images, videos));
    } catch (e) {
      console.error("Vault jobs failed:", e instanceof Error ? e.message : "unknown");
      res.status(500).json({ error: "讀取製作進度失敗。" });
    }
  });

  /**
   * 從作品庫刪除自己的一件作品。不新增資料表：影片把 status 改成 "deleted"；
   * 圖片把那一張的網址從紀錄拿掉，整筆都沒圖了才改成 "deleted"。CDN 上的檔案不動。
   * 用網址（不是序號）指定哪一張，避免清單過期時刪錯張。積分不退。
   */
  app.delete("/api/vault/items", requireAuth, async (req, res) => {
    const parsed = z.object({ id: z.string().min(1).max(80), url: z.string().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "刪除請求有誤。" });
    if (!deps.getImageGeneration || !deps.getVideoGeneration || !deps.updateImageGeneration || !deps.updateVideoGeneration) {
      return res.status(503).json({ error: "目前無法刪除作品。" });
    }
    const userId = req.session.userId!;
    const { id, url } = parsed.data;
    const genId = id.split(":")[0];
    const same = (u: string | null | undefined) => !!u && (u === url || cdnUrl(u) === url);
    try {
      if (deps.isOnWall && await deps.isOnWall(userId, url)) {
        return res.status(409).json({ error: "這件作品已公開在作品牆，請先到作品牆下架再刪除。" });
      }
      const img = await deps.getImageGeneration(genId);
      if (img && img.userId === userId && img.status === "completed") {
        const bunny = img.bunnyImageUrls ?? [], gen = img.generatedImageUrls ?? [];
        const used = bunny.length ? bunny : gen;
        const i = used.findIndex(same);
        const paired = bunny.length === gen.length;
        const updates: Partial<ImageGeneration> = {};
        if (i >= 0) {
          if (bunny.length) updates.bunnyImageUrls = bunny.filter((_, n) => n !== i);
          if (gen.length && (paired || !bunny.length)) updates.generatedImageUrls = gen.filter((_, n) => n !== i);
        } else if (!same(img.bunnyImageUrl) && !same(img.generatedImageUrl)) {
          return res.status(404).json({ error: "找不到這件作品。" });
        }
        const left = (updates.bunnyImageUrls ?? (bunny.length ? bunny : [])).length || (updates.generatedImageUrls ?? gen).length;
        if (i < 0 || !left) {
          Object.assign(updates, { status: "deleted", bunnyImageUrls: [], generatedImageUrls: [], bunnyImageUrl: null, generatedImageUrl: null });
        } else {
          if (same(img.bunnyImageUrl)) updates.bunnyImageUrl = updates.bunnyImageUrls?.[0] ?? null;
          if (same(img.generatedImageUrl)) updates.generatedImageUrl = updates.generatedImageUrls?.[0] ?? null;
        }
        await deps.updateImageGeneration(genId, updates);
        return res.json({ ok: true });
      }
      const vid = await deps.getVideoGeneration(genId);
      if (vid && vid.userId === userId && vid.status === "completed") {
        await deps.updateVideoGeneration(genId, { status: "deleted" });
        return res.json({ ok: true });
      }
      return res.status(404).json({ error: "找不到這件作品。" });
    } catch (e) {
      console.error("Vault delete failed:", e instanceof Error ? e.message : "unknown");
      res.status(500).json({ error: "刪除失敗，請稍後再試。" });
    }
  });

  /**
   * 下載作品：由網站自己送出檔案並標成「附件」，手機才會真的存檔，而不是開新分頁。
   * 只送我們 CDN 上的檔案；邊收邊送，不把整支影片放進記憶體。
   */
  app.get("/api/vault/download", requireAuth, async (req, res) => {
    const url = typeof req.query.url === "string" ? req.query.url : "";
    try {
      const safe = assertAllowedRemoteUrl(url); // our CDN only
      const ext = (safe.pathname.toLowerCase().match(/\.(png|jpe?g|webp|mp4|mov|webm)$/)?.[1] ?? "").replace("jpeg", "jpg");
      if (!ext) return res.status(400).json({ error: "這個檔案不能下載。" });
      const upstream = await fetch(safe.toString(), { redirect: "error", signal: AbortSignal.timeout(120_000) });
      if (!upstream.ok || !upstream.body) return res.status(502).json({ error: "檔案暫時讀不到，請稍後再試。" });
      const size = Number(upstream.headers.get("content-length") ?? 0);
      if (size > DOWNLOAD_MAX_BYTES) return res.status(413).json({ error: "檔案太大了。" });
      const video = ext === "mp4" || ext === "mov" || ext === "webm";
      res.setHeader("Content-Type", video ? (ext === "mov" ? "video/quicktime" : `video/${ext}`) : `image/${ext === "jpg" ? "jpeg" : ext}`);
      res.setHeader("Content-Disposition", `attachment; filename="${downloadName(safe.pathname, ext)}"`);
      res.setHeader("Cache-Control", "private, no-store");
      if (size > 0) res.setHeader("Content-Length", String(size));
      const body = Readable.fromWeb(upstream.body as any);
      body.on("error", () => res.destroy());
      body.pipe(res);
    } catch {
      if (!res.headersSent) res.status(400).json({ error: "無法下載這個檔案。" });
    }
  });

  /** 整組下載：把一組圖片（最多 20 張，只收我們 CDN 上的）包成一個 zip。 */
  app.get("/api/vault/download-zip", requireAuth, async (req, res) => {
    const urls = zipUrls(req.query.url);
    if (urls.length === 0) return res.status(400).json({ error: "沒有可以下載的圖片。" });
    let safe: URL[];
    try { safe = urls.map(u => assertAllowedRemoteUrl(u)); } catch { return res.status(400).json({ error: "無法下載這個檔案。" }); }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="aichuang-${safe.length}.zip"`);
    res.setHeader("Cache-Control", "private, no-store");
    const archive = archiver("zip", { store: true }); // 圖片本身已經壓過，不再壓一次
    archive.on("error", () => res.destroy());
    archive.pipe(res);
    let added = 0;
    for (let i = 0; i < safe.length; i++) {
      const u = safe[i];
      try {
        const buf = await fetchImageWithLimits(u.toString(), { maxBytes: 30 * 1024 * 1024, timeoutMs: 30_000 });
        const ext = (u.pathname.toLowerCase().match(/\.(png|jpe?g|webp)$/)?.[1] ?? "jpg").replace("jpeg", "jpg");
        archive.append(buf, { name: `${String(i + 1).padStart(2, "0")}.${ext}` });
        added++;
      } catch { /* 這一張讀不到就跳過，其他照送 */ }
    }
    if (added === 0) archive.append("這一組圖片暫時讀不到，請稍後再試。", { name: "讀我.txt" });
    await archive.finalize();
  });

  /**
   * 作品庫的縮圖：把 CDN 上的原圖縮成小張 WebP 再送，手機一頁 60 張不用載 60 張原圖。
   * 只收我們 CDN 的圖；做過的留在記憶體裡（最多 300 張），瀏覽器也會快取 7 天。
   */
  app.get("/api/vault/thumb", requireAuth, async (req, res) => {
    const url = typeof req.query.url === "string" ? req.query.url : "";
    try {
      const safe = assertAllowedRemoteUrl(url); // our CDN only
      const key = safe.toString();
      let thumb = thumbCache.get(key);
      if (thumb) { thumbCache.delete(key); thumbCache.set(key, thumb); }
      else {
        const buf = await fetchImageWithLimits(key, { maxBytes: 30 * 1024 * 1024, timeoutMs: 30_000 });
        thumb = await sharp(buf).rotate().resize(THUMB_SIZE, THUMB_SIZE, { fit: "cover", position: "attention", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
        thumbCache.set(key, thumb);
        if (thumbCache.size > THUMB_CACHE_MAX) thumbCache.delete(thumbCache.keys().next().value as string);
      }
      res.setHeader("Content-Type", "image/webp");
      res.setHeader("Cache-Control", "private, max-age=604800, immutable");
      res.send(thumb);
    } catch {
      res.status(400).json({ error: "無法讀取這張圖片。" });
    }
  });

  /** Same-origin copy of one of our CDN images, for canvas work in the editor. */
  app.get("/api/vault/proxy", requireAuth, async (req, res) => {
    const url = typeof req.query.url === "string" ? req.query.url : "";
    try {
      const safe = assertAllowedRemoteUrl(url); // our CDN only
      const buf = await fetchImageWithLimits(safe.toString(), { maxBytes: 30 * 1024 * 1024, timeoutMs: 30_000 });
      const lower = safe.pathname.toLowerCase();
      res.setHeader("Content-Type", lower.endsWith(".png") ? "image/png" : lower.endsWith(".webp") ? "image/webp" : "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(buf);
    } catch {
      res.status(400).json({ error: "無法讀取這張圖片。" });
    }
  });
}
