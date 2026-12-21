import type { Express, Request, Response, NextFunction } from "express";
import { randomBytes } from "crypto";
import type { ClaimCampaign } from "@shared/schema";

// 活動掃碼領點數。管理員建立活動 → 後台顯示 QR Code（網址 /claim/<code>）→
// 使用者掃碼、登入後按「領取」→ 一個帳號每個活動只能領一次，份數領完或過期就停。
// 份數、重複領取、加積分三件事在同一個資料庫交易裡完成（claimStore.ts）。

export const CLAIM_LIMITS = { maxCredits: 5000, maxClaims: 10000, maxNameLength: 60 } as const;
const CODE_RE = /^[a-f0-9]{16}$/;

export type ClaimStatus = "open" | "expired" | "full" | "inactive";

export type RedeemResult =
  | { ok: true; credits: number; balance: number }
  | { ok: false; reason: "already" | "unavailable" };

export interface ClaimStore {
  createCampaign(data: {
    code: string; name: string; credits: number; maxClaims: number;
    requireVerified: boolean; expiresAt: Date | null; createdBy: string;
  }): Promise<ClaimCampaign>;
  listCampaigns(): Promise<ClaimCampaign[]>;
  getCampaignByCode(code: string): Promise<ClaimCampaign | undefined>;
  setCampaignActive(id: string, active: boolean): Promise<ClaimCampaign | undefined>;
  hasRedeemed(campaignId: string, userId: string): Promise<boolean>;
  redeem(campaignId: string, userId: string): Promise<RedeemResult>;
}

export interface ClaimUser {
  id: string;
  emailVerifiedAt?: Date | null;
  googleId?: string | null;
}

export function newClaimCode(): string {
  return randomBytes(8).toString("hex");
}

export function isValidClaimCode(code: unknown): code is string {
  return typeof code === "string" && CODE_RE.test(code);
}

export function campaignStatus(c: ClaimCampaign, now = new Date()): ClaimStatus {
  if (!c.active) return "inactive";
  if (c.expiresAt && new Date(c.expiresAt).getTime() <= now.getTime()) return "expired";
  if (c.claimedCount >= c.maxClaims) return "full";
  return "open";
}

/** 已認證 Email，或用 Google 登入（Google 已確認過信箱）。 */
export function isVerifiedUser(u: ClaimUser): boolean {
  return !!u.emailVerifiedAt || !!u.googleId;
}

type CreateInput = { name: string; credits: number; maxClaims: number; requireVerified: boolean; expiresAt: Date | null };

/** 驗證後台建立活動的欄位；錯誤訊息直接給管理員看。 */
export function parseCreateInput(body: any, now = new Date()): { ok: true; value: CreateInput } | { ok: false; error: string } {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return { ok: false, error: "請填活動名稱" };
  if (name.length > CLAIM_LIMITS.maxNameLength) return { ok: false, error: `活動名稱最多 ${CLAIM_LIMITS.maxNameLength} 個字` };
  const credits = Number(body?.credits);
  if (!Number.isInteger(credits) || credits < 1 || credits > CLAIM_LIMITS.maxCredits) {
    return { ok: false, error: `每人積分要是 1 到 ${CLAIM_LIMITS.maxCredits} 的整數` };
  }
  const maxClaims = Number(body?.maxClaims);
  if (!Number.isInteger(maxClaims) || maxClaims < 1 || maxClaims > CLAIM_LIMITS.maxClaims) {
    return { ok: false, error: `份數要是 1 到 ${CLAIM_LIMITS.maxClaims} 的整數` };
  }
  let expiresAt: Date | null = null;
  if (body?.expiresAt !== undefined && body?.expiresAt !== null && body?.expiresAt !== "") {
    const d = new Date(body.expiresAt);
    if (Number.isNaN(d.getTime())) return { ok: false, error: "截止時間格式不對" };
    if (d.getTime() <= now.getTime()) return { ok: false, error: "截止時間要在現在之後" };
    expiresAt = d;
  }
  const requireVerified = body?.requireVerified === undefined ? true : body.requireVerified === true;
  return { ok: true, value: { name, credits, maxClaims, requireVerified, expiresAt } };
}

function publicView(c: ClaimCampaign) {
  return {
    name: c.name,
    credits: c.credits,
    status: campaignStatus(c),
    remaining: Math.max(0, c.maxClaims - c.claimedCount),
    expiresAt: c.expiresAt,
    requireVerified: c.requireVerified,
  };
}

