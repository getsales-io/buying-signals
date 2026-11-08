import { summaryOf } from "./events.js";
import type { GetSalesWebhookEnvelope } from "./generated/catalog.js";

/** A Slack incoming-webhook message: the text is the notification line, the blocks the body. */
export interface SlackMessage {
  text: string;
  blocks: Array<Record<string, unknown>>;
}

const MAX_FIELDS = 10; // Slack shows at most ten fields in one section.
const MAX_VALUE_CHARS = 300;

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function clip(value: string): string {
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS - 3)}...` : value;
}

function show(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value === "" ? "(empty)" : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? String(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds the Slack message for one delivery: what happened, the payload's top-level
 * fields as GetSales sent them, and the delivery identifiers. It reads no field by
 * name from the payload, so every event, a test delivery and a key the contract adds
 * later all show the same way.
 */
export function buildSlackMessage(envelope: GetSalesWebhookEnvelope): SlackMessage {
  const summary = summaryOf(envelope.type);
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*${escape(summary)}*\n\`${escape(envelope.type)}\`` },
    },
  ];

  const entries = isPlainObject(envelope.payload) ? Object.entries(envelope.payload) : [];
  if (entries.length > 0) {
    blocks.push({
      type: "section",
      fields: entries.slice(0, MAX_FIELDS).map(([key, value]) => ({
        type: "mrkdwn",
        text: `*${escape(clip(key))}*\n${escape(clip(show(value)))}`,
      })),
    });
  }

  const context: string[] = [];
  const labelled: Array<[string, unknown]> = [
    ["Emitted", envelope.emitted_at],
    ["workspace", envelope.team_sid],
    ["delivery", envelope.webhook_log_sid],
  ];
  for (const [label, value] of labelled) {
    if (typeof value === "string" && value !== "") context.push(`${label} ${escape(clip(value))}`);
  }
  const hidden = entries.length - MAX_FIELDS;
  if (hidden > 0) context.push(`${hidden} more payload ${hidden === 1 ? "field" : "fields"} not shown`);
  if (context.length === 0) context.push("GetSales");
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: context.join(" | ") }] });

  return { text: escape(`GetSales: ${summary} (${envelope.type})`), blocks };
}
