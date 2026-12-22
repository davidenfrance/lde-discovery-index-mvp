-- Durable receipt-funnel telemetry. Created lazily by lib/funnel-log.ts
-- (CREATE TABLE IF NOT EXISTS), matching capability_records and gate_offers.
-- Safe to run by hand; no data migration is required.

CREATE TABLE IF NOT EXISTS funnel_events (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS funnel_agg (
  day DATE NOT NULL,
  field TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, field)
);
