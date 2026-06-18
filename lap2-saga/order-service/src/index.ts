import { Elysia, t } from "elysia";
import sql from "./db";
import {
  TOPICS,
  EVENT_TYPES,
  KAFKA_BROKER,
  type SagaEvent,
} from "../../shared/src/types";
import { createConsumer, getProducer } from "../../shared/src/kafka";

const PORT = Number(process.env.PORT ?? 3001);
const MODE = process.env.SAGA_MODE ?? "orchestration";

// Track pending saga responses
const pendingSagas = new Map<string, (e: SagaEvent) => void>();

// ── Orchestration Saga Steps ──
async function orchestrateSaga(input: {
  saga_id: string;
  user_id: string;
  asset_id: string;
  quantity: number;
  price_baht: number;
}): Promise<{ status: string; message: string }> {
  const { saga_id, user_id, asset_id, quantity, price_baht } = input;
  const amount_baht = price_baht * quantity;
  const producer = await getProducer();

  // Helper: send command and wait for response
  async function sendAndWait(command: SagaEvent): Promise<SagaEvent> {
    const promise = new Promise<SagaEvent>((resolve) => {
      pendingSagas.set(`${saga_id}:${command.type}`, resolve);
      // Timeout after 10s
      setTimeout(() => {
        if (pendingSagas.has(`${saga_id}:${command.type}`)) {
          pendingSagas.delete(`${saga_id}:${command.type}`);
          resolve({
            ...command,
            success: false,
            reason: "timeout",
            type: EVENT_TYPES.RESERVATION_FAILED,
          } as SagaEvent);
        }
      }, 10_000);
    });

    await producer.send({
      topic: TOPICS.SAGA_COMMANDS,
      messages: [{ key: saga_id, value: JSON.stringify(command) }],
    });

    return promise;
  }

  // Step 1: Reserve Money
  const moneyResult = await sendAndWait({
    type: EVENT_TYPES.RESERVE_MONEY,
    saga_id,
    event_id: `${saga_id}-reserve-money`,
    user_id,
    asset_id,
    quantity,
    price_baht,
    amount_baht,
    timestamp: new Date().toISOString(),
  });

  if (!moneyResult.success) {
    await updateOrder(saga_id, "CANCELLED", "RESERVE_MONEY_FAILED");
    return { status: "CANCELLED", message: moneyResult.reason ?? "Insufficient balance" };
  }

  // Step 2: Reserve Gold
  const goldResult = await sendAndWait({
    type: EVENT_TYPES.RESERVE_GOLD,
    saga_id,
    event_id: `${saga_id}-reserve-gold`,
    user_id,
    asset_id,
    quantity,
    price_baht,
    amount_baht,
    timestamp: new Date().toISOString(),
  });

  if (!goldResult.success) {
    // ── Compensating: Release Money ──
    await sendAndWait({
      type: EVENT_TYPES.RELEASE_MONEY,
      saga_id,
      event_id: `${saga_id}-release-money`,
      user_id,
      asset_id,
      quantity,
      price_baht,
      amount_baht,
      timestamp: new Date().toISOString(),
    });
    await updateOrder(saga_id, "CANCELLED", "RESERVE_GOLD_FAILED");
    return { status: "CANCELLED", message: goldResult.reason ?? "Insufficient stock" };
  }

  // Step 3: Both reserved → Deduct (finalize)
  await sendAndWait({
    type: EVENT_TYPES.DEDUCT_MONEY,
    saga_id,
    event_id: `${saga_id}-deduct-money`,
    user_id,
    asset_id,
    quantity,
    price_baht,
    amount_baht,
    timestamp: new Date().toISOString(),
  });

  await sendAndWait({
    type: EVENT_TYPES.DEDUCT_GOLD,
    saga_id,
    event_id: `${saga_id}-deduct-gold`,
    user_id,
    asset_id,
    quantity,
    price_baht,
    amount_baht,
    timestamp: new Date().toISOString(),
  });

  await updateOrder(saga_id, "EXECUTED", "COMPLETED");
  return { status: "EXECUTED", message: "Order executed successfully" };
}

async function updateOrder(
  saga_id: string,
  status: string,
  step: string
): Promise<void> {
  await sql`
    UPDATE orders SET status = ${status}, saga_step = ${step}
    WHERE saga_id = ${saga_id}
  `;
}

// ── Kafka Consumer: Listen for saga events (responses + choreography) ──
const producer = await getProducer();
const consumer = createConsumer(`order-service-${MODE}-v2`);
await consumer.connect();
await consumer.subscribe({ topic: TOPICS.SAGA_EVENTS, fromBeginning: false });
if (MODE === "choreography") {
  await consumer.subscribe({ topic: TOPICS.SAGA_COMMANDS, fromBeginning: false });
}

