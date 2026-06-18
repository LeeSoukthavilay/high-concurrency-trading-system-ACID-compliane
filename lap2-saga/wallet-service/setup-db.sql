-- Wallet Service Schema
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL UNIQUE,
    balance_baht NUMERIC NOT NULL CHECK (balance_baht >= 0),
    held_baht NUMERIC NOT NULL DEFAULT 0 CHECK (held_baht >= 0)
);

CREATE TABLE wallet_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    saga_id TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    amount_baht NUMERIC NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('RESERVE', 'RELEASE', 'DEDUCT', 'REFUND')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed
INSERT INTO wallets (user_id, balance_baht) VALUES
    ('alice', 150000),
    ('bob',   150000),
    ('charlie', 150000);
