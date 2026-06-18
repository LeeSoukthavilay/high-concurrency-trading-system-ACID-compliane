# ACID Compliance & Zero Discrepancy — สถาปัตยกรรมระบบ Trading ความเร็วสูง

> บันทึกการเรียนรู้: ออกแบบระบบเทรดที่รับคำสั่งซื้อขายพร้อมกันมหาศาล โดยที่เงินและสินทรัพย์ต้องไม่หาย เบี้ยว หรือซ้ำ — หัวใจของระบบ FinTech

---

## 1. Problem Domain — ทำไมระบบเทรดถึงยาก?

ระบบเทรดสินทรัพย์ (ทองคำ, หุ้น, คริปโต) มีโจทย์ที่แตกต่างจาก E-commerce ทั่วไปใน 3 มิติ:

### 1.1 High-Concurrency บนสินทรัพย์ที่มีจำนวนจำกัด

```text
E-commerce: คน 100,000 คน ซื้อ iPhone → ของมีสต็อก 50,000 เครื่อง → แค่จัดการ Inventory
Trading:    คน 10,000 คน ซื้อทอง → มีแค่ 5 ก้อน → ทุกมิลลิวินาที ราคากำลังวิ่ง → ใครได้ ใครไม่ได้?
```

ในระบบ Trading **ราคาเปลี่ยนตลอดเวลา** และ **สินทรัพย์มีจำกัด** การตัดสินใจว่าใครได้ซื้อก่อน-หลังภายในเสี้ยววินาทีคือทุกสิ่ง

### 1.2 ACID Compliance — ไม่ใช่ Nice-to-have แต่คือกฎหมาย

| คุณสมบัติ | ความหมาย | ตัวอย่างถ้าไม่มี |
| --- | --- | --- |
| **Atomicity** | สำเร็จหมด หรือไม่ก็ไม่เกิดอะไรเลย | ตัดเงินแล้วแต่ทองไม่เข้า — เงินหาย! |
| **Consistency** | ข้อมูลถูกต้องตามกฎทั้งหมด | ยอดเงินติดลบ, สต็อกทองเกินจริง |
| **Isolation** | ธุรกรรมพร้อมกันไม่รบกวนกัน | สองคนซื้อทองก้อนเดียวกันได้ |
| **Durability** | ข้อมูลไม่หายหลัง commit | ระบบล่ม — ธุรกรรมที่ทำไปแล้วหาย |

### 1.3 Zero Discrepancy — การกระทบยอดต้องเป็นศูนย์

FinTech ไม่สามารถบอกลูกค้าว่า "ระบบอาจจะผิดพลาดบ้างเล็กน้อย" ได้:

- ทุกบาททุกสตางค์ต้องตรวจสอบย้อนกลับได้ (Auditability)
- ณ สิ้นวัน: `เงินลูกค้ารวม + เงินในระบบ = 0` แบบเป๊ะๆ
- ถ้ามี discrepancy แม้แต่ 1 สตางค์ → Root Cause ต้องหาให้เจอ

```mermaid
graph LR
    A[Race Condition] --> B[Double Spending]
    B --> C[Discrepancy]
    C --> D[เสียความน่าเชื่อถือ]

    style A fill:#ff6b6b,color:#fff
    style B fill:#ff6b6b,color:#fff
    style C fill:#ff6b6b,color:#fff
    style D fill:#c92a2a,color:#fff
```

---

## 2. Foundation — สามเสาหลักที่ทุกระบบต้องมี

ไม่ว่าสถาปัตยกรรมจะเป็นแบบไหน ระบบ Trading ทุกระบบต้องมี 3 องค์ประกอบนี้:

### 2.1 Load Balancer / API Gateway — ด่านแรกของระบบ

**หน้าที่หลัก**:

- กระจาย Request ไปยัง Service ต่างๆ (Round-robin, Least-connections, Consistent-hashing)
- **Rate Limiting** — ป้องกันไม่ให้ลูกค้าคนเดียวยิง Request ถล่มระบบ (Token Bucket / Sliding Window)
- **Authentication & Authorization** — ตรวจ JWT Token, API Key ก่อนส่งต่อ
- **Request Validation** — ดัก Request ที่ payload ไม่ถูกต้องตั้งแต่หน้าประตู

**สำคัญสำหรับ Trading**: API Gateway ควรทำ Idempotency Key Validation ในชั้นนี้ เพื่อกรอง Request ซ้ำก่อนถึง Business Logic

```mermaid
sequenceDiagram
    participant Client
    participant Gateway as API Gateway
    participant Service

    Client->>Gateway: POST /orders (Idempotency-Key: abc-123)
    Gateway->>Gateway: Validate JWT + Rate Limit
    Gateway->>Gateway: Check Idempotency-Key<br/>ถ้าเคยเห็น → ส่ง response เดิมทันที
    Gateway->>Service: Forward Request
    Service-->>Gateway: Response
    Gateway-->>Client: แสดงผล
```

### 2.2 Distributed Lock — ป้องกัน Race Condition

ในระบบที่มีหลาย Service Instance, การใช้ Mutex/`synchronized` ใน Memory ไม่พอ — เพราะแต่ละ Instance มี Memory ของตัวเอง

**Redis Redlock Algorithm** (มาตรฐานอุตสาหกรรม):

1. Client ขอ Lock จาก Redis อย่างน้อย `N/2 + 1` Nodes (Quorum)
2. แต่ละ Node ต้องตอบภายใน Timeout ที่กำหนด
3. Lock มี TTL อัตโนมัติ — ป้องกัน Deadlock ถ้า Instance ที่ถือ Lock ตาย

```text
Instance A → Redis Node 1: SET resource:gold_5 "LOCK:order-12345" NX PX 5000
Instance A → Redis Node 2: SET resource:gold_5 "LOCK:order-12345" NX PX 5000
Instance A → Redis Node 3: SET resource:gold_5 "LOCK:order-12345" NX PX 5000

ถ้าได้ ≥ 2/3 → Lock สำเร็จ
ถ้าไม่ได้ → ถอย + Retry
```

