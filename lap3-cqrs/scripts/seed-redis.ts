// Seed Redis with 100 users + 1 asset for Lap 3 testing
import Redis from "ioredis";

const redis = new Redis({
  host: process.env.REDIS_HOST ?? "localhost",
  port: Number(process.env.REDIS_PORT ?? 6379),
});

await redis.flushall();

const ASSET = "gold-1b";
const GOLD_PER_BAHT = 15.244;
const INITIAL_BALANCE = 150000;
const INITIAL_STOCK = 100;

// Create asset
await redis.hset(`asset:${ASSET}`, {
  name: "Gold Bar 96.5% 1 Baht (15.244g)",
  available: String(INITIAL_STOCK),
  held: "0",
});

// Create 100 users with wallets + portfolios
for (let i = 1; i <= 100; i++) {
  const userId = `user-${String(i).padStart(3, "0")}`;
  await redis.hset(`wallet:${userId}`, {
    balance_baht: String(INITIAL_BALANCE),
    held_baht: "0",
  });
  await redis.hset(`portfolio:${userId}:${ASSET}`, {
    gold_grams: "0",
  });
}

// Give some users initial gold (for sell testing) — 50 users get 0-5 baht gold
for (let i = 1; i <= 50; i++) {
  const userId = `user-${String(i).padStart(3, "0")}`;
  const goldGrams = +(Math.floor(Math.random() * 5 + 1) * GOLD_PER_BAHT).toFixed(6);
  await redis.hset(`portfolio:${userId}:${ASSET}`, { gold_grams: String(goldGrams) });
  await redis.hincrby(`asset:${ASSET}`, "available", -1); // reduce stock for each pre-allocated baht
  await redis.hincrby(`asset:${ASSET}`, "held", 1);
}

console.log(`✓ Redis seeded: 100 users, 1 asset (${INITIAL_STOCK} stock)`);
console.log(`  Users 001-050 have 1-5 baht gold each`);
console.log(`  Users 051-100 have 0 gold, 150,000 THB cash each`);

const [asset, sampleWallet] = await Promise.all([
  redis.hgetall(`asset:${ASSET}`),
  redis.hgetall("wallet:user-001"),
]);
console.log(`  Asset: ${JSON.stringify(asset)}`);
console.log(`  user-001: ${JSON.stringify(sampleWallet)}`);

await redis.quit();
