/**
 * MCP 授權連線（OAuth 2.1，給 Claude、ChatGPT 等 Agent 用）
 *
 * 一般人在 Agent 裡貼上 https://網域/api/mcp，Agent 會：
 *   1. 讀 /.well-known/oauth-protected-resource、/.well-known/oauth-authorization-server
 *   2. POST /oauth/register 自己登記（動態登記，公開用戶端，沒有密鑰）
 *   3. 開 /oauth/authorize → 轉到網站的授權頁 /oauth/consent，使用者登入後按「允許」
 *   4. 拿授權碼到 POST /oauth/token 換存取權杖（1 小時）與更新權杖（60 天，每次換發都換新）
 *
 * 存取權杖就是一般的對外 API 權杖（ptk_…，partner_tokens 一列，kind="oauth"），所以扣款、退款、
 * 每日上限、頻率上限都沿用對外 API。資料庫只存 SHA-256；權杖明文只在換發時回給 Agent 一次，
 * 不寫進紀錄。必須用 PKCE（S256）。使用者可以在帳號頁看到並撤銷每一個授權。
 *
 * 同一個模組也提供帳號頁的「自己建立權杖」（kind="personal"），給會自己設定的進階用戶。
 */

import type { Express, NextFunction, Request, Response } from "express";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { z } from "zod";
import type { OAuthClient, OAuthCode, PartnerToken } from "@shared/schema";
import { generatePartnerToken, hashPartnerToken } from "./partnerApi";

/* ───────────────────────── settings ───────────────────────── */

export const OAUTH = {
  accessTtlSeconds: 60 * 60,
  refreshTtlDays: 60,
  codeTtlSeconds: 10 * 60,
  /** 使用者在授權頁可以選的「每次最多花多少積分」與「每天最多幾張圖」。 */
  /** 0＝不限（預設，2026-12-28 老闆決定 MCP 不設積分上限）；想限制的人可以自己選。 */
  creditChoices: [0, 30, 100, 300] as const,
  defaultCredits: 0,
  dailyImageChoices: [20, 50, 200] as const,
  defaultDailyImages: 50,
  maxPersonalTokens: 5,
  scope: "mcp",
} as const;

export const REFRESH_TOKEN_PREFIX = "prt_";
const CLIENT_ID_PREFIX = "mcl_";

/* ───────────────────────── dependencies ───────────────────────── */

export type NewOAuthToken = {
  name: string; userId: string; kind: "oauth" | "personal"; oauthClientId: string | null;
  tokenHash: string; tokenPrefix: string; expiresAt: Date | null;
  refreshTokenHash: string | null; refreshExpiresAt: Date | null;
  maxCreditsPerCall: number; dailyImageLimit: number | null;
};

export interface OAuthStore {
  createClient(c: { id: string; name: string; redirectUris: string[] }): Promise<OAuthClient>;
  getClient(id: string): Promise<OAuthClient | undefined>;
  touchClient(id: string): Promise<void>;
  createCode(c: Omit<OAuthCode, "usedAt" | "createdAt">): Promise<void>;
  /** 把授權碼標成已使用並回傳；已用過或不存在回 undefined（只能成功一次）。 */
  consumeCode(codeHash: string): Promise<OAuthCode | undefined>;
  createToken(t: NewOAuthToken): Promise<PartnerToken>;
  findTokenByHash(hash: string): Promise<PartnerToken | undefined>;
  findTokenByRefreshHash(hash: string): Promise<PartnerToken | undefined>;
  /** 換發：只有 refreshTokenHash 還是 oldRefreshHash 時才更新（避免同一個更新權杖被用兩次）。 */
  rotateToken(id: string, oldRefreshHash: string, next: { tokenHash: string; tokenPrefix: string; expiresAt: Date; refreshTokenHash: string; refreshExpiresAt: Date }): Promise<PartnerToken | undefined>;
  revokeToken(id: string): Promise<void>;
  listUserTokens(userId: string): Promise<PartnerToken[]>;
}

