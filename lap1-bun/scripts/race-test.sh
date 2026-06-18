#!/usr/bin/env bash
set -euo pipefail

API="http://localhost:3000"
DB="postgresql://trader:trading123@localhost:5432/trading"

ALICE="a0000000-0000-0000-0000-000000000001"
BOB="a0000000-0000-0000-0000-000000000002"
GOLD="b0000000-0000-0000-0000-000000000001"

echo "════════════════════════════════════════════════════════"
echo "  Lap 1 — Race Condition Test (Shell Script)"
echo "  Scenario: Alice vs Bob แข่งซื้อทองก้อนสุดท้าย"
echo "════════════════════════════════════════════════════════"

# ── Step 1: Reset state ──
echo ""
echo "[1] Resetting database + Redis to seed state..."
docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading <<SQL > /dev/null
UPDATE users SET balance_baht = 150000 WHERE id = '$ALICE';
UPDATE users SET balance_baht = 300000 WHERE id = '$BOB';
UPDATE assets SET available_quantity = 1 WHERE id = '$GOLD';
UPDATE portfolios SET gold_grams = 0;
DELETE FROM orders;
SQL
docker compose -f docker-compose.yml exec -T redis redis-cli FLUSHALL > /dev/null
ALICE_KEY="race-$(date +%s%N)-alice"
BOB_KEY="race-$(date +%s%N)-bob"
echo "    ✓ Stock = 1, Alice = 150,000 THB, Bob = 300,000 THB"

# ── Step 2: Snapshot before ──
echo ""
echo "[2] Taking pre-race snapshot..."
BEFORE_CASH=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT SUM(balance_baht) FROM users;")
BEFORE_GOLD=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT SUM(gold_grams) FROM portfolios;")
echo "    Total Cash: ${BEFORE_CASH} THB"
echo "    Total Gold: ${BEFORE_GOLD} grams"

# ── Step 3: Fire concurrent orders ──
echo ""
echo "[3] Firing 2 concurrent BUY orders..."
echo "    Alice: BUY 1 @ 30,000 THB  (idempotency_key = $ALICE_KEY)"
echo "    Bob:   BUY 1 @ 30,000 THB  (idempotency_key = $BOB_KEY)"

TMPDIR=$(mktemp -d)
trap "rm -rf $TMPDIR" EXIT

# Fire both concurrently using background processes
curl -s -X POST "$API/orders" \
  -H "Content-Type: application/json" \
  -d "{\"idempotency_key\":\"$ALICE_KEY\",\"user_id\":\"$ALICE\",\"asset_id\":\"$GOLD\",\"side\":\"BUY\",\"quantity\":1,\"price_baht\":30000}" \
  -o "$TMPDIR/alice.json" -w "%{http_code}" > "$TMPDIR/alice_code.txt" &

curl -s -X POST "$API/orders" \
  -H "Content-Type: application/json" \
  -d "{\"idempotency_key\":\"$BOB_KEY\",\"user_id\":\"$BOB\",\"asset_id\":\"$GOLD\",\"side\":\"BUY\",\"quantity\":1,\"price_baht\":30000}" \
  -o "$TMPDIR/bob.json" -w "%{http_code}" > "$TMPDIR/bob_code.txt" &

wait

ALICE_CODE=$(cat "$TMPDIR/alice_code.txt")
BOB_CODE=$(cat "$TMPDIR/bob_code.txt")
ALICE_BODY=$(cat "$TMPDIR/alice.json")
BOB_BODY=$(cat "$TMPDIR/bob.json")

echo ""
echo "    Results:"
echo "    ┌────────┬──────────┬───────────────────────────────────────┐"
echo "    │ User   │ HTTP     │ Response                              │"
echo "    ├────────┼──────────┼───────────────────────────────────────┤"
printf "    │ Alice  │ %-8s │ %-37s │\n" "$ALICE_CODE" "$(echo "$ALICE_BODY" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("status","?"))' 2>/dev/null || echo '?')"
printf "    │ Bob    │ %-8s │ %-37s │\n" "$BOB_CODE" "$(echo "$BOB_BODY" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("status","?"))' 2>/dev/null || echo '?')"
echo "    └────────┴──────────┴───────────────────────────────────────┘"

