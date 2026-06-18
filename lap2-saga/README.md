# Lap 2 — Microservices with Saga Pattern

> Bun + Elysia + PostgreSQL + Redpanda (Kafka) — 3 Services, 3 Databases, Distributed ACID ผ่าน Saga

---

## Architecture

```
┌──────────┐     ┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│  Client  │────▶│   Gateway    │────▶│ Order Service│────▶│    Kafka     │
│  (curl)  │     │  (:3000)     │     │  (:3001)     │     │   Redpanda   │
└──────────┘     └──────────────┘     │              │     │  (:19092)    │
                                      │  order_db    │     └──────┬───────┘
                                      │  (PG :5433)  │            │
                                      └──────────────┘     ┌──────┴───────┐
                                                            │              │
                                      ┌──────────────┐     │  ◄─── Saga ──┤
                                      │   Wallet     │◄────┤              │
                                      │  Service     │     ├──────────────┤
                                      │  (:3002)     │────▶│  Inventory   │
                                      │  wallet_db   │     │  Service     │
                                      │  (PG :5434)  │     │  (:3003)     │
                                      └──────────────┘     │  inventory_db│
                                                            │  (PG :5435)  │
                                                            └──────────────┘
```

### เหมือน or ต่างจาก Lap 1?

| | Lap 1 (Monolith) | Lap 2 (Microservices) |
|---|---|---|
| **Services** | 1 | 3 + Gateway |
| **Databases** | 1 (PostgreSQL) | 3 แยกกัน (`order_db`, `wallet_db`, `inventory_db`) |
| **Transaction** | `BEGIN...COMMIT` ใน DB เดียว | Saga Pattern — แยก Local Transaction + Compensating |
| **Communication** | Direct function call | Kafka (Redpanda) |
| **ACID** | DB จัดการให้ 100% | ต้องจัดการเองผ่าน Saga + Idempotency |
| **Rollback** | `ROLLBACK` อัตโนมัติ | Compensating Transaction ( ReleaseMoney, ReleaseGold ) |

---

## สองโหมดของ Saga

### Orchestration (ค่าเริ่มต้น `SAGA_MODE=orchestration`)

Order Service เป็น **ตัวคุมกลาง** — สั่ง Wallet → Inventory ทีละขั้น ถ้าขั้นไหนล้ม → สั่ง Compensating

```
Order Service (Orchestrator)
  │
  ├─[1]──► Wallet: ReserveMoney ──► ✓
  │
  ├─[2]──► Inventory: ReserveGold ──► ✗ (ของหมด!)
  │
  └─[3]──► Wallet: ReleaseMoney ──► ✓ (คืนเงิน — Compensating Transaction)
```

**Orchestration Flow (Sequence Diagram)**:

```mermaid
sequenceDiagram
    participant Client
    participant Order as Order Service
    participant Wallet as Wallet Service
    participant Inv as Inventory Service
    participant Kafka as Kafka

    Client->>Order: POST /orders (BUY)
    Order->>Order: INSERT order (ACCEPTED)

    Order->>Kafka: ReserveMoney (command)
    Kafka->>Wallet: ReserveMoney
    Wallet->>Wallet: balance-30k, held+30k
    Wallet->>Kafka: MoneyReserved ✓

    Kafka->>Order: MoneyReserved ✓

    Order->>Kafka: ReserveGold (command)
    Kafka->>Inv: ReserveGold
    Inv->>Inv: avail-1, held+1
    Inv->>Kafka: GoldReserved ✓

    alt Success
        Order->>Kafka: DeductMoney
        Wallet->>Wallet: held-30k
        Order->>Kafka: DeductGold
        Inv->>Inv: held-1
        Order->>Order: EXECUTED
    else Fail (stock=0)
        Inv->>Kafka: ReservationFailed ✗
        Order->>Kafka: ReleaseMoney (compensate)
        Wallet->>Wallet: balance+30k, held-30k
        Order->>Order: CANCELLED
    end
```

### Choreography (`SAGA_MODE=choreography`)

ไม่มีตัวคุมกลาง — แต่ละ Service ฟัง Event และตัดสินใจเอง

```
Order ──► Kafka: OrderCreated
                │
Wallet ◄────────┘ (subscribe)
  │
  └──► Kafka: MoneyReserved
                │
Inventory ◄─────┘ (subscribe)
  │
  ├──► Kafka: GoldReserved ──► Order ◄──► อัปเดตเป็น EXECUTED
  │    หรือ
  └──► Kafka: ReservationFailed ──► Wallet ◄──► ReleaseMoney (auto-compensate)
                                            └──► Order ◄──► CANCELLED
```

**ข้อแตกต่างสำคัญ**:

