import assert from "node:assert/strict";
import { test } from "node:test";
import { toThin } from "../lib/thin";
import {
  applyMissingListingMetadata,
  JAMES_RAMSDEN_RECORD_ID,
  KNOWN_LISTING_METADATA,
} from "../lib/listing-metadata";
import type { CapabilityRecord } from "../lib/types";

function jamesRecord(evidence?: Record<string, unknown>): CapabilityRecord {
  return {
    record_id: JAMES_RAMSDEN_RECORD_ID,
    agent_id: "agent-james",
    principal_id: "prin-james",
    display_name: "James Ramsden KC",
    tasks: ["barrister"],
    jurisdiction: "England and Wales",
    settlement_currency: "GENIUS_USD",
    value_band_usd_min: 0,
    value_band_usd_max: 1,
    endpoints: { session: "https://www.londonagentic.net/api/v1/contact" },
    evidence,
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2027-01-01T00:00:00.000Z",
    status: "active",
    key_id: "ee".repeat(32),
    signature: "ff".repeat(64),
  };
}

test("James listing fill matches Flavia thin-list conventions", () => {
  const fill = KNOWN_LISTING_METADATA[JAMES_RAMSDEN_RECORD_ID];
  assert.equal(fill.firm, "Office of James Ramsden KC");
  assert.equal(fill.office_city, "London");
  assert.equal(fill.verification, "lde");
});

test("blank James evidence is filled without changing signed listing fields", () => {
  const original = jamesRecord({});
  const filled = applyMissingListingMetadata(original);
  assert.equal(filled.signature, original.signature);
  assert.equal(filled.key_id, original.key_id);
  assert.equal(filled.issued_at, original.issued_at);
  assert.equal(filled.expires_at, original.expires_at);
  const thin = toThin(filled);
  assert.equal(thin.firm, "Office of James Ramsden KC");
  assert.equal(thin.office_city, "London");
  assert.equal(thin.verification, "lde");
});

test("existing non-empty listing metadata is left unchanged", () => {
  const filled = applyMissingListingMetadata(
    jamesRecord({
      firm: "Custom Firm",
      office_city: "Manchester",
      verification: "custom",
    })
  );
  const thin = toThin(filled);
  assert.equal(thin.firm, "Custom Firm");
  assert.equal(thin.office_city, "Manchester");
  assert.equal(thin.verification, "custom");
});

test("Flavia thin mapping still reads stored evidence", () => {
  const thin = toThin({
    ...jamesRecord({
      firm: "33 Chambers",
      office_city: "London",
      verification: "lde",
      person: "Flavia Alexandra Kenyon",
    }),
    record_id: "rec-flavia-kenyon-2026",
    display_name: "Flavia Alexandra Kenyon",
  });
  assert.equal(thin.firm, "33 Chambers");
  assert.equal(thin.office_city, "London");
  assert.equal(thin.verification, "lde");
});
