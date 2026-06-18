import { Elysia } from "elysia";
import sql from "./db";
import { TOPICS, EVENT_TYPES, type TradeEvent } from "../../shared/src/types";
import { createConsumer } from "../../shared/src/kafka";

const PORT = Number(process.env.PORT ?? 3002);

// ── Kafka Consumer: Build Read Model from Trade Events ──
const consumer = createConsumer("query-service");
await consumer.connect();
await consumer.subscribe({ topic: TOPICS.TRADE_EVENTS, fromBeginning: true });

// Track offset processed
let lastOffset = -1;

await consumer.run({
  eachMessage: async ({ message }) => {
    const event: TradeEvent = JSON.parse(message.value!.toString());
    if (event.type !== EVENT_TYPES.TRADE_EXECUTED) return;

    try {
      // Apply trade to PostgreSQL (Read Model / Source of Truth)
      await sql.begin(async (tx) => {
        const [exists] = await tx`SELECT id FROM trades WHERE trade_id = ${event.trade_id}`;
        if (exists) return; // Idempotent

        // Insert trade
        await tx`
          INSERT INTO trades (trade_id, asset_id, buyer_id, seller_id, quantity, price_baht, trade_type, executed_at)
          VALUES (${event.trade_id}, ${event.asset_id}, ${event.buyer_id}, ${event.seller_id},
                  ${event.quantity}, ${event.price_baht}, ${event.trade_type}, ${event.timestamp})
        `;

        // Update wallet: buyer pays, seller receives
        const amount = event.price_baht * event.quantity;
        if (event.buyer_id !== "MARKET") {
          await tx`UPDATE wallets SET balance_baht = balance_baht - ${amount} WHERE user_id = ${event.buyer_id}`;
        }
        if (event.seller_id !== "MARKET") {
          await tx`UPDATE wallets SET balance_baht = balance_baht + ${amount} WHERE user_id = ${event.seller_id}`;
        }

        // Update portfolio & asset
        await tx`UPDATE assets SET available_quantity = available_quantity - ${event.quantity} WHERE asset_id = ${event.asset_id}`;
      });

      lastOffset = Number(message.offset);
    } catch (err) {
      console.error("Query Service: Failed to apply trade", event.trade_id, err);
    }
  },
});

// ── REST API (Read Model) ──
const app = new Elysia()
  .get("/health", () => ({
    service: "query",
    status: "healthy",
    last_offset: lastOffset,
  }))

  // Trade history
  .get("/trades", async () => {
    return sql`SELECT * FROM trades ORDER BY executed_at DESC LIMIT 50`;
  })
  .get("/trades/:id", async ({ params }) => {
    const [trade] = await sql`SELECT * FROM trades WHERE trade_id = ${params.id}`;
    return trade ?? { error: "Not found" };
  })

  // User portfolio (from PG)
  .get("/users/:userId/portfolio", async ({ params }) => {
    const [wallet] = await sql`SELECT * FROM wallets WHERE user_id = ${params.userId}`;
    const portfolio = await sql`
      SELECT p.asset_id, p.gold_grams, a.name
      FROM portfolios p JOIN assets a ON p.asset_id = a.asset_id
      WHERE p.user_id = ${params.userId}
    `;
    return { wallet, portfolio };
  })

  // Asset status
  .get("/assets/:assetId", async ({ params }) => {
    const [asset] = await sql`SELECT * FROM assets WHERE asset_id = ${params.assetId}`;
    return asset ?? { error: "Not found" };
  })

  // Leaderboard (top traders)
  .get("/leaderboard", async () => {
    return sql`
      SELECT user_id, balance_baht,
        (SELECT COALESCE(SUM(gold_grams), 0) FROM portfolios WHERE user_id = w.user_id) as total_gold
      FROM wallets w ORDER BY balance_baht DESC LIMIT 20
    `;
  })

  // Reconciliation log
  .get("/reconciliation", async () => {
    return sql`SELECT * FROM reconciliation_log ORDER BY checked_at DESC LIMIT 50`;
  })

  .listen(PORT);

console.log(`📖 Query Service (Read Path) running at http://localhost:${PORT}`);