**Granularity ของ Lock คือกุญแจ**:

- ❌ Lock ทั้งตาราง `asset` → คอขวดทั้งระบบ
- ✅ Lock แค่ `asset_id` ที่เฉพาะเจาะจง → Concurrency สูงสุด

### 2.3 Idempotency Key — รับประกันว่าธุรกรรมไม่ซ้ำ

เวลา Network ล่ม, timeout, หรือ Client Retry — คำสั่งซื้อเดียวกันอาจถูกส่งมาหลายครั้ง

**กลไก**:

1. Client สร้าง `Idempotency-Key` (UUID) ก่อนส่ง Request
2. Server ตรวจสอบ Key:
   - **ไม่เคยเห็น** → ดำเนินการตามปกติ แล้วบันทึก `{key, response, status}`
   - **เคยเห็น + สำเร็จ** → ส่ง Response เดิมทันที (ไม่ประมวลผลซ้ำ)
   - **เคยเห็น + กำลังดำเนินการ** → 409 Conflict / Retry-After
   - **เคยเห็น + ล้มเหลว** → ขึ้นอยู่กับนโยบาย (Retry หรือ ส่ง error เดิม)
3. Key มีอายุ (TTL) — เช่น 24 ชม. — หลังจากนั้น Key ซ้ำถือว่าเป็นคำสั่งใหม่

```mermaid
flowchart TD
    A[รับ Request<br/>Idempotency-Key: K] --> B{เคยเห็น K ไหม?}
    B -->|ไม่เคย| C[ประมวลผลธุรกรรม]
    C --> D{สำเร็จ?}
    D -->|Yes| E[บันทึก K + Response<br/>ส่ง Response กลับ]
    D -->|No| F[บันทึก K + Error<br/>ส่ง Error กลับ]
    B -->|เคย| G{สถานะ K?}
    G -->|สำเร็จ| H[ส่ง Response เดิม<br/>ไม่ประมวลผลซ้ำ]
    G -->|กำลังทำ| I[409 Conflict]
    G -->|ล้มเหลว| J{นโยบาย Retry?}
    J -->|ให้ Retry| C
    J -->|ไม่ให้| F
```

---

## 3. Architecture Pattern 1: RDBMS Monolith

### 3.1 ภาพรวม

Business Logic ทั้งหมดรวมอยู่ใน Service เดียว ใช้ Relational Database (PostgreSQL / MySQL) เป็นกลไกจัดการ Transaction — วิธีที่ตรงไปตรงมาและน่าเชื่อถือที่สุด

```mermaid
graph TD
    LB[Load Balancer] --> APP[Monolith App]
    APP --> DB[(PostgreSQL)]
    APP --> Redis[(Redis Lock)]

    style DB fill:#3366cc,color:#fff
    style Redis fill:#dc3912,color:#fff
```

### 3.2 กลไกการทำงาน: Pessimistic Locking

```sql
-- Step 1: ล็อกแถวสินทรัพย์ที่ต้องการ
BEGIN;

SELECT quantity, locked_quantity
FROM assets
WHERE asset_id = 'gold-5-g'
FOR UPDATE;  -- ← Pessimistic Lock: ห้าม Transaction อื่นอ่าน/เขียนแถวนี้

-- Step 2: ตรวจสอบว่ามีของพอ
-- ถ้า quantity - locked_quantity < order_quantity → ROLLBACK

-- Step 3: ตัดเงินผู้ซื้อ
UPDATE wallets
SET balance = balance - 150000
WHERE user_id = 'user-a' AND balance >= 150000;
-- ถ้า affected_rows = 0 → ROLLBACK (เงินไม่พอ)

-- Step 4: เพิ่มทองให้ผู้ซื้อ
UPDATE portfolios
SET gold_grams = gold_grams + 15.244
WHERE user_id = 'user-a';

-- Step 5: ลดสต็อก
UPDATE assets
SET quantity = quantity - 1, locked_quantity = locked_quantity - 1
WHERE asset_id = 'gold-5-g';

COMMIT;
-- ถ้า error ใดๆ → ROLLBACK ทั้งหมด
```

### 3.3 Sequence Diagram: การแข่งขันซื้อทองก้อนเดียวกัน

```mermaid
sequenceDiagram
    participant A as User A
    participant B as User B
    participant App as Trading Service
    participant DB as PostgreSQL
    participant RL as Redis Lock

    par คำสั่งซื้อมาถึงพร้อมกัน
        A->>App: สั่งซื้อ gold-5-g
        B->>App: สั่งซื้อ gold-5-g
    end

    Note over App,RL: Distributed Lock<br/>ป้องกัน Race Condition<br/>ก่อนเข้า DB Transaction

    App->>RL: SET gold-5-g LOCK:order-A NX
    RL-->>App: OK (A ได้ Lock)
    App->>RL: SET gold-5-g LOCK:order-B NX
    RL-->>App: FAIL (B ไม่ได้ Lock)

    Note over App,B: User B รอหรือได้ "กรุณาลองใหม่"

    App->>DB: BEGIN
    App->>DB: SELECT ... FOR UPDATE (gold-5-g)
    DB-->>App: quantity=1, locked=0
    App->>DB: UPDATE wallets SET balance=balance-150000
    App->>DB: UPDATE portfolios SET gold_grams+=15.244
    App->>DB: UPDATE assets SET quantity=quantity-1
    App->>DB: COMMIT
    DB-->>App: ✓ สำเร็จ

    App->>RL: DEL gold-5-g (ปลด Lock)

    App-->>A: Order สำเร็จ

    Note over B: B ได้ Lock → ดำเนินการ<br/>แต่ quantity=0 → ROLLBACK<br/>B ได้ "สินทรัพย์หมด"
```

