# Lap 3 — Event-Driven + CQRS / In-Memory Grid

> Bun + Elysia + Redis Lua + Kafka (Redpanda) + PostgreSQL — High-Frequency Trading Architecture

---

## Architecture — CQRS with In-Memory Processing

```
                          WRITE PATH (Command)
                     ⚡ <1ms In-Memory processing
┌──────────┐     ┌──────────────┐     ┌─────────────┐
│  Client  │────▶│   Gateway    │────▶│  Command    │
│  (curl)  │     │  (:3000)     │     │  Service    │
└──────────┘     └──────────────┘     │  (:3001)    │
                                      │             │
                                      │  Redis Lua  │────── Redis (In-Memory)
                                      │  Atomic     │       ├── wallet:{uid}
                                      │  Scripts    │       ├── asset:{aid}
                                      │             │       ├── portfolio:{uid}:{aid}
                                      │  Order Book │       ├── orderbook:{aid}:buy/sell
                                      │  Matching   │       └── trades:{aid} (Stream)
                                      └──────┬──────┘
                                             │
                                    ┌────────▼────────┐
                                    │     Kafka       │
                                    │  trade-events   │ ← Write-Ahead Log
                                    │  (immutable)    │ ← Append-Only
                                    └────┬───────┬────┘
                                         │       │
                         ┌───────────────┘       └───────────────┐
                         ▼                                       ▼
           ┌──────────────────┐                    ┌──────────────────┐
           │  Query Service   │                    │ Reconciliation   │
           │  (:3002)         │                    │  Service         │
           │                  │                    │                  │
           │  Kafka Consumer  │                    │  Validate:       │
           │  ↓               │                    │  Expected(Events) │
           │  PostgreSQL      │                    │  vs Actual(Redis) │
           │  (Source of Truth│                    │  → Auto-fix      │
           │   Materialized   │                    │  → Log + Alert   │
           │   View)          │                    └──────────────────┘
           └──────────────────┘

                          READ PATH (Query)
                     PostgreSQL Materialized View
```

### เปรียบเทียบทั้ง 3 สถาปัตยกรรม

| | Lap 1 (Monolith) | Lap 2 (Microservices) | Lap 3 (CQRS) |
|---|---|---|---|
| **Architecture** | Service เดี่ยว | 3 Services + Kafka | Command/Query + Kafka |
| **Write Speed** | 10-100ms (DB Lock) | 50-500ms (Network + 3 hops) | <1ms (Redis In-Memory) |
| **Read Speed** | 1-10ms (DB Query) | 1-10ms (DB Query) | <1ms (Redis Read) |
| **ACID** | ✅ 100% (DB Transaction) | ⚠️ Eventual (Saga) | ⚠️ Eventual (Event Sourcing) |
| **Order Book** | ❌ | ❌ | ✅ Redis Sorted Set |
| **Match Engine** | ❌ | ❌ | ✅ Lua Atomic Script |
| **Audit Trail** | DB WAL | Kafka Events | Kafka Immutable Log |
| **Scale** | Vertical | Horizontal (per Service) | Horizontal (Read/Write แยก) |
| **Zero Discrepancy** | DB Guarantees | Reconciliation Script | Continuous Reconciliation |

---

## Core Innovation: Redis Lua Atomic Scripts

Redis ประมวลผลแบบ Single-Threaded — ทำให้ Lua script ทั้งหมดรันแบบ **Atomic**: ไม่มี Transaction อื่นแทรกระหว่างกลาง

```lua
-- Atomic Market Buy (command-service/src/lua/market-buy.lua)
-- All 4 operations execute atomically in Redis single thread:
redis.call('HINCRBY', wallet_key, 'balance_baht', -amount_baht)   -- 1. Deduct money
redis.call('HINCRBYFLOAT', portfolio_key, 'gold_grams', gold_grams) -- 2. Add gold
redis.call('HINCRBY', asset_key, 'available', -quantity)          -- 3. Reduce stock
redis.call('XADD', trade_stream, '*', ...)                        -- 4. Record trade
-- = Atomic, no lock needed, <1ms latency
```

**เทียบกับ Lap 1/2:**
- Lap 1: `SELECT FOR UPDATE` → DB Lock → Wait → 10-100ms
- Lap 2: ReserveMoney → Network → ReserveGold → Network → 50-500ms
- Lap 3: Lua Script → Execute in Redis thread → <1ms ✨

---

## Order Book Matching Engine

```lua
-- Atomic Limit Order Match (command-service/src/lua/match-order.lua)
-- BUY order:
--   1. ZRANGE orderbook:{asset}:sell → find lowest ask
--   2. If bid_price >= ask_price → MATCH!
--      - ZREM ask from sell book
--      - Transfer money (buyer→seller) + gold (seller→buyer)
--      - XADD trade to stream
--   3. If no match → ZADD to orderbook:{asset}:buy (open order)
```

