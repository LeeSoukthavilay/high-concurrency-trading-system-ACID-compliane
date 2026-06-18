# Lap 1 — RDBMS Monolith Trading System

> Bun + Elysia + PostgreSQL + Redis — พิสูจน์ ACID Compliance และ Zero Discrepancy ด้วย Pessimistic Locking

---

## สถาปัตยกรรม

```
┌──────────┐      ┌─────────────────┐      ┌──────────────┐
│  Client  │─────▶│  Elysia Server  │─────▶│  PostgreSQL  │
│  (curl)  │      │  (Bun :3000)    │      │  (PRIMARY)   │
└──────────┘      │                 │      │              │
                  │  1. Idempotency │      │  users       │
                  │  2. Redis Lock  │      │  assets      │
                  │  3. BEGIN...COMMIT      │  portfolios  │
                  │  4. Release Lock│      │  orders      │
                  │                 │      └──────────────┘
                  └────────┬────────┘
                           │
                    ┌──────▼──────┐
                    │    Redis    │
                    │  Lock +     │
                    │  Idempotency│
                    │  Cache      │
                    └─────────────┘
```

## Flow ของ 1 Order

```
POST /orders  (Idempotency-Key: uuid, user_id, asset_id, side, quantity, price_baht)
     │
     ▼
┌─────────────────────────────┐
│ Step 1: Idempotency Check   │  Redis GET idem:{key}
│   - EXECUTED/FAILED → ตอบเลย │  fallback: DB SELECT
│   - PROCESSING → 409         │
│   - ไม่เคยเห็น → ดำเนินการต่อ  │
└─────────────┬───────────────┘
              ▼
┌─────────────────────────────┐
│ Step 2: Distributed Lock    │  Redis SET lock:asset:{id} NX PX 5000
│   - ได้ Lock → ดำเนินการต่อ   │  Token = randomUUID
│   - ไม่ได้ → ตอบ FAILED      │
└─────────────┬───────────────┘
              ▼
┌─────────────────────────────┐
│ Step 3: ACID Transaction     │  sql.begin(async (tx) => {
│                              │
│  3a. SELECT asset FOR UPDATE │    ล็อกแถว asset — ป้องกัน race
│      ถ้า available < qty     │    → throw CANCELLED
│                              │
│  3b. BUY:                    │
│      SELECT user FOR UPDATE  │    ล็อกแถว user
│      ถ้า balance < totalCost │    → throw CANCELLED
│      UPDATE balance - cost   │    ตัดเงิน
│      UPSERT gold + qty       │    เพิ่มทองใน portfolio
│                              │
│      SELL:                   │
│      SELECT portfolio FOR UPDATE  ล็อกแถว portfolio
│      ถ้า gold < qty          │    → throw CANCELLED
│      UPDATE gold - qty       │    ตัดทอง
│      UPDATE balance + revenue│    เพิ่มเงิน
│                              │
│  3c. UPDATE asset qty - 1   │    ลดสต็อก
│  3d. INSERT INTO orders     │    UNIQUE(idempotency_key) = DB guard
│                              │
│  ) → COMMIT หรือ ROLLBACK    │
└─────────────┬───────────────┘
              ▼
┌─────────────────────────────┐
│ Step 4: Release Lock         │  Lua script: GET + check token + DEL
│   (finally block เสมอ)       │  ป้องกันลบ lock คนอื่น
└─────────────┬───────────────┘
              ▼
┌─────────────────────────────┐
│ Step 5: Cache Result         │  Redis SETEX idem:{key} (TTL 24h)
│   markFinal(EXECUTED/FAILED) │  เก็บ response JSON
└─────────────────────────────┘
```

## การรับประกัน ACID

| คุณสมบัติ | กลไก | Layer |
|-----------|------|-------|
| **Atomicity** | `BEGIN...COMMIT` — สำเร็จหมด หรือ rollback ทั้งหมด | PostgreSQL |
| **Consistency** | `CHECK` constraints (`balance >= 0`, `quantity > 0`), `NUMERIC` type | PostgreSQL |
| **Isolation** | `SELECT ... FOR UPDATE` (Pessimistic Lock) + Redis Distributed Lock | PostgreSQL + Redis |
| **Durability** | PostgreSQL WAL (Write-Ahead Log) — ข้อมูลไม่หายหลัง commit | PostgreSQL |

**Idempotency**: สองชั้น (Defense in Depth)
- Redis cache — เร็ว, TTL 24h
- DB `UNIQUE(idempotency_key)` — safety net ป้องกัน duplicate ถ้า Redis หาย

**Zero Discrepancy** พิสูจน์ด้วย Double-Entry:
- `SUM(user.balance_baht)` + มูลค่าทอง `SUM(portfolio.gold_grams) × price_per_gram` = ค่าคงที่ก่อนและหลังทุกธุรกรรม

---

## การติดตั้งและรัน

```bash
# 1. ติดตั้ง dependencies
bun install

# 2. Start PostgreSQL + Redis
bun run db:up

# 3. รัน server (development mode, hot-reload)
bun run dev

# 4. เช็คว่า server ทำงาน
curl http://localhost:3000/health
# → {"status":"healthy","db":"connected"}
```

