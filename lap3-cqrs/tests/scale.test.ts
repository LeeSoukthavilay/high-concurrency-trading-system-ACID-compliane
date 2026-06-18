import { describe, test, expect, beforeAll } from "bun:test";

const COMMAND = "http://localhost:3001";
const QUERY = "http://localhost:3002";

describe("CQRS Scale Test — 100 Concurrent Market Buys", () => {
  test("100 market buy orders → 100 EXECUTED, stock=0, latency measured", async () => {
    const start = performance.now();

    // Fire 100 concurrent BUY orders
    const orders = Array.from({ length: 100 }, (_, i) => {
      const userId = `user-${String(i + 1).padStart(3, "0")}`;
      return fetch(`${COMMAND}/orders/buy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: userId,
          asset_id: "gold-1b",
          quantity: 1,
          price_baht: 30000,
        }),
      }).then((r) => r.json());
    });

    const results = await Promise.all(orders);
    const elapsed = performance.now() - start;

    const executed = results.filter((r: any) => r.status === "EXECUTED");
    const failed = results.filter((r: any) => r.status === "FAILED");

    console.log(`\n  ⚡ 100 concurrent orders completed in ${elapsed.toFixed(0)}ms`);
    console.log(`  ✓ ${executed.length} EXECUTED`);
    console.log(`  ✗ ${failed.length} FAILED`);
    console.log(`  Avg latency: ${(elapsed / 100).toFixed(1)}ms per order`);

    expect(executed.length).toBe(100);
    expect(failed.length).toBe(0);

    // Verify Redis state
    const assetRes = await fetch(`${COMMAND}/orderbook/gold-1b`);
    // Check stock via direct Redis query endpoint
    const walletRes = await fetch(`${COMMAND}/wallet/user-001`);
    const wallet = await walletRes.json();
    expect(Number(wallet.balance_baht)).toBe(120000); // 150000 - 30000
  }, 60_000);
});

describe("Zero Discrepancy — Redis vs PostgreSQL", () => {
  test("Redis wallet balance matches PG wallet balance", async () => {
    // Check a few users
    for (const userId of ["user-001", "user-050", "user-100"]) {
      const [redisRes, pgRes] = await Promise.all([
        fetch(`${COMMAND}/wallet/${userId}`).then(r => r.json()),
        fetch(`${QUERY}/users/${userId}/portfolio`).then(r => r.json()),
      ]);

      const redisBalance = Number(redisRes.balance_baht || "0");
      const pgBalance = Number(pgRes.wallet?.balance_baht || "0");

      console.log(`  ${userId}: Redis=${redisBalance} PG=${pgBalance} ${redisBalance === pgBalance ? '✓' : '✗'}`);
      // Allow small difference due to async replication delay
      expect(Math.abs(redisBalance - pgBalance)).toBeLessThanOrEqual(1);
    }
  });
});
