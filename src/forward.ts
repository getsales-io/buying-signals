import { setMaxListeners } from "node:events";
import type { ReceiverConfig, RetryConfig, SlackDestinationConfig, UrlDestinationConfig } from "./config.js";
import type { GetSalesWebhookEnvelope } from "./generated/catalog.js";
import type { Logger } from "./log.js";
import { signatureHeader } from "./signature.js";
import { buildSlackMessage } from "./slack.js";
import { USER_AGENT } from "./version.js";

/** Where verified deliveries go. */
export interface Destination {
  /** Short name for logs and for the duplicate check: "slack" or "url". */
  name: string;
  url: string;
  events: ReadonlySet<string>;
  /** Builds one request. Called once per attempt, so a signature always carries a fresh timestamp. */
  request(envelope: GetSalesWebhookEnvelope, rawBody: Buffer, nowSeconds: number): { body: string | Buffer; headers: Record<string, string> };
}

/** Posts a readable message to a Slack incoming webhook. */
export function slackDestination(config: SlackDestinationConfig): Destination {
  return {
    name: "slack",
    url: config.url,
    events: config.events,
    request: (envelope) => ({
      body: JSON.stringify(buildSlackMessage(envelope)),
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    }),
  };
}

/**
 * Posts the delivery body unchanged, byte for byte, to a URL of yours, with the event
 * headers GetSales uses. With a secret, the request is signed over those same raw bytes
 * the way GetSales signs its own, so the receiving side can verify it with the same code.
 * What the event changes there is up to the code behind the URL.
 */
export function urlDestination(config: UrlDestinationConfig): Destination {
  return {
    name: "url",
    url: config.url,
    events: config.events,
    request: (envelope, rawBody, nowSeconds) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "X-Webhook-Event": envelope.type,
      };
      if (typeof envelope.webhook_log_sid === "string") headers["X-Webhook-Log-Id"] = envelope.webhook_log_sid;
      if (config.secret !== undefined) {
        headers["X-Webhook-Signature"] = signatureHeader(config.secret, rawBody, nowSeconds);
        headers["X-Webhook-Timestamp"] = String(nowSeconds);
      }
      if (config.authorization !== undefined) headers.Authorization = config.authorization;
      return { body: rawBody, headers };
    },
  };
}

export function destinationsFrom(config: ReceiverConfig): Destination[] {
  const destinations: Destination[] = [];
  if (config.slack) destinations.push(slackDestination(config.slack));
  if (config.forwardUrl) destinations.push(urlDestination(config.forwardUrl));
  return destinations;
}

export interface ForwarderOptions {
  retry: RetryConfig;
  dedupWindowSeconds: number;
  deadLetterIncludesEnvelope: boolean;
  logger: Logger;
  fetch?: typeof fetch;
  /** Milliseconds since the epoch; defaults to Date.now. */
  now?: () => number;
  /** A number in [0, 1) for the retry jitter; defaults to Math.random. */
  random?: () => number;
}

type Outcome =
  | { kind: "delivered"; status: number }
  | { kind: "retry"; status?: number; error: string; retryAfterMs?: number }
  | { kind: "rejected"; status: number; error: string };

type Failure = { status?: number; error: string };

export type DeadLetterReason = "rejected" | "retries_exhausted" | "shutdown" | "internal_error";

const MAX_REMEMBERED = 50_000;

function retryable(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Reads Retry-After as seconds or as an HTTP date. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - nowMs);
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return `${error.message}${cause}`;
  }
  return String(error);
}

async function bodyText(response: Response): Promise<string> {
  try {
    return (await response.text()).trim().slice(0, 200);
  } catch {
    return "";
  }
}

/**
 * Forwards verified deliveries to their destinations in the background: one task per
 * delivery and destination, retried with exponential backoff and jitter on network
 * errors, timeouts, 408, 425, 429 and 5xx. Any other answer, or the last failed attempt,
 * ends in one dead_letter line in the log. A delivery GetSales sends again (same
 * webhook_log_sid and emitted_at) inside the window is forwarded once.
 */
export class Forwarder {
  readonly destinations: readonly Destination[];
  private readonly options: ForwarderOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly pending = new Set<Promise<void>>();
  private readonly remembered = new Map<string, number>();
  private readonly attempts = new Set<AbortController>();
  private readonly wake = new AbortController();
  private closing = false;

  constructor(destinations: readonly Destination[], options: ForwarderOptions) {
    this.destinations = destinations;
    this.options = options;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    setMaxListeners(0, this.wake.signal);
  }

  /** Deliveries still being forwarded or waiting for their next attempt. */
  get inFlight(): number {
    return this.pending.size;
  }

  /** The destinations configured for an event type. */
  targetsFor(type: string): Destination[] {
    return this.destinations.filter((destination) => destination.events.has(type));
  }

  /** Starts forwarding one verified delivery. Returns the names of the destinations it was handed to. */
  dispatch(envelope: GetSalesWebhookEnvelope, rawBody: Buffer): string[] {
    const handed: string[] = [];
    for (const destination of this.targetsFor(envelope.type)) {
      const key = this.keyOf(destination, envelope);
      if (key !== undefined && this.seenBefore(key)) {
        this.options.logger.log("info", "duplicate_skipped", {
          destination: destination.name,
          event_type: envelope.type,
          webhook_log_sid: envelope.webhook_log_sid,
        });
        continue;
      }
      const task: Promise<void> = this.deliver(destination, envelope, rawBody, key).finally(() => {
        this.pending.delete(task);
      });
      this.pending.add(task);
      handed.push(destination.name);
    }
    return handed;
  }