# ── Step 4: Verify DB state ──
echo ""
echo "[4] Verifying database state..."

STOCK=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT available_quantity FROM assets WHERE id = '$GOLD';")
ALICE_BAL=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT balance_baht FROM users WHERE id = '$ALICE';")
BOB_BAL=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT balance_baht FROM users WHERE id = '$BOB';")
EXECUTED=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT COUNT(*) FROM orders WHERE status = 'EXECUTED';")
TOTAL_ORDERS=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT COUNT(*) FROM orders;")

echo ""
echo "    ┌──────────────────────┬─────────────────┐"
echo "    │ Metric               │ Value           │"
echo "    ├──────────────────────┼─────────────────┤"
printf "    │ Stock remaining      │ %-15s │\n" "$STOCK"
printf "    │ Alice balance (THB)  │ %-15s │\n" "$ALICE_BAL"
printf "    │ Bob balance (THB)    │ %-15s │\n" "$BOB_BAL"
printf "    │ Orders EXECUTED      │ %-15s │\n" "$EXECUTED"
printf "    │ Total Orders (DB)    │ %-15s │\n" "$TOTAL_ORDERS"
echo "    └──────────────────────┴─────────────────┘"

# ── Step 5: ACID Assertions ──
echo ""
echo "[5] ACID Assertions:"

PASS=0
FAIL=0

# Assertion 1: Stock must be 0
if [ "$STOCK" = "0" ]; then
  echo "    ✓ Stock = 0 (no overselling)"
  PASS=$((PASS + 1))
else
  echo "    ✗ FAIL: Stock should be 0, got $STOCK"
  FAIL=$((FAIL + 1))
fi

# Assertion 2: Exactly 1 EXECUTED
if [ "$EXECUTED" = "1" ]; then
  echo "    ✓ Exactly 1 order EXECUTED"
  PASS=$((PASS + 1))
else
  echo "    ✗ FAIL: Should have 1 EXECUTED, got $EXECUTED"
  FAIL=$((FAIL + 1))
fi

# Assertion 3: Exactly 1 order total (loser's order rolled back → no DB record)
TOTAL_ORDERS=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT COUNT(*) FROM orders;")
if [ "$TOTAL_ORDERS" = "1" ]; then
  echo "    ✓ Exactly 1 order total (loser's order rolled back — Atomicity)"
  PASS=$((PASS + 1))
else
  echo "    ✗ FAIL: Expected 1 total order, got $TOTAL_ORDERS"
  FAIL=$((FAIL + 1))
fi

# Assertion 4: Winner's balance decreased correctly
if [ "$ALICE_BAL" = "120000" ] || [ "$BOB_BAL" = "270000" ]; then
  echo "    ✓ Winner balance correctly deducted"
  PASS=$((PASS + 1))
else
  echo "    ✗ FAIL: Expected Alice=120000 or Bob=270000, got Alice=$ALICE_BAL Bob=$BOB_BAL"
  FAIL=$((FAIL + 1))
fi

# Assertion 5: Zero Discrepancy — total money conserved
AFTER_CASH=$(docker compose -f docker-compose.yml exec -T postgres psql -U trader -d trading -t -A -c "SELECT SUM(balance_baht) FROM users;")
CASH_DIFF=$(echo "$AFTER_CASH - $BEFORE_CASH" | bc)
GOLD_VALUE=$(echo "30000 * (1 - $STOCK)" | bc)
echo "    ℹ  Cash change: $CASH_DIFF THB (expected -30000)"
echo "    ℹ  Gold value change: $GOLD_VALUE THB"

if [ "$CASH_DIFF" = "-30000" ]; then
  echo "    ✓ Money deducted exactly 30,000 THB"
  PASS=$((PASS + 1))
else
  echo "    ✗ FAIL: Expected -30000, got $CASH_DIFF"
  FAIL=$((FAIL + 1))
fi

# ── Summary ──
echo ""
echo "════════════════════════════════════════════════════════"
echo "  Results: $PASS passed, $FAIL failed"
echo "════════════════════════════════════════════════════════"

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
