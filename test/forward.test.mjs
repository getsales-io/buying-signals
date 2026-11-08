import assert from "node:assert/strict";
import { test } from "node:test";
import { Forwarder, buildSlackMessage, slackDestination, urlDestination, verifySignature } from "../dist/index.js";
import { parseRetryAfter } from "../dist/forward.js";
import { FAST_RETRY, SECRET, captureLogger, envelope, mockFetch, waitFor } from "./helpers.mjs";

const SLACK_URL = "https://hooks.slack.example/services/T000/B000/XXXX";
const CRM_URL = "https://crm.example/getsales";

function forwarder({ steps = [200], destinations, retry = FAST_RETRY, dedupWindowSeconds = 3600, deadLetterIncludesEnvelope = true, random } = {}) {
  const { fetch, calls } = mockFetch(steps);
  const log = captureLogger();
  const instance = new Forwarder(
    destinations ?? [slackDestination({ url: SLACK_URL, events: new Set(["messages.received"]) })],
    { retry, dedupWindowSeconds, deadLetterIncludesEnvelope, logger: log.logger, fetch, ...(random ? { random } : {}) },
  );
  return { instance, calls, log };
}

async function settle(instance) {
  await waitFor(() => instance.inFlight === 0);
}

test("posts a readable Slack message for a forwarded event", async () => {
  const { instance, calls, log } = forwarder();
  const delivery = envelope();
  assert.deepEqual(instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery))), ["slack"]);
  await settle(instance);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, SLACK_URL);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), buildSlackMessage(delivery));
  assert.equal(log.find("forwarded").length, 1);
  assert.equal(log.find("dead_letter").length, 0);
});

test("the Slack message names the event, shows the payload as sent and escapes markup", () => {
  const message = buildSlackMessage(envelope({ payload: { note: "<b>&co</b>", count: 3, flags: ["a", "b"], nested: { x: 1 } } }));
  assert.match(message.text, /^GetSales: A new inbound message came in, such as a reply to your outreach\. \(messages\.received\)$/);
  const [head, fields, context] = message.blocks;
  assert.match(head.text.text, /`messages\.received`/);
  const texts = fields.fields.map((field) => field.text);
  assert.ok(texts.includes("*note*\n&lt;b&gt;&amp;co&lt;/b&gt;"));
  assert.ok(texts.includes("*count*\n3"));
  assert.ok(texts.includes('*flags*\n["a","b"]'));
  assert.ok(texts.includes('*nested*\n{"x":1}'));
  assert.match(context.elements[0].text, /Emitted 2026-11-01T09:12:44\+00:00 \| workspace ts_tm_Hx7kQ3mN2pL4 \| delivery wh_lg_Q8rT2vW4xY6z/);

  const many = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`k${index}`, index]));
  const crowded = buildSlackMessage(envelope({ payload: many }));
  assert.equal(crowded.blocks[1].fields.length, 10);
  assert.match(crowded.blocks[2].elements[0].text, /2 more payload fields not shown/);
  const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`k${index}`, index]));
  assert.match(buildSlackMessage(envelope({ payload: eleven })).blocks[2].elements[0].text, /\| 1 more payload field not shown$/);

  const bare = buildSlackMessage(envelope({ type: "webhooks.test", payload: [] }));
  assert.equal(bare.blocks.length, 2);
  assert.match(bare.text, /A GetSales event\./);
});

test("forwards the raw body to a URL with the GetSales headers, signed with its own secret", async () => {
  const delivery = envelope({ type: "signals.website-visited", payload: {} });
  const raw = Buffer.from(JSON.stringify(delivery));
  const { instance, calls } = forwarder({
    destinations: [urlDestination({ url: CRM_URL, events: new Set(["signals.website-visited"]), secret: "downstream-secret", authorization: "Bearer crm-token" })],
  });
  instance.dispatch(delivery, raw);
  await settle(instance);
  const [call] = calls;
  assert.equal(call.url, CRM_URL);
  assert.equal(call.body, raw.toString("utf8"));
  assert.equal(call.headers["X-Webhook-Event"], "signals.website-visited");
  assert.equal(call.headers["X-Webhook-Log-Id"], "wh_lg_Q8rT2vW4xY6z");
  assert.equal(call.headers.Authorization, "Bearer crm-token");
  const verdict = verifySignature(call.body, call.headers["X-Webhook-Signature"], "downstream-secret", {
    timestampHeader: call.headers["X-Webhook-Timestamp"],
  });
  assert.equal(verdict.ok, true);
});

