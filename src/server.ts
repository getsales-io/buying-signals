import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ReceiverConfig } from "./config.js";
import { isEventType } from "./events.js";
import { Forwarder, destinationsFrom } from "./forward.js";
import { ENVELOPE_FIELDS, TEST_EVENT_TYPE, type GetSalesWebhookEnvelope } from "./generated/catalog.js";
import { createLogger, type Logger } from "./log.js";
import { verifySignature } from "./signature.js";

export interface ReceiverOptions {
  config: ReceiverConfig;
  logger?: Logger;
  /** Used for the forwarded requests; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Milliseconds since the epoch; defaults to Date.now. */
  now?: () => number;
}

export interface Receiver {
  server: Server;
  forwarder: Forwarder;
  /** Starts listening on the configured host and port. */
  listen(): Promise<AddressInfo>;
  /** Stops taking requests, then lets the forwarder finish or dead-letter what it holds. */
  close(graceMs?: number): Promise<void>;
}

class BodyTooLarge extends Error {}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value.join(",") : value;
}

function reply(res: ServerResponse, status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), ...headers });
  res.end(text);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new BodyTooLarge());
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The required envelope fields that are missing or of another JSON type than the contract gives. */
export function envelopeProblems(body: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [field, expected] of Object.entries(ENVELOPE_FIELDS)) {
    const value = body[field];
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (actual !== expected) problems.push(`${field}: expected ${expected}, got ${value === undefined ? "nothing" : actual}`);
  }
  return problems;
}

/**
 * The receiver: one POST path for GetSales deliveries and GET /healthz. A delivery is
 * answered 202 once its signature checks out and its body parses, before it is
 * forwarded, because GetSales waits 30 seconds at most and retries anything slower.
 */
export function createReceiver(options: ReceiverOptions): Receiver {
  const { config } = options;
  const logger = options.logger ?? createLogger(config.logLevel);
  const now = options.now ?? Date.now;
  const forwarder = new Forwarder(destinationsFrom(config), {
    retry: config.retry,
    dedupWindowSeconds: config.dedupWindowSeconds,
    deadLetterIncludesEnvelope: config.deadLetterIncludesEnvelope,
    logger,
    now,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? "/", "http://receiver.local").pathname;

    if (pathname === "/healthz") {
      if (req.method === "GET" || req.method === "HEAD") reply(res, 200, { ok: true });
      else reply(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
      return;
    }
    if (pathname !== config.path) {
      reply(res, 404, { error: "not_found" });
      return;
    }
    if (req.method !== "POST") {
      reply(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
      return;
    }

    let rawBody: Buffer;
    try {
      rawBody = await readBody(req, config.maxBodyBytes);
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        logger.log("warn", "delivery_rejected", { reason: "body_too_large", max_body_bytes: config.maxBodyBytes });
        reply(res, 413, { error: "payload_too_large" }, { Connection: "close" });
        return;
      }
      throw error;
    }

    const verdict = verifySignature(rawBody, header(req, "x-webhook-signature"), config.secrets, {
      toleranceSeconds: config.toleranceSeconds,
      now: Math.floor(now() / 1000),
      timestampHeader: header(req, "x-webhook-timestamp"),
    });
    if (!verdict.ok) {
      logger.log("warn", "delivery_rejected", { reason: verdict.reason, webhook_id: header(req, "x-webhook-id") ?? null });
      reply(res, 401, { error: "invalid_signature" });
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      logger.log("warn", "delivery_rejected", { reason: "invalid_json" });
      reply(res, 400, { error: "invalid_json" });
      return;
    }
    if (!isPlainObject(body) || typeof body.type !== "string" || body.type === "") {
      logger.log("warn", "delivery_rejected", { reason: "no_event_type" });
      reply(res, 400, { error: "invalid_envelope" });
      return;
    }

    // The signature proved the body came from GetSales, so a shape that differs from the
    // contract is logged and forwarded anyway: refusing it would only lose the event.
    const problems = envelopeProblems(body);
    if (problems.length > 0) logger.log("warn", "envelope_differs_from_contract", { event_type: body.type, problems });
    const envelope = body as unknown as GetSalesWebhookEnvelope;

    const targets = forwarder.targetsFor(envelope.type);
    if (targets.length > 0 && forwarder.inFlight >= config.maxInFlight) {
      logger.log("warn", "delivery_deferred", { reason: "busy", in_flight: forwarder.inFlight, event_type: envelope.type });
      reply(res, 503, { error: "busy" }, { "Retry-After": "30" });
      return;
    }

    reply(res, 202, { received: true });

    const handed = forwarder.dispatch(envelope, rawBody);
    const kind = envelope.type === TEST_EVENT_TYPE ? "test_delivery_received" : "delivery_received";
    logger.log("info", kind, {
      event_type: envelope.type,
      in_catalog: isEventType(envelope.type),
      webhook_log_sid: envelope.webhook_log_sid,
      webhook_id: header(req, "x-webhook-id") ?? null,
      forwarded_to: handed,
    });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      logger.log("error", "request_failed", { error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) reply(res, 500, { error: "internal_error" });
      else res.end();
    });
  });
  // GetSales gives a delivery 30 seconds in all, so nothing here needs longer.
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  return {
    server,
    forwarder,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          resolve(server.address() as AddressInfo);
        });
      }),
    close: async (graceMs = 8000) => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
      });
      await forwarder.close(graceMs);
    },
  };
}
