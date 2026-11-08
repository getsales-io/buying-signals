import { BUYING_SIGNAL_EVENTS, isEventType } from "./events.js";
import { EVENT_TYPES, SECRET_HEX_LENGTH, type GetSalesEventType } from "./generated/catalog.js";
import { LOG_LEVELS, type LogLevel } from "./log.js";
import { DEFAULT_TOLERANCE_SECONDS } from "./signature.js";

export interface RetryConfig {
  /** Attempts per destination, the first one included. */
  maxAttempts: number;
  /** How long one attempt may take before it counts as failed. */
  timeoutMs: number;
  /** The first wait between attempts; each later wait doubles, up to maxDelayMs. */
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface SlackDestinationConfig {
  url: string;
  events: ReadonlySet<GetSalesEventType>;
}

export interface UrlDestinationConfig {
  url: string;
  events: ReadonlySet<GetSalesEventType>;
  /** Signs each forwarded body with the GetSales scheme under this secret. */
  secret?: string;
  /** Sent as the Authorization header. */
  authorization?: string;
}

export interface ReceiverConfig {
  host: string;
  port: number;
  path: string;
  secrets: string[];
  toleranceSeconds: number;
  maxBodyBytes: number;
  maxInFlight: number;
  slack?: SlackDestinationConfig;
  forwardUrl?: UrlDestinationConfig;
  retry: RetryConfig;
  dedupWindowSeconds: number;
  deadLetterIncludesEnvelope: boolean;
  logLevel: LogLevel;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Env = Record<string, string | undefined>;

function text(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = text(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${name} must be a whole number, got "${raw}".`);
  const value = Number(raw);
  if (value < min || value > max) throw new ConfigError(`${name} must be between ${min} and ${max}, got ${value}.`);
  return value;
}

function flag(env: Env, name: string, fallback: boolean): boolean {
  const raw = text(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new ConfigError(`${name} must be true or false, got "${raw}".`);
}

/** Parses a comma-separated list of catalog event types; "all" means the whole catalog. */
export function parseEventList(raw: string | undefined, fallback: readonly GetSalesEventType[], name: string): GetSalesEventType[] {
  if (raw === undefined || raw.trim() === "") return [...fallback];
  const items = raw.split(",").map((item) => item.trim()).filter((item) => item !== "");
  if (items.length === 1 && items[0]?.toLowerCase() === "all") return [...EVENT_TYPES];
  const unknown = items.filter((item) => !isEventType(item));
  if (unknown.length > 0) {
    throw new ConfigError(`${name} names events outside the GetSales catalog: ${unknown.join(", ")}. Run "buying-signals events" for the list.`);
  }
  return [...new Set(items as GetSalesEventType[])];
}

function url(env: Env, name: string, protocols: readonly string[]): string | undefined {
  const raw = text(env, name);
  if (raw === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`${name} is not a URL.`);
  }
  if (!protocols.includes(parsed.protocol)) {
    throw new ConfigError(`${name} must start with ${protocols.map((protocol) => `${protocol}//`).join(" or ")}.`);
  }
  return parsed.toString();
}

/**
 * Reads the receiver settings from the environment. Throws a ConfigError naming the
 * setting at fault; returns warnings for settings that work but look wrong.
 */
export function loadConfig(env: Env): { config: ReceiverConfig; warnings: string[] } {
  const warnings: string[] = [];

  const secrets = (text(env, "GETSALES_WEBHOOK_SECRET") ?? "")
    .split(",")
    .map((secret) => secret.trim())
    .filter((secret) => secret !== "");
  if (secrets.length === 0) {
    throw new ConfigError("GETSALES_WEBHOOK_SECRET is not set. Use the secret GetSales returned when the webhook was created.");
  }
  const hexSecret = new RegExp(`^[0-9a-f]{${SECRET_HEX_LENGTH}}$`);
  if (secrets.some((secret) => !hexSecret.test(secret))) {
    warnings.push(`A GETSALES_WEBHOOK_SECRET value is not ${SECRET_HEX_LENGTH} lowercase hex characters, the shape GetSales issues. Check that it is the webhook secret.`);
  }

  const path = text(env, "WEBHOOK_PATH") ?? "/webhooks/getsales";
  if (!path.startsWith("/")) throw new ConfigError("WEBHOOK_PATH must start with /.");
  if (path === "/healthz") throw new ConfigError("WEBHOOK_PATH cannot be /healthz, the health check path.");

  const forwardEvents = parseEventList(text(env, "FORWARD_EVENTS"), BUYING_SIGNAL_EVENTS, "FORWARD_EVENTS");

  const slackUrl = url(env, "SLACK_WEBHOOK_URL", ["https:"]);
  const forwardUrl = url(env, "FORWARD_URL", ["https:", "http:"]);
  if (forwardUrl?.startsWith("http:")) {
    warnings.push("FORWARD_URL uses plain http, so forwarded events travel unencrypted. Use https outside a private network.");
  }
  if (slackUrl === undefined && forwardUrl === undefined) {
    warnings.push("Neither SLACK_WEBHOOK_URL nor FORWARD_URL is set: verified events are only written to the log.");
  }

  const logLevel = (text(env, "LOG_LEVEL")?.toLowerCase() ?? "info") as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) throw new ConfigError(`LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}.`);

  const forwardSecret = text(env, "FORWARD_URL_SECRET");
  const forwardAuthorization = text(env, "FORWARD_URL_AUTHORIZATION");

  const config: ReceiverConfig = {
    host: text(env, "HOST") ?? "0.0.0.0",
    port: integer(env, "PORT", 8080, 0, 65535),
    path,
    secrets,
    toleranceSeconds: integer(env, "SIGNATURE_TOLERANCE_SECONDS", DEFAULT_TOLERANCE_SECONDS, 1, 86400),
    maxBodyBytes: integer(env, "MAX_BODY_BYTES", 1024 * 1024, 1024, 64 * 1024 * 1024),
    maxInFlight: integer(env, "MAX_IN_FLIGHT", 1000, 1, 1_000_000),
    ...(slackUrl === undefined ? {} : {
      slack: {
        url: slackUrl,
        events: new Set(parseEventList(text(env, "SLACK_EVENTS"), forwardEvents, "SLACK_EVENTS")),
      },
    }),
    ...(forwardUrl === undefined ? {} : {
      forwardUrl: {
        url: forwardUrl,
        events: new Set(parseEventList(text(env, "FORWARD_URL_EVENTS"), forwardEvents, "FORWARD_URL_EVENTS")),
        ...(forwardSecret === undefined ? {} : { secret: forwardSecret }),
        ...(forwardAuthorization === undefined ? {} : { authorization: forwardAuthorization }),
      },
    }),
    retry: {
      maxAttempts: integer(env, "FORWARD_MAX_ATTEMPTS", 5, 1, 20),
      timeoutMs: integer(env, "FORWARD_TIMEOUT_MS", 10_000, 100, 120_000),
      baseDelayMs: integer(env, "FORWARD_RETRY_BASE_MS", 1000, 0, 600_000),
      maxDelayMs: integer(env, "FORWARD_RETRY_MAX_MS", 60_000, 0, 3_600_000),
    },
    dedupWindowSeconds: integer(env, "DEDUP_WINDOW_SECONDS", 3 * 60 * 60, 0, 7 * 24 * 60 * 60),
    deadLetterIncludesEnvelope: flag(env, "DEAD_LETTER_INCLUDE_ENVELOPE", true),
    logLevel,
  };

  if ((forwardSecret !== undefined || forwardAuthorization !== undefined) && forwardUrl === undefined) {
    warnings.push("FORWARD_URL_SECRET or FORWARD_URL_AUTHORIZATION is set without FORWARD_URL, so it is not used.");
  }
  return { config, warnings };
}
