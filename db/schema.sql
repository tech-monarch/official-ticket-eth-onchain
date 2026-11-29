-- ETH On Chain schema. Run once against your Postgres database (psql or your provider's SQL editor).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per user per asset. asset_id is the CoinGecko id (e.g. "bitcoin"); cash is "usd".
CREATE TABLE IF NOT EXISTS balances (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asset_id text NOT NULL,
  symbol   text NOT NULL,
  amount   numeric(38,18) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  PRIMARY KEY (user_id, asset_id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       text NOT NULL CHECK (type IN ('buy','sell','deposit','withdraw')),
  asset_id   text NOT NULL,
  symbol     text NOT NULL,
  amount     numeric(38,18) NOT NULL,          -- units of the asset
  price_usd  numeric(38,8)  NOT NULL,          -- unit price at execution
  total_usd  numeric(38,2)  NOT NULL,
  status     text NOT NULL DEFAULT 'completed',
  method     text,                              -- deposits: card | bank | wire | crypto. withdrawals: bank | wire | crypto
  reference  text,                              -- crypto withdrawals only: destination address
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Existing databases: run this once.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS method text;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reference text;
-- Allow the new 'withdraw' type (safe to repeat).
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_type_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_type_check CHECK (type IN ('buy','sell','deposit','withdraw'));
CREATE INDEX IF NOT EXISTS transactions_user_created ON transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS watchlist (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asset_id text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, asset_id)
);

-- Simple login throttle (per email+ip), pruned opportunistically by the API.
CREATE TABLE IF NOT EXISTS login_attempts (
  key        text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts (key, created_at);
