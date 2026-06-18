import { Elysia } from "elysia";
import sql from "./db";

export const healthRoutes = new Elysia().get("/health", async ({ set }) => {
  try {
    await sql`SELECT 1`;
    return { status: "healthy", db: "connected" };
  } catch (err) {
    set.status = 503;
    return { status: "unhealthy", db: "disconnected" };
  }
});
