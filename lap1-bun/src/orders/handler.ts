import { Elysia, t } from "elysia";
import { executeOrder, getOrder } from "./service";

export const orderRoutes = new Elysia({ prefix: "/orders" })
  .post(
    "/",
    async ({ body, set }) => {
      const result = await executeOrder(body);
      if (result.status === "FAILED") set.status = 500;
      else if (result.status === "CANCELLED") set.status = 422;
      return result;
    },
    {
      body: t.Object({
        idempotency_key: t.String({ minLength: 1 }),
        user_id: t.String({ format: "uuid" }),
        asset_id: t.String({ format: "uuid" }),
        side: t.Union([t.Literal("BUY"), t.Literal("SELL")]),
        quantity: t.Number({ minimum: 1 }),
        price_baht: t.Number({ minimum: 0 }),
      }),
    }
  )
  .get(
    "/:id",
    async ({ params: { id }, set }) => {
      const order = await getOrder(id);
      if (!order) {
        set.status = 404;
        return { error: "Order not found" };
      }
      return order;
    }
  );