### 3.4 การจัดการ Failure

```text
สถานการณ์: DB ล่มกลางคันหลัง UPDATE wallets แต่ก่อน COMMIT

PostgreSQL WAL (Write-Ahead Log):
  ├── ข้อมูลที่ยังไม่ commit จะถูก Rollback อัตโนมัติเมื่อ DB กลับมา
  └── ข้อมูลที่ commit แล้วจะถูก Replay จาก WAL → ไม่มีวันหาย

Crash Recovery:
  1. DB Restart
  2. PostgreSQL อ่าน WAL
  3. Replay committed transactions → Durability
  4. Rollback uncommitted transactions → Atomicity
```

### 3.5 ข้อดี — ข้อเสีย

| ข้อดี | ข้อเสีย |
| --- | --- |
| **ACID 100%** — Database จัดการให้ทั้งหมด | **คอขวดที่ Database** — การ Lock แถวทำให้ Transaction อื่นรอ |
| **เขียนโค้ดง่าย** — Logic อยู่ในที่เดียว | **Scale ยาก** — Scale แนวตั้งอย่างเดียว (เพิ่ม CPU/RAM) |
| **Debug ง่าย** — ทุกอย่างเกิดในกระบวนการเดียว | **Single Point of Failure** ถ้าไม่มี Replica |
| **Data Integrity** — Foreign Key, Constraint ช่วยป้องกัน bug | **Concurrency ต่ำ** เมื่อเทียบกับแบบอื่น — เหมาะกับหลักพัน TPS |

### 3.6 เมื่อไหร่ควรใช้

- ระบบที่ **ความถูกต้อง > ความเร็ว** (เช่น ระบบบัญชี, Ledger)
- TPS (Transactions Per Second) อยู่ในหลักร้อยถึงหลักพันต้นๆ
- ทีมเล็ก — Dev และ Ops ดูแลง่าย
- ระบบที่ต้อง Audit ได้ 100% — Monolith + RDBMS ยังเป็น Gold Standard

---

## 4. Architecture Pattern 2: Microservices with Saga Pattern

### 4.1 ภาพรวม

แยก Monolith เป็น Service ย่อย แต่ละ Service มี Database ของตัวเอง — ทำให้เกิดปัญหา Distributed Transaction เพราะ `BEGIN...COMMIT` ใช้ข้าม Database ไม่ได้

**Saga Pattern** คือคำตอบ — แยก Distributed Transaction เป็นชุดของ Local Transaction แต่ละขั้นมี Compensating Transaction สำหรับย้อนกลับ

```mermaid
graph TD
    LB[Load Balancer] --> GW[API Gateway]
    GW --> OS[Order Service]
    GW --> WS[Wallet Service]
    GW --> IS[Inventory Service]

    OS --> ODB[(Order DB)]
    WS --> WDB[(Wallet DB)]
    IS --> IDB[(Inventory DB)]

    OS <-->|Kafka| WS
    WS <-->|Kafka| IS
    IS <-->|Kafka| OS

    subgraph Message Broker
        Kafka[Apache Kafka]
    end

    style Kafka fill:#231f20,color:#fff
```

### 4.2 สองรูปแบบของ Saga

#### Orchestration-Based Saga (มีตัวคุมกลาง)

```mermaid
sequenceDiagram
    participant Client
    participant Orch as Saga Orchestrator<br/>(Order Service)
    participant Wallet as Wallet Service
    participant Inv as Inventory Service
    participant Kafka as Kafka

    Client->>Orch: สร้าง Order (BUY gold-5-g)
    Orch->>Orch: สร้าง Order (status=PENDING)

    Orch->>Wallet: Reserve Money (150,000 THB)
    Wallet->>Wallet: UPDATE balance (hold 150,000)
    Wallet-->>Orch: ✓ จองเงินสำเร็จ

    Orch->>Inv: Reserve Gold (15.244g)
    Inv->>Inv: UPDATE inventory (reserve 1 unit)
    Inv-->>Orch: ✗ ทองหมด!

    Note over Orch: เริ่ม Compensating Transaction

    Orch->>Wallet: Release Money (150,000 THB)
    Wallet->>Wallet: UPDATE balance (release hold)
    Wallet-->>Orch: ✓ คืนเงินสำเร็จ

    Orch->>Orch: Order → CANCELLED

    Note over Orch: ส่ง Event แจ้งทุกฝ่าย

    Orch->>Kafka: publish(OrderCancelled)
    Kafka-->>Orch: ✓ Event Recorded
```

#### Choreography-Based Saga (ไม่มีตัวคุมกลาง)

```mermaid
sequenceDiagram
    participant Order as Order Service
    participant Kafka as Kafka
    participant Wallet as Wallet Service
    participant Inv as Inventory Service

    Order->>Kafka: publish(OrderCreated)

    Kafka->>Wallet: subscribe(OrderCreated)
    Wallet->>Wallet: Reserve Money
    Wallet->>Kafka: publish(MoneyReserved)

    Kafka->>Inv: subscribe(MoneyReserved)
    Inv->>Inv: Reserve Gold → FAIL
    Inv->>Kafka: publish(GoldReservationFailed)

    Kafka->>Wallet: subscribe(GoldReservationFailed)
    Wallet->>Wallet: Release Money (Compensating)
    Wallet->>Kafka: publish(MoneyReleased)

    Kafka->>Order: subscribe(MoneyReleased)
    Order->>Order: Order → CANCELLED
```

**เปรียบเทียบสองรูปแบบ**:

| | Orchestration | Choreography |
| --- | --- | --- |
| **ความซับซ้อน** | ตัว Orchestrator มี Logic รวมศูนย์ | แต่ละ Service ต้องรู้ว่าตัวเอง Subscribe อะไร |
| **耦合 (Coupling)** | Orchestrator ขึ้นกับทุก Service | แต่ละ Service รู้แค่ Event ที่ตัวเองสนใจ |
| **Debug** | ดู Flow จาก Orchestrator ง่าย | ต้อง Trace ผ่านทุก Event → ยาก |
| **เพิ่มขั้นตอนใหม่** | แก้ไข Orchestrator | เพิ่ม Service ที่ Subscribe Event ใหม่ |

### 4.3 Compensating Transaction Deep Dive

หัวใจของ Saga คือ **การย้อนกลับ** — ปัญหาคือ Compensating Transaction ก็ล้มเหลวได้เหมือนกัน

**กลยุทธ์รับมือ**:

```text
Level 1: Synchronous Compensation
  → Retry ทันที (Retry-After: 100ms)

Level 2: Asynchronous Retry (Dead Letter Queue)
  → ถ้า Retry ทันทีแล้วยัง fail → เข้า Dead Letter Queue
  → Background Worker ดึงมาประมวลผลซ้ำด้วย Exponential Backoff
  → 1s → 10s → 100s → 16m → 1h → ...

Level 3: Manual Intervention (Ops Alert)
  → ถ้า DLQ ประมวลผลไม่สำเร็จภายใน 3 ครั้ง → แจ้ง Ops
  → Ops ตรวจสอบและดำเนินการด้วยตนเองผ่าน Admin Console

Level 4: Reconciliation Job (Nightly)
  → Cron job รันทุกคืนตรวจสอบ:
    - อะไรที่ค้าง PENDING เกิน 24 ชม.
    - เงินที่ hold ไว้แต่ Order ไม่อัปเดต
    - สร้าง reconciliation report → auto-fix หรือ escalate
```

```mermaid
flowchart TD
    A[Compensating Transaction] --> B{สำเร็จ?}
    B -->|Yes| C[✓ จบ]
    B -->|No| D{Retry < 3 ครั้ง?}
    D -->|Yes| E[Retry Synchronous<br/>delay: 100ms]
    E --> A
    D -->|No| F[เข้า Dead Letter Queue]
    F --> G[Asynchronous Retry<br/>Exponential Backoff]
    G --> H{สำเร็จ?}
    H -->|Yes| C
    H -->|No, เกิน max retries| I[🚨 Alert Ops<br/>Manual Intervention]
    G -.->|ยังไม่ถึง max| G
    I --> J[Nightly Reconciliation<br/>ตรวจสอบ + Auto-fix]
```

### 4.4 Idempotency ใน Saga — Critical!

ทุกขั้นตอนของ Saga **ต้องเป็น Idempotent** — เพราะ Kafka อาจส่ง Event ซ้ำ (At-Least-Once Delivery)

```text
Wallet Service ได้รับ Event "ReserveMoney" ที่เคยทำไปแล้ว:

วิธีที่ 1 - Idempotency Key ใน Event:
  Event Header มี Idempotency-Key → เช็คใน Database → ถ้าทำแล้ว → skip

วิธีที่ 2 - State Check:
  SELECT * FROM wallet_transactions
  WHERE order_id = 'abc-123' AND type = 'RESERVE'
  → ถ้ามีแล้ว → ส่ง MoneyReserved ทันที (ไม่ Reserve ซ้ำ)
```

### 4.5 ข้อดี — ข้อเสีย

| ข้อดี | ข้อเสีย |
| --- | --- |
| **Scale แยกส่วนได้** — แต่ละ Service Scale อิสระตาม load | **Eventual Consistency** — ไม่ได้ ACID แบบทันที มีช่วงที่ข้อมูลไม่ตรงกัน |
| **High Concurrency** — รับ TPS ได้สูงกว่า Monolith มาก | **โค้ดซับซ้อน** — ต้องจัดการ compensating transaction + retry + idempotency |
| **ทีมแยกกันทำงานได้** — แต่ละ Service มีทีมดูแลเฉพาะ | **Debug ยาก** — ต้อง Trace ข้าม Service (Distributed Tracing จำเป็น) |
| **เลือก DB ให้เหมาะกับงาน** — Wallet ใช้ PostgreSQL, Log ใช้ Elasticsearch | **Operational Overhead** — ต้องดูแล Kafka Cluster, Monitor DLQ, Reconciliation |

### 4.6 เมื่อไหร่ควรใช้

- TPS หลักพันถึงหลักหมื่น
- มีหลายทีม — ต้องการ Deploy อิสระ
- มีบางฟีเจอร์ที่ Load หนักกว่าเพื่อน (เช่น ฝั่ง Query ราคา)
- องค์กรที่มี DevOps / SRE พร้อมแล้ว

---

## 5. Architecture Pattern 3: Event-Driven + CQRS / In-Memory Grid

### 5.1 ภาพรวม

นี่คือสถาปัตยกรรมของ **Exchange ระดับโลก** (NASDAQ, London Stock Exchange, Binance) — ต้องการ Latency ต่ำกว่า 1ms และ TPS หลักแสนถึงหลักล้าน

```mermaid
graph TD
    subgraph "Command Side (Write)"
        GW[API Gateway] --> CM[Command Handler]
        CM --> IM[(In-Memory Grid<br/>Redis/Hazelcast)]
        IM --> K1[Kafka<br/>Event Store]
    end

    subgraph "Query Side (Read)"
        K2[Kafka<br/>Change Data Capture] --> QH[Query Handler]
        QH --> RD[(Read DB<br/>Denormalized)]
    end

    subgraph "Reconciliation"
        K3[Kafka Streams] --> REC[Reconciliation Engine]
        REC --> RDB[(RDBMS<br/>Source of Truth)]
    end

    K1 --> K2
    GW --> Cache[(Redis Cache)]
    Cache --> QH

    style IM fill:#dc3912,color:#fff
    style K1 fill:#231f20,color:#fff
    style K2 fill:#231f20,color:#fff
    style K3 fill:#231f20,color:#fff
```