test("forwards and re-signs the bytes it received, never a re-serialisation of them", async () => {
  // Not what JSON.stringify writes: a \u escape (the GetSales backend escapes every
  // non-ASCII character), escaped slashes and loose spacing (what other encoders write).
  const raw = Buffer.from(String.raw`{"webhook_log_sid":"wh_lg_Raw000000001", "type": "signals.website-visited","emitted_at":"2026-11-01T09:12:44+00:00","team_sid":"ts_tm_Hx7kQ3mN2pL4","trace_id":"0198f2ab-7c11-7e32-9a41-d2b64f2a91c3","payload":{"session_sid":"sg_ws_Lm4nB6vC8xZ0","site_domain":"example.com","entry_path":"\/pricing\/","forms":["Contact \u00e9quipe"]}}`);
  const delivery = JSON.parse(raw.toString("utf8"));
  assert.notEqual(JSON.stringify(delivery), raw.toString("utf8"));
  const { instance, calls } = forwarder({
    destinations: [urlDestination({ url: CRM_URL, events: new Set(["signals.website-visited"]), secret: "downstream-secret" })],
  });
  instance.dispatch(delivery, raw);
  await settle(instance);
  const [call] = calls;
  assert.ok(call.bytes.equals(raw), "the forwarded body is the received bytes");
  const signature = call.headers["X-Webhook-Signature"];
  const timestampHeader = call.headers["X-Webhook-Timestamp"];
  assert.equal(verifySignature(call.bytes, signature, "downstream-secret", { timestampHeader }).ok, true);
  // The same signature over a re-serialised body fails, so signing one would be caught above.
  assert.deepEqual(verifySignature(JSON.stringify(delivery), signature, "downstream-secret", { timestampHeader }), { ok: false, reason: "no_match" });
});

test("without a secret the URL request carries no signature", async () => {
  const delivery = envelope();
  const { instance, calls } = forwarder({ destinations: [urlDestination({ url: CRM_URL, events: new Set(["messages.received"]) })] });
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls[0].headers["X-Webhook-Signature"], undefined);
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("sends each destination only the events configured for it", async () => {
  const { instance, calls } = forwarder({
    destinations: [
      slackDestination({ url: SLACK_URL, events: new Set(["signals.website-visited"]) }),
      urlDestination({ url: CRM_URL, events: new Set(["signals.website-visited", "tasks.created"]) }),
    ],
  });
  const visit = envelope({ type: "signals.website-visited", webhook_log_sid: "wh_lg_visit0000001" });
  const task = envelope({ type: "tasks.created", webhook_log_sid: "wh_lg_task00000001" });
  const reply = envelope({ webhook_log_sid: "wh_lg_reply0000001" });
  assert.deepEqual(instance.dispatch(visit, Buffer.from(JSON.stringify(visit))), ["slack", "url"]);
  assert.deepEqual(instance.dispatch(task, Buffer.from(JSON.stringify(task))), ["url"]);
  assert.deepEqual(instance.dispatch(reply, Buffer.from(JSON.stringify(reply))), []);
  await settle(instance);
  assert.deepEqual(calls.map((call) => call.url).sort(), [CRM_URL, CRM_URL, SLACK_URL].sort());
});

test("retries a 5xx and a network error, then succeeds", async () => {
  const { instance, calls, log } = forwarder({ steps: [503, new TypeError("fetch failed"), 200] });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls.length, 3);
  const retries = log.find("forward_retry");
  assert.equal(retries.length, 2);
  assert.equal(retries[0].status, 503);
  assert.match(retries[1].error, /fetch failed/);
  assert.equal(log.find("forwarded")[0].attempt, 3);
  assert.equal(log.find("dead_letter").length, 0);
});

test("a 4xx other than 408, 425 and 429 is not retried and becomes a dead letter at once", async () => {
  const { instance, calls, log } = forwarder({ steps: [404] });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls.length, 1);
  const [line] = log.find("dead_letter");
  assert.equal(line.level, "error");
  assert.equal(line.reason, "rejected");
  assert.equal(line.destination, "slack");
  assert.equal(line.event_type, "messages.received");
  assert.equal(line.webhook_log_sid, "wh_lg_Q8rT2vW4xY6z");
  assert.equal(line.attempts, 1);
  assert.equal(line.last_status, 404);
  assert.match(line.last_error, /^HTTP 404/);
  assert.deepEqual(line.envelope, delivery);
});

test("a redirect is not followed: it is a rejected delivery", async () => {
  const redirect = () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } });
  const { instance, calls, log } = forwarder({ steps: [redirect] });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls.length, 1);
  assert.equal(log.find("dead_letter")[0].reason, "rejected");
});

test("after the last attempt the delivery becomes a dead letter, without the envelope when asked", async () => {
  const { instance, calls, log } = forwarder({ steps: [500], deadLetterIncludesEnvelope: false });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls.length, FAST_RETRY.maxAttempts);
  const [line] = log.find("dead_letter");
  assert.equal(line.reason, "retries_exhausted");
  assert.equal(line.attempts, FAST_RETRY.maxAttempts);
  assert.equal(line.last_status, 500);
  assert.equal("envelope" in line, false);
});

