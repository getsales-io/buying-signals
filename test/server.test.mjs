import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createReceiver, loadConfig, verifySignature } from "../dist/index.js";
import { SECRET, captureLogger, envelope, mockFetch, signed, waitFor } from "./helpers.mjs";

const SLACK_URL = "https://hooks.slack.example/services/T000/B000/XXXX";

async function start(env = {}, steps = [200]) {
  const { config } = loadConfig({
    GETSALES_WEBHOOK_SECRET: SECRET,
    SLACK_WEBHOOK_URL: SLACK_URL,
    HOST: "127.0.0.1",
    PORT: "0",
    FORWARD_RETRY_BASE_MS: "1",
    FORWARD_RETRY_MAX_MS: "5",
    ...env,
  });
  const { fetch, calls } = mockFetch(steps);
  const log = captureLogger();
  const receiver = createReceiver({ config, logger: log.logger, fetch });
  const address = await receiver.listen();
  const base = `http://127.0.0.1:${address.port}`;
  const post = (body, headers = {}, path = config.path) =>
    globalThis.fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
  return { receiver, calls, log, base, post, config };
}

let shared;
before(async () => {
  shared = await start();
});
after(async () => {
  await shared.receiver.close(100);
});

test("answers the health check", async () => {
  const ok = await globalThis.fetch(`${shared.base}/healthz`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  const wrong = await globalThis.fetch(`${shared.base}/healthz`, { method: "POST" });
  assert.equal(wrong.status, 405);
});

test("only POST on the configured path is a delivery", async () => {
  assert.equal((await globalThis.fetch(`${shared.base}/elsewhere`, { method: "POST" })).status, 404);
  const get = await globalThis.fetch(`${shared.base}${shared.config.path}`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
});

test("accepts a signed delivery with 202 and forwards it", async () => {
  const body = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_accepted00001" }));
  const response = await shared.post(body, { ...signed(body), "X-Webhook-Id": "wh_hk_Ab12Cd34Ef56" });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { received: true });
  await waitFor(() => shared.calls.some((call) => call.body.includes("wh_lg_accepted00001")));
  const [received] = shared.log.find("delivery_received").filter((line) => line.webhook_log_sid === "wh_lg_accepted00001");
  assert.deepEqual(received.forwarded_to, ["slack"]);
  assert.equal(received.webhook_id, "wh_hk_Ab12Cd34Ef56");
});

test("refuses a bad, missing or stale signature with 401 and forwards nothing", async () => {
  const before = shared.calls.length;
  const body = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_refused000001" }));
  const cases = [
    [signed(body, { secret: "f".repeat(32) }), "no_match"],
    [{}, "missing_header"],
    [signed(body, { timestamp: Math.floor(Date.now() / 1000) - 600 }), "stale_timestamp"],
    [{ "X-Webhook-Signature": "t=1,v1" }, "malformed_header"],
    [{ ...signed(body), "X-Webhook-Timestamp": "1" }, "timestamp_mismatch"],
  ];
  for (const [headers, reason] of cases) {
    const response = await shared.post(body, headers);
    assert.equal(response.status, 401, reason);
    assert.deepEqual(await response.json(), { error: "invalid_signature" });
    assert.ok(shared.log.find("delivery_rejected").some((line) => line.reason === reason), reason);
  }
  const tampered = signed(body);
  const response = await shared.post(body.replace("messages.received", "tasks.created"), tampered);
  assert.equal(response.status, 401);
  assert.equal(shared.calls.length, before);
});

test("verifies and forwards the exact bytes GetSales posted, \\u escapes and all", async () => {
  const crmUrl = "https://crm.example/getsales";
  const receiver = await start({ FORWARD_URL: crmUrl, FORWARD_URL_SECRET: "downstream-secret", FORWARD_URL_EVENTS: "signals.website-visited" });
  try {
    // Written the way the GetSales backend writes a delivery: compact, an accented letter as a \u escape.
    const body = String.raw`{"webhook_log_sid":"wh_lg_Esc000000001","type":"signals.website-visited","emitted_at":"2026-11-01T09:12:44+00:00","team_sid":"ts_tm_Hx7kQ3mN2pL4","trace_id":"0198f2ab-7c11-7e32-9a41-d2b64f2a91c3","payload":{"session_sid":"sg_ws_Lm4nB6vC8xZ0","site_domain":"example.com","forms":["Contact \u00e9quipe"]}}`;
    assert.notEqual(JSON.stringify(JSON.parse(body)), body);
    assert.equal((await receiver.post(body, signed(body))).status, 202);
    await waitFor(() => receiver.calls.some((call) => call.url === crmUrl));
    const forwarded = receiver.calls.find((call) => call.url === crmUrl);
    assert.ok(forwarded.bytes.equals(Buffer.from(body)), "the forwarded body is the posted bytes");
    const verdict = verifySignature(forwarded.bytes, forwarded.headers["X-Webhook-Signature"], "downstream-secret", {
      timestampHeader: forwarded.headers["X-Webhook-Timestamp"],
    });
    assert.equal(verdict.ok, true);
  } finally {
    await receiver.receiver.close(100);
  }
});

test("a signed body that is not an envelope is a 400", async () => {
  const notJson = "not json";
  assert.equal((await shared.post(notJson, signed(notJson))).status, 400);
  const noType = JSON.stringify({ payload: {} });
  const response = await shared.post(noType, signed(noType));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_envelope" });
});

test("the test delivery is accepted and logged, not forwarded", async () => {
  const before = shared.calls.length;
  const body = JSON.stringify(envelope({ type: "webhooks.test", webhook_log_sid: "wh_lg_test00000000", payload: { test: true } }));
  const response = await shared.post(body, signed(body));
  assert.equal(response.status, 202);
  await waitFor(() => shared.log.find("test_delivery_received").length > 0);
  assert.deepEqual(shared.log.find("test_delivery_received")[0].forwarded_to, []);
  assert.equal(shared.calls.length, before);
});

test("an envelope that differs from the contract is logged and still forwarded", async () => {
  const body = JSON.stringify({ webhook_log_sid: "wh_lg_shape00000001", type: "messages.received", emitted_at: "2026-11-01T09:12:44+00:00", payload: [] });
  const response = await shared.post(body, signed(body));
  assert.equal(response.status, 202);
  await waitFor(() => shared.calls.some((call) => call.body.includes("delivery wh_lg_shape00000001")));
  const [warning] = shared.log.find("envelope_differs_from_contract");
  assert.deepEqual(warning.problems, ["team_sid: expected string, got nothing", "trace_id: expected string, got nothing", "payload: expected object, got array"]);
});

test("a delivery GetSales repeats is answered 202 and forwarded once", async () => {
  const body = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_repeated00001" }));
  assert.equal((await shared.post(body, signed(body))).status, 202);
  assert.equal((await shared.post(body, signed(body))).status, 202);
  await waitFor(() => shared.receiver.forwarder.inFlight === 0);
  assert.equal(shared.calls.filter((call) => call.body.includes("wh_lg_repeated00001")).length, 1);
});

test("refuses a body over MAX_BODY_BYTES with 413", async () => {
  const small = await start({ MAX_BODY_BYTES: "1024" });
  try {
    const body = JSON.stringify(envelope({ payload: { padding: "x".repeat(2048) } }));
    const response = await small.post(body, signed(body));
    assert.equal(response.status, 413);
    assert.equal(small.calls.length, 0);
  } finally {
    await small.receiver.close(100);
  }
});

test("answers 503 with Retry-After when MAX_IN_FLIGHT deliveries are still being forwarded", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const busy = await start({ MAX_IN_FLIGHT: "1" }, [async () => {
    await gate;
    return new Response("ok", { status: 200 });
  }]);
  try {
    const first = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_busy000000001" }));
    assert.equal((await busy.post(first, signed(first))).status, 202);
    const second = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_busy000000002" }));
    const response = await busy.post(second, signed(second));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "30");
    // A type with no destination costs nothing and is still accepted.
    const other = JSON.stringify(envelope({ type: "workflows.published", webhook_log_sid: "wh_lg_busy000000003" }));
    assert.equal((await busy.post(other, signed(other))).status, 202);
  } finally {
    release();
    await busy.receiver.close(100);
  }
});

test("accepts every secret listed in GETSALES_WEBHOOK_SECRET", async () => {
  const other = "fedcba9876543210fedcba9876543210";
  const multi = await start({ GETSALES_WEBHOOK_SECRET: `${SECRET}, ${other}` });
  try {
    const body = JSON.stringify(envelope({ webhook_log_sid: "wh_lg_multi00000001" }));
    assert.equal((await multi.post(body, signed(body, { secret: other }))).status, 202);
  } finally {
    await multi.receiver.close(100);
  }
});
