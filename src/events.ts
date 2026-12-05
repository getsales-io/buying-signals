import { EVENT_FAMILIES, EVENT_TYPES, type GetSalesEventType } from "./generated/catalog.js";

/**
 * What each catalog event means, in one line. The Record type makes the build fail
 * when the catalog gains an event that has no line here.
 */
export const EVENT_SUMMARIES: Record<GetSalesEventType, string> = {
  "data-sources.completed": "A data source finished collecting.",
  "data-sources.failed": "A data source failed.",
  "data-sources.paused": "A data source was paused.",
  "data-sources.deleted": "A data source was deleted.",
  "playtable-runs.finished": "A table run finished: an enrichment, export, import or bulk run.",
  "playtable-runs.cancelled": "A table run was cancelled.",
  "workflows.published": "A new version of a workflow was published.",
  "workflow-records.entered": "A person entered a workflow.",
  "workflow-records.completed": "A person finished a workflow.",
  "workflow-records.failed": "A person's journey through a workflow failed.",
  "workflow-records.exited": "A person left a workflow, removed or by a rule.",
  "workflow-records.paused": "A person's journey through a workflow was paused.",
  "workflow-records.resumed": "A person's journey through a workflow resumed, after a pause or a failure.",
  "linkedin-connection-requests.sent": "A connection request went from a sender profile to a person.",
  "linkedin-connection-requests.accepted": "A person accepted a sender profile's connection request.",
  "messages.sent": "A message from your workspace went out.",
  "messages.received": "A new inbound message came in, such as a reply to your outreach.",
  "messages.bounced": "An email bounced.",
  "conversations.created": "A new conversation started.",
  "conversations.state-changed": "A conversation moved to another state in the inbox.",
  "conversations.scenario-changed": "Your AI SDR sorted a conversation into a new scenario.",
  "conversations.merged": "Two conversations were merged into one.",
  "conversations.person-linked": "A participant in a conversation was linked to a person.",
  "conversations.person-unlinked": "A participant's link to a person was removed.",
  "conversations.signals-changed": "The signals on a conversation changed, for example an email opened without a reply.",
  "tasks.created": "A task was created, including a hand-off from your AI SDR.",
  "tasks.completed": "A task was marked done.",
  "sender-profiles.created": "A sender profile was created.",
  "sender-profiles.deleted": "A sender profile was deleted.",
  "sender-profiles.health-changed": "The status of a sender profile's LinkedIn account changed.",
  "sender-profiles.limit-reached": "A sending limit of a sender profile's LinkedIn account was reached.",
  "sender-profiles.limit-released": "A sending limit of a sender profile's LinkedIn account opened again.",
  "signals.website-visited": "A visit to your website was matched to a person or a company in your workspace.",
  "website-sites.broken": "The tracking script on one of your sites stopped reporting.",
  "website-sites.recovered": "The tracking script on one of your sites reports again.",
  "webhooks.failed": "GetSales switched off a webhook subscription after failed deliveries.",
};

/**
 * The events the receiver forwards when FORWARD_EVENTS is not set, and the events the
 * subscribe command asks for by default: replies, what your AI SDR reads in a thread,
 * website visits and hand-offs to a person.
 */
export const BUYING_SIGNAL_EVENTS = [
  "messages.received",
  "conversations.scenario-changed",
  "conversations.signals-changed",
  "signals.website-visited",
  "tasks.created",
] as const satisfies readonly GetSalesEventType[];

/**
 * The only events GetSales stamps with a sender profile sid (ub_sp_...), so the only ones a
 * subscription narrowed with filters.account_sid can receive. As the contract's
 * filters.account_sid says, they are the events of the sender profile itself and the
 * messages, conversations and tasks of its threads (a task without a thread carries none).
 * Every other event (tables, imports, workflows, website visits, webhooks.failed) carries
 * no sid to match, and a narrowed subscription never gets it.
 * createWebhook refuses account_sid next to any of those. In catalog order.
 */
export const ACCOUNT_SCOPED_EVENTS = [
  ...EVENT_FAMILIES.messages,
  ...EVENT_FAMILIES.conversations,
  ...EVENT_FAMILIES.tasks,
  ...EVENT_FAMILIES["sender-profiles"],
] as const satisfies readonly GetSalesEventType[];

const scopedFamilies = [...new Set(ACCOUNT_SCOPED_EVENTS.map((type) => familyOf(type)))];

/** The families of ACCOUNT_SCOPED_EVENTS in words, for the messages that explain the rule. */
export const ACCOUNT_SCOPED_FAMILIES = scopedFamilies.length > 1
  ? `${scopedFamilies.slice(0, -1).join(", ")} and ${scopedFamilies.at(-1)}`
  : scopedFamilies.join("");

const KNOWN = new Set<string>(EVENT_TYPES);

/** True when the value is one of the catalog's event types. */
export function isEventType(value: unknown): value is GetSalesEventType {
  return typeof value === "string" && KNOWN.has(value);
}

/** The family of an event type: the part before the first dot. */
export function familyOf(type: string): string {
  const dot = type.indexOf(".");
  return dot === -1 ? type : type.slice(0, dot);
}

/** The one-line summary of an event type, or a neutral line for a type outside the catalog. */
export function summaryOf(type: string): string {
  return isEventType(type) ? EVENT_SUMMARIES[type] : "A GetSales event.";
}
