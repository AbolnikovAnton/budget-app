import "server-only";
import type { Collection } from "mongodb";

export interface RateLimit { _id: string; count: number; expiresAt: Date }

// Separate avatar reads from data operations to avoid routine member photos consuming the
// financial API allowance. Keep the existing data bucket and TTL semantics.
export async function takeRateLimit(collection: Collection<RateLimit>, userId: string, scope: "budget" | "avatar" = "budget") {
  const minute = Math.floor(Date.now() / 60_000);
  const key = scope === "budget" ? `${userId}:${minute}` : `avatar:${userId}:${minute}`;
  const result = await collection.findOneAndUpdate({ _id: key }, {
    $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((minute + 2) * 60_000) }
  }, { upsert: true, returnDocument: "after" });
  return result !== null && result.count <= (scope === "budget" ? 120 : 240);
}
