import { neon } from "@neondatabase/serverless";
import { applyMissingListingMetadata, JAMES_RAMSDEN_RECORD_ID, KNOWN_LISTING_METADATA } from "./listing-metadata";
import type { CapabilityRecord, QueryFilters } from "./types";

function sql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

export async function ensureSchema(): Promise<void> {
  const db = sql();
  await db`
    CREATE TABLE IF NOT EXISTS capability_records (
      record_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      display_name TEXT,
      tasks TEXT[] NOT NULL,
      jurisdiction TEXT NOT NULL,
      settlement_currency TEXT NOT NULL,
      value_band_usd_min INTEGER NOT NULL,
      value_band_usd_max INTEGER NOT NULL,
      endpoints JSONB NOT NULL DEFAULT '{}'::jsonb,
      evidence JSONB,
      issued_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      key_id TEXT NOT NULL,
      signature TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await backfillMissingListingMetadata();
}

/** Idempotent: fill blank firm / office_city / verification on James Ramsden KC's live row. */
export async function backfillMissingListingMetadata(): Promise<void> {
  const db = sql();
  const fill = KNOWN_LISTING_METADATA[JAMES_RAMSDEN_RECORD_ID];
  if (!fill) return;
  await db`
    UPDATE capability_records
    SET
      evidence = COALESCE(evidence, '{}'::jsonb) || jsonb_build_object(
        'firm',
        CASE
          WHEN COALESCE(evidence->>'firm', '') = '' THEN ${fill.firm}
          ELSE evidence->>'firm'
        END,
        'office_city',
        CASE
          WHEN COALESCE(evidence->>'office_city', '') = '' THEN ${fill.office_city}
          ELSE evidence->>'office_city'
        END,
        'verification',
        CASE
          WHEN COALESCE(evidence->>'verification', '') = '' THEN ${fill.verification}
          ELSE evidence->>'verification'
        END
      ),
      updated_at = now()
    WHERE record_id = ${JAMES_RAMSDEN_RECORD_ID}
      AND (
        COALESCE(evidence->>'firm', '') = ''
        OR COALESCE(evidence->>'office_city', '') = ''
        OR COALESCE(evidence->>'verification', '') = ''
      )
  `;
}

function rowToRecord(row: Record<string, unknown>): CapabilityRecord {
  return applyMissingListingMetadata({
    record_id: String(row.record_id),
    agent_id: String(row.agent_id),
    principal_id: String(row.principal_id),
    display_name: row.display_name ? String(row.display_name) : undefined,
    tasks: row.tasks as string[],
    jurisdiction: String(row.jurisdiction),
    settlement_currency: String(row.settlement_currency),
    value_band_usd_min: Number(row.value_band_usd_min),
    value_band_usd_max: Number(row.value_band_usd_max),
    endpoints: (row.endpoints as Record<string, string>) || {},
    evidence: (row.evidence as Record<string, unknown>) || undefined,
    issued_at: new Date(String(row.issued_at)).toISOString(),
    expires_at: new Date(String(row.expires_at)).toISOString(),
    status: row.status as CapabilityRecord["status"],
    key_id: String(row.key_id),
    signature: String(row.signature),
  });
}

export async function listLiveRecords(filters: QueryFilters): Promise<CapabilityRecord[]> {
  const db = sql();
  const now = new Date().toISOString();
  const firm = filters.firm ?? null;
  const rows = await db`
    SELECT * FROM capability_records
    WHERE status = 'active'
      AND expires_at > ${now}::timestamptz
      AND (${filters.task ?? null}::text IS NULL OR ${filters.task ?? null} = ANY(tasks))
      AND (${filters.jurisdiction ?? null}::text IS NULL OR jurisdiction = ${filters.jurisdiction ?? null})
      AND (${filters.currency ?? null}::text IS NULL OR settlement_currency = ${filters.currency ?? null})
      AND (${filters.max_usd ?? null}::int IS NULL OR (
        value_band_usd_min <= ${filters.max_usd ?? 0}
        AND value_band_usd_max >= ${filters.max_usd ?? 0}
      ))
      AND (
        ${firm}::text IS NULL
        OR display_name ILIKE '%' || ${firm} || '%'
        OR COALESCE(evidence->>'firm', '') ILIKE '%' || ${firm} || '%'
        OR COALESCE(evidence->>'person', '') ILIKE '%' || ${firm} || '%'
      )
    ORDER BY record_id
  `;
  return (rows as Record<string, unknown>[]).map(rowToRecord);
}

export async function upsertRecord(record: CapabilityRecord): Promise<CapabilityRecord> {
  const db = sql();
  const rows = await db`
    INSERT INTO capability_records (
      record_id, agent_id, principal_id, display_name, tasks, jurisdiction,
      settlement_currency, value_band_usd_min, value_band_usd_max, endpoints,
      evidence, issued_at, expires_at, status, key_id, signature, updated_at
    ) VALUES (
      ${record.record_id}, ${record.agent_id}, ${record.principal_id}, ${record.display_name ?? null},
      ${record.tasks}, ${record.jurisdiction}, ${record.settlement_currency},
      ${record.value_band_usd_min}, ${record.value_band_usd_max},
      ${JSON.stringify(record.endpoints)}::jsonb,
      ${JSON.stringify(record.evidence ?? {})}::jsonb,
      ${record.issued_at}::timestamptz, ${record.expires_at}::timestamptz,
      ${record.status}, ${record.key_id}, ${record.signature}, now()
    )
    ON CONFLICT (record_id) DO UPDATE SET
      agent_id = EXCLUDED.agent_id,
      principal_id = EXCLUDED.principal_id,
      display_name = EXCLUDED.display_name,
      tasks = EXCLUDED.tasks,
      jurisdiction = EXCLUDED.jurisdiction,
      settlement_currency = EXCLUDED.settlement_currency,
      value_band_usd_min = EXCLUDED.value_band_usd_min,
      value_band_usd_max = EXCLUDED.value_band_usd_max,
      endpoints = EXCLUDED.endpoints,
      evidence = EXCLUDED.evidence,
      issued_at = EXCLUDED.issued_at,
      expires_at = EXCLUDED.expires_at,
      status = EXCLUDED.status,
      key_id = EXCLUDED.key_id,
      signature = EXCLUDED.signature,
      updated_at = now()
    RETURNING *
  `;
  return rowToRecord(rows[0] as Record<string, unknown>);
}

export async function revokeRecord(record_id: string): Promise<boolean> {
  const db = sql();
  const rows = await db`
    UPDATE capability_records
    SET status = 'revoked', updated_at = now()
    WHERE record_id = ${record_id}
    RETURNING record_id
  `;
  return rows.length > 0;
}

export async function getRecordKeyId(record_id: string): Promise<string | null> {
  const db = sql();
  const rows = await db`
    SELECT key_id FROM capability_records WHERE record_id = ${record_id} LIMIT 1
  `;
  if (!rows.length) return null;
  return String((rows[0] as Record<string, unknown>).key_id);
}
