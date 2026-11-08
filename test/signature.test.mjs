import assert from "node:assert/strict";
import { test } from "node:test";
import { computeSignature, parseSignatureHeader, signatureHeader, verifySignature } from "../dist/index.js";
import { SECRET, envelope } from "./helpers.mjs";

// Known answers computed outside Node (Python hmac and openssl dgst agree on both).
// The first is the case the GetSales signer's own test pins: body, secret and timestamp.
// The second is a delivery written the way the GetSales backend writes one: compact JSON,
// slashes left as they are, every non-ASCII character as a lowercase \u escape.
const GETSALES_BODY = String.raw`{"webhook_log_sid":"wh_lg_V1sT2aB3cD4e","type":"signals.website-visited","emitted_at":"2026-11-01T09:12:44+00:00","team_sid":"ts_tm_Hx7kQ3mN2pL4","trace_id":"0198f2ab-7c11-7e32-9a41-d2b64f2a91c3","payload":{"session_sid":"sg_ws_Lm4nB6vC8xZ0","site_domain":"example.com","entry_path":"/pricing/","key_pages":["/pricing/","/demo/"],"forms":["Contact \u00e9quipe"],"attribution":"company_code","pageviews_count":3,"engaged_seconds":95,"person_sid":null,"company_sid":"cr_co_Qw2eR4tY6uI8","live":false}}`;
const KNOWN = [
  {
    secret: "topsecret",
    timestamp: 1700000000,
    body: '{"event":"x","data":{"k":"v"}}',
    hex: "638461faafbaa51140cf04f113427aad135559769316d4fdf3b94ac5828e2c9b",
  },
  {
    secret: SECRET,
    timestamp: 1762000000,
    body: GETSALES_BODY,
    hex: "b25b6c1458a190e3e7ea1b4783600e26d3266a0b2245300dc5b1603d363abec3",
  },
];

/** The same hex string with the character at index i changed, so exactly one byte of the MAC differs. */
function flipHexAt(hex, index) {
  const flipped = (Number.parseInt(hex[index], 16) ^ 1).toString(16);
  return `${hex.slice(0, index)}${flipped}${hex.slice(index + 1)}`;
}

test("computes the HMAC-SHA256 of '{t}.{raw body}' as GetSales does", () => {
  for (const vector of KNOWN) {
    assert.equal(computeSignature(vector.secret, vector.timestamp, vector.body), vector.hex);
    assert.equal(computeSignature(vector.secret, vector.timestamp, Buffer.from(vector.body)), vector.hex);
    assert.equal(signatureHeader(vector.secret, vector.body, vector.timestamp), `t=${vector.timestamp},v1=${vector.hex}`);
  }
});

test("accepts a known delivery inside the tolerance", () => {
  const [, vector] = KNOWN;
  const header = `t=${vector.timestamp},v1=${vector.hex}`;
  const result = verifySignature(Buffer.from(vector.body), header, SECRET, { now: vector.timestamp + 10 });
  assert.deepEqual(result, { ok: true, timestamp: vector.timestamp });
});

test("rejects a changed body, a wrong secret and a missing or broken header", () => {
  const body = JSON.stringify(envelope());
  const now = 1762000000;
  const header = signatureHeader(SECRET, body, now);
  const changed = body.replace("messages.received", "messages.sent");
  assert.deepEqual(verifySignature(changed, header, SECRET, { now }), { ok: false, reason: "no_match" });
  assert.deepEqual(verifySignature(body, header, "f".repeat(32), { now }), { ok: false, reason: "no_match" });
  assert.deepEqual(verifySignature(body, undefined, SECRET, { now }), { ok: false, reason: "missing_header" });
  assert.deepEqual(verifySignature(body, "  ", SECRET, { now }), { ok: false, reason: "missing_header" });
  for (const broken of ["v1=abc", `t=${now}`, `t=soon,v1=${"a".repeat(64)}`, `t=${now},t=${now},v1=${"a".repeat(64)}`, "garbage"]) {
    assert.deepEqual(verifySignature(body, broken, SECRET, { now }), { ok: false, reason: "malformed_header" }, broken);
  }
  // A v1 that is not 64 hex characters can never match, and must not throw.
  assert.deepEqual(verifySignature(body, `t=${now},v1=zz`, SECRET, { now }), { ok: false, reason: "no_match" });
  assert.deepEqual(verifySignature(body, `t=${now},v1=${"a".repeat(63)}`, SECRET, { now }), { ok: false, reason: "no_match" });
});

test("rejects a stale or future timestamp, but only after the signature matched", () => {
  const body = JSON.stringify(envelope());
  const signedAt = 1762000000;
  const header = signatureHeader(SECRET, body, signedAt);
  assert.deepEqual(verifySignature(body, header, SECRET, { now: signedAt + 300 }), { ok: true, timestamp: signedAt });
  assert.deepEqual(verifySignature(body, header, SECRET, { now: signedAt + 301 }), { ok: false, reason: "stale_timestamp" });
  assert.deepEqual(verifySignature(body, header, SECRET, { now: signedAt - 301 }), { ok: false, reason: "stale_timestamp" });
  assert.deepEqual(verifySignature(body, header, SECRET, { now: signedAt + 30, toleranceSeconds: 10 }), { ok: false, reason: "stale_timestamp" });
  // A wrong signature with an old timestamp reads as no_match: stale means a genuine but old delivery.
  assert.deepEqual(verifySignature(body, header, "f".repeat(32), { now: signedAt + 9999 }), { ok: false, reason: "no_match" });
});

