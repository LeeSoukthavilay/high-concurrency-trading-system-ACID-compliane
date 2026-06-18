-- Inventory Service Schema
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0),
    held_quantity INTEGER NOT NULL DEFAULT 0 CHECK (held_quantity >= 0)
);

CREATE TABLE inventory_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    saga_id TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    asset_id TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('RESERVE', 'RELEASE', 'DEDUCT')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed: ทองคำแท่ง 1 บาท ราคา 30,000 บาท/ก้อน มีแค่ 2 ก้อน (Scenario: 3 users แข่ง)
INSERT INTO assets (id, name, available_quantity) VALUES
    ('gold-1b', 'ทองคำแท่ง 96.5% 1 บาท (15.244g)', 2);
