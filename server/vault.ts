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
  kind: "image" | "video";
  url: string;
  /** 影片的封面圖（做影片時用的那張照片），沒有就不給；列表用它當縮圖，不必把每支影片都載下來。 */
  poster?: string;
  prompt: string;
  /** Adult prompt: blur until the user asks to see it. */
  sensitive?: boolean;
  /** Which feature made it, for the filter chips. */
  source: "image" | "edit" | "photoset" | "video" | "avatar" | "finished";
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
  kind: z.enum(["all", "image", "video"]).default("all"),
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

      if (kind !== "video") {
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
      if (kind !== "image") {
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

      items.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
      res.json({
        items: items.slice((page - 1) * pageSize, page * pageSize),
        total: items.length,
        counts: { image: items.filter(i => i.kind === "image").length, video: items.filter(i => i.kind === "video").length },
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
