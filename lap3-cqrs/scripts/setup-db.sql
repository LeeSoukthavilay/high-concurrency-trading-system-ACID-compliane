-- Lap 3: CQRS — Read Model (PostgreSQL = Source of Truth)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE wallets (
    user_id TEXT PRIMARY KEY,
    balance_baht NUMERIC NOT NULL CHECK (balance_baht >= 0),
    held_baht NUMERIC NOT NULL DEFAULT 0
);

CREATE TABLE assets (
    asset_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0)
);

CREATE TABLE portfolios (
    user_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    gold_grams NUMERIC NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, asset_id)
);

CREATE TABLE trades (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trade_id TEXT NOT NULL UNIQUE,
    asset_id TEXT NOT NULL,
    buyer_id TEXT NOT NULL,
    seller_id TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    price_baht NUMERIC NOT NULL,
    trade_type TEXT NOT NULL CHECK (trade_type IN ('MARKET', 'LIMIT_MATCH')),
    executed_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE reconciliation_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_offset BIGINT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PASS', 'FAIL', 'AUTO_FIXED')),
    expected_state JSONB,
    actual_state JSONB,
    details TEXT,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed: 100 users
INSERT INTO wallets (user_id, balance_baht)
SELECT 'user-' || LPAD(i::text, 3, '0'), 150000
FROM generate_series(1, 100) AS i;

-- Seed: 1 asset, 100 stock
INSERT INTO assets (asset_id, name, available_quantity)
VALUES ('gold-1b', 'Gold Bar 96.5% 1 Baht (15.244g)', 100);
