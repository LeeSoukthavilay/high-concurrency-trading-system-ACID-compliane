import { describe, test, expect, beforeAll } from "bun:test";

const GATEWAY = "http://localhost:3000";
const ASSET = "gold-1b";
const USERS = { alice: "alice", bob: "bob", charlie: "charlie" };

type DBName = "order" | "wallet" | "inventory";

const DB_SERVICE: Record<DBName, string> = {
  order: "postgres-order",
  wallet: "postgres-wallet",
  inventory: "postgres-inventory",
};

function dbQuery(db: DBName, query: string): string {
  const res = Bun.spawnSync(
    ["docker", "compose", "exec", "-T", DB_SERVICE[db], "psql", "-U", "trader", "-d", `${db}_db`, "-t", "-A", "-c", query],
    { stdout: "pipe", stderr: "pipe" }
  );
  return res.stdout.toString().trim();
}

beforeAll(() => {
  // Reset all DBs to seed state
  dbQuery("order", "DELETE FROM orders");
  dbQuery("wallet", "UPDATE wallets SET balance_baht=150000, held_baht=0; DELETE FROM wallet_transactions");
  dbQuery("inventory", "UPDATE assets SET available_quantity=2, held_quantity=0 WHERE id='gold-1b'; DELETE FROM inventory_transactions");
});

describe("Saga Orchestration — Happy Path", () => {
  test("single BUY order → EXECUTED", async () => {
    const res = await fetch(`${GATEWAY}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: `orch-happy-${crypto.randomUUID()}`,
        user_id: USERS.alice,
        asset_id: ASSET,
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    console.log("Happy path response:", body);
    expect(body.status).toBe("EXECUTED");

    const walletLine = dbQuery("wallet", "SELECT balance_baht, held_baht FROM wallets WHERE user_id='alice'");
    const [balance, held] = walletLine.split("|").map(Number);
    expect(balance).toBe(120000);
    expect(held).toBe(0);

    const invLine = dbQuery("inventory", "SELECT available_quantity, held_quantity FROM assets WHERE id='gold-1b'");
    const [avail, heldInv] = invLine.split("|").map(Number);
    expect(avail).toBe(1);
    expect(heldInv).toBe(0);
  }, 15_000);
});

describe("Saga Orchestration — Compensating Transaction", () => {
  test("BUY when stock=0 → CANCELLED + money released", async () => {
    // Exhaust stock
    dbQuery("inventory", "UPDATE assets SET available_quantity=0 WHERE id='gold-1b'");
    dbQuery("wallet", "UPDATE wallets SET balance_baht=150000, held_baht=0 WHERE user_id='bob'");

    const res = await fetch(`${GATEWAY}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotency_key: `orch-comp-${crypto.randomUUID()}`,
        user_id: USERS.bob,
        asset_id: ASSET,
        side: "BUY",
        quantity: 1,
        price_baht: 30000,
      }),
    });
    const body = await res.json();
    console.log("Compensating response:", body);
    expect(body.status).toBe("CANCELLED");

    // Money was reserved then RELEASED (compensating!)
    const walletLine = dbQuery("wallet", "SELECT balance_baht, held_baht FROM wallets WHERE user_id='bob'");
    const [balance, held] = walletLine.split("|").map(Number);
    expect(balance).toBe(150000); // Restored!
    expect(held).toBe(0);

    // Restore
    dbQuery("inventory", "UPDATE assets SET available_quantity=2 WHERE id='gold-1b'");
  }, 15_000);
});

describe("Saga Orchestration — Race Condition (3 users, 2 stock)", () => {
  test("3 concurrent BUY orders → 2 EXECUTED, 1 CANCELLED", async () => {
    // Reset
    dbQuery("wallet", "UPDATE wallets SET balance_baht=150000, held_baht=0");
    dbQuery("inventory", "UPDATE assets SET available_quantity=2, held_quantity=0 WHERE id='gold-1b'");
    dbQuery("order", "DELETE FROM orders");

    const orders = [USERS.alice, USERS.bob, USERS.charlie].map((user) =>
      fetch(`${GATEWAY}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: `orch-race-${crypto.randomUUID()}`,
          user_id: user,
          asset_id: ASSET,
          side: "BUY" as const,
          quantity: 1,
          price_baht: 30000,
        }),
      }).then((r) => r.json())
    );

    const results = await Promise.all(orders);
    console.log("Race results:", results.map((r: any) => `${r.status}: ${r.message}`));

    const executed = results.filter((r: any) => r.status === "EXECUTED");
    const cancelled = results.filter((r: any) => r.status === "CANCELLED");

    expect(executed.length).toBe(2);
    expect(cancelled.length).toBe(1);

    // Zero Discrepancy
    const totalBalance = Number(dbQuery("wallet", "SELECT SUM(balance_baht) FROM wallets"));
    expect(totalBalance).toBe(390000); // 450000 - 2×30000

    const stock = Number(dbQuery("inventory", "SELECT available_quantity FROM assets WHERE id='gold-1b'"));
    expect(stock).toBe(0);
  }, 30_000);
});
