/**
 * Database, partner-API and LLM wiring for the agent MCP server (server/agentMcp.ts).
 * Kept apart so agentMcp.ts can be tested with in-memory fakes.
 */

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { characterLibrary, libraryAssets, sceneLibrary } from "@shared/schema";
import { partnerStore } from "./partnerStore";
import { hashPartnerToken } from "./partnerApi";
import { ATLAS_SEED_MODEL, createAtlasSeedClient } from "./atlasSeed";
import type { AgentMcpDeps, McpAsset, McpLibrary } from "./agentMcp";
import { callSiteAsUser } from "./agentSiteBridge";
import { scriptToScenes } from "./dramaWriter";

const httpsOnly = (urls: (string | null | undefined)[]) =>
  urls.filter((u): u is string => typeof u === "string" && u.startsWith("https://"));

/**
 * 角色可以用的照片，網站自己的對話框（AI+）專用：除了 CDN 的 https 網址，也收使用者自己上傳、
 * 還留在物件儲存的 /objects/… 路徑。用自己的照片建的角色常常只有這種路徑，只收 https 會被當成
 * 沒有照片。MCP 對外只給 CDN 網址，不走這裡。順序：四視圖正面、四分之三、側面，再來是上傳的照片。
 */
export function siteCharacterImages(c: { fourViewUrls?: unknown; refImageUrls?: string[] | null }, cdn: (u: string | null | undefined) => string | null | undefined): string[] {
  const fv = (c.fourViewUrls ?? {}) as Record<string, string | undefined>;
  const all = [fv.front, fv.threeQuarter, fv.side, ...(c.refImageUrls ?? [])].map(u => (typeof u === "string" && u.startsWith("/objects/") ? u : cdn(u)));
  const usable = (u: unknown): u is string => typeof u === "string" && (u.startsWith("https://") || (/^\/objects\/[\w./-]+$/.test(u) && !u.includes("..")));
  return Array.from(new Set(all.filter(usable))).slice(0, 4);
}

/** AI+ 對話框用的角色清單：名稱、描述、可以用的照片（見 siteCharacterImages）。 */
export async function listSiteCharacters(userId: string, cdn: (u: string | null | undefined) => string | null | undefined) {
  const rows = await db.select().from(characterLibrary)
    .where(eq(characterLibrary.userId, userId)).orderBy(desc(characterLibrary.updatedAt)).limit(100);
  return rows.map(c => ({ name: c.name, description: c.description ?? "", images: siteCharacterImages(c, cdn) }));
}

