import Redis from "ioredis";
import sql from "../../query-service/src/db";
import { TOPICS, EVENT_TYPES, type TradeEvent, type ReconciliationResult } from "../../shared/src/types";
import { createConsumer, getProducer } from "../../shared/src/kafka";

const redis = new Redis({
  host: process.env.REDIS_HOST ?? "localhost",
  port: Number(process.env.REDIS_PORT ?? 6379),
});

const SNAPSHOT_INTERVAL = 20; // trades
let tradeCount = 0;
let reconciliationCount = 0;

// ── Kafka Consumer: Validate every trade event ──
const consumer = createConsumer("reconciliation-service");
await consumer.connect();
await consumer.subscribe({ topic: TOPICS.TRADE_EVENTS, fromBeginning: true });

const producer = await getProducer();

await consumer.run({
  eachMessage: async ({ message }) => {
    const event: TradeEvent = JSON.parse(message.value!.toString());
    if (event.type !== EVENT_TYPES.TRADE_EXECUTED) return;

    tradeCount++;
    const offset = Number(message.offset);

    try {
      // Compare: Redis actual state vs Expected state (replay from event)
      const [redisWallet, redisAsset] = await Promise.all([
        redis.hgetall(`wallet:${event.buyer_id}`),
        redis.hgetall(`asset:${event.asset_id}`),
      ]);

      // Get PG state as reference
      const [pgWallet, pgAsset] = await Promise.all([
        sql`SELECT balance_baht FROM wallets WHERE user_id = ${event.buyer_id}`,
        sql`SELECT available_quantity FROM assets WHERE asset_id = ${event.asset_id}`,
      ]);

      const expected = {
        wallet_balance: pgWallet[0]?.balance_baht ?? "?",
        asset_available: pgAsset[0]?.available_quantity ?? "?",
      };
      const actual = {
        wallet_balance: redisWallet?.balance_baht ?? "?",
        asset_available: redisAsset?.available ?? "?",
      };

      const pass = expected.wallet_balance === actual.wallet_balance
        && expected.asset_available === actual.asset_available;

      if (pass) {
        reconciliationCount++;
        await logReconciliation(offset, "PASS", expected, actual, null);
      } else {
        console.error(`🚨 DISCREPANCY at offset ${offset}!`, { expected, actual });
        await logReconciliation(offset, "FAIL", expected, actual,
          `Wallet: PG=${expected.wallet_balance} vs Redis=${actual.wallet_balance}, Asset: PG=${expected.asset_available} vs Redis=${actual.asset_available}`);

        // Auto-fix: rebuild Redis from PG
        await autoFix(event.buyer_id, event.asset_id);
      }

      // Periodic snapshot
      if (tradeCount % SNAPSHOT_INTERVAL === 0) {
        await createSnapshot();
      }
    } catch (err) {
      console.error("Reconciliation error:", err);
    }
  },
});

async function autoFix(user_id: string, asset_id: string): Promise<void> {
  console.log(`🔧 Auto-fixing Redis state from PostgreSQL...`);
  const [wallet] = await sql`SELECT balance_baht FROM wallets WHERE user_id = ${user_id}`;
  const [asset] = await sql`SELECT available_quantity FROM assets WHERE asset_id = ${asset_id}`;

  if (wallet) await redis.hset(`wallet:${user_id}`, "balance_baht", String(wallet.balance_baht));
  if (asset) await redis.hset(`asset:${asset_id}`, "available", String(asset.available_quantity));

  console.log(`✓ Auto-fix complete for ${user_id}`);
}

async function createSnapshot(): Promise<void> {
  const wallets: Record<string, Record<string, string>> = {};
  const keys = await redis.keys("wallet:*");
  for (const key of keys) {
    if (!key.includes("MARKET")) {
      wallets[key] = await redis.hgetall(key);
    }
  }

  await producer.send({
    topic: TOPICS.WALLET_SNAPSHOTS,
    messages: [{
      key: String(tradeCount),
      value: JSON.stringify({ trade_count: tradeCount, wallets, timestamp: new Date().toISOString() }),
    }],
  });

  console.log(`📸 Snapshot created at trade #${tradeCount}`);
}

async function logReconciliation(
  offset: number,
  status: ReconciliationResult["status"],
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  details: string | null,
): Promise<void> {
  await sql`
    INSERT INTO reconciliation_log (event_offset, status, expected_state, actual_state, details)
    VALUES (${offset}, ${status}, ${JSON.stringify(expected)}, ${JSON.stringify(actual)}, ${details ?? ''})
  `;
}

async function getStats() {
  const [totalRec, totalPass, totalFail] = await Promise.all([
    sql`SELECT COUNT(*)::int as c FROM reconciliation_log`,
    sql`SELECT COUNT(*)::int as c FROM reconciliation_log WHERE status = 'PASS'`,
    sql`SELECT COUNT(*)::int as c FROM reconciliation_log WHERE status = 'FAIL'`,
  ]);
  return { total: totalRec[0]?.c ?? 0, pass: totalPass[0]?.c ?? 0, fail: totalFail[0]?.c ?? 0 };
}

// Start stat reporter
setInterval(async () => {
  const stats = await getStats();
  console.log(`[Reconciliation] Total:${stats.total} Pass:${stats.pass} Fail:${stats.fail} | Trades:${tradeCount}`);
}, 10_000);

console.log("🔍 Reconciliation Service (Continuous) running");