### 5.2 CQRS (Command Query Responsibility Segregation) โดยละเอียด

แนวคิดหลัก: **แยก Model สำหรับเขียน (Command) และอ่าน (Query) ออกจากกัน** — เพราะในระบบ Trading รูปแบบการเขียนและการอ่านต่างกันสุดขั้ว

| | Command Side (Write) | Query Side (Read) |
| --- | --- | --- |
| **โหลด** | เขียน Order (~1-5% ของ Request) | อ่านราคา, พอร์ต, Order Book (~95-99%) |
| **ความต้องการ** | ACID, Consistency, Atomicity | Low Latency, High Throughput |
| **Data Model** | Normalized (3NF) | Denormalized (Flat, Pre-joined) |
| **ฐานข้อมูล** | In-Memory Grid (Redis) → Write-Ahead Log → RDBMS | Redis Cache, Elasticsearch, Read Replica |

```mermaid
sequenceDiagram
    participant Client
    participant GW as API Gateway
    participant CH as Command Handler<br/>(Write Model)
    participant IM as In-Memory Grid<br/>(Redis)
    participant K as Kafka<br/>(Event Store)
    participant QH as Query Handler<br/>(Read Model)
    participant RDB as RDBMS<br/>(Source of Truth)

    Client->>GW: POST /orders (BUY 5 gold)
    GW->>CH: ส่งคำสั่ง

    Note over CH: 1. Validate Idempotency
    CH->>CH: เช็ค Idempotency Key

    Note over CH: 2. Distributed Lock
    CH->>IM: SET gold-5 LOCK:order-123 NX PX 5000
    IM-->>CH: OK

    Note over CH: 3. Execute ใน Memory
    CH->>IM: EVAL order.lua<br/>(Atomic Script)
    Note over IM: Lua Script ทำงานแบบ Atomic:<br/>- ตรวจสอบ balance<br/>- ตัดเงิน + เพิ่มทอง<br/>- อัปเดต order book
    IM-->>CH: ✓ สำเร็จ

    Note over CH: 4. Write-Ahead Log
    CH->>K: publish(OrderExecuted<br/>{order_id, price, qty, timestamp})
    K-->>CH: ✓ Event Recorded

    CH->>CH: ปลด Lock

    Note over CH: 5. ตอบกลับ Client
    CH-->>Client: Order สำเร็จ

    Note over K: Asynchronous Background

    K->>QH: subscribe(OrderExecuted)
    QH->>RDB: UPDATE orders + portfolios<br/>(Batch Write)

    K->>RDB: Change Data Capture<br/>(Debezium)

    Note over RDB: Nightly Reconciliation<br/>ตรวจสอบ In-Memory vs RDBMS
```

### 5.3 In-Memory Processing ด้วย Lua Scripts (Atomicity)

ข้อดีของการใช้ Redis Lua Script — script ทั้งหมดรันแบบ **Atomic** ใน Redis Thread เดียว ไม่มี Transaction อื่นแทรกระหว่างกลาง:

```lua
-- order.lua: Atomic Order Execution
local asset_key = KEYS[1]         -- "asset:gold-5-g"
local wallet_key = KEYS[2]        -- "wallet:user-a"
local portfolio_key = KEYS[3]     -- "portfolio:user-a"
local order_id = ARGV[1]
local amount_baht = tonumber(ARGV[2])
local gold_grams = tonumber(ARGV[3])

-- ตรวจสอบสต็อก
local available = tonumber(redis.call('HGET', asset_key, 'available'))
if available <= 0 then
    return {err = 'INSUFFICIENT_STOCK'}
end

-- ตรวจสอบเงิน
local balance = tonumber(redis.call('HGET', wallet_key, 'balance'))
if balance < amount_baht then
    return {err = 'INSUFFICIENT_BALANCE'}
end

-- Atomic Update ทั้งหมด
redis.call('HINCRBY', wallet_key, 'balance', -amount_baht)
redis.call('HINCRBYFLOAT', portfolio_key, 'gold_grams', gold_grams)
redis.call('HINCRBY', asset_key, 'available', -1)
redis.call('HSET', 'orders:' .. order_id, 'status', 'EXECUTED', 'ts', ARGV[4])

return {ok = 'EXECUTED'}
```

### 5.4 Event Sourcing — ทุกการเปลี่ยนแปลงคือ Event

แทนที่จะเก็บแค่ "สถานะปัจจุบัน" ระบบเก็บ **ทุก Event ที่ทำให้เกิดการเปลี่ยนแปลง** ต่อกันเป็น Log ที่ต่อท้ายอย่างเดียว (Append-Only)

```text
Event Log (Kafka Topic: order-events):
Partition 0:
  offset 0: OrderPlaced    {order-123, user-a, BUY, gold-5-g, 30,000 THB}
  offset 1: MoneyReserved  {order-123, user-a, 150,000 THB}
  offset 2: GoldReserved   {order-123, gold-5-g, 15.244g}
  offset 3: OrderExecuted  {order-123, price=30,000, timestamp=...}
  offset 4: OrderPlaced    {order-124, user-b, BUY, gold-5-g, 30,000 THB}
  offset 5: MoneyReserved  {order-124, user-b, 150,000 THB}
  offset 6: GoldReservationFailed {order-124, reason=INSUFFICIENT_STOCK}
  offset 7: MoneyReleased  {order-124, user-b, 150,000 THB}

Current State (Materialized View):
  user-a: balance = 150,000 THB, gold = 15.244g
  user-b: balance = 300,000 THB, gold = 0g
  gold-5-g: available = 0
```

**ข้อได้เปรียบของ Event Sourcing**:

- **Full Audit Trail** — ทุกการเปลี่ยนแปลงมีหลักฐาน
- **Time Travel** — Replay Event จนถึงเวลาใดก็ได้ (ใช้ตรวจสอบย้อนหลัง)
- **Rebuild State** — สร้าง Read Model ใหม่โดย Replay Event ทั้งหมด