export function createAgentMcpDeps(opts: {
  cdnUrl: (url: string | null | undefined) => string | null | undefined;
  isCdnUrl: (url: string) => boolean;
  /** SSRF-guarded copy of a public image to our CDN (the partner API's ingestor). */
  ingestImage?: (url: string, folder: string) => Promise<string>;
}): AgentMcpDeps {
  const port = parseInt(process.env.PORT || "5000", 10);
  const cap = Number(process.env.MCP_MAX_CREDITS_PER_CALL);
  const cdn = (u: string | null | undefined) => opts.cdnUrl(u) ?? null;

  const toAsset = (a: typeof libraryAssets.$inferSelect): McpAsset => ({
    id: a.id, library: a.library as McpLibrary, category: a.category, name: a.name,
    usage: a.usage ?? "", tags: a.tags ?? [], imageUrl: cdn(a.imageUrl),
  });

  return {
    findToken: async (raw) => {
      const t = await partnerStore.findTokenByHash(hashPartnerToken(raw));
      return t ? { id: t.id, userId: t.userId, revokedAt: t.revokedAt ?? null, expiresAt: t.expiresAt ?? null, maxCreditsPerCall: t.maxCreditsPerCall ?? null } : undefined;
    },

    // Loopback to our own partner API so charging, refunds and checks stay in one place.
    partner: async (raw, req) => {
      const resp = await fetch(`http://127.0.0.1:${port}/api/v1/partner${req.path}`, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${raw}`,
          ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(req.idempotencyKey ? { "Idempotency-Key": req.idempotencyKey } : {}),
        },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      });
      let body: any = null;
      try { body = await resp.json(); } catch { body = null; }
      return { status: resp.status, body };
    },

    // 開發者 STUDIO（模型中轉）：一樣繞回自己的 /api/v1/relay，扣款、上限、檢查都在那裡。
    relay: async (raw, req) => {
      const resp = await fetch(`http://127.0.0.1:${port}/api/v1/relay${req.path}`, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${raw}`,
          ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(req.idempotencyKey ? { "Idempotency-Key": req.idempotencyKey } : {}),
        },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      });
      let body: any = null;
      try { body = await resp.json(); } catch { body = null; }
      return { status: resp.status, body };
    },

    listCharacters: async (userId) => {
      const rows = await db.select().from(characterLibrary)
        .where(eq(characterLibrary.userId, userId)).orderBy(desc(characterLibrary.updatedAt)).limit(100);
      return rows.map(c => {
        const fv = (c.fourViewUrls ?? {}) as Record<string, string | undefined>;
        const views = httpsOnly([fv.front, fv.threeQuarter, fv.side].map(cdn));
        const refs = httpsOnly((c.refImageUrls ?? []).map(cdn));
        return {
          id: c.id, name: c.name, description: c.description ?? "", style: c.styleHint ?? "",
          images: Array.from(new Set([...views, ...refs])).slice(0, 4),
          createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : null,
          updatedAt: c.updatedAt ? new Date(c.updatedAt).toISOString() : null,
        };
      });
    },

    listScenes: async (userId) => {
      const rows = await db.select().from(sceneLibrary)
        .where(eq(sceneLibrary.userId, userId)).orderBy(desc(sceneLibrary.updatedAt)).limit(100);
      return rows.map(s => ({
        id: s.id, name: s.name, description: s.description ?? "",
        images: httpsOnly((s.refImageUrls ?? []).map(cdn)).slice(0, 4),
      }));
    },

    searchAssets: async ({ library, query, category, limit, offset }) => {
      const base = [eq(libraryAssets.library, library), eq(libraryAssets.adult, false), eq(libraryAssets.status, "ready")];
      const filters = [...base];
      if (category) filters.push(eq(libraryAssets.category, category));
      const q = query?.trim();
      // 標籤也比對部分字（「男」找得到「男裝」「男士西裝」），不只完全相同
      if (q) filters.push(sql`(${libraryAssets.name} ILIKE ${"%" + q + "%"} OR ${libraryAssets.usage} ILIKE ${"%" + q + "%"} OR array_to_string(${libraryAssets.tags}, ' ') ILIKE ${"%" + q + "%"})`);
      const where = and(...filters);
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(libraryAssets).where(where);
      const rows = await db.select().from(libraryAssets).where(where)
        .orderBy(asc(libraryAssets.sortOrder)).limit(limit).offset(offset);
      const cats = await db.select({ category: libraryAssets.category }).from(libraryAssets)
        .where(and(...base)).groupBy(libraryAssets.category).orderBy(sql`min(${libraryAssets.sortOrder})`);
      return { items: rows.map(toAsset), total: n, categories: cats.map(c => c.category) };
    },

    getAssets: async (ids) => {
      if (ids.length === 0) return [];
      const rows = await db.select().from(libraryAssets).where(and(
        inArray(libraryAssets.id, ids), eq(libraryAssets.adult, false), eq(libraryAssets.status, "ready"),
      ));
      return rows.map(toAsset);
    },

    isCdnUrl: opts.isCdnUrl,

    writeText: async (prompt, imageUrls) => {
      const resp = await createAtlasSeedClient().messages.create({
        model: ATLAS_SEED_MODEL,
        max_tokens: 2000,
        messages: [{
          role: "user",
          content: [
            ...imageUrls.map(url => ({ type: "image" as const, source: { type: "url" as const, url } })),
            { type: "text" as const, text: prompt },
          ],
        }],
      });
      return resp.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    },

    // 預設不設單次上限（2026-12-28 老闆決定）；要限制時設環境變數 MCP_MAX_CREDITS_PER_CALL。
    maxCreditsPerCall: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : Infinity,

    // UGC and drama: the website's own routes, as this account (loopback bridge, allow-listed paths).
    site: (userId, req) => callSiteAsUser(port, userId, req),
    ...(opts.ingestImage ? { importImage: (userId: string, url: string) => opts.ingestImage!(url, `mcp/${userId}/inputs`) } : {}),
    scriptToScenes: (script, episodeNumber) => scriptToScenes(script, episodeNumber),
  };
}