## การรันเทสต์

### Integration Tests (Bun test runner)

```bash
# รันทั้งหมด
bun test

# รันเฉพาะไฟล์
bun test tests/concurrent.test.ts
bun test tests/idempotency.test.ts
```

**สิ่งที่ทดสอบ**:

| Test | ไฟล์ | ตรวจสอบอะไร |
|------|------|------------|
| BUY สำเร็จ | `concurrent.test.ts` | สร้าง order, ตัดเงิน, เพิ่มทอง, ลดสต็อก |
| BUY เงินไม่พอ | `concurrent.test.ts` | 422 CANCELLED, เงินไม่เปลี่ยน |
| BUY ของหมด | `concurrent.test.ts` | CANCELLED เมื่อ stock=0 |
| **Race Condition** | `concurrent.test.ts` | 2 users แข่งซื้อของชิ้นสุดท้าย — 1 EXECUTED, 1 FAILED |
| **Zero Discrepancy** | `concurrent.test.ts` | เงิน + มูลค่าทอง = ค่าคงที่ หลัง 3 orders |
| Idempotency ซ้ำคีย์ | `idempotency.test.ts` | คีย์เดิม 2 รอบ → response เดิม, หักเงินครั้งเดียว |
| Idempotency concurrent | `idempotency.test.ts` | 5 requests คีย์เดียวกันพร้อมกัน → execute ครั้งเดียว |

### Shell Race Test (curl + psql)

```bash
# ต้องรัน server ก่อน (bun run dev)
bun run race-test
```

**สิ่งที่ทดสอบ**:
1. Reset DB + Redis ให้เหลือ stock=1
2. ยิง curl 2 ตัวพร้อมกัน (Alice vs Bob)
3. ตรวจสอบด้วย psql โดยตรง:
   - Stock = 0 (ไม่ oversell)
   - 1 order EXECUTED
   - 1 order total (loser's tx rolled back — Atomicity)
   - Winner's balance ลดลง 30,000
   - Cash change = -30,000 (Conservation of money)

**ตัวอย่างผลลัพธ์**:

```
════════════════════════════════════════════════════════
  Lap 1 — Race Condition Test (Shell Script)
  Scenario: Alice vs Bob แข่งซื้อทองก้อนสุดท้าย
════════════════════════════════════════════════════════

[3] Firing 2 concurrent BUY orders...
    ┌────────┬──────────┬───────────────────────────────────────┐
    │ User   │ HTTP     │ Response                              │
    ├────────┼──────────┼───────────────────────────────────────┤
    │ Alice  │ 200      │ EXECUTED                              │
    │ Bob    │ 500      │ FAILED                                │
    └────────┴──────────┴───────────────────────────────────────┘

[5] ACID Assertions:
    ✓ Stock = 0 (no overselling)
    ✓ Exactly 1 order EXECUTED
    ✓ Exactly 1 order total (loser's order rolled back — Atomicity)
    ✓ Winner balance correctly deducted
    ✓ Money deducted exactly 30,000 THB

════════════════════════════════════════════════════════
  Results: 5 passed, 0 failed
════════════════════════════════════════════════════════
```

## API Reference

### `POST /orders`

สร้างคำสั่งซื้อ/ขาย

```bash
curl -X POST http://localhost:3000/orders \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "550e8400-e29b-41d4-a716-446655440000",
    "user_id": "a0000000-0000-0000-0000-000000000001",
    "asset_id": "b0000000-0000-0000-0000-000000000001",
    "side": "BUY",
    "quantity": 1,
    "price_baht": 30000
  }'
```

**Response (200 — สำเร็จ)**:
```json
{
  "order_id": "uuid",
  "status": "EXECUTED",
  "idempotency_key": "...",
  "message": "Order executed successfully"
}
```

**Response (422 — ถูกยกเลิก)**:
```json
{
  "order_id": "",
  "status": "CANCELLED",
  "idempotency_key": "...",
  "message": "Insufficient stock available"
}
```

**Response (500 — ระบบไม่ว่าง)**:
```json
{
  "order_id": "",
  "status": "FAILED",
  "idempotency_key": "...",
  "message": "System is busy, please try again"
}
```

### `GET /orders/:id`

ดูสถานะ order

```bash
curl http://localhost:3000/orders/{order_id}
```

### `GET /health`

ตรวจสอบสถานะระบบ

```bash
curl http://localhost:3000/health
```

## การจัดการ Docker

```bash
# Start services
bun run db:up

# Stop and remove volumes (ล้างข้อมูลทั้งหมด)
bun run db:down

# Reset ทุกอย่าง (down + up ใหม่)
bun run db:reset
```

## Seed Data

| Table | Data |
|-------|------|
| `users` | Alice (150,000 THB), Bob (300,000 THB) |
| `assets` | ทองคำแท่ง 96.5% 1 บาท (15.244g) × 5 ก้อน |
| `portfolios` | Alice 0g, Bob 0g |

ราคาทดสอบ: 30,000 บาท/ก้อน
