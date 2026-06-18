import Redis from "ioredis";
import { readFileSync } from "fs";

const redis = new Redis({
  host: process.env.REDIS_HOST ?? "localhost",
  port: Number(process.env.REDIS_PORT ?? 6379),
  maxRetriesPerRequest: 3,
});

// Load Lua scripts from files
const LUA_DIR = new URL("lua/", import.meta.url).pathname;
const MARKET_BUY = readFileSync(LUA_DIR + "market-buy.lua", "utf-8");
const MARKET_SELL = readFileSync(LUA_DIR + "market-sell.lua", "utf-8");
const MATCH_ORDER = readFileSync(LUA_DIR + "match-order.lua", "utf-8");

const GOLD_PER_BAHT = 15.244;

async function runLua(script: string, numKeys: number, ...args: string[]): Promise<Record<string, unknown>> {
  const raw = await (redis as any).eval(script, numKeys, ...args) as string;
  // Lua scripts now return cjson.encode'd JSON strings
  return JSON.parse(raw) as Record<string, unknown>;
}

export async function marketBuy(
  user_id: string, asset_id: string, quantity: number, price_baht: number
): Promise<Record<string, unknown>> {
  const trade_id = crypto.randomUUID();
  const amount_baht = price_baht * quantity;
  const gold_grams = +(quantity * GOLD_PER_BAHT).toFixed(6);

  const result = await runLua(MARKET_BUY, 4,
    `wallet:${user_id}`, `asset:${asset_id}`,
    `portfolio:${user_id}:${asset_id}`, `trades:${asset_id}`,
    trade_id, amount_baht.toString(), gold_grams.toString(),
    quantity.toString(), price_baht.toString(),
    user_id, asset_id, new Date().toISOString()
  );

  if (result.err) return { error: result.err };
  return { ...result, trade_id, amount_baht, gold_grams, user_id, asset_id, quantity, price_baht };
}

export async function marketSell(
  user_id: string, asset_id: string, quantity: number, price_baht: number
): Promise<Record<string, unknown>> {
  const trade_id = crypto.randomUUID();
  const amount_baht = price_baht * quantity;
  const gold_grams = +(quantity * GOLD_PER_BAHT).toFixed(6);

  const result = await runLua(MARKET_SELL, 4,
    `wallet:${user_id}`, `asset:${asset_id}`,
    `portfolio:${user_id}:${asset_id}`, `trades:${asset_id}`,
    trade_id, amount_baht.toString(), gold_grams.toString(),
    quantity.toString(), price_baht.toString(),
    user_id, asset_id, new Date().toISOString()
  );

  if (result.err) return { error: result.err };
  return { ...result, trade_id, amount_baht, gold_grams, user_id, asset_id, quantity, price_baht };
}

export async function placeLimitOrder(
  user_id: string, asset_id: string, side: "BUY" | "SELL",
  quantity: number, price_baht: number
): Promise<Record<string, unknown>> {
  const trade_id = crypto.randomUUID();
  const gold_grams = +(quantity * GOLD_PER_BAHT).toFixed(6);
  const wallet_buyer = `wallet:${side === "BUY" ? user_id : "MARKET"}`;
  const wallet_seller = `wallet:${side === "SELL" ? user_id : "MARKET"}`;
  const portfolio_buyer = `portfolio:${side === "BUY" ? user_id : "MARKET"}:${asset_id}`;
  const portfolio_seller = `portfolio:${side === "SELL" ? user_id : "MARKET"}:${asset_id}`;

  const result = await runLua(MATCH_ORDER, 8,
    `orderbook:${asset_id}:buy`, `orderbook:${asset_id}:sell`,
    wallet_buyer, wallet_seller, portfolio_buyer, portfolio_seller,
    `asset:${asset_id}`, `trades:${asset_id}`,
    side, price_baht.toString(), quantity.toString(), user_id,
    trade_id, new Date().toISOString(), gold_grams.toString()
  );

  if (result.err) return { error: result.err };
  return { ...result, trade_id, user_id, asset_id, side, quantity, price_baht };
}

// Order book inspection
export async function getOrderBook(asset_id: string) {
  const [bids, asks] = await Promise.all([
    redis.zrange(`orderbook:${asset_id}:buy`, 0, -1, "WITHSCORES"),
    redis.zrange(`orderbook:${asset_id}:sell`, 0, -1, "WITHSCORES"),
  ]);
  return { bids: formatBook(bids), asks: formatBook(asks) };
}

function formatBook(data: string[]): { price: number; order_ref: string }[] {
  const result: { price: number; order_ref: string }[] = [];
  for (let i = 0; i < data.length; i += 2) {
    result.push({ order_ref: data[i]!, price: Number(data[i + 1]) });
  }
  return result;
}

export async function getWallet(user_id: string) {
  return redis.hgetall(`wallet:${user_id}`);
}

export async function getPortfolio(user_id: string, asset_id: string) {
  return redis.hgetall(`portfolio:${user_id}:${asset_id}`);
}

export async function getAsset(asset_id: string) {
  return redis.hgetall(`asset:${asset_id}`);
}

// Full state snapshot for reconciliation
export async function getFullState() {
  const walletKeys = await redis.keys("wallet:*");
  const wallets: Record<string, Record<string, string>> = {};
  for (const key of walletKeys) {
    if (!key.includes("MARKET")) {
      wallets[key.replace("wallet:", "")] = await redis.hgetall(key);
    }
  }
  const assetKeys = await redis.keys("asset:*");
  const assets: Record<string, Record<string, string>> = {};
  for (const key of assetKeys) {
    assets[key.replace("asset:", "")] = await redis.hgetall(key);
  }
  return { wallets, assets };
}

export default redis;
