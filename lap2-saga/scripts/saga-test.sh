#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-orchestration}"
GATEWAY="http://localhost:3000"
ALICE="alice"
BOB="bob"
CHARLIE="charlie"
ASSET="gold-1b"

echo "════════════════════════════════════════════════════════"
echo "  Lap 2 — Microservices Saga Test"
echo "  Mode: $MODE | Scenario: 3 users แข่งซื้อทอง 2 ก้อน"
echo "════════════════════════════════════════════════════════"

# ── Reset ──
echo ""
echo "[1] Resetting all 3 databases..."
docker compose -f docker-compose.yml exec -T postgres-wallet psql -U trader -d wallet_db -c "UPDATE wallets SET balance_baht=150000, held_baht=0" > /dev/null
docker compose -f docker-compose.yml exec -T postgres-wallet psql -U trader -d wallet_db -c "DELETE FROM wallet_transactions" > /dev/null
docker compose -f docker-compose.yml exec -T postgres-inventory psql -U trader -d inventory_db -c "UPDATE assets SET available_quantity=2, held_quantity=0 WHERE id='gold-1b'" > /dev/null
docker compose -f docker-compose.yml exec -T postgres-inventory psql -U trader -d inventory_db -c "DELETE FROM inventory_transactions" > /dev/null
docker compose -f docker-compose.yml exec -T postgres-order psql -U trader -d order_db -c "DELETE FROM orders" > /dev/null
echo "    ✓ Stock=2, All users=150,000 THB"

# ── Pre-race snapshot ──
BEFORE_CASH=$(docker compose -f docker-compose.yml exec -T postgres-wallet psql -U trader -d wallet_db -t -A -c "SELECT SUM(balance_baht) FROM wallets;")
BEFORE_GOLD=$(docker compose -f docker-compose.yml exec -T postgres-inventory psql -U trader -d inventory_db -t -A -c "SELECT available_quantity FROM assets WHERE id='gold-1b';")
echo "    Total Cash: ${BEFORE_CASH} THB | Available Gold: ${BEFORE_GOLD}"

# ── Fire 3 concurrent orders ──
echo ""
echo "[2] Firing 3 concurrent BUY orders..."

TMPDIR=$(mktemp -d)
trap "rm -rf $TMPDIR" EXIT

for user in "$ALICE" "$BOB" "$CHARLIE"; do
  KEY="saga-$(date +%s%N)-$user"
  curl -s -X POST "$GATEWAY/orders" \
    -H "Content-Type: application/json" \
    -d "{\"idempotency_key\":\"$KEY\",\"user_id\":\"$user\",\"asset_id\":\"$ASSET\",\"side\":\"BUY\",\"quantity\":1,\"price_baht\":30000}" \
    -o "$TMPDIR/${user}.json" &
done

wait

echo ""
echo "    Results:"
echo "    ┌──────────┬──────────┬─────────────────────────────────┐"
echo "    │ User     │ Status   │ Message                         │"
echo "    ├──────────┼──────────┼─────────────────────────────────┤"
for user in "$ALICE" "$BOB" "$CHARLIE"; do
  STATUS=$(python3 -c "import json; d=json.load(open('$TMPDIR/${user}.json')); print(d.get('status','?'))" 2>/dev/null || echo "?")
  MSG=$(python3 -c "import json; d=json.load(open('$TMPDIR/${user}.json')); print(d.get('message','')[:32])" 2>/dev/null || echo "?")
  printf "    │ %-8s │ %-8s │ %-31s │\n" "$user" "$STATUS" "$MSG"
done
echo "    └──────────┴──────────┴─────────────────────────────────┘"

# ── Verify ──
echo ""
echo "[3] Verifying across all 3 databases..."

EXECUTED=$(docker compose -f docker-compose.yml exec -T postgres-order psql -U trader -d order_db -t -A -c "SELECT COUNT(*) FROM orders WHERE status='EXECUTED';")
CANCELLED=$(docker compose -f docker-compose.yml exec -T postgres-order psql -U trader -d order_db -t -A -c "SELECT COUNT(*) FROM orders WHERE status='CANCELLED';")
AFTER_CASH=$(docker compose -f docker-compose.yml exec -T postgres-wallet psql -U trader -d wallet_db -t -A -c "SELECT SUM(balance_baht) FROM wallets;")
STOCK=$(docker compose -f docker-compose.yml exec -T postgres-inventory psql -U trader -d inventory_db -t -A -c "SELECT available_quantity FROM assets WHERE id='gold-1b';")

echo ""
echo "    ┌──────────────────────────┬─────────────────┐"
echo "    │ Metric                   │ Value           │"
echo "    ├──────────────────────────┼─────────────────┤"
printf "    │ Orders EXECUTED          │ %-15s │\n" "$EXECUTED"
printf "    │ Orders CANCELLED         │ %-15s │\n" "$CANCELLED"
printf "    │ Gold stock remaining     │ %-15s │\n" "$STOCK"
printf "    │ Total cash (all users)   │ %-15s │\n" "$AFTER_CASH"
echo "    └──────────────────────────┴─────────────────┘"

# ── Assertions ──
PASS=0
FAIL=0

if [ "$EXECUTED" = "2" ]; then
  echo "    ✓ 2 orders EXECUTED"
  PASS=$((PASS + 1))
else
  echo "    ✗ Expected 2 EXECUTED, got $EXECUTED"
  FAIL=$((FAIL + 1))
fi

if [ "$CANCELLED" = "1" ]; then
  echo "    ✓ 1 order CANCELLED (Compensating Transaction worked)"
  PASS=$((PASS + 1))
else
  echo "    ✗ Expected 1 CANCELLED, got $CANCELLED"
  FAIL=$((FAIL + 1))
fi

if [ "$STOCK" = "0" ]; then
  echo "    ✓ Stock = 0 (no overselling)"
  PASS=$((PASS + 1))
else
  echo "    ✗ Stock should be 0, got $STOCK"
  FAIL=$((FAIL + 1))
fi

EXPECTED_CASH="390000"  # 450000 - 2×30000
if [ "$AFTER_CASH" = "$EXPECTED_CASH" ]; then
  echo "    ✓ Total cash conserved: $AFTER_CASH THB"
  PASS=$((PASS + 1))
else
  echo "    ✗ Expected $EXPECTED_CASH, got $AFTER_CASH"
  FAIL=$((FAIL + 1))
fi

WALLET_TXS=$(docker compose -f docker-compose.yml exec -T postgres-wallet psql -U trader -d wallet_db -t -A -c "SELECT COUNT(*) FROM wallet_transactions;")
echo ""
echo "    ℹ  Wallet transactions recorded: $WALLET_TXS"
echo "    ℹ  (Each successful order = RESERVE + DEDUCT = 2 txs)"
echo "    ℹ  (Cancelled order = RESERVE + RELEASE = 2 txs)"

echo ""
echo "════════════════════════════════════════════════════════"
echo "  Results: $PASS passed, $FAIL failed"
echo "════════════════════════════════════════════════════════"

[ "$FAIL" -eq 0 ]
