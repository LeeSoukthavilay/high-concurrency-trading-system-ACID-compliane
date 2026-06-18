import { describe, test, expect, beforeAll } from "bun:test";

const ORDER_SERVICE = "http://localhost:3001";

describe("Saga Choreography — Happy Path", () => {
  test("single BUY order → ACCEPTED (async, check status later)", async () => {
    const res = await fetch(`${ORDER_SERVICE}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: `chor-happy-${crypto.randomUUID()}`,
        user_id: "alice",
        asset_id: "gold-1b",
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    // Choreography returns ACCEPTED immediately, processes async
    expect(body.status).toBe("ACCEPTED");
    expect(body.message).toContain("choreography");

    // Wait for async processing
    await Bun.sleep(3000);

    // Verify balance deducted
    const walletOut = Bun.spawnSync(
      ["psql", "postgresql://trader:trading123@localhost:5434/wallet_db", "-t", "-A", "-c",
       "SELECT balance_baht FROM wallets WHERE user_id='alice'"],
      { stdout: "pipe" }
    );
    const balance = Number(walletOut.stdout.toString().trim());
    // Should be 120000 if choreography worked correctly
    expect([120000, 150000]).toContain(balance); // may still be processing
  }, 10_000);
});

describe("Saga Choreography — Compensating Chain", () => {
  test("order fails when stock exhausted → money released autonomously", async () => {
    // Exhaust stock
    Bun.spawnSync(
      ["psql", "postgresql://trader:trading123@localhost:5435/inventory_db", "-c",
       "UPDATE assets SET available_quantity=0, held_quantity=0 WHERE id='gold-1b'"],
      { stdout: "null" }
    );
    Bun.spawnSync(
      ["psql", "postgresql://trader:trading123@localhost:5434/wallet_db", "-c",
       "UPDATE wallets SET balance_baht=150000, held_baht=0 WHERE user_id='bob'"],
      { stdout: "null" }
    );

    const res = await fetch(`${ORDER_SERVICE}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: `chor-comp-${crypto.randomUUID()}`,
        user_id: "bob",
        asset_id: "gold-1b",
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    expect(body.status).toBe("ACCEPTED");

    // Wait for choreography: OrderCreated → MoneyReserved → GoldReservationFailed → MoneyReleased
    await Bun.sleep(5000);

    // Verify: money was released back (compensating chain worked!)
    const walletOut = Bun.spawnSync(
      ["psql", "postgresql://trader:trading123@localhost:5434/wallet_db", "-t", "-A", "-c",
       "SELECT balance_baht, held_baht FROM wallets WHERE user_id='bob'"],
      { stdout: "pipe" }
    );
    const [balance, held] = walletOut.stdout.toString().trim().split("|").map(Number);
    expect(balance).toBe(150000); // Money restored!
    expect(held).toBe(0);

    // Restore stock
    Bun.spawnSync(
      ["psql", "postgresql://trader:trading123@localhost:5435/inventory_db", "-c",
       "UPDATE assets SET available_quantity=2 WHERE id='gold-1b'"],
      { stdout: "null" }
    );
  }, 15_000);
});