| | Orchestration | Choreography |
|---|---|---|
| **ตัวคุม** | Order Service | ไม่มี — Kafka คือ backbone |
| **เห็น Flow** | ชัดเจนในโค้ด orchestrator | กระจายอยู่ในแต่ละ Service |
| **เพิ่ม Service ใหม่** | แก้ Orchestrator | เพิ่ม Consumer ตัวใหม่ |
| **Debug** | ตาม Flow ตรงๆ | ต้อง trace ผ่านทุก Event |
| **Response** | Synchronous (รอผล) | Asynchronous (ตอบ ACCEPTED ทันที) |

---

## การรับประกัน Distributed ACID

### ปัญหา: `BEGIN...COMMIT` ใช้ข้าม Database ไม่ได้

```
Monolith:  BEGIN → UPDATE wallet → UPDATE inventory → COMMIT  ✅ ทำงานได้
Microservices: BEGIN → UPDATE wallet (DB1) → COMMIT
               BEGIN → UPDATE inventory (DB2) → COMMIT
               ✗ ถ้า DB1 commit แล้ว DB2 crash → ข้อมูลไม่ตรงกัน!
```

### วิธีแก้: Saga = ชุดของ Local Transaction + Compensating Transaction

| คุณสมบัติ | Monolith | Microservices (Saga) |
|-----------|----------|---------------------|
| **Atomicity** | DB `ROLLBACK` อัตโนมัติ | Compensating Transaction ทำ undo ทีละขั้น |
| **Consistency** | DB Constraints | DB Constraints (แต่ละ Service) + Reconciliation |
| **Isolation** | `SELECT FOR UPDATE` | Idempotency Key + Event Dedup |
| **Durability** | PostgreSQL WAL | Kafka Persistent Log + DB WAL |

### Compensating Transaction Deep Dive

```
Scenario: ซื้อทอง แต่ทองหมด

[✓] ReserveMoney  → balance: 150000→120000, held: 0→30000
[✗] ReserveGold   → FAIL (available_quantity=0)
[✓] ReleaseMoney  → balance: 120000→150000, held: 30000→0  ← Compensating!
```

**ทุกขั้นตอนของ Saga ต้อง Idempotent** — Kafka อาจส่ง Event ซ้ำ:

```typescript
// Wallet Service: Idempotency guard
const [exists] = await tx`
  SELECT id FROM wallet_transactions WHERE event_id = ${idempotencyKey(event)}
`;
if (exists) return { ...event, success: true }; // เคยทำแล้ว → skip
```

---

## Directory Structure

```
lap2-saga/
├── docker-compose.yml            # 5 containers (3 PG + Redis + Redpanda)
├── order-service/
│   ├── setup-db.sql              # Schema: orders (saga_id, status, saga_step)
│   ├── package.json
│   └── src/
│       ├── index.ts              # REST API + Saga Orchestrator + Kafka Consumer
│       └── db.ts                 # PG connection (port 5433)
├── wallet-service/
│   ├── setup-db.sql              # Schema: wallets (balance_baht, held_baht)
│   ├── package.json
│   └── src/
│       ├── index.ts              # Reserve/Release/Deduct + Kafka Consumer
│       └── db.ts                 # PG connection (port 5434)
├── inventory-service/
│   ├── setup-db.sql              # Schema: assets (available_quantity, held_quantity)
│   ├── package.json
│   └── src/
│       ├── index.ts              # Reserve/Release/Deduct + Kafka Consumer
│       └── db.ts                 # PG connection (port 5435)
├── gateway/
│   ├── package.json
│   └── src/
│       └── index.ts              # API Gateway → proxy ไป Order Service (:3000 → :3001)
├── shared/
│   ├── package.json
│   └── src/
│       ├── types.ts              # Kafka Topics, Event Types, SagaEvent interface
│       └── kafka.ts              # KafkaJS Producer + Consumer factory
├── tests/
│   ├── saga-orchestration.test.ts   # Integration tests (orchestration)
│   └── saga-choreography.test.ts    # Integration tests (choreography)
└── scripts/
    └── saga-test.sh              # Shell: 3 concurrent orders + verify all 3 DBs
```

---

## การติดตั้งและรัน

```bash
# 1. ติดตั้ง dependencies
for dir in shared order-service wallet-service inventory-service gateway; do
  (cd $dir && bun install)
done

# 2. Start infrastructure (3 PostgreSQL + Redis + Redpanda)
docker compose up -d

# 3. รันทุก Service (Orchestration Mode)
SAGA_MODE=orchestration bun run order-service/src/index.ts &
SAGA_MODE=orchestration bun run wallet-service/src/index.ts &
SAGA_MODE=orchestration bun run inventory-service/src/index.ts &
bun run gateway/src/index.ts &

# 4. เช็คสุขภาพ
curl http://localhost:3000/health
# → {"gateway":"healthy","order_service":{"status":"healthy","mode":"orchestration"}}
curl http://localhost:3002/health  # Wallet
curl http://localhost:3003/health  # Inventory
```

