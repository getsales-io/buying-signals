import { GETSALES_API_HOST } from "./api-host.js";
import { ACCOUNT_SCOPED_EVENTS, ACCOUNT_SCOPED_FAMILIES, isEventType } from "./events.js";
import type { GetSalesEventType } from "./generated/catalog.js";
import { USER_AGENT } from "./version.js";

/**
 * The three GetSales calls this package makes, all on the integrations service:
 * create_webhook, test_webhook and delete_webhook. Nothing else is called, and nothing
 * here acts on a channel.
 */

export interface ApiOptions {
  /** A GetSales API key (gs_live_...), sent as a bearer token. */
  apiKey: string;
  /** Overrides GETSALES_API_HOST from api-host.ts. */
  host?: string;
  fetch?: typeof fetch;
}

/** An argument this package refuses before calling GetSales. */
export class InvalidInputError extends Error {
  override name = "InvalidInputError";
}

export class GetSalesApiError extends Error {
  override name = "GetSalesApiError";
  readonly status: number;
  readonly code: string | undefined;
  readonly body: unknown;

  constructor(status: number, code: string | undefined, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const WEBHOOKS = "/integrations/v1/api/webhooks";

function baseUrl(options: ApiOptions): string {
  return (options.host ?? GETSALES_API_HOST).replace(/\/+$/, "");
}

function webhookPath(sid: string, suffix = ""): string {
  // The contract: 18 characters, starting with wh_hk_.
  if (sid.length !== 18 || !sid.startsWith("wh_hk_")) throw new InvalidInputError(`"${sid}" is not a webhook sid (wh_hk_ and 12 more characters).`);
  return `${WEBHOOKS}/${encodeURIComponent(sid)}${suffix}`;
}

async function call(options: ApiOptions, method: "POST" | "DELETE", path: string, body?: unknown): Promise<Record<string, unknown>> {
  if (!options.apiKey) throw new InvalidInputError("An API key is required.");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.apiKey}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await (options.fetch ?? globalThis.fetch)(`${baseUrl(options)}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  const envelope = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  if (!response.ok || envelope === null || envelope.success !== true) {
    const error = envelope && typeof envelope.error === "object" && envelope.error !== null
      ? (envelope.error as Record<string, unknown>)
      : {};
    const code = typeof error.code === "string" ? error.code : undefined;
    const message = typeof error.message === "string" ? error.message : `GetSales answered HTTP ${response.status}.`;
    throw new GetSalesApiError(response.status, code, message, parsed);
  }
  return envelope;
}

export interface CreateWebhookInput {
  /** Free text, 1 to 255 characters. */
  name: string;
  /** https only, on a public host; one subscription per workspace and URL. */
  target_url: string;
  /** At least one catalog event type. */
  events: readonly GetSalesEventType[];
  /**
   * Narrows the subscription to one sender profile (ub_sp_ and 12 more characters). GetSales
   * stamps only the ACCOUNT_SCOPED_EVENTS with a sender profile, so it is accepted with those
   * events alone: a narrowed subscription to any other event would never receive anything.
   */
  account_sid?: string;
}

const ACCOUNT_SCOPED = new Set<string>(ACCOUNT_SCOPED_EVENTS);
const SENDER_PROFILE_SID = /^ub_sp_[0-9A-Za-z]{12}$/;

/** create_webhook: POST /integrations/v1/api/webhooks. The answer carries the secret, once. */
export async function createWebhook(options: ApiOptions, input: CreateWebhookInput): Promise<Record<string, unknown>> {
  if (input.name.length < 1 || input.name.length > 255) throw new InvalidInputError("The name must be 1 to 255 characters.");
  if (!input.target_url.startsWith("https://")) throw new InvalidInputError("GetSales delivers to https URLs only.");
  if (input.events.length === 0) throw new InvalidInputError("Pick at least one event.");
  const unknown = input.events.filter((event) => !isEventType(event));
  if (unknown.length > 0) throw new InvalidInputError(`Not in the GetSales catalog: ${unknown.join(", ")}.`);
  if (input.account_sid !== undefined) {
    if (!SENDER_PROFILE_SID.test(input.account_sid)) {
      throw new InvalidInputError("The account sid must be a sender profile sid: ub_sp_ and 12 more letters or digits.");
    }
    const unscoped = input.events.filter((event) => !ACCOUNT_SCOPED.has(event));
    if (unscoped.length > 0) {
      throw new InvalidInputError(
        `GetSales stamps a sender profile only on the ${ACCOUNT_SCOPED_FAMILIES} events (a task without a thread carries none), so a subscription narrowed to one would never receive ${unscoped.join(", ")}. Pick events from those families only, or leave the account sid out.`,
      );
    }
  }
  return call(options, "POST", WEBHOOKS, {
    name: input.name,
    target_url: input.target_url,
    events: [...input.events],
    ...(input.account_sid === undefined ? {} : { filters: { account_sid: input.account_sid } }),
  });
}

/** test_webhook: POST /integrations/v1/api/webhooks/{sid}/test. GetSales sends one signed synthetic delivery now. */
export async function testWebhook(options: ApiOptions, sid: string, overrideEventType?: string): Promise<Record<string, unknown>> {
  return call(options, "POST", webhookPath(sid, "/test"), overrideEventType === undefined ? {} : { override_event_type: overrideEventType });
}

/** delete_webhook: DELETE /integrations/v1/api/webhooks/{sid}. Idempotent; pending deliveries are cancelled. */
export async function deleteWebhook(options: ApiOptions, sid: string): Promise<Record<string, unknown>> {
  return call(options, "DELETE", webhookPath(sid));
}
