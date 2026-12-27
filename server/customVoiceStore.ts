import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "./db";
import { customVoices } from "@shared/schema";
import type { CustomVoiceDeps } from "./customVoice";

export const customVoiceStore: CustomVoiceDeps["store"] = {
  list: (userId) => db.select().from(customVoices).where(eq(customVoices.userId, userId)).orderBy(asc(customVoices.createdAt)),
  async get(id) { const [r] = await db.select().from(customVoices).where(eq(customVoices.id, id)); return r; },
  async create(row) { const [r] = await db.insert(customVoices).values(row).returning(); return r; },
  update: (id, patch) => db.update(customVoices).set(patch).where(eq(customVoices.id, id)),
  remove: (id) => db.delete(customVoices).where(eq(customVoices.id, id)),
  synced: () => db.select().from(customVoices).where(and(isNotNull(customVoices.providerVoiceId)))
    .orderBy(sql`coalesce(${customVoices.lastUsedAt}, ${customVoices.createdAt}) asc`),
};
