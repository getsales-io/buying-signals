// Compiled by test/types.test.mjs against the built package, never built itself: it holds
// the payload types to the contract. Narrowing a delivery on type narrows its payload, and a
// key takes null only where the contract allows it.
import type { GetSalesWebhookEvent, GetSalesWebhookPayloadOf } from "../../dist/index.js";

export function describe(event: GetSalesWebhookEvent): string {
  switch (event.type) {
    case "messages.received": {
      const thread: string = event.payload.conversation_sid;
      const channel: "linkedin" | "email" = event.payload.channel;
      return `${thread} ${channel}`;
    }
    case "signals.website-visited": {
      const who: string | null = event.payload.person_sid ?? event.payload.company_sid;
      const pages: string[] = event.payload.key_pages;
      return `${who ?? "nobody"} ${pages.length}`;
    }
    default:
      return event.type;
  }
}

export const noOption: GetSalesWebhookPayloadOf<"tasks.completed">["chosen_option_id"] = null;

// @ts-expect-error a visit always names its site
export const noSite: GetSalesWebhookPayloadOf<"signals.website-visited">["site_domain"] = null;

// @ts-expect-error a reply's channel is linkedin or email
export const smsReply: GetSalesWebhookPayloadOf<"messages.received">["channel"] = "sms";