**Flow Diagram**:

```mermaid
sequenceDiagram
    participant Client
    participant Cmd as Command Service
    participant Redis as Redis (In-Memory)
    participant Kafka as Kafka (WAL)
    participant Query as Query Service
    participant PG as PostgreSQL (Source of Truth)
    participant Rec as Reconciliation

    Client->>Cmd: POST /orders/buy (BUY market)
    Cmd->>Redis: EVAL market-buy.lua
    Note over Redis: Atomic: check balance +<br/>deduct + add gold +<br/>reduce stock + XADD trade
    Redis-->>Cmd: EXECUTED (balance, trade_id)
    Cmd->>Kafka: publish TradeExecuted
    Cmd-->>Client: 200 OK

    Kafka->>Query: consume TradeExecuted
    Query->>PG: INSERT trade + UPDATE wallet

    Kafka->>Rec: consume TradeExecuted
    Rec->>Redis: GET wallet state
    Rec->>Rec: Compare expected vs actual
    alt Match
        Rec->>PG: INSERT reconciliation_log (PASS)
    else Discrepancy
        Rec->>Rec: 🚨 Alert + Auto-fix
        Rec->>PG: INSERT reconciliation_log (FAIL)
        Rec->>Rec: Rebuild Redis from Kafka snapshot
    end
```

---

## CQRS Data Flow Detail

| Step | Layer | Operation | Latency |
|------|-------|-----------|---------|
| 1 | Command | Validate in Redis Lua | <1ms |
| 2 | Command | Atomic update (deduct + add + reduce) | <1ms |
| 3 | Command | XADD trade to Redis Stream | <1ms |
| 4 | Command | Publish to Kafka (async) | ~5ms |
| 5 | Query | Kafka Consumer receives event | ~10-100ms |
| 6 | Query | Write to PostgreSQL | ~5-10ms |
| 7 | Reconciliation | Validate Redis vs Expected | ~1-5ms per event |
| **Total Write Path** | | **Steps 1-2** | **<1ms** |
| **Total Read Path** | | **Steps 5-6** (async) | **10-100ms behind** |

---

## Directory Structure

```
lap3-cqrs/
├── docker-compose.yml              # PostgreSQL + Redis + Redpanda
├── command-service/
│   ├── package.json
│   └── src/
│       ├── index.ts                # REST API + Kafka Producer
│       ├── redis.ts                # Redis client + Lua loader + helpers
│       └── lua/
│           ├── market-buy.lua      # Atomic Market Buy
│           ├── market-sell.lua     # Atomic Market Sell
│           └── match-order.lua     # Atomic Limit Order Match
├── query-service/
│   ├── package.json
│   └── src/
│       ├── index.ts                # REST API + Kafka Consumer
│       └── db.ts                   # PostgreSQL connection
├── reconciliation-service/
│   ├── package.json
│   └── src/
│       └── index.ts                # Continuous validation + auto-fix
├── gateway/
│   ├── package.json
│   └── src/
│       └── index.ts                # CQRS Gateway (route write→Command, read→Query)
├── shared/
│   ├── package.json
│   └── src/
│       ├── types.ts                # TradeEvent, ReconciliationResult
│       └── kafka.ts                # Kafka Producer/Consumer factory
├── scripts/
│   ├── setup-db.sql                # PG schema: wallets, assets, trades, reconciliation_log
│   └── seed-redis.ts               # Seed 100 users + 1 asset in Redis
└── tests/
    ├── scale.test.ts               # 100 concurrent market buys
    └── orderbook.test.ts           # Limit order matching tests
```

---

## การติดตั้งและรัน

```bash
# 1. ติดตั้ง dependencies
for dir in shared command-service query-service reconciliation-service gateway; do
  (cd $dir && bun install)
done

# 2. Start infrastructure
docker compose up -d

# 3. Seed Redis
bun run scripts/seed-redis.ts

# 4. Start all services
(cd command-service && bun run src/index.ts) &
(cd query-service && bun run src/index.ts) &
(cd reconciliation-service && bun run src/index.ts) &
(cd gateway && bun run src/index.ts) &

# 5. Health check
curl http://localhost:3000/health
```

---

## API Reference

### Write Path → Command Service → Redis

#### Market BUY

```bash
curl -X POST http://localhost:3000/orders/buy \
  -H "Content-Type: application/json" \
  -d '{"user_id":"user-001","asset_id":"gold-1b","quantity":1,"price_baht":30000}'
# → {"status":"EXECUTED","balance":120000,"trade_id":"...","available":99}
```

#### Market SELL

```bash
curl -X POST http://localhost:3000/orders/sell \
  -H "Content-Type: application/json" \
  -d '{"user_id":"user-010","asset_id":"gold-1b","quantity":1,"price_baht":30000}'
```