### 5.5 Reconciliation — กระทบยอดให้เป็นศูนย์

เนื่องจาก In-Memory Grid อาจล่ม (ข้อมูลบน RAM หายได้) — จำเป็นต้องมีระบบกระทบยอดที่แข็งแกร่ง

**Double-Entry Accounting** (หลักการบัญชีคู่):

```text
ทุกธุรกรรม = สองด้านเสมอ

BUY gold-5-g:
  | Account           | Debit  | Credit |
  | ----------------- | ------ | ------ |
  | Cash (ผู้ซื้อ)     |        | 150,000|
  | Gold Inventory    | 15.244g|        |

SUM(Debit) = SUM(Credit) เสมอ
ถ้าไม่เท่ากัน → Discrepancy → Alert
```

**กระบวนการ Reconciliation**:

```mermaid
flowchart TD
    A[Nightly Reconciliation Job] --> B[ดึง Event Log จาก Kafka<br/>ตั้งแต่ offset ล่าสุดที่ตรวจแล้ว]
    B --> C[คำนวณ Expected State<br/>จากการ Replay ทุก Event]
    C --> D[อ่าน Actual State<br/>จาก Redis In-Memory]
    D --> E{Expected == Actual?}
    E -->|Yes| F[✓ Pass — บันทึก Checkpoint]
    E -->|No| G[🚨 DISCREPANCY FOUND]
    G --> H[อ่าน Source of Truth<br/>จาก RDBMS]
    H --> I[Replay Event จาก RDBMS<br/>แก้ไข Redis ให้ตรง]
    I --> J[แจ้ง Ops + Log Incident]
    J --> F
```

**Key Metrics สำหรับ Monitoring**:

- `reconciliation_lag_seconds`: Event ล่าสุดที่กระทบยอดแล้วห่างจากปัจจุบันกี่วินาที
- `discrepancy_count`: จำนวนครั้งที่พบความไม่ตรงกัน (ควรเป็น 0)
- `auto_fix_success_rate`: % ของ Discrepancy ที่แก้ไขได้อัตโนมัติ

### 5.6 ข้อดี — ข้อเสีย

| ข้อดี | ข้อเสีย |
| --- | --- |
| **Latency ต่ำมาก** — ประมวลผลบน RAM <1ms | **ความซับซ้อนสูงที่สุด** — ต้องเข้าใจ CQRS, Event Sourcing, Reconciliation |
| **Throughput สูงสุด** — หลักแสนถึงหลักล้าน TPS | **ACID ไม่อัตโนมัติ** — ต้องสร้างกลไกเอง |
| **Full Audit Trail** — Event Sourcing บันทึกทุกอย่าง | **运维 (Ops) หนัก** — ต้องดูแล Kafka, Redis Cluster, Reconciliation |
| **แยก Read/Write อิสระ** — Scale ไม่มีวันชนกัน | **Memory Cost** — RAM แพง ถ้าข้อมูลเยอะ |

### 5.7 เมื่อไหร่ควรใช้

- TPS หลักแสนขึ้นไป — ระบบ Exchange, Market Maker
- Latency Requirement < 10ms
- มีทีม Infrastructure/Platform ทีมใหญ่
- ข้อกำหนดด้าน Audit ที่เข้มงวด (Event Sourcing คือคำตอบ)

---

## 6. Head-to-Head Comparison

```mermaid
graph LR
    subgraph "Monolith"
        M1[ACID: ★★★★★]
        M2[Speed: ★★☆☆☆]
        M3[Complexity: ★☆☆☆☆]
    end
    subgraph "Microservices"
        S1[ACID: ★★★☆☆]
        S2[Speed: ★★★★☆]
        S3[Complexity: ★★★★☆]
    end
    subgraph "Event-Driven"
        E1[ACID: ★★☆☆☆]
        E2[Speed: ★★★★★]
        E3[Complexity: ★★★★★]
    end
```

| มิติ | 1. RDBMS Monolith | 2. Microservices (Saga) | 3. Event-Driven (CQRS) |
| --- | --- | --- | --- |
| **ACID** | ✅ 100% ทันที (Strong Consistency) | ⚠️ Eventual Consistency (Saga + Compensation) | ⚠️ Eventual Consistency + Reconciliation |
| **Latency** | 10-100ms (DB Lock Wait) | 50-500ms (Network + Kafka + Processing) | <1-10ms (In-Memory) |
| **Throughput** | ~1,000-5,000 TPS | ~10,000-100,000 TPS | ~100,000-1,000,000+ TPS |
| **ความซับซ้อนของโค้ด** | ต่ำ (Monolith เดียว) | สูง (Saga, Compensation, Idempotency) | สูงมาก (CQRS, Event Sourcing, Reconciliation) |
| **运维 (Operations)** | ต่ำ (DB เดียว + App Server) | ปานกลาง-สูง (Kafka, Multiple DBs, DLQ) | สูงมาก (Kafka, Redis Cluster, Reconciliation Jobs) |
| **Scale** | แนวตั้ง (Vertical) | แนวนอน (Horizontal) แยกราย Service | แนวนอน (Horizontal) สูงสุด |
| **Debug / Tracing** | ง่าย (Monolith เดียว) | ปานกลาง (Distributed Tracing จำเป็น) | ยาก (Event-Driven + Async) |
| **Cost** | ต่ำ | ปานกลาง | สูง (RAM + Infrastructure) |
| **เหมาะกับ** | ระบบบัญชี, Ledger, Startup | Enterprise, E-commerce, FinTech ทั่วไป | Exchange, HFT, Market Maker |
| **Data Integrity** | 100% (DB Constraints) | 95-99% (Saga + Reconciliation) | 99-99.9% (Reconciliation + Event Sourcing) |

