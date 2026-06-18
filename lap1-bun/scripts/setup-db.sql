-- Lap 1: RDBMS Monolith — Trading System Schema
-- PostgreSQL 18

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    balance_baht NUMERIC NOT NULL CHECK (balance_baht >= 0)
);

CREATE TABLE assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    available_quantity NUMERIC NOT NULL CHECK (available_quantity >= 0)
);

CREATE TABLE portfolios (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    asset_id UUID NOT NULL REFERENCES assets(id),
    gold_grams NUMERIC NOT NULL DEFAULT 0 CHECK (gold_grams >= 0),
    UNIQUE(user_id, asset_id)
);

CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES users(id),
    asset_id UUID NOT NULL REFERENCES assets(id),
    side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    quantity NUMERIC NOT NULL CHECK (quantity > 0),
    price_baht NUMERIC NOT NULL CHECK (price_baht > 0),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'EXECUTED', 'CANCELLED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed data: ทองคำแท่ง 1 บาท ราคา 30,000 บาท/ก้อน มี 5 ก้อน
INSERT INTO users (id, name, balance_baht) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'Alice', 150000),
  ('a0000000-0000-0000-0000-000000000002', 'Bob',   300000);

INSERT INTO assets (id, name, available_quantity) VALUES
  ('b0000000-0000-0000-0000-000000000001', 'ทองคำแท่ง 96.5% 1 บาท (15.244g)', 5);

INSERT INTO portfolios (user_id, asset_id, gold_grams) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 0),
  ('a0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 0);
