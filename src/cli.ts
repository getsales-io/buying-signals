import { createWebhook, deleteWebhook, GetSalesApiError, InvalidInputError, testWebhook, type ApiOptions } from "./api.js";
import { ConfigError, loadConfig, parseEventList } from "./config.js";
import { ACCOUNT_SCOPED_EVENTS, ACCOUNT_SCOPED_FAMILIES, BUYING_SIGNAL_EVENTS, EVENT_SUMMARIES } from "./events.js";
import { EVENT_FAMILIES, TEST_EVENT_TYPE } from "./generated/catalog.js";
import { createLogger } from "./log.js";
import { createReceiver } from "./server.js";
import { VERSION } from "./version.js";

/** What subscribe asks for with --account-sid and no --events: the buying-signal events a sender profile is stamped on. */
const NARROWED_DEFAULTS = BUYING_SIGNAL_EVENTS.filter((event) => (ACCOUNT_SCOPED_EVENTS as readonly string[]).includes(event));

export interface CliIo {
  env: Record<string, string | undefined>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  fetch?: typeof fetch;
}

const USAGE = `buying-signals ${VERSION}

Usage:
  buying-signals serve
      Start the receiver. Settings come from the environment (see the README).
  buying-signals subscribe --url <https url> [--events <list>|all] [--name <text>] [--account-sid <ub_sp_ sid>]
      Create a GetSales webhook for the receiver and print its secret, shown once.
      Without --events it asks for the buying-signal events.
      --account-sid narrows the webhook to one sender profile. GetSales stamps one only on
      the ${ACCOUNT_SCOPED_FAMILIES} events, so the flag takes
      --events from those families. Without --events it asks for the buying-signal events
      among them:
      ${NARROWED_DEFAULTS.join(", ")}.
  buying-signals test <wh_hk_ sid> [--event <type>]
      Ask GetSales to send one signed test delivery now (type ${TEST_EVENT_TYPE} unless --event names another).
  buying-signals unsubscribe <wh_hk_ sid>
      Delete the webhook.
  buying-signals events
      List the event types GetSales sends. * marks the default buying-signal events.

subscribe, test and unsubscribe read the API key from GETSALES_API_KEY.`;

class UsageError extends Error {}

interface Parsed {
  positionals: string[];
  flags: Map<string, string | true>;
}

export function parseArgs(args: readonly string[]): Parsed {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(arg.slice(2), next);
      index += 1;
    } else {
      flags.set(arg.slice(2), true);
    }
  }
  return { positionals, flags };
}

function stringFlag(parsed: Parsed, name: string): string | undefined {
  const value = parsed.flags.get(name);
  if (value === true) throw new UsageError(`--${name} needs a value.`);
  return value;
}

