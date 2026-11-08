import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Deliveries older or newer than this many seconds are refused. The GetSales docs ask
 * receivers to reject signatures older than about five minutes.
 */
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** The parts of an X-Webhook-Signature header: "t={unix_seconds},v1={hex_hmac}". */
export interface ParsedSignature {
  timestamp: number;
  signatures: string[];
}

export type SignatureFailure =
  | "missing_header"
  | "missing_body"
  | "malformed_header"
  | "timestamp_mismatch"
  | "no_match"
  | "stale_timestamp";

export type VerifyResult = { ok: true; timestamp: number } | { ok: false; reason: SignatureFailure };

export interface VerifyOptions {
  /** Allowed distance between the signed timestamp and now, in seconds. */
  toleranceSeconds?: number;
  /** The current time in unix seconds; defaults to the clock. */
  now?: number;
  /** The X-Webhook-Timestamp header, when the request carried one. It must equal t. */
  timestampHeader?: HeaderValue;
}

/** A header as Node hands it over: a string, a list for a repeated header, or nothing. */
export type HeaderValue = string | readonly string[] | undefined;

function single(value: HeaderValue): string | undefined {
  return typeof value === "string" || value === undefined ? value : value.join(",");
}

const HEX_SHA256 = /^[0-9a-fA-F]{64}$/;
const UNIX_SECONDS = /^\d{1,12}$/;

/**
 * Splits a signature header into its timestamp and v1 values. Unknown keys are ignored
 * and several v1 values are kept, so a later scheme can add keys without breaking this
 * parser. Returns null when t is missing, repeated or not a number, or no v1 is present.
 */
export function parseSignatureHeader(header: string): ParsedSignature | null {
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (timestamp !== undefined) return null;
      timestamp = value;
    } else if (key === "v1") {
      signatures.push(value);
    }
  }
  if (timestamp === undefined || !UNIX_SECONDS.test(timestamp) || signatures.length === 0) return null;
  return { timestamp: Number(timestamp), signatures };
}

/** HMAC-SHA256 of "{timestamp}.{raw body}" keyed with the secret, as lowercase hex. */
export function computeSignature(secret: string, timestamp: number, rawBody: string | Uint8Array): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
}

/** A complete X-Webhook-Signature value for a body, in the format GetSales sends. */
export function signatureHeader(
  secret: string,
  rawBody: string | Uint8Array,
  timestamp: number = Math.floor(Date.now() / 1000),
): string {
  return `t=${timestamp},v1=${computeSignature(secret, timestamp, rawBody)}`;
}

/**
 * Verifies a GetSales delivery: the HMAC over the raw body as received, compared in
 * constant time against every v1 value and every secret given, then the timestamp
 * against the tolerance. Pass the raw bytes, never a re-serialized JSON object.
 *
 * It fails closed: no header, no raw body (or a parsed object in its place) and no usable
 * secret each end in a refusal, never in an exception and never in a pass. An empty secret
 * is skipped, since anyone can compute an HMAC under an empty key.
 */
export function verifySignature(
  rawBody: string | Uint8Array,
  signature: HeaderValue,
  secrets: string | readonly string[],
  options: VerifyOptions = {},
): VerifyResult {
  const header = single(signature);
  if (header === undefined || header.trim() === "") return { ok: false, reason: "missing_header" };
  // Typed callers cannot get here without bytes, but a JavaScript caller can hand over
  // undefined, or the object a JSON body parser left behind.
  if (typeof rawBody !== "string" && !(rawBody instanceof Uint8Array)) return { ok: false, reason: "missing_body" };
  const parsed = parseSignatureHeader(header);
  if (parsed === null) return { ok: false, reason: "malformed_header" };

  const timestampHeader = single(options.timestampHeader);
  if (timestampHeader !== undefined) {
    const stamp = timestampHeader.trim();
    if (!UNIX_SECONDS.test(stamp) || Number(stamp) !== parsed.timestamp) {
      return { ok: false, reason: "timestamp_mismatch" };
    }
  }

  const candidates = parsed.signatures
    .filter((value) => HEX_SHA256.test(value))
    .map((value) => Buffer.from(value.toLowerCase(), "hex"));
  const given: readonly unknown[] = typeof secrets === "string" ? [secrets] : Array.isArray(secrets) ? secrets : [];
  const keys = given.filter((secret): secret is string => typeof secret === "string" && secret.length > 0);

  let matched = false;
  for (const secret of keys) {
    const expected = Buffer.from(computeSignature(secret, parsed.timestamp, rawBody), "hex");
    for (const candidate of candidates) {
      if (timingSafeEqual(expected, candidate)) matched = true;
    }
  }
  if (!matched) return { ok: false, reason: "no_match" };

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(now - parsed.timestamp) > tolerance) return { ok: false, reason: "stale_timestamp" };

  return { ok: true, timestamp: parsed.timestamp };
}
