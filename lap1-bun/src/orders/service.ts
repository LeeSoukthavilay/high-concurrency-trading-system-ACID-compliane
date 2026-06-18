import sql from "../db";
import { acquireLock, releaseLock } from "../lock";
import {
  checkIdempotency,
  markProcessing,
  markFinal,
} from "../idempotency";
import type { CreateOrderInput, OrderResponse } from "./model";

/**
 * Execute a BUY/SELL order within a single ACID transaction.
 *
 * Flow:
 * 1. Idempotency check (Redis → DB fallback)
 * 2. Redis Distributed Lock on asset
 * 3. BEGIN → validate → deduct → credit → update → COMMIT
 * 4. Release Lock
 * 5. Record idempotency result
 */
export async function executeOrder(
  input: CreateOrderInput
): Promise<OrderResponse> {
  const { idempotency_key, user_id, asset_id, side, quantity, price_baht } =
    input;

  // ── Step 1: Idempotency Check ──
  const existing = await checkIdempotency(idempotency_key);
  if (existing) {
    if (existing.status === "EXECUTED" || existing.status === "FAILED") {
      const cached = existing.response
        ? (JSON.parse(existing.response) as OrderResponse)
        : null;
      return {
        order_id: cached?.order_id ?? "",
        status: existing.status as OrderResponse["status"],
        idempotency_key,
        message:
          existing.status === "EXECUTED"
            ? "Order already executed (idempotent reply)"
            : "Order previously failed (idempotent reply)",
      };
    }
    if (existing.status === "PROCESSING") {
      return {
        order_id: "",
        status: "PENDING",
        idempotency_key,
        message: "Order is currently being processed, please retry",
      };
    }
  }

  // Mark as PROCESSING
  const marked = await markProcessing(idempotency_key);
  if (!marked) {
    // Race: another request just marked this key -> recurse to re-check
    return executeOrder(input);
  }

  // ── Step 2: Redis Distributed Lock ──
  const lockToken = await acquireLock(`asset:${asset_id}`);
  if (!lockToken) {
    await markFinal(idempotency_key, "FAILED", {
      order_id: "",
      status: "FAILED",
      idempotency_key,
      message: "System is busy, please try again",
    });
    return {
      order_id: "",
      status: "FAILED",
      idempotency_key,
      message: "System is busy, please try again",
    };
  }

  try {
    // ── Step 3: ACID Transaction (BEGIN...COMMIT) ──
    const result = await sql.begin(async (tx) => {
      // 3a. Lock asset row with pessimistic lock
      const [asset] = await tx`
        SELECT id, available_quantity
        FROM assets
        WHERE id = ${asset_id}
        FOR UPDATE
      `;
      if (!asset) {
        throw new TransactionError("CANCELLED", "Asset not found");
      }
      if (asset.available_quantity < quantity) {
        throw new TransactionError(
          "CANCELLED",
          "Insufficient stock available"
        );
      }

      // 3b. Validate buy/sell
      if (side === "BUY") {
        const totalCost = price_baht * quantity;
        const [user] = await tx`
          SELECT balance_baht FROM users WHERE id = ${user_id} FOR UPDATE
        `;
        if (!user) {
          throw new TransactionError("FAILED", "User not found");
        }
        if (user.balance_baht < totalCost) {
          throw new TransactionError(
            "CANCELLED",
            `Insufficient balance: need ${totalCost}, have ${user.balance_baht}`
          );
        }

        await tx`
          UPDATE users SET balance_baht = balance_baht - ${totalCost}
          WHERE id = ${user_id}
        `;
        await tx`
          INSERT INTO portfolios (user_id, asset_id, gold_grams)
          VALUES (${user_id}, ${asset_id}, ${quantity * 15.244})
          ON CONFLICT (user_id, asset_id)
          DO UPDATE SET gold_grams = portfolios.gold_grams + ${quantity * 15.244}
        `;
      } else {
        // SELL
        const [portfolio] = await tx`
          SELECT gold_grams FROM portfolios
          WHERE user_id = ${user_id} AND asset_id = ${asset_id}
          FOR UPDATE
        `;
        if (!portfolio || portfolio.gold_grams < quantity * 15.244) {
          throw new TransactionError(
            "CANCELLED",
            "Insufficient gold in portfolio"
          );
        }

        await tx`
          UPDATE portfolios
          SET gold_grams = gold_grams - ${quantity * 15.244}
          WHERE user_id = ${user_id} AND asset_id = ${asset_id}
        `;

        const totalRevenue = price_baht * quantity;
        await tx`
          UPDATE users SET balance_baht = balance_baht + ${totalRevenue}
          WHERE id = ${user_id}
        `;
      }

      // 3c. Deduct asset stock
      await tx`
        UPDATE assets
        SET available_quantity = available_quantity - ${quantity}
        WHERE id = ${asset_id}
      `;

      // 3d. Create order record (UNIQUE constraint on idempotency_key = DB-level guard)
      const [order] = await tx`
        INSERT INTO orders (idempotency_key, user_id, asset_id, side, quantity, price_baht, status)
        VALUES (${idempotency_key}, ${user_id}, ${asset_id}, ${side}, ${quantity}, ${price_baht}, 'EXECUTED')
        RETURNING id
      `;

      return {
        order_id: order.id as string,
        status: "EXECUTED" as const,
        idempotency_key,
        message: "Order executed successfully",
      } satisfies OrderResponse;
    });

    // ── Step 5: Record successful idempotency result ──
    await markFinal(idempotency_key, "EXECUTED", result);
    return result;
  } catch (err) {
    const status =
      err instanceof TransactionError ? err.status : "FAILED";
    const message = err instanceof Error ? err.message : "Unknown error";

    await markFinal(idempotency_key, status, {
      order_id: "",
      status,
      idempotency_key,
      message,
    });

    return {
      order_id: "",
      status,
      idempotency_key,
      message,
    };
  } finally {
    // ── Step 4: Release Lock ──
    await releaseLock(`asset:${asset_id}`, lockToken);
  }
}

class TransactionError extends Error {
  constructor(
    public status: "CANCELLED" | "FAILED",
    message: string
  ) {
    super(message);
    this.name = "TransactionError";
  }
}

export async function getOrder(id: string) {
  const [order] = await sql`
    SELECT id, idempotency_key, user_id, asset_id, side, quantity, price_baht, status, created_at
    FROM orders WHERE id = ${id}
  `;
  return order ?? null;
}