function apiOptions(io: CliIo): ApiOptions {
  const apiKey = io.env.GETSALES_API_KEY?.trim();
  if (!apiKey) throw new UsageError("Set GETSALES_API_KEY to a GetSales API key (gs_live_...).");
  const host = io.env.GETSALES_API_HOST?.trim();
  return { apiKey, ...(host ? { host } : {}), ...(io.fetch ? { fetch: io.fetch } : {}) };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

async function subscribe(parsed: Parsed, io: CliIo): Promise<number> {
  const targetUrl = stringFlag(parsed, "url");
  if (!targetUrl) throw new UsageError("subscribe needs --url, the public https URL of the receiver.");
  const eventsFlag = stringFlag(parsed, "events");
  const accountSid = stringFlag(parsed, "account-sid");
  // A website visit carries no sender profile, so a narrowed webhook could never receive one.
  const events = parseEventList(eventsFlag, accountSid === undefined ? BUYING_SIGNAL_EVENTS : NARROWED_DEFAULTS, "--events");
  const answer = await createWebhook(apiOptions(io), {
    name: stringFlag(parsed, "name") ?? "buying-signals receiver",
    target_url: targetUrl,
    events,
    ...(accountSid === undefined ? {} : { account_sid: accountSid }),
  });
  const item = record(answer.item);
  const sid = String(item.sid ?? "");
  io.stdout(`Created webhook ${sid} (status ${String(item.status ?? "unknown")}) for ${events.length} event types, delivering to ${String(item.target_url ?? targetUrl)}.`);
  if (typeof item.secret === "string" && item.secret !== "") {
    io.stdout(`Secret, shown this once: ${item.secret}`);
    io.stdout("Set GETSALES_WEBHOOK_SECRET to it where the receiver runs, then send a test delivery:");
  } else {
    io.stdout("GetSales returned no secret: it is shown only in the answer that creates a webhook.");
  }
  io.stdout(`  buying-signals test ${sid} --event ${events[0] ?? TEST_EVENT_TYPE}`);
  return 0;
}

async function test(parsed: Parsed, io: CliIo): Promise<number> {
  const sid = parsed.positionals[1];
  if (!sid) throw new UsageError("test needs the webhook sid (wh_hk_...).");
  const answer = await testWebhook(apiOptions(io), sid, stringFlag(parsed, "event"));
  const result = record(answer.result);
  const target = String(record(answer.item).target_url ?? "the endpoint");
  const status = typeof result.http_status === "number" ? `HTTP ${result.http_status}` : "no answer";
  io.stdout(`GetSales sent a test delivery to ${target}: ${status} in ${String(result.duration_ms ?? "?")} ms (error_kind ${String(result.error_kind ?? "unknown")}).`);
  return result.error_kind === "none" ? 0 : 1;
}

async function unsubscribe(parsed: Parsed, io: CliIo): Promise<number> {
  const sid = parsed.positionals[1];
  if (!sid) throw new UsageError("unsubscribe needs the webhook sid (wh_hk_...).");
  const answer = await deleteWebhook(apiOptions(io), sid);
  io.stdout(answer.already_deleted === true ? `Webhook ${sid} was already deleted.` : `Deleted webhook ${sid}.`);
  return 0;
}

function listEvents(io: CliIo): number {
  const defaults = new Set<string>(BUYING_SIGNAL_EVENTS);
  for (const [family, types] of Object.entries(EVENT_FAMILIES)) {
    io.stdout(family);
    for (const type of types) {
      io.stdout(`  ${defaults.has(type) ? "*" : " "} ${type.padEnd(32)} ${EVENT_SUMMARIES[type]}`);
    }
  }
  return 0;
}

async function serve(io: CliIo): Promise<number> {
  const { config, warnings } = loadConfig(io.env);
  const logger = createLogger(config.logLevel);
  for (const warning of warnings) logger.log("warn", "config_warning", { warning });
  const receiver = createReceiver({ config, logger, ...(io.fetch ? { fetch: io.fetch } : {}) });
  const address = await receiver.listen();
  logger.log("info", "receiver_listening", {
    host: address.address,
    port: address.port,
    path: config.path,
    slack_events: config.slack ? [...config.slack.events] : [],
    url_events: config.forwardUrl ? [...config.forwardUrl.events] : [],
    url_host: config.forwardUrl ? new URL(config.forwardUrl.url).host : null,
  });
  await new Promise<void>((resolve) => {
    const stop = (signal: string): void => {
      logger.log("info", "receiver_stopping", { signal, in_flight: receiver.forwarder.inFlight });
      receiver.close().then(resolve, resolve);
    };
    process.once("SIGTERM", () => stop("SIGTERM"));
    process.once("SIGINT", () => stop("SIGINT"));
  });
  logger.log("info", "receiver_stopped");
  return 0;
}

/** Runs one command and resolves to the process exit code. */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseArgs(args);
  const command = parsed.positionals[0];
  try {
    if (parsed.flags.has("version")) {
      io.stdout(VERSION);
      return 0;
    }
    if (command === undefined || command === "help" || parsed.flags.has("help")) {
      io.stdout(USAGE);
      return command === undefined && !parsed.flags.has("help") ? 2 : 0;
    }
    switch (command) {
      case "serve":
        return await serve(io);
      case "subscribe":
        return await subscribe(parsed, io);
      case "test":
        return await test(parsed, io);
      case "unsubscribe":
        return await unsubscribe(parsed, io);
      case "events":
        return listEvents(io);
      default:
        throw new UsageError(`Unknown command "${command}". Run buying-signals help.`);
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError || error instanceof InvalidInputError) {
      io.stderr(error.message);
      return 2;
    }
    if (error instanceof GetSalesApiError) {
      io.stderr(`GetSales refused the call: HTTP ${error.status}${error.code ? ` ${error.code}` : ""}: ${error.message}`);
      return 1;
    }
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";
    io.stderr(`Failed: ${error instanceof Error ? error.message : String(error)}${cause}`);
    return 1;
  }
}
