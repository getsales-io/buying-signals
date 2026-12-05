// Shared fixtures. Every value here is made up: no real secret, key, workspace or person.
import { createLogger, signatureHeader } from "../dist/index.js";

export const SECRET = "0123456789abcdef0123456789abcdef";

/**
 * A messages.received delivery with every key the GetSales producer sends for it
 * (MessageReceivedEvent: ids, channel, kind, a time, the thread's person and sender
 * profile, never the text), and a delivery sid in the contract's wh_lg_ form.
 */
export function envelope(overrides = {}) {
  return {
    webhook_log_sid: "wh_lg_Q8rT2vW4xY6z",
    type: "messages.received",
    emitted_at: "2026-11-01T09:12:44+00:00",
    team_sid: "ts_tm_Hx7kQ3mN2pL4",
    trace_id: "0198f2ab-7c11-7e32-9a41-d2b64f2a91c3",
    payload: {
      sid: "ub_ms_Jk2mP9nR4qW1",
      team_sid: "ts_tm_Hx7kQ3mN2pL4",
      conversation_sid: "ub_cv_Bv9nK4xP1sD7",
      channel: "email",
      kind: "email",
      provider_message_sid: "em_ms_Wd5tY8uP2kL6",
      created_at: "2026-11-01T09:12:41+00:00",
      person_sid: "cr_pp_Tq4wE8rY2uI6",
      sender_profile_sid: "ub_sp_Ab12Cd34Ef56",
    },
    ...overrides,
  };
}

/**
 * A signals.website-visited delivery with every key the contract gives its payload: a visit
 * tied to a company and to no person. payload overrides keys of the payload, overrides the
 * envelope's.
 */
export function visit(payload = {}, overrides = {}) {
  return {
    webhook_log_sid: "wh_lg_V1sT2aB3cD4e",
    type: "signals.website-visited",
    emitted_at: "2026-11-01T09:12:44+00:00",
    occurred_at: "2026-11-01T09:12:44+00:00",
    team_sid: "ts_tm_Hx7kQ3mN2pL4",
    trace_id: "0198f2ab-7c11-7e32-9a41-d2b64f2a91c3",
    payload: {
      session_sid: "sg_ws_Lm4nB6vC8xZ0",
      site_domain: "example.com",
      entry_path: "/pricing/",
      key_pages: ["/pricing/", "/demo/"],
      forms: [],
      attribution: "company_code",
      pageviews_count: 3,
      engaged_seconds: 95,
      person_sid: null,
      company_sid: "cr_co_Qw2eR4tY6uI8",
      live: false,
      ...payload,
    },
    ...overrides,
  };
}

/** Collects log lines as parsed objects. */
export function captureLogger(level = "debug") {
  const lines = [];
  const logger = createLogger(level, (line) => lines.push(JSON.parse(line)));
  return { logger, lines, find: (msg) => lines.filter((line) => line.msg === msg) };
}

/**
 * A fetch stand-in that answers from a list of steps, one per call. A step is a status
 * number, a function (request) => Response, or an Error to throw. Calls are recorded.
 */
export function mockFetch(steps) {
  const calls = [];
  const queue = [...steps];
  const fetch = async (url, init = {}) => {
    const body = init.body === undefined ? undefined : Buffer.isBuffer(init.body) ? init.body.toString("utf8") : String(init.body);
    // bytes: exactly what would go on the wire, for the checks that care about every byte.
    const bytes = init.body === undefined ? undefined : Buffer.from(init.body);
    const call = { url: String(url), method: init.method, headers: { ...init.headers }, body, bytes };
    calls.push(call);
    const step = queue.length > 1 ? queue.shift() : queue[0];
    if (step instanceof Error) throw step;
    if (typeof step === "function") return step(call, init);
    return new Response(step >= 200 && step < 300 ? "ok" : `status ${step}`, { status: step });
  };
  return { fetch, calls };
}

export function signed(body, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  return { "X-Webhook-Signature": signatureHeader(secret, body, timestamp), "X-Webhook-Timestamp": String(timestamp) };
}

/** Resolves once the predicate holds, polling every few milliseconds. */
export async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const FAST_RETRY = { maxAttempts: 3, timeoutMs: 500, baseDelayMs: 1, maxDelayMs: 5 };
