import { describe, test, expect, beforeAll } from "bun:test";
import sql from "../src/db";
import redis from "../src/lock";

const API = "http://localhost:3000";
const ASSET_ID = "b0000000-0000-0000-0000-000000000001";
const ALICE_ID = "a0000000-0000-0000-0000-000000000001";
const BOB_ID = "a0000000-0000-0000-0000-000000000002";

beforeAll(async () => {
  // Reset to seed state
  await sql`UPDATE users SET balance_baht = 150000 WHERE id = ${ALICE_ID}`;
  await sql`UPDATE users SET balance_baht = 300000 WHERE id = ${BOB_ID}`;
  await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
  await sql`UPDATE portfolios SET gold_grams = 0`;
  await sql`DELETE FROM orders`;
  await redis.flushall();
});

describe("Order Validation", () => {
  test("should execute a valid BUY order", async () => {
    const key = crypto.randomUUID();
    const res = await fetch(`${API}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: key,
        user_id: ALICE_ID,
        asset_id: ASSET_ID,
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.status).toBe("EXECUTED");
    expect(body.order_id).toBeTruthy();
  });

  test("should cancel BUY when insufficient balance", async () => {
    const [user] = await sql`SELECT balance_baht FROM users WHERE id = ${ALICE_ID}`;
    const total = Number(user.balance_baht) + 1;

    const key = crypto.randomUUID();
    const res = await fetch(`${API}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: key,
        user_id: ALICE_ID,
        asset_id: ASSET_ID,
        side: "BUY",
        quantity: total,
        price_baht: 1,
      }),
    });
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.status).toBe("CANCELLED");
  });

  test("should cancel BUY when stock is zero", async () => {
    // exhaust stock
    await sql`UPDATE assets SET available_quantity = 0 WHERE id = ${ASSET_ID}`;

    const key = crypto.randomUUID();
    const res = await fetch(`${API}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: key,
        user_id: BOB_ID,
        asset_id: ASSET_ID,
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    expect(body.status).toBe("CANCELLED");

    // restore stock
    await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
  });
});

describe("Race Condition — Concurrent Orders", () => {
  test(
    "only one order succeeds when two users race for last stock item",
    async () => {
      // Set stock to 1 — last item
      await sql`UPDATE users SET balance_baht = 150000 WHERE id = ${ALICE_ID}`;
      await sql`UPDATE users SET balance_baht = 300000 WHERE id = ${BOB_ID}`;
      await sql`UPDATE assets SET available_quantity = 1 WHERE id = ${ASSET_ID}`;
      await sql`UPDATE portfolios SET gold_grams = 0`;

      // Fire two concurrent BUY orders simultaneously
      const results = await Promise.allSettled([
        (async () => {
          const res = await fetch(`${API}/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              idempotency_key: crypto.randomUUID(),
              user_id: ALICE_ID,
              asset_id: ASSET_ID,
              side: "BUY",
              quantity: 1,
              price_baht: 30000,
            }),
          });
          return { status: res.status, body: await res.json() };
        })(),
        (async () => {
          const res = await fetch(`${API}/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              idempotency_key: crypto.randomUUID(),
              user_id: BOB_ID,
              asset_id: ASSET_ID,
              side: "BUY",
              quantity: 1,
              price_baht: 30000,
            }),
          });
          return { status: res.status, body: await res.json() };
        })(),
      ]);

      const executed = results.filter(
        (r) => r.status === "fulfilled" && r.value.body.status === "EXECUTED"
      );
      const notExecuted = results.filter(
        (r) =>
          r.status === "fulfilled" && r.value.body.status !== "EXECUTED"
      );

      // ── ACID Assertions ──
      // 1. Exactly 1 order executed (stock was 1)
      expect(executed.length).toBe(1);

      // 2. The other must NOT succeed (FAILED=lock busy or CANCELLED=no stock)
      expect(notExecuted.length).toBe(1);

      // 3. Atomicity: stock is exactly 0 (not negative)
      const [asset] = await sql`SELECT available_quantity FROM assets WHERE id = ${ASSET_ID}`;
      expect(Number(asset.available_quantity)).toBe(0);

      // 4. Consistency: winner's balance decreased by 30,000
      if (executed[0]?.status === "fulfilled") {
        const winnerId = executed[0].value.body.order_id;
        const [order] =
          await sql`SELECT user_id FROM orders WHERE id = ${winnerId}`;
        const [winner] =
          await sql`SELECT balance_baht FROM users WHERE id = ${order.user_id}`;

        if (order.user_id === ALICE_ID) {
          expect(Number(winner.balance_baht)).toBe(120000);
        } else {
          expect(Number(winner.balance_baht)).toBe(270000);
        }
      }

      // restore stock
      await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
    },
    { timeout: 10_000 }
  );
});

describe("Zero Discrepancy — Financial Integrity", () => {
  test("SUM of all money + gold value must be conserved", async () => {
    await sql`UPDATE users SET balance_baht = 150000 WHERE id = ${ALICE_ID}`;
    await sql`UPDATE users SET balance_baht = 300000 WHERE id = ${BOB_ID}`;
    await sql`UPDATE assets SET available_quantity = 5 WHERE id = ${ASSET_ID}`;
    await sql`UPDATE portfolios SET gold_grams = 0`;
    await sql`DELETE FROM orders`;
    await redis.flushall();

    const before = await getFinancialSnapshot();

    // Execute 3 valid orders
    const orders = [
      {
        idempotency_key: crypto.randomUUID(),
        user_id: ALICE_ID,
        asset_id: ASSET_ID,
        side: "BUY" as const,
        quantity: 2,
        price_baht: 30000,
      },
      {
        idempotency_key: crypto.randomUUID(),
        user_id: BOB_ID,
        asset_id: ASSET_ID,
        side: "BUY" as const,
        quantity: 1,
        price_baht: 30000,
      },
      {
        idempotency_key: crypto.randomUUID(),
        user_id: ALICE_ID,
        asset_id: ASSET_ID,
        side: "BUY" as const,
        quantity: 1,
        price_baht: 30000,
      },
    ];

    for (const o of orders) {
      await fetch(`${API}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(o),
      });
    }

    const after = await getFinancialSnapshot();

    // Money spent = 2×30000 + 1×30000 + 1×30000 = 120000
    // Gold received = 4 × 15.244 = 60.976 grams
    // Total money in system = cash + goldValue — should be conserved

    // All money: sum of all user balances
    // All gold value: sum of all gold_grams * 30000/15.244 (price per gram)
    const pricePerGram = 30000 / 15.244;

    const beforeTotal =
      before.totalCash + before.totalGoldGrams * pricePerGram;
    const afterTotal =
      after.totalCash + after.totalGoldGrams * pricePerGram;

    console.log({
      before: { cash: before.totalCash, gold: before.totalGoldGrams },
      after: { cash: after.totalCash, gold: after.totalGoldGrams },
      beforeTotal,
      afterTotal,
      diff: afterTotal - beforeTotal,
    });

    // Due to NUMERIC precision, values should match exactly
    // The total "system value" is conserved
    expect(Math.abs(afterTotal - beforeTotal)).toBeLessThan(1);
  });
});

async function getFinancialSnapshot() {
  const [money] = await sql`SELECT COALESCE(SUM(balance_baht), 0) as total FROM users`;
  const [gold] = await sql`SELECT COALESCE(SUM(gold_grams), 0) as total FROM portfolios`;
  return {
    totalCash: Number(money.total),
    totalGoldGrams: Number(gold.total),
  };
}