### 6.1 สรุปการเลือก Architecture ตาม TPS

```text
TPS
^
1,000,000+ ─────────────────────────────── Event-Driven CQRS
                                          (Binance, NASDAQ)
100,000   ───────────────────────────────┐
                                          │ Microservices + Saga
10,000    ───────────────────────┐        │ (Robinhood, Coinbase)
                                  │        │
1,000     ───────────────┐       │        │
                          │       │        │
100       ─── RDBMS ─────┘───────┘────────┘
           Monolith
           (Internal Ledger,
            Accounting System)
```

---

## 7. Industry Standard 2026: The Hybrid Approach

สำหรับระบบ E-commerce และ FinTech ในปัจจุบัน **ไม่มีใครใช้รูปแบบใดรูปแบบหนึ่งแบบบริสุทธิ์ 100%** — องค์กรส่วนใหญ่ใช้แบบผสม (Hybrid)

### 7.1 สถาปัตยกรรมอ้างอิง

```mermaid
graph TD
    subgraph "Client Layer"
        Mobile[📱 Mobile App]
        Web[💻 Web]
    end

    subgraph "Gateway Layer"
        GW[API Gateway<br/>Kong / Envoy]
    end

    subgraph "Core Services"
        direction TB
        OS[Order Service<br/>Go/Rust]
        PS[Price Service<br/>Go/Rust]
    end

    subgraph "Data Layer"
        direction LR
        Redis[(Redis Cluster<br/>Distributed Lock<br/>+ Hot Cache)]
        DB[(CockroachDB / TiDB<br/>NewSQL<br/>Distributed ACID)]
    end

    subgraph "Event Layer"
        K[Apache Kafka<br/>Event Bus + CDC]
    end

    subgraph "Query Layer"
        direction LR
        ReadDB[(Read Replica<br/>หรือ Elasticsearch)]
    end

    subgraph "Monitoring"
        Grafana[Grafana]
        Jaeger[Jaeger Tracing]
        Prom[Prometheus]
    end

    Mobile --> GW
    Web --> GW
    GW --> OS
    GW --> PS
    OS --> Redis
    OS --> DB
    PS --> K
    K --> PS
    K --> ReadDB
    K --> DB
    OS --> Grafana
    OS --> Jaeger
    OS --> Prom
```

### 7.2 NewSQL Deep Dive — ทำไมถึง ACID 100% แต่ Scale ได้

NewSQL ไม่ใช่ NoSQL — มันคือ **Relational Database ที่กระจายข้อมูลข้ามหลาย Node ได้โดยยังรักษา ACID ไว้ได้**

**CockroachDB Architecture**:

```text
┌─────────────────────────────────────────────────┐
│                  CockroachDB Cluster              │
│                                                   │
│  ┌─────────┐    ┌─────────┐    ┌─────────┐      │
│  │ Node 1  │    │ Node 2  │    │ Node 3  │      │
│  │ Range 1 │    │ Range 2 │    │ Range 3 │      │
│  │ (A-M)   │    │ (N-Z)   │    │ (A-M)   │      │
│  │ PRIMARY │    │ PRIMARY │    │ REPLICA │      │
│  └─────────┘    └─────────┘    └─────────┘      │
│                                                   │
│  Every Range = 3 Replicas (Raft Consensus)        │
│  Every Write = Raft Leader + Quorum Commit       │
│  Every Read = Raft Leader หรือ Follower Read     │
│  Every TXN = Distributed 2-Phase Commit           │
└─────────────────────────────────────────────────┘
```

**กลไกสำคัญ**:

1. **Raft Consensus** — ทุก Write ต้องได้รับความเห็นชอบจาก Node ส่วนใหญ่ (Quorum = N/2 + 1) → ไม่มี Split-Brain → Consistency 100%

2. **Serializable Isolation** — CockroachDB ใช้ Serializable Isolation โดยค่าเริ่มต้น (สูงกว่า PostgreSQL ที่ค่าเริ่มต้นเป็น Read Committed) → ป้องกัน Phantom Read, Write Skew

3. **Distributed 2-Phase Commit** — `BEGIN...COMMIT` ข้าม Node ได้:

   ```text
   Coordinator ส่ง Prepare → ทุก Node ที่เกี่ยวข้อง
   ทุก Node ตอบ Yes → Coordinator ส่ง Commit
   ถ้ามี Node ใดตอบ No → Coordinator ส่ง Abort
   ```

4. **Automatic Range Splitting** — เมื่อ Range ใหญ่เกิน阈值 (Threshold) → แตกเป็น 2 Range อัตโนมัติ → ย้ายไป Node อื่น → Scale แนวนอนไม่มีวันเต็ม

**เทียบ NewSQL vs Traditional**:

| | PostgreSQL | CockroachDB / TiDB |
| --- | --- | --- |
| **ACID** | ✅ เต็มรูปแบบ | ✅ เต็มรูปแบบ |
| **Scale เขียน** | แนวตั้ง (1 Node) | แนวนอน (เพิ่ม Node → เพิ่ม Write Capacity) |
| **Failover** | Manual / Streaming Replication | Automatic (Raft) |
| **Geo-Partitioning** | ไม่มี native | มี (Pin data to region) |
| **Latency** | ต่ำมาก (Local Disk I/O) | ปานกลาง (Network RTT สำหรับ Raft) |
| **Ops Complexity** | ต่ำ | ปานกลาง |

### 7.3 Kafka — มาตรฐานทองคำสำหรับ Message Broker

**บทบาทใน Hybrid Architecture**:

