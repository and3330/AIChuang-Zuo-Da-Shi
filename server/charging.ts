// Taking credits safely. Every charge is one guarded statement in the database
// (see storage.atomicDeductCredits), so two requests at the same moment can
// never both spend the same balance, and a refund or top-up that lands in
// between is never overwritten.

export type CreditStore = {
  atomicDeductCredits(userId: string, amount: number, description: string): Promise<unknown>;
  atomicAddCredits(userId: string, amount: number, description: string): Promise<unknown>;
};

type Reply = { status(code: number): { json(body: unknown): unknown } };

export type ChargeItem = { amount: number; description: string };

/** A generation row may be read by the member who made it, or by an admin. */
export function ownsRow(session: { userId?: string; isAdmin?: boolean }, rowUserId: string | null | undefined): boolean {
  return !!session.userId && (rowUserId === session.userId || !!session.isAdmin);
}

function refuse(res: Reply, e: any, amount: number, status: number): void {
  const message = String(e?.message ?? "");
  const short = message.startsWith("積分不足");
  res.status(short ? status : 503).json({
    error: short ? `積分不足，需要 ${amount} 積分` : (message || "扣積分沒有成功，請稍後再試。"),
    required: amount,
  });
}

/** Take credits once. Sends the reply and returns false when it cannot. */
export async function chargeWith(store: CreditStore, res: Reply, userId: string, amount: number, description: string, status = 400): Promise<boolean> {
  if (amount <= 0) return true;
  try {
    await store.atomicDeductCredits(userId, amount, description);
    return true;
  } catch (e) {
    refuse(res, e, amount, status);
    return false;
  }
}

/**
 * Charge several items one by one (each keeps its own line in the member's
 * history). If the balance runs out part-way, the ones already taken are
 * given back, the reply is sent and false is returned.
 */
export async function chargeEachWith(store: CreditStore, res: Reply, userId: string, total: number, items: ChargeItem[]): Promise<boolean> {
  const taken: ChargeItem[] = [];
  for (const item of items) {
    if (item.amount <= 0) continue;
    try {
      await store.atomicDeductCredits(userId, item.amount, item.description);
      taken.push(item);
    } catch (e) {
      for (const back of taken) {
        await store.atomicAddCredits(userId, back.amount, `沒有開始，退還：${back.description}`).catch(console.error);
      }
      refuse(res, e, total, 400);
      return false;
    }
  }
  return true;
}
