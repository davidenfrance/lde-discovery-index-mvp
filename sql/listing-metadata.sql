-- Idempotent backfill for James Ramsden KC thin-list evidence fields.
-- Safe to re-run. Fills only blank firm / office_city / verification keys.
-- Does not change signatures, key_id, issued_at, expires_at, tasks, or status.
-- The app also runs this UPDATE from ensureSchema() on the first records request
-- after deploy, so a manual run is optional.

UPDATE capability_records
SET
  evidence = COALESCE(evidence, '{}'::jsonb) || jsonb_build_object(
    'firm',
    CASE
      WHEN COALESCE(evidence->>'firm', '') = '' THEN 'Office of James Ramsden KC'
      ELSE evidence->>'firm'
    END,
    'office_city',
    CASE
      WHEN COALESCE(evidence->>'office_city', '') = '' THEN 'London'
      ELSE evidence->>'office_city'
    END,
    'verification',
    CASE
      WHEN COALESCE(evidence->>'verification', '') = '' THEN 'lde'
      ELSE evidence->>'verification'
    END
  ),
  updated_at = now()
WHERE record_id = 'rec-james-ramsden-kc-2026'
  AND (
    COALESCE(evidence->>'firm', '') = ''
    OR COALESCE(evidence->>'office_city', '') = ''
    OR COALESCE(evidence->>'verification', '') = ''
  );
