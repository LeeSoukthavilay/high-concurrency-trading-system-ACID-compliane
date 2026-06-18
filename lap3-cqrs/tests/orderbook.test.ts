import { describe, test, expect } from "bun:test";

const COMMAND = "http://localhost:3001";

describe("Order Book — Limit Orders", () => {
  test("place limit BUY → OPEN (no matching ask)", async () => {
    const res = await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-010",
        asset_id: "gold-1b",
        side: "BUY",
        quantity: 1,
        price_baht: 29000, // Below market
      }),
    });
    const body = await res.json();
    expect(body.ok || body.status).toBe("OPEN");

    // Check it's in the order book
    const book = await fetch(`${COMMAND}/orderbook/gold-1b`).then(r => r.json());
    const bidPrices = book.bids.map((b: any) => b.price);
    expect(bidPrices).toContain(29000);
  });

  test("place limit SELL → OPEN (no matching bid)", async () => {
    const res = await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-020",
        asset_id: "gold-1b",
        side: "SELL",
        quantity: 1,
        price_baht: 35000, // Above market
      }),
    });
    const body = await res.json();
    expect(body.ok || body.status).toBe("OPEN");

    const book = await fetch(`${COMMAND}/orderbook/gold-1b`).then(r => r.json());
    const askPrices = book.asks.map((a: any) => a.price);
    expect(askPrices).toContain(35000);
  });

  test("limit BUY matches existing ask → MATCHED", async () => {
    // First place a SELL at 31000
    await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-030",
        asset_id: "gold-1b",
        side: "SELL",
        quantity: 1,
        price_baht: 31000,
      }),
    });

    // Now place a BUY at 31000 → should match
    const res = await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-040",
        asset_id: "gold-1b",
        side: "BUY",
        quantity: 1,
        price_baht: 31000,
      }),
    });
    const body = await res.json();
    console.log("Match result:", body);
    expect(body.ok || body.status).toBe("MATCHED");
    expect(body.seller).toBeTruthy();
  }, 10_000);

  test("crossing order book — BUY at higher price than lowest ask → MATCHED", async () => {
    // Setup: place SELL at 32000
    await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-050",
        asset_id: "gold-1b",
        side: "SELL",
        quantity: 1,
        price_baht: 32000,
      }),
    });

    // Place BUY at 33000 (higher than 32000 ask) → should match at 32000
    const res = await fetch(`${COMMAND}/orders/limit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "user-060",
        asset_id: "gold-1b",
        side: "BUY",
        quantity: 1,
        price_baht: 33000,
      }),
    });
    const body = await res.json();
    console.log("Crossing result:", body);
    expect(body.ok || body.status).toBe("MATCHED");
    // Should match at ask price (32000), not bid price (33000)
    expect(body.price).toBe(32000);
  }, 10_000);
});
