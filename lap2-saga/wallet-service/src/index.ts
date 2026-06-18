import { Elysia, t } from "elysia";
import sql from "./db";
import {
  TOPICS,
  EVENT_TYPES,
  KAFKA_BROKER,
  type SagaEvent,
} from "../../shared/src/types";
import { createConsumer, getProducer } from "../../shared/src/kafka";

const PORT = Number(process.env.PORT ?? 3002);
const MODE = process.env.SAGA_MODE ?? "orchestration"; // orchestration | choreography

// ── Helpers ──
function idempotencyKey(e: SagaEvent): string {
  return `wallet:${e.event_id}`;
}

// ── Core Operations ──
async function reserveMoney(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    // Idempotency check via event_id
    const [exists] =
      await tx`SELECT id FROM wallet_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) {
      // Already processed — re-send success
      return { ...event, type: EVENT_TYPES.MONEY_RESERVED, success: true };
    }

    const [wallet] =
      await tx`SELECT balance_baht, held_baht FROM wallets WHERE user_id = ${event.user_id} FOR UPDATE`;
    const amount = event.amount_baht!;

    if (!wallet || wallet.balance_baht < amount) {
      return { ...event, type: EVENT_TYPES.RESERVATION_FAILED, success: false, reason: "Insufficient balance" };
    }

    await tx`UPDATE wallets SET balance_baht = balance_baht - ${amount}, held_baht = held_baht + ${amount} WHERE user_id = ${event.user_id}`;
    await tx`INSERT INTO wallet_transactions (saga_id, event_id, user_id, amount_baht, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.user_id}, ${amount}, 'RESERVE')`;

    return { ...event, type: EVENT_TYPES.MONEY_RESERVED, success: true };
  });
}

async function releaseMoney(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    const [exists] =
      await tx`SELECT id FROM wallet_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) return { ...event, type: EVENT_TYPES.MONEY_RELEASED, success: true };

    const amount = event.amount_baht!;
    await tx`UPDATE wallets SET balance_baht = balance_baht + ${amount}, held_baht = held_baht - ${amount} WHERE user_id = ${event.user_id}`;
    await tx`INSERT INTO wallet_transactions (saga_id, event_id, user_id, amount_baht, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.user_id}, ${amount}, 'RELEASE')`;

    return { ...event, type: EVENT_TYPES.MONEY_RELEASED, success: true };
  });
}

async function deductMoney(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    const [exists] =
      await tx`SELECT id FROM wallet_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) return { ...event, type: EVENT_TYPES.MONEY_DEDUCTED, success: true };

    const amount = event.amount_baht!;
    await tx`UPDATE wallets SET held_baht = held_baht - ${amount} WHERE user_id = ${event.user_id}`;
    await tx`INSERT INTO wallet_transactions (saga_id, event_id, user_id, amount_baht, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.user_id}, ${amount}, 'DEDUCT')`;

    return { ...event, type: EVENT_TYPES.MONEY_DEDUCTED, success: true };
  });
}

// ── Start Service ──
const producer = await getProducer();

// Kafka Consumer — listen for commands (orchestration) or events (choreography)
const consumer = createConsumer(`wallet-service-${MODE}`);
await consumer.connect();
await consumer.subscribe({ topic: TOPICS.SAGA_COMMANDS, fromBeginning: false });
if (MODE === "choreography") {
  await consumer.subscribe({ topic: TOPICS.SAGA_EVENTS, fromBeginning: false });
}

await consumer.run({
  eachMessage: async ({ message }) => {
    const event: SagaEvent = JSON.parse(message.value!.toString());
    let response: SagaEvent | null = null;

    if (event.type === EVENT_TYPES.RESERVE_MONEY) {
      response = await reserveMoney(event);
    } else if (event.type === EVENT_TYPES.RELEASE_MONEY) {
      response = await releaseMoney(event);
    } else if (event.type === EVENT_TYPES.DEDUCT_MONEY) {
      response = await deductMoney(event);
    }

    // Choreography: react to events from other services
    if (MODE === "choreography" && event.type === "OrderCreated") {
      // React to OrderCreated → reserve money autonomously
      const moneyEvent: SagaEvent = {
        ...event,
        type: EVENT_TYPES.RESERVE_MONEY,
        event_id: `${event.saga_id}-reserve-money`,
      };
      response = await reserveMoney(moneyEvent);
    }
    if (MODE === "choreography" && event.type === EVENT_TYPES.RESERVATION_FAILED) {
      // Compensate: release money when gold reservation fails
      const releaseEvent: SagaEvent = {
        ...event,
        type: EVENT_TYPES.RELEASE_MONEY,
        amount_baht: event.amount_baht,
        timestamp: new Date().toISOString(),
        event_id: `${event.saga_id}-release`,
      };
      response = await releaseMoney(releaseEvent);
    }

    if (response) {
      await producer.send({
        topic: TOPICS.SAGA_EVENTS,
        messages: [{ key: response.saga_id, value: JSON.stringify(response) }],
      });
    }
  },
});

// Health + Debug endpoints
const app = new Elysia()
  .get("/health", () => ({ service: "wallet", status: "healthy" }))
  .get("/wallet/:userId", async ({ params }) => {
    const [w] = await sql`SELECT * FROM wallets WHERE user_id = ${params.userId}`;
    return w ?? { error: "Not found" };
  })
  .get("/transactions", async () => {
    return sql`SELECT * FROM wallet_transactions ORDER BY created_at DESC LIMIT 50`;
  })
  .listen(PORT);

console.log(`💰 Wallet Service running at http://localhost:${PORT} | Mode: ${MODE}`);
