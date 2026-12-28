/**
 * Lets the MCP server (server/agentMcp.ts) use the website's own drama and UGC
 * routes as the token's account, so charging, refunds, validation, safety
 * checks and CDN-only results stay in exactly one place.
 *
 * How it stays safe:
 *   - The MCP calls http://127.0.0.1:<port>/… with two headers: a secret made
 *     fresh in memory when the process starts (32 random bytes, never logged,
 *     never sent off this machine) and the account id. Anything else is a normal
 *     request.
 *   - The bridge runs before express-session. When both headers check out it
 *     gives the request an in-memory session { userId } (express-session then
 *     leaves it alone, so nothing is written to the session store and no cookie
 *     is set). A wrong secret is refused with 403, never ignored.
 *   - Only loopback connections, and only the paths in AGENT_SITE_PATHS. The
 *     general zone only (no X-Zone: gold), so the adult area is never reachable.
 *   - The headers are removed before the route sees the request.
 */
import { randomBytes, timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";

const SECRET = randomBytes(32).toString("hex");
const SECRET_HEADER = "x-agent-bridge";
const USER_HEADER = "x-agent-user";

/** Website routes the MCP may call. Method + path pattern. */
export const AGENT_SITE_PATHS: Array<[string, RegExp]> = [
  ["GET", /^\/api\/auth\/me$/],
  ["POST", /^\/api\/photosets\/plan$/],
  ["POST", /^\/api\/image-generations$/],
  ["GET", /^\/api\/image-generations\/[\w-]{1,80}$/],
  ["POST", /^\/api\/character-library$/],
  ["GET", /^\/api\/prompt-library$/],
  ["GET", /^\/api\/prompt-library\/docs\/[\w-]{1,80}$/],
  // 只有管理員的帳號過得了網站那一關（requireAdmin）；其他人會得到 403。
  ["POST", /^\/api\/admin\/prompt-library-access$/],
  ["GET", /^\/api\/batch-generations\/[\w-]{1,80}$/],
  ["POST", /^\/api\/video-generations$/],
  ["GET", /^\/api\/video-generations\/[\w-]{1,80}$/],
  ["POST", /^\/api\/ugc\/finish$/],
  ["GET", /^\/api\/ugc\/finish\/[\w-]{1,80}$/],
  ["GET", /^\/api\/drama\/projects$/],
  ["POST", /^\/api\/drama\/projects$/],
  ["GET", /^\/api\/drama\/projects\/[\w-]{1,80}(\/episodes)?$/],
  ["POST", /^\/api\/drama\/projects\/[\w-]{1,80}\/(episodes|plan-next-episode)$/],
  ["POST", /^\/api\/drama\/(ai-generate-script|ai-script-directions)$/],
  ["GET", /^\/api\/drama\/episodes\/[\w-]{1,80}$/],
  ["PATCH", /^\/api\/drama\/episodes\/[\w-]{1,80}$/],
  ["POST", /^\/api\/drama\/episodes\/[\w-]{1,80}\/(voice-lines|sound-fx|generate-images|animate-all|compile|music|cast|cast-ideas)$/],
  ["GET", /^\/api\/vault$/],
  ["POST", /^\/api\/avatar-videos$/],
  ["GET", /^\/api\/avatar-videos\/[\w-]{1,80}$/],
  ["POST", /^\/api\/finished-videos$/],
  ["GET", /^\/api\/finished-videos\/[\w-]{1,80}$/],
  ["POST", /^\/api\/drama\/episodes\/[\w-]{1,80}\/finish-draft\/\d{1,3}$/],
];

export function agentPathAllowed(method: string, path: string): boolean {
  return AGENT_SITE_PATHS.some(([m, re]) => m === method && re.test(path));
}

function isLoopback(addr: string | undefined): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function secretMatches(given: string): boolean {
  const a = Buffer.from(given), b = Buffer.from(SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Mount BEFORE express-session. */
export function agentSiteBridge(req: Request, res: Response, next: NextFunction) {
  const given = req.headers[SECRET_HEADER];
  if (given === undefined) return next();
  const userId = req.headers[USER_HEADER];
  delete req.headers[SECRET_HEADER];
  delete req.headers[USER_HEADER];
  delete req.headers["x-zone"];
  if (typeof given !== "string" || !secretMatches(given) || !isLoopback(req.socket.remoteAddress)
    || typeof userId !== "string" || !/^[\w-]{1,80}$/.test(userId) || !agentPathAllowed(req.method, req.path)) {
    return res.status(403).json({ error: "forbidden", code: "forbidden" });
  }
  // A plain in-memory session: express-session sees req.session and skips loading/saving.
  (req as any).session = {
    userId, agentBridge: true,
    save: (cb?: (e?: unknown) => void) => cb?.(), reload: (cb?: (e?: unknown) => void) => cb?.(),
    regenerate: (cb?: (e?: unknown) => void) => cb?.(), destroy: (cb?: (e?: unknown) => void) => cb?.(),
    touch: () => undefined,
  };
  next();
}

/** Call a website route as `userId` (loopback only). */
export async function callSiteAsUser(port: number, userId: string, req: { method: "GET" | "POST" | "PATCH"; path: string; body?: unknown }): Promise<{ status: number; body: any }> {
  // 只比對路徑；查詢參數（例如作品庫的分頁）不算在內
  if (!agentPathAllowed(req.method, req.path.split("?")[0])) return { status: 403, body: { error: "這個操作不開放給 MCP。", code: "forbidden" } };
  const resp = await fetch(`http://127.0.0.1:${port}${req.path}`, {
    method: req.method,
    headers: { "Content-Type": "application/json", [SECRET_HEADER]: SECRET, [USER_HEADER]: userId, "X-Lang": "zh-TW" },
    body: req.method === "GET" ? undefined : JSON.stringify(req.body ?? {}),
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  let body: any = null;
  try { body = await resp.json(); } catch { body = null; }
  return { status: resp.status, body };
}
