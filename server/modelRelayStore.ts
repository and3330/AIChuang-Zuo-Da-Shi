/**
 * 模型中轉站的資料庫存取（server/modelRelay.ts 的 RelayStore）。
 * 分開放，modelRelay.ts 才能用記憶體假資料測試。
 */

import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { db } from "./db";
import { creditTransactions, relayAccounts, relayJobs, relayModelOverrides, users } from "@shared/schema";
import { MILLI } from "@shared/modelRelay";
import { RelayIdempotencyRace, RelayInsufficient, type RelayStore } from "./modelRelay";

const OPEN = ["queued", "processing"];

export const relayStore: RelayStore = {
  async getAccount(userId) {
    const [row] = await db.select().from(relayAccounts).where(eq(relayAccounts.userId, userId));
    return row;
  },

  async enableAccount(userId, termsVersion) {
    const [row] = await db.insert(relayAccounts).values({ userId, termsVersion })
      .onConflictDoUpdate({ target: relayAccounts.userId, set: { termsVersion } })
      .returning();
    return row;
  },

  async updateAccount(userId, patch) {
    if (Object.keys(patch).length === 0) return this.getAccount(userId);
    const [row] = await db.update(relayAccounts).set(patch).where(eq(relayAccounts.userId, userId)).returning();
    return row;
  },

  async listAccounts() {
    return db.select().from(relayAccounts).orderBy(desc(relayAccounts.enabledAt)).limit(500);
  },

  // 一個交易做完：鎖住零頭帳 → 零頭夠就只扣零頭；不夠就從主帳扣「剛好夠」的整數積分，找零留在零頭帳。
  async charge(userId, milli, description) {
    if (!Number.isInteger(milli) || milli <= 0) throw new Error("charge amount must be a positive integer");
    await db.transaction(async (tx) => {
      const [acc] = await tx.select().from(relayAccounts).where(eq(relayAccounts.userId, userId)).for("update");
      if (!acc) {
        // 沒開通的帳號（AI+ 對話）：沒有零頭帳，直接從主帳扣整數積分。
        const whole = Math.ceil(milli / MILLI);
        const [u] = await tx.update(users)
          .set({ credits: sql`${users.credits} - ${whole}` })
          .where(and(eq(users.id, userId), sql`${users.credits} >= ${whole}`))
          .returning({ credits: users.credits });
        if (!u) throw new RelayInsufficient("insufficient credits");
        await tx.insert(creditTransactions).values({ userId, type: "consume", amount: -whole, balance: u.credits ?? 0, description });
        return;
      }
      if (acc.carryMilli >= milli) {
        await tx.update(relayAccounts).set({ carryMilli: acc.carryMilli - milli }).where(eq(relayAccounts.userId, userId));
        return;
      }
      const short = milli - acc.carryMilli;
      const credits = Math.ceil(short / MILLI);
      const [u] = await tx.update(users)
        .set({ credits: sql`${users.credits} - ${credits}` })
        .where(and(eq(users.id, userId), sql`${users.credits} >= ${credits}`))
        .returning({ credits: users.credits });
      if (!u) throw new RelayInsufficient("insufficient credits");
      await tx.update(relayAccounts).set({ carryMilli: credits * MILLI - short }).where(eq(relayAccounts.userId, userId));
      await tx.insert(creditTransactions).values({ userId, type: "consume", amount: -credits, balance: u.credits ?? 0, description });
    });
  },

  // 退款先進零頭帳，滿 1000 毫積分就換成整數積分退回主帳。
  async refund(userId, milli, description) {
    if (!Number.isInteger(milli) || milli <= 0) return;
    await db.transaction(async (tx) => {
      const [acc] = await tx.select().from(relayAccounts).where(eq(relayAccounts.userId, userId)).for("update");
      const total = (acc?.carryMilli ?? 0) + milli;
      const credits = Math.floor(total / MILLI);
      // 沒開通的帳號沒有零頭帳：扣的是整數積分，退的也是整數。
      if (acc) await tx.update(relayAccounts).set({ carryMilli: total - credits * MILLI }).where(eq(relayAccounts.userId, userId));
      if (credits > 0) {
        const [u] = await tx.update(users).set({ credits: sql`${users.credits} + ${credits}` }).where(eq(users.id, userId)).returning({ credits: users.credits });
        if (!u) throw new Error("user not found");
        await tx.insert(creditTransactions).values({ userId, type: "refund", amount: credits, balance: u.credits ?? 0, description });
      }
    });
  },

  async createJob(data) {
    const rows = await db.insert(relayJobs).values(data).onConflictDoNothing().returning();
    if (rows.length === 0) throw new RelayIdempotencyRace();
    return rows[0];
  },

  async getJob(id) {
    const [row] = await db.select().from(relayJobs).where(eq(relayJobs.id, id));
    return row;
  },

  async findJobByKey(userId, key) {
    const [row] = await db.select().from(relayJobs).where(and(eq(relayJobs.userId, userId), eq(relayJobs.idempotencyKey, key)));
    return row;
  },

  async updateJob(id, patch) {
    await db.update(relayJobs).set(patch).where(eq(relayJobs.id, id));
  },

  async deleteJob(id) {
    await db.delete(relayJobs).where(eq(relayJobs.id, id));
  },

  async finishJob(id, patch) {
    const rows = await db.update(relayJobs).set(patch)
      .where(and(eq(relayJobs.id, id), inArray(relayJobs.status, OPEN)))
      .returning({ id: relayJobs.id });
    return rows.length > 0;
  },

  async listOpenJobs(limit) {
    return db.select().from(relayJobs).where(inArray(relayJobs.status, OPEN)).orderBy(relayJobs.createdAt).limit(limit);
  },

  async listJobs(userId, limit) {
    return db.select().from(relayJobs).where(eq(relayJobs.userId, userId)).orderBy(desc(relayJobs.createdAt)).limit(limit);
  },

  async countOpenJobs(userId) {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(relayJobs)
      .where(and(eq(relayJobs.userId, userId), inArray(relayJobs.status, OPEN)));
    return row?.n ?? 0;
  },

  async spentMilliSince(userId, since) {
    const [row] = await db.select({ n: sql<number>`coalesce(sum(${relayJobs.chargedMilli} - ${relayJobs.refundedMilli}),0)::int` })
      .from(relayJobs).where(and(eq(relayJobs.userId, userId), gte(relayJobs.createdAt, since)));
    return row?.n ?? 0;
  },

  async globalUsdSince(since) {
    const [row] = await db.select({ n: sql<number>`coalesce(sum(${relayJobs.costUsd}),0)::float` })
      .from(relayJobs).where(and(gte(relayJobs.createdAt, since), ne(relayJobs.status, "failed")));
    return row?.n ?? 0;
  },

  async listOverrides() {
    return db.select().from(relayModelOverrides);
  },

  async setOverride(modelId, status, note) {
    if (status === null) { await db.delete(relayModelOverrides).where(eq(relayModelOverrides.modelId, modelId)); return; }
    await db.insert(relayModelOverrides).values({ modelId, status, note })
      .onConflictDoUpdate({ target: relayModelOverrides.modelId, set: { status, note, updatedAt: new Date() } });
  },
};