export interface OAuthUser { id: string; email?: string | null; username?: string | null; emailVerifiedAt?: Date | null; googleId?: string | null }

export type OAuthDeps = {
  store: OAuthStore;
  getUser(id: string): Promise<OAuthUser | undefined>;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  now?: () => number;
};

/* ───────────────────────── helpers ───────────────────────── */

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const b64urlSha256 = (s: string) => createHash("sha256").update(s, "ascii").digest("base64url");

export function publicOrigin(req: Request): string {
  return `${req.protocol}://${req.get("host")}`;
}
export const mcpResourceUrl = (req: Request) => `${publicOrigin(req)}/api/mcp`;
export const resourceMetadataUrl = (req: Request) => `${publicOrigin(req)}/.well-known/oauth-protected-resource`;

const BLOCKED_SCHEMES = new Set(["javascript", "data", "file", "vbscript", "blob", "about", "ftp", "ws", "wss", "http", "https"]);

/**
 * 可以登記的回呼網址：https、本機 http（localhost／127.0.0.1／[::1]），或 App 專用網址（例如 cursor://）。
 * 不接受帶 # 的網址、帳密、或 javascript: 這類危險網址。
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  if (scheme === "https") return !!u.hostname;
  if (scheme === "http") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  return /^[a-z][a-z0-9+.-]{1,40}$/.test(scheme) && !BLOCKED_SCHEMES.has(scheme);
}

/** 授權頁顯示「授權後會回到哪裡」。 */
export function redirectLabel(uri: string): string {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.host : `${u.protocol}//`;
  } catch { return uri.slice(0, 60); }
}

