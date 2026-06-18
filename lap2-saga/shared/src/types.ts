export const KAFKA_BROKER =
  process.env.KAFKA_BROKER ?? "localhost:19092";

// ── Topic Names ──
export const TOPICS = {
  SAGA_COMMANDS: "saga-commands",
  SAGA_EVENTS: "saga-events",
} as const;

// ── Event Types ──
export const EVENT_TYPES = {
  // Orchestration Commands
  RESERVE_MONEY: "ReserveMoney",
  RELEASE_MONEY: "ReleaseMoney",
  DEDUCT_MONEY: "DeductMoney",
  RESERVE_GOLD: "ReserveGold",
  RELEASE_GOLD: "ReleaseGold",
  DEDUCT_GOLD: "DeductGold",
  // Events (responses & choreography)
  MONEY_RESERVED: "MoneyReserved",
  MONEY_RELEASED: "MoneyReleased",
  MONEY_DEDUCTED: "MoneyDeducted",
  GOLD_RESERVED: "GoldReserved",
  GOLD_RELEASED: "GoldReleased",
  GOLD_DEDUCTED: "GoldDeducted",
  RESERVATION_FAILED: "ReservationFailed",
  ORDER_COMPLETED: "OrderCompleted",
  ORDER_CANCELLED: "OrderCancelled",
  ORDER_FAILED: "OrderFailed",
} as const;

// ── Event Payload Types ──
export interface SagaEvent {
  type: string;
  saga_id: string;
  event_id: string;
  user_id: string;
  asset_id: string;
  quantity: number;
  price_baht: number;
  // wallet-service specific
  amount_baht?: number;
  // inventory-service specific
  reason?: string;
  // response fields
  success?: boolean;
  timestamp: string;
}