test("checks X-Webhook-Timestamp against t when the header is present", () => {
  const body = "{}";
  const now = 1762000000;
  const header = signatureHeader(SECRET, body, now);
  assert.equal(verifySignature(body, header, SECRET, { now, timestampHeader: String(now) }).ok, true);
  assert.deepEqual(verifySignature(body, header, SECRET, { now, timestampHeader: String(now + 1) }), { ok: false, reason: "timestamp_mismatch" });
  assert.deepEqual(verifySignature(body, header, SECRET, { now, timestampHeader: "later" }), { ok: false, reason: "timestamp_mismatch" });
});

test("tries every secret and every v1 value, and ignores unknown keys", () => {
  const body = JSON.stringify(envelope());
  const now = 1762000000;
  const good = computeSignature(SECRET, now, body);
  const header = `t=${now},v0=whatever,v1=${"0".repeat(64)},v1=${good.toUpperCase()}`;
  assert.equal(verifySignature(body, header, ["f".repeat(32), SECRET], { now }).ok, true);
  assert.equal(verifySignature(body, header, [], { now }).ok, false);
});

test("parses the header format t={unix_seconds},v1={hex}", () => {
  assert.deepEqual(parseSignatureHeader("t=1762000000,v1=abc"), { timestamp: 1762000000, signatures: ["abc"] });
  assert.deepEqual(parseSignatureHeader(" t=1 , v1=a , v1=b "), { timestamp: 1, signatures: ["a", "b"] });
  assert.equal(parseSignatureHeader("t=-1,v1=a"), null);
  assert.equal(parseSignatureHeader("t=1"), null);
});

test("takes a header the way Node hands it over, a repeated one as a list", () => {
  const body = "{}";
  const now = 1762000000;
  const header = signatureHeader(SECRET, body, now);
  assert.equal(verifySignature(body, [header], SECRET, { now, timestampHeader: [String(now)] }).ok, true);
  assert.deepEqual(verifySignature(body, [header, header], SECRET, { now }), { ok: false, reason: "malformed_header" });
  assert.deepEqual(verifySignature(body, [], SECRET, { now }), { ok: false, reason: "missing_header" });
});

test("refuses a v1 that is one byte off the right value, at every position", () => {
  // A verifier that compared only part of the MAC would let some of these through.
  for (const vector of KNOWN) {
    const options = { now: vector.timestamp };
    assert.equal(verifySignature(vector.body, `t=${vector.timestamp},v1=${vector.hex}`, vector.secret, options).ok, true);
    for (let index = 0; index < vector.hex.length; index += 1) {
      const header = `t=${vector.timestamp},v1=${flipHexAt(vector.hex, index)}`;
      assert.deepEqual(verifySignature(vector.body, header, vector.secret, options), { ok: false, reason: "no_match" }, `hex character ${index}`);
    }
  }
});

test("verifies the bytes GetSales sent, and refuses a re-serialisation of the same JSON", () => {
  const [, vector] = KNOWN;
  const header = `t=${vector.timestamp},v1=${vector.hex}`;
  const options = { now: vector.timestamp };
  assert.equal(verifySignature(Buffer.from(vector.body), header, SECRET, options).ok, true);
  const parsed = JSON.parse(vector.body);
  for (const rewritten of [JSON.stringify(parsed), JSON.stringify(parsed, null, 2)]) {
    // The same JSON value: only the bytes differ (the \u escape comes back as raw UTF-8).
    assert.notEqual(rewritten, vector.body);
    assert.deepEqual(JSON.parse(rewritten), parsed);
    assert.deepEqual(verifySignature(rewritten, header, SECRET, options), { ok: false, reason: "no_match" });
    assert.deepEqual(verifySignature(Buffer.from(rewritten), header, SECRET, options), { ok: false, reason: "no_match" });
  }
});

test("fails closed when a secret is set but the raw body or the header is missing", () => {
  const [, vector] = KNOWN;
  const header = `t=${vector.timestamp},v1=${vector.hex}`;
  const options = { now: vector.timestamp };
  for (const missing of [undefined, null, 42, JSON.parse(vector.body)]) {
    assert.deepEqual(verifySignature(missing, header, SECRET, options), { ok: false, reason: "missing_body" }, String(missing));
  }
  for (const missing of [undefined, "", []]) {
    assert.deepEqual(verifySignature(vector.body, missing, SECRET, options), { ok: false, reason: "missing_header" }, String(missing));
  }
});

test("never accepts a signature made under an empty or absent secret", () => {
  // Anyone can compute an HMAC under an empty key, so an empty secret must match nothing.
  const forged = signatureHeader("", GETSALES_BODY, 1762000000);
  const options = { now: 1762000000 };
  for (const secrets of ["", [""], ["", ""], [], undefined, null]) {
    assert.deepEqual(verifySignature(GETSALES_BODY, forged, secrets, options), { ok: false, reason: "no_match" }, JSON.stringify(secrets));
  }
});
