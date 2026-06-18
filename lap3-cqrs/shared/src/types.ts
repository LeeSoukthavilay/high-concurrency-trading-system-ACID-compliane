export const KAFKA_BROKER =
  process.env.KAFKA_BROKER ?? "localhost:19092";

export const TOPICS = {
  TRADE_EVENTS: "trade-events",
  ORDERBOOK_SNAPSHOTS: "orderbook-snapshots",
  WALLET_SNAPSHOTS: "wallet-snapshots",
  RECONCILIATION_EVENTS: "reconciliation-events",
} as const;

export const EVENT_TYPES = {
  ORDER_PLACED: "OrderPlaced",
  TRADE_EXECUTED: "TradeExecuted",
  ORDER_CANCELLED: "OrderCancelled",
  SNAPSHOT_CREATED: "SnapshotCreated",
  DISCREPANCY_FOUND: "DiscrepancyFound",
} as const;

export interface TradeEvent {
  type: string;
  trade_id: string;
  asset_id: string;
  buyer_id: string;
  seller_id: string;
  quantity: number;
  price_baht: number;
  trade_type: "MARKET" | "LIMIT_MATCH";
  timestamp: string;
  offset?: number;
}

export interface Order {
  order_id: string;
  user_id: string;
  asset_id: string;
  side: "BUY" | "SELL";
  quantity: number;
  price_baht: number;
  order_type: "MARKET" | "LIMIT";
  status: "OPEN" | "MATCHED" | "CANCELLED" | "EXECUTED";
  timestamp: string;
}

export interface ReconciliationResult {
  event_offset: number;
  status: "PASS" | "FAIL" | "AUTO_FIXED";
  expected: Record<string, unknown>;
  actual: Record<string, unknown>;
  details: string;
}