```text
1. CDC (Change Data Capture):
   CockroachDB → Debezium → Kafka → Services
   ใช้สำหรับ Sync ข้อมูลระหว่าง Services โดยไม่ต้อง Query DB โดยตรง

2. Event Bus (Saga):
   Order Service → Kafka Topic → Wallet Service → Kafka Topic → Inventory Service

3. Event Sourcing (Audit Log):
   ทุก Order ที่ Execute → Kafka Topic (compacted, retention=forever)
   ใช้สำหรับ Audit + Reconciliation

4. Stream Processing:
   Kafka Streams / ksqlDB → Real-time Analytics (ราคาเฉลี่ย, volume)
```

### 7.4 Redis — มากกว่าแค่ Cache

```text
1. Distributed Lock (Redlock):
   SET resource:gold-5 LOCK:order-123 NX PX 5000

2. Rate Limiter:
   CL.THROTTLE user:rate-limit:user-a 100 1 60 1
   # อนุญาต 100 requests ต่อ 60 วินาทีต่อ user

3. Order Book (In-Memory):
   ZADD orderbook:gold-5:buy 30000 order-123
   ZADD orderbook:gold-5:sell 30100 order-456
   # Sorted Set → หา Bid/Ask สูงสุด-ต่ำสุด O(log N)

4. Session / Token Cache:
   SETEX session:jwt-xyz 3600 user-profile-json
```

### 7.5 แนวทางปฏิบัติ (Best Practices)

1. **Idempotency ทุกชั้น**:
   - API Gateway → ตรวจ Idempotency-Key
   - Kafka Consumer → ตรวจ Idempotency จาก Event Header
   - Database → UPSERT (ON CONFLICT DO NOTHING)

2. **Distributed Tracing ทุก Service**:
   - OpenTelemetry → Jaeger
   - ทุก Request มี Trace ID → Debug ข้าม Service ได้

3. **Graceful Degradation**:
   - ถ้า Kafka ล่ม → Circuit Breaker → Fallback Sync API Call
   - ถ้า Redis Lock ล่ม → Allow with Pessimistic DB Lock
   - ถ้า Read Replica ล่ม → อ่านจาก Primary

4. **Reconciliation ทุกสิ้นวัน**:
   - ต่อให้ใช้ NewSQL → ยังต้องมี Reconciliation ตรวจสอบข้าม Service
   - Double-Entry: SUM(all debits) == SUM(all credits)

5. **Immutable Event Log**:
   - Kafka Topic ตั้ง `retention=forever` + Compaction
   - ทุก Event ห้ามลบ ห้ามแก้ไข — Append-Only
   - เป็น Single Source of Truth สำหรับ Audit

---

## Appendix: Quick Reference

### A. การเลือก Technology Stack

| Component | Option A | Option B | Option C |
| --- | --- | --- | --- |
| **Database** | PostgreSQL | CockroachDB | TiDB |
| **Cache/Lock** | Redis Cluster | Hazelcast | Apache Ignite |
| **Message Broker** | Apache Kafka | Redpanda | Apache Pulsar |
| **API Gateway** | Kong | Envoy/APISIX | Traefik |
| **Observability** | Grafana + Prometheus + Jaeger | Datadog | New Relic |
| **Backend Language** | Go | Rust | Java (Spring) |

### B. ศัพท์เทคนิคสำคัญ

| ศัพท์ | ความหมายแบบสั้น |
| --- | --- |
| **ACID** | Atomicity, Consistency, Isolation, Durability — คุณสมบัติ 4 ข้อของ Database Transaction |
| **Pessimistic Lock** | ล็อกข้อมูลก่อนใช้ — ป้องกันคนอื่นเข้าถึงจนกว่าเราจะเสร็จ (`SELECT ... FOR UPDATE`) |
| **Optimistic Lock** | ไม่ล็อก แต่เช็ค version ก่อนเขียน — ถ้า version เปลี่ยน แสดงว่ามีคนแก้ → Retry |
| **Saga** | ชุดของ Local Transaction ที่มี Compensating Transaction สำหรับย้อนกลับ |
| **Compensating Transaction** | Transaction ที่ทำหน้าที่ "undo" การเปลี่ยนแปลง — เช่น คืนเงิน, คืนสต็อก |
| **CQRS** | แยก Model สำหรับอ่าน (Query) และเขียน (Command) คนละตัว |
| **Event Sourcing** | เก็บทุกการเปลี่ยนแปลงเป็น Event Log แทนที่จะเก็บแค่ State ปัจจุบัน |
| **Eventual Consistency** | ข้อมูลจะตรงกันในที่สุด (แต่อาจไม่ตรงกันชั่วคราว) |
| **Strong Consistency** | ข้อมูลตรงกันทันทีหลังจากเขียน (ACID) |
| **Idempotency** | การเรียกซ้ำแล้วได้ผลลัพธ์เหมือนเดิม — กุญแจสำคัญของ FinTech |
| **CDC** | Change Data Capture — จับการเปลี่ยนแปลงใน Database แล้วส่งเป็น Event |
| **TPS** | Transactions Per Second — วัด Throughput ของระบบ |
| **Latency** | เวลาตอบสนองต่อ 1 Request — วัด Speed ของระบบ |
| **WAL** | Write-Ahead Log — เขียน Log ก่อน Commit → ใช้ Recovery หลังล่ม |
| **DLQ** | Dead Letter Queue — คิวพักข้อความที่ประมวลผลไม่สำเร็จ |
| **NewSQL** | ฐานข้อมูลแนวใหม่ที่ให้ ACID แบบ RDBMS แต่ Scale แนวนอนแบบ NoSQL |

### C. Suggested Reading

- *Designing Data-Intensive Applications* — Martin Kleppmann
- *Patterns of Enterprise Application Architecture* — Martin Fowler (บท Saga, CQRS)
- CockroachDB Architecture Docs — [cockroachlabs.com/docs](https://www.cockroachlabs.com/docs)
- Redis Redlock Algorithm — [redis.io/topics/distlock](https://redis.io/topics/distlock)
- Kafka Definitive Guide — Neha Narkhede et al.
# high-concurrency-trading-system-ACID-compliane
