import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { claimCampaigns, claimRedemptions, creditTransactions, users } from "@shared/schema";
import type { ClaimStore, RedeemResult } from "./claims";

class AlreadyClaimed extends Error {}

export const claimStore: ClaimStore = {
  async createCampaign(data) {
    const [row] = await db.insert(claimCampaigns).values(data).returning();
    return row;
  },

  async listCampaigns() {
    return db.select().from(claimCampaigns).orderBy(desc(claimCampaigns.createdAt)).limit(200);
  },

  async getCampaignByCode(code) {
    const [row] = await db.select().from(claimCampaigns).where(eq(claimCampaigns.code, code));
    return row;
  },

  async setCampaignActive(id, active) {
    const [row] = await db.update(claimCampaigns).set({ active }).where(eq(claimCampaigns.id, id)).returning();
    return row;
  },

  async hasRedeemed(campaignId, userId) {
    const [row] = await db.select({ id: claimRedemptions.id }).from(claimRedemptions)
      .where(and(eq(claimRedemptions.campaignId, campaignId), eq(claimRedemptions.userId, userId)));
    return !!row;
  },

  // 一個交易做完：佔一份（份數沒滿、沒過期、還開著才佔得到）→ 記領取（同一人第二次會撞唯一索引）→ 加積分與交易紀錄。
  // 任何一步失敗整筆退回，份數也不會被白白佔掉。
  async redeem(campaignId, userId): Promise<RedeemResult> {
    try {
      return await db.transaction(async (tx) => {
        const [c] = await tx.update(claimCampaigns)
          .set({ claimedCount: sql`${claimCampaigns.claimedCount} + 1` })
          .where(and(
            eq(claimCampaigns.id, campaignId),
            eq(claimCampaigns.active, true),
            sql`${claimCampaigns.claimedCount} < ${claimCampaigns.maxClaims}`,
            or(isNull(claimCampaigns.expiresAt), gt(claimCampaigns.expiresAt, new Date())),
          ))
          .returning();
        if (!c) return { ok: false, reason: "unavailable" } as const;

        const inserted = await tx.insert(claimRedemptions)
          .values({ campaignId, userId, credits: c.credits })
          .onConflictDoNothing()
          .returning({ id: claimRedemptions.id });
        if (inserted.length === 0) throw new AlreadyClaimed();

        const [u] = await tx.update(users)
          .set({ credits: sql`${users.credits} + ${c.credits}` })
          .where(eq(users.id, userId))
          .returning({ credits: users.credits });
        if (!u) throw new Error("user not found");

        await tx.insert(creditTransactions).values({
          userId,
          type: "bonus",
          amount: c.credits,
          balance: u.credits ?? 0,
          description: `活動領點：${c.name}`,
        });
        return { ok: true, credits: c.credits, balance: u.credits ?? 0 } as const;
      });
    } catch (e) {
      if (e instanceof AlreadyClaimed) return { ok: false, reason: "already" };
      throw e;
    }
  },
};
