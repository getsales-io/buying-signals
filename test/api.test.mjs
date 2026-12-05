import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCOUNT_SCOPED_EVENTS,
  BUYING_SIGNAL_EVENTS,
  GETSALES_API_HOST,
  GetSalesApiError,
  InvalidInputError,
  createWebhook,
  deleteWebhook,
  testWebhook,
} from "../dist/index.js";
import { runCli } from "../dist/cli.js";
import { SECRET, mockFetch } from "./helpers.mjs";

// Made-up key in the documented shape: gs_live_ and 40 characters.
const KEY = `gs_live_${"x".repeat(40)}`;
const SID = "wh_hk_Ab12Cd34Ef56";
const META = { trace_id: "0198f2ab-7c11-7e32-9a41-d2b64f2a91c3", span_id: "0123456789abcdef", timestamp: "2026-11-03T10:00:00Z", duration_ms: 12 };

function answer(body, status = 200) {
  return () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const CREATED = answer({
  success: true,
  operation: "create",
  item: { sid: SID, target_url: "https://receiver.example/webhooks/getsales", status: "on", secret: SECRET, events: ["messages.received"] },
  already_exists: false,
  meta: META,
});

test("create_webhook posts the contract's body to the integrations service with the key as a bearer token", async () => {
  const { fetch, calls } = mockFetch([CREATED]);
  const result = await createWebhook(
    { apiKey: KEY, fetch },
    { name: "Signals to Slack", target_url: "https://receiver.example/webhooks/getsales", events: ["messages.received", "signals.website-visited"] },
  );
  assert.equal(result.item.secret, SECRET);
  const [call] = calls;
  assert.equal(call.url, `${GETSALES_API_HOST}/integrations/v1/api/webhooks`);
  assert.equal(call.method, "POST");
  assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(call.headers["Content-Type"], "application/json");
  assert.equal(call.headers["Team-SID"], undefined);
  assert.deepEqual(JSON.parse(call.body), {
    name: "Signals to Slack",
    target_url: "https://receiver.example/webhooks/getsales",
    events: ["messages.received", "signals.website-visited"],
  });
});

test("create_webhook narrows to a sender profile only for the events GetSales stamps with one", async () => {
  // The sender profile's own events, and the messages, conversations and tasks of its threads.
  assert.deepEqual([...ACCOUNT_SCOPED_EVENTS], [
    "messages.sent",
    "messages.received",
    "messages.bounced",
    "conversations.created",
    "conversations.state-changed",
    "conversations.scenario-changed",
    "conversations.merged",
    "conversations.person-linked",
    "conversations.person-unlinked",
    "conversations.signals-changed",
    "tasks.created",
    "tasks.completed",
    "sender-profiles.created",
    "sender-profiles.deleted",
    "sender-profiles.health-changed",
    "sender-profiles.limit-reached",
    "sender-profiles.limit-released",
  ]);
  const { fetch, calls } = mockFetch([CREATED]);
  const options = { apiKey: KEY, fetch };
  await createWebhook(options, { name: "One sender profile", target_url: "https://receiver.example/in", events: [...ACCOUNT_SCOPED_EVENTS], account_sid: "ub_sp_Ab12Cd34Ef56" });
  assert.deepEqual(JSON.parse(calls[0].body).filters, { account_sid: "ub_sp_Ab12Cd34Ef56" });
  await createWebhook(options, { name: "Replies", target_url: "https://receiver.example/replies", events: ["messages.received", "tasks.created"], account_sid: "ub_sp_Ab12Cd34Ef56" });
  assert.deepEqual(JSON.parse(calls[1].body), {
    name: "Replies",
    target_url: "https://receiver.example/replies",
    events: ["messages.received", "tasks.created"],
    filters: { account_sid: "ub_sp_Ab12Cd34Ef56" },
  });

  // Visits, tables, workflows and webhooks.failed carry no sender profile: narrowed, they would never arrive.
  const input = { name: "x", target_url: "https://receiver.example/in", account_sid: "ub_sp_Ab12Cd34Ef56" };
  for (const events of [["signals.website-visited"], ["playtable-runs.finished"], ["messages.received", "workflow-records.entered"], ["webhooks.failed"], [...BUYING_SIGNAL_EVENTS]]) {
    await assert.rejects(
      createWebhook(options, { ...input, events }),
      (error) => error instanceof InvalidInputError && /only on the messages, conversations, tasks and sender-profiles events .*never receive/.test(error.message),
      events.join(),
    );
  }
  // The events carry the sender profile's own sid, so a channel account sid would match nothing either.
  for (const accountSid of ["ln_ac_Ab12Cd34Ef56", "em_ac_Ab12Cd34Ef56", "ub_sp_short", "ub_sp_Ab12Cd34Ef5!"]) {
    await assert.rejects(createWebhook(options, { ...input, events: ["sender-profiles.health-changed"], account_sid: accountSid }), InvalidInputError, accountSid);
  }
  assert.equal(calls.length, 2);
});

test("create_webhook refuses input the contract would refuse, before any call", async () => {
  const { fetch, calls } = mockFetch([CREATED]);
  const options = { apiKey: KEY, fetch };
  const input = { name: "x", target_url: "https://receiver.example/in", events: ["messages.received"] };
  await assert.rejects(createWebhook(options, { ...input, target_url: "http://receiver.example/in" }), InvalidInputError);
  await assert.rejects(createWebhook(options, { ...input, events: [] }), InvalidInputError);
  await assert.rejects(createWebhook(options, { ...input, events: ["messages.opened"] }), /messages\.opened/);
  await assert.rejects(createWebhook(options, { ...input, name: "" }), InvalidInputError);
  assert.equal(calls.length, 0);
});

test("test_webhook and delete_webhook address the webhook by sid, and the host can be overridden", async () => {
  const { fetch, calls } = mockFetch([
    answer({ success: true, operation: "action", action: "test", item: { sid: SID }, result: { http_status: 202, response_body: null, duration_ms: 140, error_kind: "none", error_message: null }, meta: META }),
    answer({ success: true, operation: "delete", item: { sid: SID }, already_deleted: false, soft_deleted: true, retained: [], meta: META }),
  ]);
  const options = { apiKey: KEY, fetch, host: "http://127.0.0.1:9999/" };
  await testWebhook(options, SID, "signals.website-visited");
  await deleteWebhook(options, SID);
  assert.equal(calls[0].url, `http://127.0.0.1:9999/integrations/v1/api/webhooks/${SID}/test`);
  assert.deepEqual(JSON.parse(calls[0].body), { override_event_type: "signals.website-visited" });
  assert.equal(calls[1].url, `http://127.0.0.1:9999/integrations/v1/api/webhooks/${SID}`);
  assert.equal(calls[1].method, "DELETE");
  assert.equal(calls[1].body, undefined);
  await assert.rejects(testWebhook(options, "wh_lg_Ab12Cd34Ef56"), InvalidInputError);
  await assert.rejects(deleteWebhook(options, "../etc"), InvalidInputError);
});

test("an error envelope becomes a GetSalesApiError with the code and message", async () => {
  const { fetch } = mockFetch([
    answer({ success: false, error: { code: "duplicate_rejected", message: "This target_url already has a webhook.", recoverable: false }, meta: META }, 409),
  ]);
  const error = await createWebhook({ apiKey: KEY, fetch }, { name: "x", target_url: "https://receiver.example/in", events: ["tasks.created"] }).catch((caught) => caught);
  assert.ok(error instanceof GetSalesApiError);
  assert.equal(error.status, 409);
  assert.equal(error.code, "duplicate_rejected");
  assert.equal(error.message, "This target_url already has a webhook.");

  const broken = mockFetch([() => new Response("<html>bad gateway</html>", { status: 502 })]);
  const gateway = await deleteWebhook({ apiKey: KEY, fetch: broken.fetch }, SID).catch((caught) => caught);
  assert.ok(gateway instanceof GetSalesApiError);
  assert.equal(gateway.status, 502);
  assert.equal(gateway.code, undefined);
});

function io(env, fetch) {
  const out = [];
  const err = [];
  return { io: { env, stdout: (line) => out.push(line), stderr: (line) => err.push(line), fetch }, out, err };
}

test("the subscribe command asks for the buying-signal events and prints the secret once", async () => {
  const { fetch, calls } = mockFetch([CREATED]);
  const run = io({ GETSALES_API_KEY: KEY }, fetch);
  const code = await runCli(["subscribe", "--url", "https://receiver.example/webhooks/getsales"], run.io);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(calls[0].body).events, [
    "messages.received",
    "conversations.scenario-changed",
    "conversations.signals-changed",
    "signals.website-visited",
    "tasks.created",
  ]);
  assert.equal(run.out.filter((line) => line.includes(SECRET)).length, 1);
  assert.ok(run.out.some((line) => line.includes(`buying-signals test ${SID}`)));
  assert.equal(run.out.join("\n").includes(KEY), false);
});

