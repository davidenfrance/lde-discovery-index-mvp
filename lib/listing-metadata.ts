import type { CapabilityRecord } from "./types";

/** Thin-list fields live in capability_records.evidence and are not part of the wallet publish signature. */
export const JAMES_RAMSDEN_RECORD_ID = "rec-james-ramsden-kc-2026";
export const FLAVIA_KENYON_RECORD_ID = "rec-flavia-kenyon-2026";

export const LISTING_VERIFICATION = "lde";

export type ListingFill = {
  firm: string;
  office_city: string;
  verification: string;
};

/**
 * Known public listing metadata. Flavia's live row already uses this shape
 * (firm / office_city / verification: "lde"). James's live row was published
 * without those evidence keys.
 */
export const KNOWN_LISTING_METADATA: Record<string, ListingFill> = {
  [JAMES_RAMSDEN_RECORD_ID]: {
    firm: "Office of James Ramsden KC",
    office_city: "London",
    verification: LISTING_VERIFICATION,
  },
  [FLAVIA_KENYON_RECORD_ID]: {
    firm: "33 Chambers",
    office_city: "London",
    verification: LISTING_VERIFICATION,
  },
};

function blank(value: unknown): boolean {
  return typeof value !== "string" || !value.trim();
}

/** Fill only missing thin-list evidence keys. Never overwrite a stored non-empty value. */
export function applyMissingListingMetadata(record: CapabilityRecord): CapabilityRecord {
  const fill = KNOWN_LISTING_METADATA[record.record_id];
  if (!fill) return record;
  const evidence = { ...(record.evidence || {}) };
  let changed = false;
  (["firm", "office_city", "verification"] as const).forEach((key) => {
    if (blank(evidence[key])) {
      evidence[key] = fill[key];
      changed = true;
    }
  });
  return changed ? { ...record, evidence } : record;
}

export function listingFillFor(record_id: string): ListingFill | null {
  return KNOWN_LISTING_METADATA[record_id] || null;
}
