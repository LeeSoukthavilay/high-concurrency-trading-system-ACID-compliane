import { Elysia } from "elysia";
import { orderRoutes } from "./orders/handler";
import { healthRoutes } from "./health";

const app = new Elysia()
  .use(healthRoutes)
  .use(orderRoutes)
  .listen(3000);

console.log(
  `🏦 Lap 1 — RDBMS Monolith Trading System running at http://localhost:${app.server?.port}`
);