test("subscribe narrows to a sender profile with the events it is stamped on, and says why it refuses others", async () => {
  const url = "https://receiver.example/webhooks/getsales";
  const sid = "ub_sp_Ab12Cd34Ef56";

  // Without --events a narrowed webhook asks for the defaults a sender profile carries: every one but website visits.
  const bare = mockFetch([CREATED]);
  const noEvents = io({ GETSALES_API_KEY: KEY }, bare.fetch);
  assert.equal(await runCli(["subscribe", "--url", url, "--account-sid", sid], noEvents.io), 0);
  assert.deepEqual(JSON.parse(bare.calls[0].body), {
    name: "buying-signals receiver",
    target_url: url,
    events: ["messages.received", "conversations.scenario-changed", "conversations.signals-changed", "tasks.created"],
    filters: { account_sid: sid },
  });
  assert.match(noEvents.out[0], /for 4 event types/);

  const visits = io({ GETSALES_API_KEY: KEY }, bare.fetch);
  assert.equal(await runCli(["subscribe", "--url", url, "--account-sid", sid, "--events", "signals.website-visited"], visits.io), 2);
  assert.match(visits.err[0], /never receive signals\.website-visited/);
  const everything = io({ GETSALES_API_KEY: KEY }, bare.fetch);
  assert.equal(await runCli(["subscribe", "--url", url, "--account-sid", sid, "--events", "all"], everything.io), 2);
  assert.equal(bare.calls.length, 1);

  const narrowed = mockFetch([CREATED]);
  const ok = io({ GETSALES_API_KEY: KEY }, narrowed.fetch);
  assert.equal(await runCli(["subscribe", "--url", url, "--account-sid", sid, "--events", "sender-profiles.health-changed,messages.received"], ok.io), 0);
  assert.deepEqual(JSON.parse(narrowed.calls[0].body), {
    name: "buying-signals receiver",
    target_url: url,
    events: ["sender-profiles.health-changed", "messages.received"],
    filters: { account_sid: sid },
  });
});

