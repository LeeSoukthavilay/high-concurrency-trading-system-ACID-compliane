import { describe, test, expect, beforeAll } from "bun:test";
import sql from "../src/db";
import redis from "../src/lock";

const API = "http://localhost:3000";
const ASSET_ID = "b0000000-0000-0000-0000-000000000001";
const ALICE_ID = "a0000000-0000-0000-0000-000000000001";

beforeAll(async () => {
  await sql`UPDATE users SET balance_baht = 150000 WHERE id = ${ALICE_ID}`;
  await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
  await sql`UPDATE portfolios SET gold_grams = 0`;
  await redis.flushall();
});

describe("Idempotency Key", () => {
  test("same key twice → same response, no double execution", async () => {
    const key = crypto.randomUUID();

    const payload = {
      idempotency_key: key,
      user_id: ALICE_ID,
      asset_id: ASSET_ID,
      side: "BUY" as const,
      quantity: 1,
      price_baht: 30000,
    };

    // First request
    const res1 = await fetch(`${API}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body1 = await res1.json();
    expect(res1.status).toBe(200);
    expect(body1.status).toBe("EXECUTED");

    // Second request — same key
    const res2 = await fetch(`${API}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(body2.status).toBe("EXECUTED");
    expect(body2.message).toContain("idempotent");

    // Verify no double execution — balance deducted only once
    const [user] =
      await sql`SELECT balance_baht FROM users WHERE id = ${ALICE_ID}`;
    expect(Number(user.balance_baht)).toBe(120000); // 150000 - 30000 (once)

    // Verify only one order record
    const [count] =
      await sql`SELECT COUNT(*)::int as c FROM orders WHERE idempotency_key = ${key}`;
    expect(count.c).toBe(1);
  });

  test("concurrent requests with same key → only one processes", async () => {
    await sql`UPDATE users SET balance_baht = 150000 WHERE id = ${ALICE_ID}`;
    await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
    await redis.flushall();

    const key = crypto.randomUUID();

    const payload = {
      idempotency_key: key,
      user_id: ALICE_ID,
      asset_id: ASSET_ID,
      side: "BUY" as const,
      quantity: 1,
      price_baht: 30000,
    };

    // Fire 5 concurrent requests with the SAME idempotency key
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        fetch(`${API}/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }).then((r) => r.json())
      )
    );

    const executed = results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "EXECUTED"
    );
    const pending = results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "PENDING"
    );

    // At least one succeeded (some may get PROCESSING → retry → get cached result)
    expect(executed.length).toBeGreaterThanOrEqual(1);

    // Balance deducted exactly once
    const [user] =
      await sql`SELECT balance_baht FROM users WHERE id = ${ALICE_ID}`;
    expect(Number(user.balance_baht)).toBe(120000);

    // Only one order record
    const [count] =
      await sql`SELECT COUNT(*)::int as c FROM orders WHERE idempotency_key = ${key}`;
    expect(count.c).toBe(1);
  });
});
