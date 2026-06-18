import { Elysia } from "elysia";
import sql from "./db";
import {
  TOPICS,
  EVENT_TYPES,
  KAFKA_BROKER,
  type SagaEvent,
} from "../../shared/src/types";
import { createConsumer, getProducer } from "../../shared/src/kafka";

const PORT = Number(process.env.PORT ?? 3003);
const MODE = process.env.SAGA_MODE ?? "orchestration";

// ── Helpers ──
function idempotencyKey(e: SagaEvent): string {
  return `inventory:${e.event_id}`;
}

// ── Core Operations ──
async function reserveGold(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    const [exists] =
      await tx`SELECT id FROM inventory_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) {
      return { ...event, type: EVENT_TYPES.GOLD_RESERVED, success: true };
    }

    const [asset] =
      await tx`SELECT available_quantity, held_quantity FROM assets WHERE id = ${event.asset_id} FOR UPDATE`;

    if (!asset || asset.available_quantity < event.quantity) {
      return {
        ...event,
        type: EVENT_TYPES.RESERVATION_FAILED,
        success: false,
        reason: "Insufficient stock",
      };
    }

    await tx`UPDATE assets SET available_quantity = available_quantity - ${event.quantity}, held_quantity = held_quantity + ${event.quantity} WHERE id = ${event.asset_id}`;
    await tx`INSERT INTO inventory_transactions (saga_id, event_id, asset_id, quantity, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.asset_id}, ${event.quantity}, 'RESERVE')`;

    return { ...event, type: EVENT_TYPES.GOLD_RESERVED, success: true };
  });
}

async function releaseGold(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    const [exists] =
      await tx`SELECT id FROM inventory_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) return { ...event, type: EVENT_TYPES.GOLD_RELEASED, success: true };

    await tx`UPDATE assets SET available_quantity = available_quantity + ${event.quantity}, held_quantity = held_quantity - ${event.quantity} WHERE id = ${event.asset_id}`;
    await tx`INSERT INTO inventory_transactions (saga_id, event_id, asset_id, quantity, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.asset_id}, ${event.quantity}, 'RELEASE')`;

    return { ...event, type: EVENT_TYPES.GOLD_RELEASED, success: true };
  });
}

async function deductGold(event: SagaEvent): Promise<SagaEvent> {
  return sql.begin(async (tx) => {
    const [exists] =
      await tx`SELECT id FROM inventory_transactions WHERE event_id = ${idempotencyKey(event)}`;
    if (exists) return { ...event, type: EVENT_TYPES.GOLD_DEDUCTED, success: true };

    await tx`UPDATE assets SET held_quantity = held_quantity - ${event.quantity} WHERE id = ${event.asset_id}`;
    await tx`INSERT INTO inventory_transactions (saga_id, event_id, asset_id, quantity, type) VALUES (${event.saga_id}, ${idempotencyKey(event)}, ${event.asset_id}, ${event.quantity}, 'DEDUCT')`;

    return { ...event, type: EVENT_TYPES.GOLD_DEDUCTED, success: true };
  });
}

// ── Start Service ──
const producer = await getProducer();

const consumer = createConsumer(`inventory-service-${MODE}`);
await consumer.connect();
await consumer.subscribe({ topic: TOPICS.SAGA_COMMANDS, fromBeginning: false });
if (MODE === "choreography") {
  await consumer.subscribe({ topic: TOPICS.SAGA_EVENTS, fromBeginning: false });
}

await consumer.run({
  eachMessage: async ({ message }) => {
    const event: SagaEvent = JSON.parse(message.value!.toString());
    let response: SagaEvent | null = null;

    if (event.type === EVENT_TYPES.RESERVE_GOLD) {
      response = await reserveGold(event);
    } else if (event.type === EVENT_TYPES.RELEASE_GOLD) {
      response = await releaseGold(event);
    } else if (event.type === EVENT_TYPES.DEDUCT_GOLD) {
      response = await deductGold(event);
    }

    // Choreography: react to MoneyReserved → try ReserveGold
    if (MODE === "choreography" && event.type === EVENT_TYPES.MONEY_RESERVED) {
      const goldEvent: SagaEvent = {
        ...event,
        type: EVENT_TYPES.RESERVE_GOLD,
        timestamp: new Date().toISOString(),
        event_id: `${event.saga_id}-gold`,
      };
      response = await reserveGold(goldEvent);
    }

    if (response) {
      await producer.send({
        topic: TOPICS.SAGA_EVENTS,
        messages: [{ key: response.saga_id, value: JSON.stringify(response) }],
      });
    }
  },
});

const app = new Elysia()
  .get("/health", () => ({ service: "inventory", status: "healthy" }))
  .get("/asset/:id", async ({ params }) => {
    const [a] = await sql`SELECT * FROM assets WHERE id = ${params.id}`;
    return a ?? { error: "Not found" };
  })
  .get("/transactions", async () => {
    return sql`SELECT * FROM inventory_transactions ORDER BY created_at DESC LIMIT 50`;
  })
  .listen(PORT);

console.log(
  `🏪 Inventory Service running at http://localhost:${PORT} | Mode: ${MODE}`
);