test("the CLI reports usage errors with exit code 2 and API refusals with 1", async () => {
  const noKey = io({}, mockFetch([CREATED]).fetch);
  assert.equal(await runCli(["subscribe", "--url", "https://receiver.example/in"], noKey.io), 2);
  assert.match(noKey.err[0], /GETSALES_API_KEY/);

  const badEvent = io({ GETSALES_API_KEY: KEY }, mockFetch([CREATED]).fetch);
  assert.equal(await runCli(["subscribe", "--url", "https://receiver.example/in", "--events", "messages.opened"], badEvent.io), 2);

  const refused = io({ GETSALES_API_KEY: KEY }, mockFetch([answer({ success: false, error: { code: "forbidden", message: "The key lacks can_manage_webhooks.", recoverable: false }, meta: META }, 403)]).fetch);
  assert.equal(await runCli(["unsubscribe", SID], refused.io), 1);
  assert.match(refused.err[0], /HTTP 403 forbidden: The key lacks can_manage_webhooks\./);

  const offline = io({ GETSALES_API_KEY: KEY }, mockFetch([new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") })]).fetch);
  assert.equal(await runCli(["test", SID], offline.io), 1);
  assert.match(offline.err[0], /fetch failed \(getaddrinfo ENOTFOUND\)/);

  const unknown = io({}, undefined);
  assert.equal(await runCli(["publish"], unknown.io), 2);
  assert.equal(await runCli([], unknown.io), 2);
  assert.equal(await runCli(["help"], unknown.io), 0);
});

test("the test command prints what GetSales got back from the receiver", async () => {
  const { fetch } = mockFetch([
    answer({ success: true, operation: "action", action: "test", item: { sid: SID, target_url: "https://receiver.example/webhooks/getsales" }, result: { http_status: 202, response_body: null, duration_ms: 140, error_kind: "none", error_message: null }, meta: META }),
  ]);
  const run = io({ GETSALES_API_KEY: KEY }, fetch);
  assert.equal(await runCli(["test", SID, "--event", "signals.website-visited"], run.io), 0);
  assert.equal(run.out[0], "GetSales sent a test delivery to https://receiver.example/webhooks/getsales: HTTP 202 in 140 ms (error_kind none).");
});

test("the events command lists the whole catalog", async () => {
  const run = io({}, undefined);
  assert.equal(await runCli(["events"], run.io), 0);
  const listed = run.out.filter((line) => line.startsWith("  "));
  assert.equal(listed.length, 36);
  assert.equal(listed.filter((line) => line.startsWith("  *")).length, 5);
});
