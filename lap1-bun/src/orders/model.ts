export type OrderSide = "BUY" | "SELL";
export type OrderStatus =
  | "PENDING"
  | "EXECUTED"
  | "CANCELLED"
  | "FAILED";

export interface CreateOrderInput {
  idempotency_key: string;
  user_id: string;
  asset_id: string;
  side: OrderSide;
  quantity: number;
  price_baht: number;
}

export interface Order {
  id: string;
  idempotency_key: string;
  user_id: string;
  asset_id: string;
  side: OrderSide;
  quantity: number;
  price_baht: number;
  status: OrderStatus;
  created_at: string;
}

export interface OrderResponse {
  order_id: string;
  status: OrderStatus;
  idempotency_key: string;
  message: string;
}