  /**
   * Stops retrying: deliveries waiting for a retry are dead-lettered at once, attempts in
   * progress get graceMs to finish and are then cut off and dead-lettered too.
   */
  async close(graceMs: number): Promise<void> {
    this.closing = true;
    this.wake.abort();
    if (this.pending.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const graceOver = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), graceMs);
    });
    const done = Promise.allSettled([...this.pending]).then(() => false);
    const cutOff = await Promise.race([done, graceOver]);
    clearTimeout(timer);
    if (cutOff) {
      for (const controller of this.attempts) controller.abort(new Error("shut down"));
      await Promise.allSettled([...this.pending]);
    }
  }

  private keyOf(destination: Destination, envelope: GetSalesWebhookEnvelope): string | undefined {
    if (typeof envelope.webhook_log_sid !== "string" || envelope.webhook_log_sid === "") return undefined;
    return `${destination.name}|${envelope.webhook_log_sid}|${String(envelope.emitted_at)}`;
  }

  private seenBefore(key: string): boolean {
    const now = this.now();
    for (const [remembered, expiresAt] of this.remembered) {
      if (expiresAt > now) break;
      this.remembered.delete(remembered);
    }
    if (this.remembered.has(key)) return true;
    const windowMs = this.options.dedupWindowSeconds * 1000;
    if (windowMs > 0) {
      this.remembered.set(key, now + windowMs);
      if (this.remembered.size > MAX_REMEMBERED) {
        const oldest = this.remembered.keys().next();
        if (!oldest.done) this.remembered.delete(oldest.value);
      }
    }
    return false;
  }

  private async deliver(destination: Destination, envelope: GetSalesWebhookEnvelope, rawBody: Buffer, key: string | undefined): Promise<void> {
    const { maxAttempts } = this.options.retry;
    let attempt = 0;
    try {
      for (;;) {
        attempt += 1;
        const outcome = await this.attempt(destination, envelope, rawBody);
        if (outcome.kind === "delivered") {
          this.options.logger.log("info", "forwarded", {
            destination: destination.name,
            event_type: envelope.type,
            webhook_log_sid: envelope.webhook_log_sid,
            attempt,
            status: outcome.status,
          });
          return;
        }
        if (outcome.kind === "rejected") return this.deadLetter(destination, envelope, key, attempt, outcome, "rejected");
        if (attempt >= maxAttempts) return this.deadLetter(destination, envelope, key, attempt, outcome, "retries_exhausted");
        if (this.closing) return this.deadLetter(destination, envelope, key, attempt, outcome, "shutdown");
        const waitMs = this.delayFor(attempt, outcome.retryAfterMs);
        this.options.logger.log("warn", "forward_retry", {
          destination: destination.name,
          event_type: envelope.type,
          webhook_log_sid: envelope.webhook_log_sid,
          attempt,
          status: outcome.status ?? null,
          error: outcome.error,
          retry_in_ms: waitMs,
        });
        if (!(await this.sleep(waitMs))) return this.deadLetter(destination, envelope, key, attempt, outcome, "shutdown");
      }
    } catch (error) {
      this.deadLetter(destination, envelope, key, attempt, { error: describe(error) }, "internal_error");
    }
  }

  private async attempt(destination: Destination, envelope: GetSalesWebhookEnvelope, rawBody: Buffer): Promise<Outcome> {
    const { timeoutMs } = this.options.retry;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("timed out"));
    }, timeoutMs);
    this.attempts.add(controller);
    try {
      const { body, headers } = destination.request(envelope, rawBody, Math.floor(this.now() / 1000));
      const response = await this.fetchImpl(destination.url, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      const status = response.status;
      if (status >= 200 && status < 300) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "delivered", status };
      }
      const detail = await bodyText(response);
      const error = `HTTP ${status}${detail === "" ? "" : `: ${detail}`}`;
      if (!retryable(status)) return { kind: "rejected", status, error };
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), this.now());
      return retryAfterMs === undefined ? { kind: "retry", status, error } : { kind: "retry", status, error, retryAfterMs };
    } catch (error) {
      if (timedOut) return { kind: "retry", error: `no answer within ${timeoutMs} ms` };
      if (controller.signal.aborted) return { kind: "retry", error: "cut off at shutdown" };
      return { kind: "retry", error: describe(error) };
    } finally {
      clearTimeout(timer);
      this.attempts.delete(controller);
    }
  }

  private delayFor(attempt: number, retryAfterMs: number | undefined): number {
    const { baseDelayMs, maxDelayMs } = this.options.retry;
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    const jittered = ceiling / 2 + this.random() * (ceiling / 2);
    return Math.round(Math.min(maxDelayMs, Math.max(jittered, retryAfterMs ?? 0)));
  }

  private sleep(ms: number): Promise<boolean> {
    if (this.closing) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onWake = (): void => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        this.wake.signal.removeEventListener("abort", onWake);
        resolve(true);
      }, ms);
      this.wake.signal.addEventListener("abort", onWake, { once: true });
    });
  }

  private deadLetter(
    destination: Destination,
    envelope: GetSalesWebhookEnvelope,
    key: string | undefined,
    attempts: number,
    last: Failure,
    reason: DeadLetterReason,
  ): void {
    // Forget the delivery, so GetSales can send it again (replay_webhook) and it goes through.
    if (key !== undefined) this.remembered.delete(key);
    this.options.logger.log("error", "dead_letter", {
      reason,
      destination: destination.name,
      event_type: envelope.type,
      webhook_log_sid: envelope.webhook_log_sid,
      emitted_at: envelope.emitted_at,
      attempts,
      last_status: last.status ?? null,
      last_error: last.error,
      ...(this.options.deadLetterIncludesEnvelope ? { envelope } : {}),
    });
  }
}