export function verifyPkce(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(b64urlSha256(verifier)), b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

function withParams(uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

const isVerified = (u: OAuthUser) => !!u.emailVerifiedAt || !!u.googleId;

class SlidingWindow {
  private hits = new Map<string, number[]>();
  constructor(private windowMs: number, private limit: number) {}
  hit(key: string, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (recent.length >= this.limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.hits.clear();
    return true;
  }
}

function cors(res: Response) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, MCP-Protocol-Version");
}

/* ───────────────────────── validation ───────────────────────── */

const authorizeParams = z.object({
  response_type: z.literal("code"),
  client_id: z.string().min(1).max(100),
  redirect_uri: z.string().max(500).optional(),
  code_challenge: z.string().regex(/^[A-Za-z0-9\-_]{43,128}$/, "code_challenge 格式不正確"),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(1000).optional(),
  scope: z.string().max(200).optional(),
  resource: z.string().max(500).optional(),
});
export type AuthorizeParams = z.infer<typeof authorizeParams>;

/** 檢查 client_id 與回呼網址（這兩個不對時不能轉回去，只能直接顯示錯誤）。 */
async function resolveClient(deps: OAuthDeps, clientId: unknown, redirectUri: unknown): Promise<{ client: OAuthClient; redirectUri: string } | { error: string }> {
  if (typeof clientId !== "string" || !clientId.startsWith(CLIENT_ID_PREFIX)) return { error: "找不到這個 Agent（client_id 不正確），請回到 Agent 重新連線。" };
  const client = await deps.store.getClient(clientId);
  if (!client) return { error: "找不到這個 Agent（client_id 不正確），請回到 Agent 重新連線。" };
  const uri = typeof redirectUri === "string" && redirectUri ? redirectUri : client.redirectUris.length === 1 ? client.redirectUris[0] : "";
  if (!uri || !client.redirectUris.includes(uri)) return { error: "回呼網址和 Agent 登記的不一致，為了安全不能繼續。" };
  return { client, redirectUri: uri };
}

/* ───────────────────────── routes ───────────────────────── */

export function registerOAuth(app: Express, deps: OAuthDeps) {
  const now = deps.now ?? Date.now;
  const registerLimiter = new SlidingWindow(60 * 60_000, 30);
  const tokenFailLimiter = new SlidingWindow(60_000, 30);

  /* ── discovery ── */
  const protectedResource = (req: Request, res: Response) => {
    cors(res);
    res.json({
      resource: mcpResourceUrl(req),
      authorization_servers: [publicOrigin(req)],
      scopes_supported: [OAUTH.scope],
      bearer_methods_supported: ["header"],
      resource_name: "AI 創意工坊",
      resource_documentation: `${publicOrigin(req)}/account#agents`,
    });
  };
  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get("/.well-known/oauth-protected-resource/api/mcp", protectedResource);

  const serverMetadata = (req: Request, res: Response) => {
    cors(res);
    const o = publicOrigin(req);
    res.json({
      issuer: o,
      authorization_endpoint: `${o}/oauth/authorize`,
      token_endpoint: `${o}/oauth/token`,
      registration_endpoint: `${o}/oauth/register`,
      revocation_endpoint: `${o}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [OAUTH.scope],
    });
  };
  app.get("/.well-known/oauth-authorization-server", serverMetadata);
  app.get("/.well-known/oauth-authorization-server/api/mcp", serverMetadata);
  app.get("/.well-known/openid-configuration", serverMetadata);

  for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke"]) {
    app.options(path, (_req, res) => { cors(res); res.status(204).end(); });
  }

  /* ── dynamic client registration (RFC 7591) ── */
  app.post("/oauth/register", async (req, res) => {
    cors(res);
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!registerLimiter.hit(req.ip || "unknown", now())) {
        return res.status(429).json({ error: "slow_down", error_description: "登記次數過多，請稍後再試。" });
      }
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const uris: unknown = body.redirect_uris;
      if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every(isAllowedRedirectUri)) {
        return res.status(400).json({ error: "invalid_redirect_uri", error_description: "redirect_uris 要 1–5 個 https 網址、本機 http 網址或 App 專用網址。" });
      }
      const method = body.token_endpoint_auth_method;
      if (method !== undefined && method !== "none") {
        return res.status(400).json({ error: "invalid_client_metadata", error_description: "只支援公開用戶端（token_endpoint_auth_method=none）並使用 PKCE。" });
      }
      const name = (typeof body.client_name === "string" ? body.client_name : "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80) || "AI Agent";
      const client = await deps.store.createClient({ id: CLIENT_ID_PREFIX + randomBytes(16).toString("base64url"), name, redirectUris: uris as string[] });
      return res.status(201).json({
        client_id: client.id,
        client_id_issued_at: Math.floor(now() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: OAUTH.scope,
      });
    } catch (e) {
      console.error("[OAuth] register failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
      return res.status(500).json({ error: "server_error" });
    }
  });

  /* ── authorize: check, then hand over to the website's consent page ── */
  app.get("/oauth/authorize", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const resolved = await resolveClient(deps, req.query.client_id, req.query.redirect_uri);
      if ("error" in resolved) return res.status(400).type("text/plain; charset=utf-8").send(resolved.error);
      const parsed = authorizeParams.safeParse(req.query);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return res.redirect(302, withParams(resolved.redirectUri, {
          error: "invalid_request",
          error_description: `${issue.path.join(".")}: ${issue.message}`,
          state: typeof req.query.state === "string" ? req.query.state : undefined,
        }));
      }
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries({ ...parsed.data, redirect_uri: resolved.redirectUri })) if (v) q.set(k, String(v));
      return res.redirect(302, `/oauth/consent?${q.toString()}`);
    } catch (e) {
      console.error("[OAuth] authorize failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
      return res.status(500).type("text/plain; charset=utf-8").send("伺服器發生錯誤，請稍後再試。");
    }
  });

  /* ── consent page data (website, may be logged out) ── */
  app.get("/api/oauth/consent-info", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const resolved = await resolveClient(deps, req.query.client_id, req.query.redirect_uri);
      if ("error" in resolved) return res.status(400).json({ error: resolved.error });
      const userId = (req.session as any)?.userId as string | undefined;
      const user = userId ? await deps.getUser(userId) : undefined;
      return res.json({
        clientName: resolved.client.name,
        redirectLabel: redirectLabel(resolved.redirectUri),
        loggedIn: !!user,
        account: user ? (user.email || user.username || "") : null,
        verified: user ? isVerified(user) : false,
        creditChoices: OAUTH.creditChoices, defaultCredits: OAUTH.defaultCredits,
        dailyImageChoices: OAUTH.dailyImageChoices, defaultDailyImages: OAUTH.defaultDailyImages,
      });
    } catch {
      return res.status(500).json({ error: "伺服器發生錯誤，請稍後再試。" });
    }
  });

  /* ── consent decision (website session) ── */
  const consentBody = authorizeParams.extend({
    redirect_uri: z.string().max(500),
    approve: z.boolean(),
    max_credits_per_call: z.number().int().optional(),
    daily_image_limit: z.number().int().optional(),
  });

  app.post("/api/oauth/consent", deps.requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      // 只接受網站自己的頁面送來（防止別的網站替使用者按「允許」）。
      const origin = req.headers.origin;
      if (!origin || origin !== publicOrigin(req)) return res.status(403).json({ error: "請從網站的授權頁操作。" });
      if ((req.session as any).embed) return res.status(403).json({ error: "這個帳號不能授權 Agent。" });

      const parsed = consentBody.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "授權資料不完整，請回到 Agent 重新連線。" });
      const v = parsed.data;
      const resolved = await resolveClient(deps, v.client_id, v.redirect_uri);
      if ("error" in resolved) return res.status(400).json({ error: resolved.error });

      if (!v.approve) {
        return res.json({ redirect: withParams(resolved.redirectUri, { error: "access_denied", error_description: "使用者拒絕授權", state: v.state }) });
      }
      const userId = (req.session as any).userId as string;
      const user = await deps.getUser(userId);
      if (!user) return res.status(401).json({ error: "請先登入。" });
      if (!isVerified(user)) return res.status(403).json({ error: "請先到帳號頁完成 Email 認證，或用 Google 登入，才能授權 Agent。" });

      const credits = (OAUTH.creditChoices as readonly number[]).includes(v.max_credits_per_call ?? -1) ? v.max_credits_per_call! : OAUTH.defaultCredits;
      const daily = (OAUTH.dailyImageChoices as readonly number[]).includes(v.daily_image_limit ?? -1) ? v.daily_image_limit! : OAUTH.defaultDailyImages;
      const code = randomBytes(32).toString("base64url");
      await deps.store.createCode({
        codeHash: sha256(code), clientId: resolved.client.id, userId, redirectUri: resolved.redirectUri,
        codeChallenge: v.code_challenge, maxCreditsPerCall: credits, dailyImageLimit: daily,
        expiresAt: new Date(now() + OAUTH.codeTtlSeconds * 1000),
      });
      return res.json({ redirect: withParams(resolved.redirectUri, { code, state: v.state, iss: publicOrigin(req) }) });
    } catch (e) {
      console.error("[OAuth] consent failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
      return res.status(500).json({ error: "伺服器發生錯誤，請稍後再試。" });
    }
  });

  /* ── token endpoint ── */
  const issue = () => {
    const access = generatePartnerToken();
    const refresh = REFRESH_TOKEN_PREFIX + randomBytes(32).toString("base64url");
    return {
      access, refresh, refreshHash: sha256(refresh),
      expiresAt: new Date(now() + OAUTH.accessTtlSeconds * 1000),
      refreshExpiresAt: new Date(now() + OAUTH.refreshTtlDays * 86400_000),
    };
  };
  const tokenReply = (res: Response, t: ReturnType<typeof issue>) => res.json({
    access_token: t.access.token, token_type: "Bearer", expires_in: OAUTH.accessTtlSeconds,
    refresh_token: t.refresh, scope: OAUTH.scope,
  });

  app.post("/oauth/token", async (req, res) => {
    cors(res);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    const fail = (status: number, error: string, description: string) => {
      tokenFailLimiter.hit(req.ip || "unknown", now());
      return res.status(status).json({ error, error_description: description });
    };
    try {
      const b = req.body && typeof req.body === "object" ? req.body : {};
      const clientId = typeof b.client_id === "string" ? b.client_id : "";

      if (b.grant_type === "authorization_code") {
        if (typeof b.code !== "string" || b.code.length > 200) return fail(400, "invalid_request", "缺少 code。");
        const code = await deps.store.consumeCode(sha256(b.code));
        if (!code || code.expiresAt.getTime() < now()) return fail(400, "invalid_grant", "授權碼無效、已使用或已過期，請重新授權。");
        if (clientId && clientId !== code.clientId) return fail(400, "invalid_grant", "client_id 不一致。");
        if (b.redirect_uri !== undefined && b.redirect_uri !== code.redirectUri) return fail(400, "invalid_grant", "redirect_uri 不一致。");
        if (!verifyPkce(b.code_verifier, code.codeChallenge)) return fail(400, "invalid_grant", "PKCE 驗證失敗。");
        const client = await deps.store.getClient(code.clientId);
        const user = await deps.getUser(code.userId);
        if (!client || !user) return fail(400, "invalid_grant", "授權已失效，請重新授權。");

        const t = issue();
        await deps.store.createToken({
          name: `${client.name}（Agent 授權）`.slice(0, 80), userId: user.id, kind: "oauth", oauthClientId: client.id,
          tokenHash: t.access.hash, tokenPrefix: t.access.prefix, expiresAt: t.expiresAt,
          refreshTokenHash: t.refreshHash, refreshExpiresAt: t.refreshExpiresAt,
          maxCreditsPerCall: code.maxCreditsPerCall, dailyImageLimit: code.dailyImageLimit ?? null,
        });
        deps.store.touchClient(client.id).catch(() => { /* non-critical */ });
        return tokenReply(res, t);
      }

      if (b.grant_type === "refresh_token") {
        if (typeof b.refresh_token !== "string" || !b.refresh_token.startsWith(REFRESH_TOKEN_PREFIX) || b.refresh_token.length > 200) {
          return fail(400, "invalid_request", "缺少 refresh_token。");
        }
        const oldHash = sha256(b.refresh_token);
        const row = await deps.store.findTokenByRefreshHash(oldHash);
        if (!row || row.revokedAt || !row.refreshExpiresAt || row.refreshExpiresAt.getTime() < now()) {
          return fail(400, "invalid_grant", "授權已撤銷或過期，請重新授權。");
        }
        if (clientId && clientId !== row.oauthClientId) return fail(400, "invalid_grant", "client_id 不一致。");
        const t = issue();
        const updated = await deps.store.rotateToken(row.id, oldHash, {
          tokenHash: t.access.hash, tokenPrefix: t.access.prefix, expiresAt: t.expiresAt,
          refreshTokenHash: t.refreshHash, refreshExpiresAt: t.refreshExpiresAt,
        });
        if (!updated) return fail(400, "invalid_grant", "這個 refresh_token 已經用過了，請重新授權。");
        return tokenReply(res, t);
      }

      return fail(400, "unsupported_grant_type", "只支援 authorization_code 與 refresh_token。");
    } catch (e) {
      console.error("[OAuth] token failed:", e instanceof Error ? e.message.slice(0, 120) : "unknown");
      return res.status(500).json({ error: "server_error" });
    }
  });

  /* ── revocation (RFC 7009): always 200 ── */
  app.post("/oauth/revoke", async (req, res) => {
    cors(res);
    res.setHeader("Cache-Control", "no-store");
    try {
      const token = typeof req.body?.token === "string" ? req.body.token : "";
      if (token && token.length <= 200) {
        const row = token.startsWith(REFRESH_TOKEN_PREFIX)
          ? await deps.store.findTokenByRefreshHash(sha256(token))
          : await deps.store.findTokenByHash(hashPartnerToken(token));
        if (row && row.kind === "oauth" && !row.revokedAt) await deps.store.revokeToken(row.id);
      }
    } catch { /* RFC 7009: the client cannot act on errors */ }
    return res.status(200).end();
  });

  /* ── account page: connected agents and personal tokens ── */
  const view = (t: PartnerToken, clients: Map<string, string>) => ({
    id: t.id, kind: t.kind, name: t.name,
    clientName: t.oauthClientId ? clients.get(t.oauthClientId) ?? null : null,
    tokenPrefix: t.kind === "personal" ? t.tokenPrefix : null,
    maxCreditsPerCall: t.maxCreditsPerCall ?? null, dailyImageLimit: t.dailyImageLimit ?? null,
    createdAt: t.createdAt, lastUsedAt: t.lastUsedAt,
  });
  const activeOf = async (userId: string) => (await deps.store.listUserTokens(userId)).filter(t =>
    !t.revokedAt && (t.kind === "personal" || (t.kind === "oauth" && t.refreshExpiresAt && t.refreshExpiresAt.getTime() > now())));

  app.get("/api/account/agents", deps.requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const tokens = await activeOf((req.session as any).userId);
      const clients = new Map<string, string>();
      for (const id of Array.from(new Set(tokens.map(t => t.oauthClientId).filter(Boolean) as string[]))) {
        const c = await deps.store.getClient(id);
        if (c) clients.set(id, c.name);
      }
      res.json({
        mcpUrl: mcpResourceUrl(req),
        agents: tokens.map(t => view(t, clients)),
        creditChoices: OAUTH.creditChoices, dailyImageChoices: OAUTH.dailyImageChoices,
        maxPersonalTokens: OAUTH.maxPersonalTokens,
      });
    } catch {
      res.status(500).json({ error: "讀取失敗，請稍後再試。" });
    }
  });

  app.post("/api/account/agents/:id/revoke", deps.requireAuth, async (req, res) => {
    try {
      const userId = (req.session as any).userId as string;
      const mine = (await deps.store.listUserTokens(userId)).find(t => t.id === req.params.id && (t.kind === "oauth" || t.kind === "personal"));
      if (!mine) return res.status(404).json({ error: "找不到這個連線。" });
      if (!mine.revokedAt) await deps.store.revokeToken(mine.id);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: "撤銷失敗，請稍後再試。" });
    }
  });

  const personalBody = z.object({
    name: z.string().trim().min(1).max(40),
    max_credits_per_call: z.number().int(),
    daily_image_limit: z.number().int(),
  }).strict();

  app.post("/api/account/agents", deps.requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const origin = req.headers.origin;
      if (origin && origin !== publicOrigin(req)) return res.status(403).json({ error: "請從網站的帳號頁操作。" });
      if ((req.session as any).embed) return res.status(403).json({ error: "這個帳號不能建立權杖。" });
      const parsed = personalBody.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "請填寫名稱並選擇上限。" });
      const v = parsed.data;
      if (!(OAUTH.creditChoices as readonly number[]).includes(v.max_credits_per_call) || !(OAUTH.dailyImageChoices as readonly number[]).includes(v.daily_image_limit)) {
        return res.status(400).json({ error: "上限只能用列出的選項。" });
      }
      const userId = (req.session as any).userId as string;
      const user = await deps.getUser(userId);
      if (!user) return res.status(401).json({ error: "請先登入。" });
      if (!isVerified(user)) return res.status(403).json({ error: "請先完成 Email 認證，或用 Google 登入，才能建立權杖。" });
      const personal = (await activeOf(userId)).filter(t => t.kind === "personal");
      if (personal.length >= OAUTH.maxPersonalTokens) return res.status(400).json({ error: `最多 ${OAUTH.maxPersonalTokens} 組權杖，請先撤銷不用的。` });

      const { token, hash, prefix } = generatePartnerToken();
      const row = await deps.store.createToken({
        name: v.name, userId, kind: "personal", oauthClientId: null, tokenHash: hash, tokenPrefix: prefix,
        expiresAt: null, refreshTokenHash: null, refreshExpiresAt: null,
        maxCreditsPerCall: v.max_credits_per_call, dailyImageLimit: v.daily_image_limit,
      });
      // 明文只在這裡回傳一次。
      res.json({ ...view(row, new Map()), token, mcpUrl: mcpResourceUrl(req) });
    } catch {
      res.status(500).json({ error: "建立失敗，請稍後再試。" });
    }
  });
}
