import { Elysia, t } from "elysia";
import { marketBuy, marketSell, placeLimitOrder, getOrderBook, getWallet } from "./redis";
import { getProducer } from "../../shared/src/kafka";
import { TOPICS, EVENT_TYPES, type TradeEvent } from "../../shared/src/types";

const PORT = Number(process.env.PORT ?? 3001);

const producer = await getProducer();

const app = new Elysia()
  .get("/health", () => ({ service: "command", status: "healthy" }))

  // Market BUY
  .post("/orders/buy", async ({ body }) => {
    const result = await marketBuy(body.user_id, body.asset_id, body.quantity, body.price_baht);
    if (result.error) {
      return { status: "FAILED", message: result.error };
    }

    // Publish to Kafka (Event Sourcing WAL)
    const event: TradeEvent = {
      type: EVENT_TYPES.TRADE_EXECUTED,
      trade_id: result.trade_id as string,
      asset_id: body.asset_id,
      buyer_id: body.user_id,
      seller_id: "MARKET",
      quantity: body.quantity,
      price_baht: body.price_baht,
      trade_type: "MARKET",
      timestamp: new Date().toISOString(),
    };

    await producer.send({
      topic: TOPICS.TRADE_EVENTS,
      messages: [{ key: body.asset_id, value: JSON.stringify(event) }],
    });

    return { status: "EXECUTED", ...result };
  }, {
    body: t.Object({
      user_id: t.String(),
      asset_id: t.String(),
      quantity: t.Number({ minimum: 1 }),
      price_baht: t.Number({ minimum: 0 }),
    }),
  })

  // Market SELL
  .post("/orders/sell", async ({ body }) => {
    const result = await marketSell(body.user_id, body.asset_id, body.quantity, body.price_baht);
    if (result.error) {
      return { status: "FAILED", message: result.error };
    }

    const event: TradeEvent = {
      type: EVENT_TYPES.TRADE_EXECUTED,
      trade_id: result.trade_id as string,
      asset_id: body.asset_id,
      buyer_id: "MARKET",
      seller_id: body.user_id,
      quantity: body.quantity,
      price_baht: body.price_baht,
      trade_type: "MARKET",
      timestamp: new Date().toISOString(),
    };

    await producer.send({
      topic: TOPICS.TRADE_EVENTS,
      messages: [{ key: body.asset_id, value: JSON.stringify(event) }],
    });

    return { status: "EXECUTED", ...result };
  }, {
    body: t.Object({
      user_id: t.String(),
      asset_id: t.String(),
      quantity: t.Number({ minimum: 1 }),
      price_baht: t.Number({ minimum: 0 }),
    }),
  })

  // Limit Order (BUY or SELL)
  .post("/orders/limit", async ({ body }) => {
    const result = await placeLimitOrder(
      body.user_id, body.asset_id, body.side,
      body.quantity, body.price_baht
    );
    if (result.error) {
      return { status: "FAILED", message: result.error };
    }

    if (result.ok === "MATCHED") {
      const event: TradeEvent = {
        type: EVENT_TYPES.TRADE_EXECUTED,
        trade_id: result.trade_id as string,
        asset_id: body.asset_id,
        buyer_id: body.side === "BUY" ? body.user_id : (result.buyer as string),
        seller_id: body.side === "SELL" ? body.user_id : (result.seller as string),
        quantity: body.quantity,
        price_baht: result.price as number,
        trade_type: "LIMIT_MATCH",
        timestamp: new Date().toISOString(),
      };

      await producer.send({
        topic: TOPICS.TRADE_EVENTS,
        messages: [{ key: body.asset_id, value: JSON.stringify(event) }],
      });
    }

    return { status: result.ok, ...result };
  }, {
    body: t.Object({
      user_id: t.String(),
      asset_id: t.String(),
      side: t.Union([t.Literal("BUY"), t.Literal("SELL")]),
      quantity: t.Number({ minimum: 1 }),
      price_baht: t.Number({ minimum: 0 }),
    }),
  })

  // Order Book
  .get("/orderbook/:assetId", async ({ params }) => {
    return getOrderBook(params.assetId);
  })

  // Wallet state (from Redis)
  .get("/wallet/:userId", async ({ params }) => {
    return getWallet(params.userId);
  })

  .listen(PORT);

console.log(`⚡ Command Service (Write Path) running at http://localhost:${PORT}`);