#### Limit Order

```bash
curl -X POST http://localhost:3000/orders/limit \
  -H "Content-Type: application/json" \
  -d '{"user_id":"user-020","asset_id":"gold-1b","side":"BUY","quantity":1,"price_baht":31000}'
# → {"ok":"OPEN"|"MATCHED","price":31000|32000,...}
```

#### Order Book

```bash
curl http://localhost:3000/orderbook/gold-1b
# → {"bids":[{"price":31000,...}],"asks":[{"price":32000,...}]}
```

### Read Path → Query Service → PostgreSQL

```bash
# Trade history
curl http://localhost:3000/trades

# User portfolio (with PG state)
curl http://localhost:3000/users/user-001/portfolio

# Leaderboard
curl http://localhost:3000/leaderboard

# Reconciliation log
curl http://localhost:3000/reconciliation
```

---

## การจัดการ Docker

```bash
# Start
docker compose up -d

# Stop + remove volumes
docker compose down -v

# Check Kafka events
docker compose exec redpanda rpk topic consume trade-events --num 5

# Query PG directly
docker compose exec postgres psql -U trader -d trading_read

# Inspect Redis
docker compose exec redis redis-cli
> HGETALL wallet:user-001
> ZRANGE orderbook:gold-1b:buy 0 -1 WITHSCORES
> XLEN trades:gold-1b
```

---

## Key Learnings — CQRS + In-Memory

### สิ่งที่ CQRS ดีกว่า Monolith และ Microservices

| Capability | Monolith | Microservices | CQRS |
|-----------|----------|---------------|------|
| **Write Latency** | 10-100ms | 50-500ms | <1ms |
| **Order Book** | ❌ | ❌ | ✅ Redis Sorted Set |
| **Match Engine** | ❌ | ❌ | ✅ Lua Atomic |
| **Read/Write Separation** | ❌ | ❌ | ✅ Scale อิสระ |
| **Event Sourcing** | ❌ | ⚠️ Partial | ✅ Full (Kafka WAL) |

### สิ่งที่ CQRS ยากกว่า

1. **Eventual Consistency**: Read model อาจตามหลัง Write model → ต้องมี Reconciliation
2. **Complexity**: 4 Services + Redis + Kafka + PG → สูงที่สุดใน 3 สถาปัตยกรรม
3. **Reconciliation Logic**: ต้องระวัง timing issue (Reconciliation อาจดึงค่าเก่าจาก PG มาเขียนทับ Redis ถ้า PG ยังตามไม่ทัน)
4. **Memory Cost**: Redis ต้องเก็บ state ทั้งหมดใน RAM → แพง

### Reconciliation Deep Dive

**ปัญหาที่พบ**: Reconciliation ใช้ PostgreSQL เป็น Source of Truth → แต่ PG ตามหลัง Redis (async replication lag) → Auto-fix ดึงค่าเก่ามาเขียนทับ Redis → ทำให้ข้อมูลผิด!

**วิธีแก้ที่ถูกต้อง**:
1. ใช้ **Kafka Event Log** เป็น Source of Truth (ไม่ใช่ PG)
2. Replay events จาก Kafka เพื่อคำนวณ `expected_state`
3. Compare `expected_state` (จาก Kafka replay) กับ `actual_state` (จาก Redis)
4. ถ้าไม่ตรง → แก้ไข Redis จาก Kafka replay → ไม่ใช่จาก PG

**Correct Reconciliation Algorithm**:
```
for each TradeEvent in Kafka:
  expected = replay(events from snapshot to current offset)
  actual = redis.getState()
  if expected != actual:
    alert()
    redis.setState(expected)  // Fix from Kafka, not PG
    pg.log("AUTO_FIXED", details)
```

---

## Troubleshooting

**Redis Lua script returns `{0: "E", 1: "X", ...}`**:
Fix: Lua scripts ต้อง return `cjson.encode({...})` — ioredis แปลง Lua tables เป็นโครงสร้างที่ไม่ตรงกับที่คาดเมื่อ key เป็น string

**Reconciliation shows FAIL for all events**:
ปกติในช่วงแรก — Query Service ยังตาม Kafka ไม่ทัน (consumer lag) → PG มีค่าเก่า → Reconciliation เห็น mismatch → auto-fix ผิดด้าน

**Kafka consumer ไม่ได้รับ events (`last_offset: -1`)**:
Consumer group มี committed offset จาก run ก่อน → reset group:
```bash
docker compose exec redpanda rpk group seek query-service --to-end --all-topics
```

**Stock เริ่มต้นใน Redis ไม่ตรง**:
Seed script ให้ gold แก่ user-001 ถึง user-050 → `available=50, held=50` (ไม่ใช่ 100/0) — ออกแบบให้ครึ่งนึงของผู้ใช้มีทองสำหรับ sell testing
