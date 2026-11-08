import assert from "node:assert/strict";
import { test } from "node:test";
import { BUYING_SIGNAL_EVENTS, ConfigError, EVENT_TYPES, loadConfig, parseEventList } from "../dist/index.js";
import { SECRET } from "./helpers.mjs";

const BASE = { GETSALES_WEBHOOK_SECRET: SECRET, SLACK_WEBHOOK_URL: "https://hooks.slack.example/services/T/B/X" };

test("needs the webhook secret", () => {
  assert.throws(() => loadConfig({}), ConfigError);
  assert.throws(() => loadConfig({ GETSALES_WEBHOOK_SECRET: " , " }), /GETSALES_WEBHOOK_SECRET is not set/);
});

test("has defaults for everything else", () => {
  const { config, warnings } = loadConfig(BASE);
  assert.deepEqual(warnings, []);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8080);
  assert.equal(config.path, "/webhooks/getsales");
  assert.deepEqual(config.secrets, [SECRET]);
  assert.equal(config.toleranceSeconds, 300);
  assert.equal(config.maxBodyBytes, 1048576);
  assert.equal(config.maxInFlight, 1000);
  assert.deepEqual([...config.slack.events], [...BUYING_SIGNAL_EVENTS]);
  assert.equal(config.forwardUrl, undefined);
  assert.deepEqual(config.retry, { maxAttempts: 5, timeoutMs: 10000, baseDelayMs: 1000, maxDelayMs: 60000 });
  assert.equal(config.dedupWindowSeconds, 10800);
  assert.equal(config.deadLetterIncludesEnvelope, true);
  assert.equal(config.logLevel, "info");
});

test("FORWARD_EVENTS picks the events, all means the whole catalog, and each destination can override it", () => {
  const { config } = loadConfig({
    ...BASE,
    FORWARD_EVENTS: "signals.website-visited, tasks.created",
    FORWARD_URL: "https://crm.example/in",
    FORWARD_URL_EVENTS: "all",
  });
  assert.deepEqual([...config.slack.events], ["signals.website-visited", "tasks.created"]);
  assert.deepEqual([...config.forwardUrl.events], [...EVENT_TYPES]);
  const slackOnly = loadConfig({ ...BASE, SLACK_EVENTS: "messages.received" }).config;
  assert.deepEqual([...slackOnly.slack.events], ["messages.received"]);
});

test("refuses an event name outside the catalog", () => {
  assert.throws(() => loadConfig({ ...BASE, FORWARD_EVENTS: "messages.received,messages.opened" }), /messages\.opened/);
  assert.throws(() => parseEventList("signals.*", [], "X"), ConfigError);
  assert.deepEqual(parseEventList(" tasks.created ,tasks.created", [], "X"), ["tasks.created"]);
  assert.deepEqual(parseEventList(undefined, ["tasks.created"], "X"), ["tasks.created"]);
});

test("checks URLs and numbers", () => {
  assert.throws(() => loadConfig({ ...BASE, SLACK_WEBHOOK_URL: "http://hooks.slack.example/x" }), /https:\/\//);
  assert.throws(() => loadConfig({ ...BASE, FORWARD_URL: "ftp://crm.example" }), /FORWARD_URL/);
  assert.throws(() => loadConfig({ ...BASE, FORWARD_URL: "not a url" }), /not a URL/);
  assert.throws(() => loadConfig({ ...BASE, PORT: "eighty" }), /PORT/);
  assert.throws(() => loadConfig({ ...BASE, PORT: "70000" }), /PORT/);
  assert.throws(() => loadConfig({ ...BASE, FORWARD_MAX_ATTEMPTS: "0" }), /FORWARD_MAX_ATTEMPTS/);
  assert.throws(() => loadConfig({ ...BASE, WEBHOOK_PATH: "hooks" }), /WEBHOOK_PATH/);
  assert.throws(() => loadConfig({ ...BASE, WEBHOOK_PATH: "/healthz" }), /WEBHOOK_PATH/);
  assert.throws(() => loadConfig({ ...BASE, LOG_LEVEL: "loud" }), /LOG_LEVEL/);
  assert.throws(() => loadConfig({ ...BASE, DEAD_LETTER_INCLUDE_ENVELOPE: "maybe" }), /DEAD_LETTER_INCLUDE_ENVELOPE/);
});

test("warns about settings that work but look wrong", () => {
  const { warnings } = loadConfig({
    GETSALES_WEBHOOK_SECRET: "wh_hk_Ab12Cd34Ef56",
    FORWARD_URL_SECRET: "x",
  });
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /32 lowercase hex/);
  assert.match(warnings[1], /only written to the log/);
  assert.match(warnings[2], /without FORWARD_URL/);
  const plain = loadConfig({ ...BASE, FORWARD_URL: "http://crm.internal:3000/in" });
  assert.match(plain.warnings[0], /plain http/);
});

test("reads the URL destination settings", () => {
  const { config } = loadConfig({
    ...BASE,
    FORWARD_URL: "https://crm.example/in",
    FORWARD_URL_SECRET: "downstream",
    FORWARD_URL_AUTHORIZATION: "Bearer t",
    DEAD_LETTER_INCLUDE_ENVELOPE: "false",
    DEDUP_WINDOW_SECONDS: "0",
  });
  assert.equal(config.forwardUrl.url, "https://crm.example/in");
  assert.equal(config.forwardUrl.secret, "downstream");
  assert.equal(config.forwardUrl.authorization, "Bearer t");
  assert.equal(config.deadLetterIncludesEnvelope, false);
  assert.equal(config.dedupWindowSeconds, 0);
});