test("an attempt that gets no answer in time counts as failed", async () => {
  const hang = (_call, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const { instance, log } = forwarder({ steps: [hang], retry: { ...FAST_RETRY, maxAttempts: 1, timeoutMs: 30 } });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  const [line] = log.find("dead_letter");
  assert.equal(line.reason, "retries_exhausted");
  assert.match(line.last_error, /no answer within 30 ms/);
});

test("waits as long as Retry-After asks, within the largest delay", async () => {
  const busy = () => new Response("slow down", { status: 429, headers: { "Retry-After": "1" } });
  const { instance, log } = forwarder({ steps: [busy, 200], retry: { ...FAST_RETRY, maxDelayMs: 1500 }, random: () => 0 });
  const delivery = envelope();
  const started = Date.now();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(log.find("forward_retry")[0].retry_in_ms, 1000);
  assert.ok(Date.now() - started >= 990);

  const capped = forwarder({ steps: [busy, 200], retry: { ...FAST_RETRY, maxDelayMs: 20 }, random: () => 0 });
  capped.instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(capped.instance);
  assert.equal(capped.log.find("forward_retry")[0].retry_in_ms, 20);
});

test("reads Retry-After as seconds or as a date", () => {
  const now = Date.parse("2026-11-03T10:00:00Z");
  assert.equal(parseRetryAfter("7", now), 7000);
  assert.equal(parseRetryAfter("Tue, 03 Nov 2026 10:00:30 GMT", now), 30000);
  assert.equal(parseRetryAfter("Tue, 03 Nov 2026 09:00:00 GMT", now), 0);
  assert.equal(parseRetryAfter("soon", now), undefined);
  assert.equal(parseRetryAfter(null, now), undefined);
});

test("a delivery GetSales sends again is forwarded once, until it dead-letters", async () => {
  const { instance, calls, log } = forwarder({ steps: [200] });
  const delivery = envelope();
  const raw = Buffer.from(JSON.stringify(delivery));
  assert.deepEqual(instance.dispatch(delivery, raw), ["slack"]);
  assert.deepEqual(instance.dispatch(delivery, raw), []);
  await settle(instance);
  assert.equal(calls.length, 1);
  assert.equal(log.find("duplicate_skipped").length, 1);

  // A test delivery reuses its sid but carries a new emitted_at, so it is not a duplicate.
  const later = envelope({ emitted_at: "2026-11-01T09:13:00+00:00" });
  assert.deepEqual(instance.dispatch(later, Buffer.from(JSON.stringify(later))), ["slack"]);
  await settle(instance);

  // After a dead letter the same delivery may come again (retry_webhook_log) and is forwarded.
  const failing = forwarder({ steps: [400] });
  failing.instance.dispatch(delivery, raw);
  await settle(failing.instance);
  assert.deepEqual(failing.instance.dispatch(delivery, raw), ["slack"]);
  await settle(failing.instance);
  assert.equal(failing.calls.length, 2);
});

test("with a zero window every delivery is forwarded", async () => {
  const { instance, calls } = forwarder({ dedupWindowSeconds: 0 });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await settle(instance);
  assert.equal(calls.length, 2);
});

test("on close, a delivery waiting for its retry becomes a dead letter at once", async () => {
  const { instance, log } = forwarder({ steps: [503], retry: { ...FAST_RETRY, baseDelayMs: 60_000, maxDelayMs: 60_000 } });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await waitFor(() => log.find("forward_retry").length === 1);
  const started = Date.now();
  await instance.close(1000);
  assert.ok(Date.now() - started < 500);
  assert.equal(instance.inFlight, 0);
  const [line] = log.find("dead_letter");
  assert.equal(line.reason, "shutdown");
  assert.equal(line.last_status, 503);
});

test("on close, an attempt still running after the grace period is cut off", async () => {
  const hang = (_call, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const { instance, log } = forwarder({ steps: [hang], retry: { ...FAST_RETRY, timeoutMs: 60_000 } });
  const delivery = envelope();
  instance.dispatch(delivery, Buffer.from(JSON.stringify(delivery)));
  await instance.close(30);
  assert.equal(instance.inFlight, 0);
  const [line] = log.find("dead_letter");
  assert.equal(line.reason, "shutdown");
  assert.match(line.last_error, /cut off at shutdown/);
});

test("the Slack destination uses the Slack URL and the URL destination keeps secrets out of the body", () => {
  const delivery = envelope();
  const raw = Buffer.from(JSON.stringify(delivery));
  const slack = slackDestination({ url: SLACK_URL, events: new Set() }).request(delivery, raw, 1762000000);
  assert.equal(typeof slack.body, "string");
  const url = urlDestination({ url: CRM_URL, events: new Set(), secret: SECRET }).request(delivery, raw, 1762000000);
  assert.equal(url.body, raw);
  assert.equal(String(url.body).includes(SECRET), false);
});
