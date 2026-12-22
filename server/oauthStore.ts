import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "./db";
import { oauthClients, oauthCodes, partnerTokens } from "@shared/schema";
import type { OAuthStore } from "./oauth";

export const oauthStore: OAuthStore = {
  async createClient(c) {
    const [row] = await db.insert(oauthClients).values(c).returning();
    return row;
  },
  async getClient(id) {
    const [row] = await db.select().from(oauthClients).where(eq(oauthClients.id, id));
    return row;
  },
  async touchClient(id) {
    await db.update(oauthClients).set({ lastUsedAt: new Date() }).where(eq(oauthClients.id, id));
  },
  async createCode(c) {
    await db.insert(oauthCodes).values(c);
  },
  async consumeCode(codeHash) {
    const [row] = await db.update(oauthCodes).set({ usedAt: new Date() })
      .where(and(eq(oauthCodes.codeHash, codeHash), isNull(oauthCodes.usedAt))).returning();
    return row;
  },
  async createToken(t) {
    const [row] = await db.insert(partnerTokens).values({
      ...t, allowNsfw: false, rateLimitPerMinute: 60, dailyVideoLimit: null, createdBy: t.userId,
    }).returning();
    return row;
  },
  async findTokenByHash(hash) {
    const [row] = await db.select().from(partnerTokens).where(eq(partnerTokens.tokenHash, hash));
    return row;
  },
  async findTokenByRefreshHash(hash) {
    const [row] = await db.select().from(partnerTokens).where(eq(partnerTokens.refreshTokenHash, hash));
    return row;
  },
  async rotateToken(id, oldRefreshHash, next) {
    const [row] = await db.update(partnerTokens).set(next)
      .where(and(eq(partnerTokens.id, id), eq(partnerTokens.refreshTokenHash, oldRefreshHash), isNull(partnerTokens.revokedAt))).returning();
    return row;
  },
  async revokeToken(id) {
    await db.update(partnerTokens).set({ revokedAt: new Date(), refreshTokenHash: null })
      .where(and(eq(partnerTokens.id, id), isNull(partnerTokens.revokedAt)));
  },
  async listUserTokens(userId) {
    return db.select().from(partnerTokens).where(eq(partnerTokens.userId, userId)).orderBy(desc(partnerTokens.createdAt));
  },
};