## การสลับโหมด

```bash
# Orchestration (ค่าเริ่มต้น)
SAGA_MODE=orchestration

# Choreography (Event-Driven)
SAGA_MODE=choreography
```

เปลี่ยนแค่ env variable — โค้ด routing logic ทั้งหมดอยู่ใน `if (MODE === "choreography")` blocks

---

## การรันเทสต์

### Integration Tests (Orchestration)

```bash
# ต้องรันทั้ง 4 services ใน orchestration mode ก่อน
bun test tests/saga-orchestration.test.ts
```

**สิ่งที่ทดสอบ**:

| Test | ตรวจสอบอะไร | ผลลัพธ์ |
|------|------------|---------|
| Happy Path | สั่งซื้อ 1 order → เงินลด, ทองลด, stock ลด | EXECUTED, balance=120000 |
| Compensating Transaction | สั่งซื้อตอน stock=0 → ต้องคืนเงิน | CANCELLED, balance=150000 (คืนแล้ว) |
| Race Condition | 3 users แข่งซื้อของ 2 ชิ้น | 2 EXECUTED, 1 CANCELLED, totalCash=390000 |
| **Zero Discrepancy** | เงินรวมทุก wallet = 450000 - 2×30000 = 390000 | ✓ ตรงเป๊ะ |

### Shell Test

```bash
# รันใน orchestration mode
bash scripts/saga-test.sh orchestration
```

**ตัวอย่างผลลัพธ์**:

```
════════════════════════════════════════════════════════
  Lap 2 — Microservices Saga Test
  Mode: orchestration | Scenario: 3 users แข่งซื้อทอง 2 ก้อน
════════════════════════════════════════════════════════

[2] Firing 3 concurrent BUY orders...
    ┌──────────┬──────────┬─────────────────────────────────┐
    │ User     │ Status   │ Message                         │
    ├──────────┼──────────┼─────────────────────────────────┤
    │ alice    │ EXECUTED │ Order executed successfully     │
    │ bob      │ EXECUTED │ Order executed successfully     │
    │ charlie  │ CANCELLED │ Insufficient stock              │
    └──────────┴──────────┴─────────────────────────────────┘

[3] Verifying across all 3 databases...
    ┌──────────────────────────┬─────────────────┐
    │ Metric                   │ Value           │
    ├──────────────────────────┼─────────────────┤
    │ Orders EXECUTED          │ 2               │
    │ Orders CANCELLED         │ 1               │
    │ Gold stock remaining     │ 0               │
    │ Total cash (all users)   │ 390000          │
    └──────────────────────────┴─────────────────┘
    ✓ 2 orders EXECUTED
    ✓ 1 order CANCELLED (Compensating Transaction worked)
    ✓ Stock = 0 (no overselling)
    ✓ Total cash conserved: 390000 THB

    ℹ  Wallet transactions recorded: 6
    ℹ  (Each successful order = RESERVE + DEDUCT = 2 txs)
    ℹ  (Cancelled order = RESERVE + RELEASE = 2 txs)

════════════════════════════════════════════════════════
  Results: 4 passed, 0 failed
════════════════════════════════════════════════════════
```

### การตรวจสอบ Kafka Events โดยตรง

```bash
# ดูเหตุการณ์ทั้งหมดที่ไหลผ่าน saga-events
docker compose exec redpanda rpk topic consume saga-events --num 10
```

---

## API Reference

### Gateway (Port 3000) — Entry Point

Gateway proxy ทุก request ไปยัง Order Service

#### `POST /orders` — สร้างคำสั่งซื้อ

```bash
curl -X POST http://localhost:3000/orders \
  -H "Content-Type: application/json" \
  -d '{
    "idempotency_key": "uniquely-generated-uuid",
    "user_id": "alice",
    "asset_id": "gold-1b",
    "side": "BUY",
    "quantity": 1,
    "price_baht": 30000
  }'
```

**Response — Orchestration (synchronous)**:
```json
{
  "order_id": "5317a180-...",
  "saga_id": "7140b165-...",
  "status": "EXECUTED",
  "idempotency_key": "...",
  "message": "Order executed successfully"
}
```

**Response — Choreography (asynchronous)**:
```json
{
  "order_id": "196d283d-...",
  "saga_id": "6e2c07e3-...",
  "status": "ACCEPTED",
  "message": "Order accepted, processing asynchronously (choreography)"
}
```