function adminView(c: ClaimCampaign) {
  return {
    id: c.id, code: c.code, name: c.name, credits: c.credits,
    maxClaims: c.maxClaims, claimedCount: c.claimedCount,
    requireVerified: c.requireVerified, expiresAt: c.expiresAt,
    active: c.active, status: campaignStatus(c), createdAt: c.createdAt,
  };
}

type Mw = (req: Request, res: Response, next: NextFunction) => void;

export function registerClaimRoutes(app: Express, deps: {
  store: ClaimStore;
  getUser: (id: string) => Promise<ClaimUser | undefined>;
  requireAuth: Mw;
  requireAdmin: Mw;
}) {
  const { store, getUser, requireAuth, requireAdmin } = deps;

  // ---- 使用者 ----

  // 不用登入也能看活動內容（掃碼後的頁面先顯示能領多少）。
  app.get("/api/claim/:code", async (req, res) => {
    try {
      const code = req.params.code;
      if (!isValidClaimCode(code)) return res.status(404).json({ error: "找不到這個活動" });
      const c = await store.getCampaignByCode(code);
      if (!c) return res.status(404).json({ error: "找不到這個活動" });
      const userId = req.session.userId;
      const alreadyClaimed = userId ? await store.hasRedeemed(c.id, userId) : false;
      res.json({ ...publicView(c), alreadyClaimed });
    } catch (e: any) {
      console.error("claim lookup failed:", e?.message);
      res.status(500).json({ error: "讀取活動失敗" });
    }
  });

  app.post("/api/claim/:code", requireAuth, async (req, res) => {
    try {
      if ((req.session as any).embed) return res.status(403).json({ error: "這個帳號不能領取活動點數" });
      const code = req.params.code;
      if (!isValidClaimCode(code)) return res.status(404).json({ error: "找不到這個活動" });
      const c = await store.getCampaignByCode(code);
      if (!c) return res.status(404).json({ error: "找不到這個活動" });
      const user = await getUser(req.session.userId!);
      if (!user) return res.status(401).json({ error: "請先登入" });

      const status = campaignStatus(c);
      if (status === "expired") return res.status(410).json({ error: "活動已經結束了", status });
      if (status === "full") return res.status(410).json({ error: "點數已經被領完了", status });
      if (status === "inactive") return res.status(410).json({ error: "活動已經關閉", status });
      if (c.requireVerified && !isVerifiedUser(user)) {
        return res.status(403).json({ error: "請先到帳號頁完成 Email 認證，再回來領取", needVerify: true });
      }

      const r = await store.redeem(c.id, user.id);
      if (!r.ok) {
        if (r.reason === "already") return res.status(409).json({ error: "你已經領過這個活動的點數了", alreadyClaimed: true });
        return res.status(410).json({ error: "點數已經被領完或活動已結束" });
      }
      console.log(`claim: user ${user.id} got ${r.credits} credits from campaign ${c.id}`);
      res.json({ success: true, credits: r.credits, newBalance: r.balance });
    } catch (e: any) {
      console.error("claim redeem failed:", e?.message);
      res.status(500).json({ error: "領取失敗，請稍後再試" });
    }
  });

  // ---- 後台 ----

  app.get("/api/admin/claims", requireAuth, requireAdmin, async (_req, res) => {
    try {
      const list = await store.listCampaigns();
      res.json(list.map(adminView));
    } catch (e: any) {
      console.error("claim list failed:", e?.message);
      res.status(500).json({ error: "讀取活動失敗" });
    }
  });

  app.post("/api/admin/claims", requireAuth, requireAdmin, async (req, res) => {
    try {
      const parsed = parseCreateInput(req.body);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      const c = await store.createCampaign({ ...parsed.value, code: newClaimCode(), createdBy: req.session.userId! });
      console.log(`claim: admin ${req.session.userId} created campaign ${c.id} (${c.credits} x ${c.maxClaims})`);
      res.json(adminView(c));
    } catch (e: any) {
      console.error("claim create failed:", e?.message);
      res.status(500).json({ error: "建立活動失敗" });
    }
  });

  app.patch("/api/admin/claims/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      if (typeof req.body?.active !== "boolean") return res.status(400).json({ error: "缺少 active" });
      const c = await store.setCampaignActive(req.params.id, req.body.active);
      if (!c) return res.status(404).json({ error: "找不到這個活動" });
      res.json(adminView(c));
    } catch (e: any) {
      console.error("claim update failed:", e?.message);
      res.status(500).json({ error: "更新活動失敗" });
    }
  });
}
