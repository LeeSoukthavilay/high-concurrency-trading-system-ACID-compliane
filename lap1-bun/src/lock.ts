import Redis from "ioredis";

const redis = new Redis({
  host: process.env.REDIS_HOST ?? "localhost",
  port: Number(process.env.REDIS_PORT ?? 6379),
  maxRetriesPerRequest: 3,
  retryStrategy(times) {
    if (times > 3) return null;
    return Math.min(times * 100, 2000);
  },
});

/**
 * Acquire a distributed lock on an asset.
 * Uses SET NX PX for atomic acquire-with-TTL.
 * Returns a lock token (random UUID) required for release.
 */
export async function acquireLock(
  resource: string,
  ttlMs: number = 5000
): Promise<string | null> {
  const token = crypto.randomUUID();
  const result = await redis.set(
    `lock:${resource}`,
    token,
    "PX",
    ttlMs,
    "NX"
  );
  return result === "OK" ? token : null;
}

/**
 * Release a distributed lock.
 * Uses a Lua script to atomically check-then-delete — ensures
 * only the lock holder can release, preventing accidental deletion
 * of a lock that expired and was re-acquired by another caller.
 */
const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

export async function releaseLock(
  resource: string,
  token: string
): Promise<boolean> {
  const result = await redis.eval(RELEASE_SCRIPT, 1, `lock:${resource}`, token);
  return result === 1;
}

export default redis;
