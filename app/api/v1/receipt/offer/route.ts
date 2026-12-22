import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { normalizeHex } from "@/lib/auth";
import {
  FORM_ID,
  formHash,
  loadFormText,
  feeFromEnv,
  canonicalOffer,
  signIndexMessage,
} from "@/lib/gate-form";
import { ensureGateSchema, insertGateOffer } from "@/lib/gate-offers";
import { declaredQuery, offerTtlMs, receiptTtlMs, lifetimeNote } from "@/lib/receipt";
import { termsNotice, termsHash, TERMS_ID } from "@/lib/terms";
import { methodNotAllowed, observeJsonRoute } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return methodNotAllowed(req, "offer", new URL(req.url).pathname);
}

export async function POST(req: NextRequest) {
  return observeJsonRoute(req, "offer", () => offerPost(req), new URL(req.url).pathname);
}

async function offerPost(req: NextRequest) {
  try {
    await ensureGateSchema();
    const body = (await req.json()) as {
      interrogator_key_id?: string;
      task?: string;
      jurisdiction?: string;
      firm?: string;
      verification?: string;
      language?: string;
      terms_hash?: string;
      terms_signature?: string;
    };
    if (!body.interrogator_key_id) {
      return NextResponse.json({ error: "interrogator_key_id_required" }, { status: 400 });
    }
    const interrogator_key_id = normalizeHex(body.interrogator_key_id);
    if (interrogator_key_id.length !== 64) {
      return NextResponse.json({ error: "interrogator_key_id_must_be_ed25519_hex" }, { status: 400 });
    }

    const currentTermsHash = termsHash();
    if (!body.terms_hash || body.terms_hash.toLowerCase() !== currentTermsHash) {
      return NextResponse.json(
        {
          error: "terms_hash_required",
          terms_id: TERMS_ID,
          terms_hash: currentTermsHash,
          terms_url: termsNotice(req.url).terms_url,
          note: "Supply the current terms_hash to acknowledge LDEDI-TERMS-1.0 before a receipt offer is issued.",
        },
        { status: 400 }
      );
    }

    const fee = feeFromEnv();
    const offer_id = "rec-" + randomUUID();
    const form_hash = formHash();
    const quote_expires_at = new Date(Date.now() + offerTtlMs()).toISOString();
    const query = declaredQuery(body);
    const query_json = JSON.stringify(query);
    const statement = canonicalOffer({
      offer_id,
      form_id: FORM_ID,
      form_hash,
      interrogator_key_id,
      query_json,
      fee_amount: fee.fee_amount,
      fee_currency: fee.fee_currency,
      fee_account: fee.fee_account,
      quote_expires_at,
    });
    const index_signature = signIndexMessage(statement);
    await insertGateOffer({
      offer_id,
      form_id: FORM_ID,
      form_hash,
      interrogator_key_id,
      query_json,
      fee_amount: fee.fee_amount,
      fee_currency: fee.fee_currency,
      fee_account: fee.fee_account,
      rail: fee.rail,
      quote_expires_at,
      status: "offered",
      index_statement: statement,
      index_signature,
      accept_statement: null,
      accept_signature: null,
    });
    return NextResponse.json({
      function: "receipt",
      offer_id,
      form_id: FORM_ID,
      form_hash,
      form_text: loadFormText(),
      terms: termsNotice(req.url),
      terms_acknowledged: {
        terms_id: TERMS_ID,
        terms_hash: currentTermsHash,
        acknowledged_at: new Date().toISOString(),
      },
      interrogator_key_id,
      query,
      fee_amount: fee.fee_amount,
      fee_currency: fee.fee_currency,
      fee_account: fee.fee_account,
      rail: fee.rail,
      not_genius_usd: fee.not_genius_usd,
      currently_free: true,
      amount_charged: "0",
      amount_charged_currency: "USD",
      receipt_cost_note: "Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future.",
      quote_expires_at,
      quote_valid_for_seconds: Math.round(offerTtlMs() / 1000),
      receipt_valid_for_seconds: Math.round(receiptTtlMs() / 1000),
      lifetime_note: lifetimeNote(),
      will_return: ["ldedi-query-receipt-1.0", "envelope", "served rows for this query"],
      index_statement: statement,
      index_signature,
      accept: "POST /api/v1/receipt/accept-mvp",
      note: "Offer under FS-RECEIPT-1.0. Terms hash acknowledged. Accept on accept-mvp to receive the signed receipt. Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future. No payment is collected on accept-mvp at present. This is not an LDI query.",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "receipt_offer_failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