| Status | ความหมาย |
|--------|---------|
| `EXECUTED` | สำเร็จ — เงินหัก, ทองโอน, stock ลด |
| `CANCELLED` | ยกเลิก — Compensating Transaction ทำงานแล้ว, เงินคืน |
| `ACCEPTED` | รับคำสั่งแล้ว (เฉพาะ Choreography) — กำลังดำเนินการ |
| `FAILED` | ระบบล้มเหลว — อาจต้องตรวจสอบ |

#### `GET /orders/:id` — ดูสถานะ Order

```bash
curl http://localhost:3000/orders/{order_id}
```

#### `GET /health` — Health Check

```bash
curl http://localhost:3000/health
```

### ดูข้อมูลภายในแต่ละ Service (สำหรับ Debug)

```bash
# Wallet — เช็คเงิน + held ของแต่ละ user
curl http://localhost:3002/wallet/alice
# → {"user_id":"alice","balance_baht":120000,"held_baht":0}

# Inventory — เช็คสต็อก
curl http://localhost:3003/asset/gold-1b
# → {"id":"gold-1b","available_quantity":1,"held_quantity":0}

# Wallet — ดู transaction history
curl http://localhost:3002/transactions

# Inventory — ดู transaction history
curl http://localhost:3003/transactions

# Order — ดูทุก order
curl http://localhost:3001/sagas
```

---

## การจัดการ Docker

```bash
# Start all infrastructure
docker compose up -d

# Stop and remove all volumes (⚠️ ล้างข้อมูลทั้งหมด)
docker compose down -v

# ดู logs
docker compose logs -f postgres-order
docker compose logs -f redpanda

# เช็ค Kafka topics
docker compose exec redpanda rpk topic list
docker compose exec redpanda rpk topic consume saga-commands --num 5
docker compose exec redpanda rpk topic consume saga-events --num 5

# Query DB โดยตรง
docker compose exec postgres-wallet psql -U trader -d wallet_db
docker compose exec postgres-inventory psql -U trader -d inventory_db
docker compose exec postgres-order psql -U trader -d order_db
```

---

## Seed Data

| Service | Database | Table | Data |
|---------|----------|-------|------|
| Order | order_db | orders | (ว่าง — สร้างเมื่อมีคำสั่ง) |
| Wallet | wallet_db | wallets | alice=150000, bob=150000, charlie=150000 |
| Inventory | inventory_db | assets | gold-1b: 2 ก้อน |

**Scenario**: ทองคำแท่ง 1 บาท ราคา 30,000 บาท/ก้อน มี 2 ก้อน ผู้ซื้อ 3 คน (Alice, Bob, Charlie)

---

## Key Learnings — Monolith vs Microservices

### สิ่งที่ Microservices ดีกว่า

1. **Scale แยกส่วน**: Wallet อาจรับโหลดหนักกว่า Inventory → Scale Wallet แยกได้
2. **Deploy อิสระ**: แก้ Wallet ไม่ต้อง deploy Order ใหม่
3. **เลือก DB ให้เหมาะ**: Wallet ใช้ PostgreSQL (ACID), Log ใช้ Elasticsearch, Cache ใช้ Redis

### สิ่งที่ Microservices ยากกว่า

1. **Transaction**: Monolith `ROLLBACK` = 1 คำสั่ง, Saga = ต้องเขียน compensating logic + retry + idempotency
2. **Debug**: Monolith = 1 stack trace, Microservices = ต้อง trace ผ่าน Kafka (Distributed Tracing จำเป็น)
3. **运维 (Ops)**: 3 Services + 3 DBs + Kafka + Redis → ต้องมี monitoring ที่ดี
4. **Data Consistency**: Monolith = Strong (ACID ทันที), Saga = Eventual Consistency (ตรงกันในที่สุด)

### สิ่งที่ Kafka/Redpanda เพิ่มเข้ามา

1. **Decoupling**: Services ไม่รู้จักกันโดยตรง — รู้จักแค่ Topic
2. **Reliability**: Kafka เก็บ Event ไว้ใน Disk → ต่อให้ Service ล่ม ก็ replay ได้
3. **Observability**: ทุก Event มีหลักฐาน → Audit ได้

---

## Troubleshooting

**Kafka consumer ไม่ได้รับ event**:
```bash
# Check consumer group offsets
docker compose exec redpanda rpk group describe wallet-service-choreography

# Reset consumer group to latest
docker compose exec redpanda rpk group seek wallet-service-choreography --to-end --all-topics
```

**Database constraint violation (`held_baht` ติดลบ)**:
เกิดจากการ replay event เก่าหลัง reset DB → `docker compose down -v && docker compose up -d` เพื่อ reset ทุกอย่าง

**kafkajs TimeoutNegativeWarning**:
Warning จาก kafkajs v2 บน Bun — ไม่กระทบการทำงาน (เฉพาะ orchestration mode)
