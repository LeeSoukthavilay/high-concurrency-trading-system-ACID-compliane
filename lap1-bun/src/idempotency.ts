import redis from "./lock";
import sql from "./db";

type IdempotencyStatus = "PROCESSING" | "EXECUTED" | "FAILED";

interface IdempotencyRecord {
  status: IdempotencyStatus;
  response?: string; // JSON serialized response (for EXECUTED/FAILED)
}

const TTL_SECONDS = 86400; // 24 hours

/**
 * Check if an idempotency key has been seen.
 * Returns the cached record if exists.
 */
export async function checkIdempotency(
  key: string
): Promise<IdempotencyRecord | null> {
  const raw = await redis.get(`idem:${key}`);
  if (raw) return JSON.parse(raw) as IdempotencyRecord;

  // Fallback: check DB for this idempotency key
  const [row] = await sql`
    SELECT status FROM orders WHERE idempotency_key = ${key}
  `;
  if (!row) return null;

  // Rebuild cache from DB
  const record: IdempotencyRecord = {
    status: row.status as IdempotencyStatus,
  };
  await redis.setex(`idem:${key}`, TTL_SECONDS, JSON.stringify(record));
  return record;
}

/**
 * Mark an idempotency key as PROCESSING.
 * Uses SET NX to prevent overwriting an already-processed key.
 */
export async function markProcessing(key: string): Promise<boolean> {
  const result = await redis.set(
    `idem:${key}`,
    JSON.stringify({ status: "PROCESSING" } satisfies IdempotencyRecord),
    "EX",
    TTL_SECONDS,
    "NX"
  );
  return result === "OK";
}

/**
 * Update an idempotency key to its final state.
 */
export async function markFinal(
  key: string,
  status: "EXECUTED" | "FAILED",
  response: object
): Promise<void> {
  const record: IdempotencyRecord = {
    status,
    response: JSON.stringify(response),
  };
  await redis.setex(`idem:${key}`, TTL_SECONDS, JSON.stringify(record));
}