await consumer.run({
  eachMessage: async ({ message }) => {
    const event: SagaEvent = JSON.parse(message.value!.toString());

    if (MODE === "orchestration") {
      // Resolve pending saga promises
      const key = `${event.saga_id}:${findCorrespondingCommand(event.type)}`;
      const resolve = pendingSagas.get(key);
      if (resolve) {
        pendingSagas.delete(key);
        resolve(event);
        return;
      }
    }

    if (MODE === "choreography") {
      // Choreography: react to events autonomously
      if (event.type === EVENT_TYPES.GOLD_RESERVED && event.success) {
        await updateOrder(event.saga_id, "EXECUTED", "COMPLETED");
      } else if (event.type === EVENT_TYPES.RESERVATION_FAILED) {
        await updateOrder(event.saga_id, "CANCELLED", `FAILED_AT_${event.type}`);
      } else if (event.type === EVENT_TYPES.MONEY_RELEASED) {
        await updateOrder(event.saga_id, "CANCELLED", "COMPENSATED");
      }
    }
  },
});

function findCorrespondingCommand(eventType: string): string {
  const map: Record<string, string> = {
    [EVENT_TYPES.MONEY_RESERVED]: EVENT_TYPES.RESERVE_MONEY,
    [EVENT_TYPES.MONEY_RELEASED]: EVENT_TYPES.RELEASE_MONEY,
    [EVENT_TYPES.MONEY_DEDUCTED]: EVENT_TYPES.DEDUCT_MONEY,
    [EVENT_TYPES.GOLD_RESERVED]: EVENT_TYPES.RESERVE_GOLD,
    [EVENT_TYPES.GOLD_RELEASED]: EVENT_TYPES.RELEASE_GOLD,
    [EVENT_TYPES.GOLD_DEDUCTED]: EVENT_TYPES.DEDUCT_GOLD,
    [EVENT_TYPES.RESERVATION_FAILED]: EVENT_TYPES.RESERVE_GOLD, // default
  };
  return map[eventType] ?? eventType;
}

// ── REST API ──
const app = new Elysia()
  .get("/health", () => ({ service: "order", status: "healthy", mode: MODE }))
  .post(
    "/orders",
    async ({ body, set }) => {
      const saga_id = crypto.randomUUID();
      const { idempotency_key, user_id, asset_id, side, quantity, price_baht } = body;

      // Idempotency check
      const [exists] =
        await sql`SELECT id, status FROM orders WHERE idempotency_key = ${idempotency_key}`;
      if (exists) {
        return {
          order_id: exists.id,
          saga_id,
          status: exists.status,
          idempotency_key,
          message: `Order already ${exists.status} (idempotent)`,
        };
      }

      // Create order
      const [order] = await sql`
        INSERT INTO orders (idempotency_key, saga_id, user_id, asset_id, side, quantity, price_baht, status)
        VALUES (${idempotency_key}, ${saga_id}, ${user_id}, ${asset_id}, ${side}, ${quantity}, ${price_baht}, 'ACCEPTED')
        RETURNING id
      `;

      if (MODE === "orchestration") {
        const result = await orchestrateSaga({ saga_id, user_id, asset_id, quantity, price_baht });
        return {
          order_id: order.id,
          saga_id,
          status: result.status,
          idempotency_key,
          message: result.message,
        };
      }

      // Choreography: publish event and let services react
      if (MODE === "choreography") {
        await producer.send({
          topic: TOPICS.SAGA_EVENTS,
          messages: [
            {
              key: saga_id,
              value: JSON.stringify({
                type: "OrderCreated",
                saga_id,
                event_id: `${saga_id}-order-created`,
                user_id,
                asset_id,
                quantity,
                price_baht,
                amount_baht: price_baht * quantity,
                timestamp: new Date().toISOString(),
              } satisfies SagaEvent),
            },
          ],
        });
        return {
          order_id: order.id,
          saga_id,
          status: "ACCEPTED",
          idempotency_key,
          message: "Order accepted, processing asynchronously (choreography)",
        };
      }

      return { error: "Unknown mode" };
    },
    {
      body: t.Object({
        idempotency_key: t.String({ minLength: 1 }),
        user_id: t.String(),
        asset_id: t.String(),
        side: t.Union([t.Literal("BUY"), t.Literal("SELL")]),
        quantity: t.Number({ minimum: 1 }),
        price_baht: t.Number({ minimum: 0 }),
      }),
    }
  )
  .get("/orders/:id", async ({ params }) => {
    const [order] = await sql`
      SELECT id, saga_id, user_id, asset_id, side, quantity, price_baht, status, saga_step, created_at
      FROM orders WHERE id = ${params.id}
    `;
    return order ?? { error: "Not found" };
  })
  .get("/sagas", async () => {
    return sql`SELECT * FROM orders ORDER BY created_at DESC LIMIT 50`;
  })
  .listen(PORT);

console.log(
  `📋 Order Service running at http://localhost:${PORT} | Mode: ${MODE}`
);
