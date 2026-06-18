import { Elysia, t } from "elysia";

const ORDER_SERVICE = process.env.ORDER_SERVICE_URL ?? "http://localhost:3001";

const app = new Elysia()
  .get("/health", async () => {
    try {
      const res = await fetch(`${ORDER_SERVICE}/health`);
      const body = await res.json();
      return { gateway: "healthy", order_service: body };
    } catch {
      return { gateway: "healthy", order_service: "unreachable" };
    }
  })
  .post(
    "/orders",
    async ({ body, set }) => {
      const res = await fetch(`${ORDER_SERVICE}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      set.status = res.status;
      return res.json();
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
    const res = await fetch(`${ORDER_SERVICE}/orders/${params.id}`);
    return res.json();
  })
  .listen(3000);

console.log("🌐 API Gateway running at http://localhost:3000");
