# GetSales: Buying Signals

JSON Schemas for the events GetSales sends, and a small receiver that checks each delivery's
signature and forwards the events you pick to Slack or to a URL you own.
GetSales is LinkedIn and email outreach for agencies and GTM teams, in one app. Describe who you sell to, and GetSales finds the people and their work emails, scores them and writes the first lines, and every reply comes back to a team inbox.

GetSales posts a signed HTTPS request to your server when something happens in your
workspace: a reply comes in, your AI SDR sorts a conversation, a visit to your site is
matched to a person or a company in your workspace. This repository has three things for
those events:

- **JSON Schemas** (draft 2020-12) for all 36 event types GetSales sends, generated from the
  GetSales public contract and grouped by family, in [`schemas/`](schemas/). Each one gives
  the event's payload as the contract does: its keys, their types and which of them can be null.
- **TypeScript types** for the event names, the delivery envelope and the payload of each event.
- **A small receiver** (Node 20 or later, no runtime dependencies) that checks each
  signature and forwards the events you pick to a Slack channel or to any URL you own, with
  retries. It ships with a Dockerfile.

The product side is on [Buying signals](https://getsales.io/buying-signals/). The delivery
rules (retries on the GetSales side, the delivery log, what switches a subscription off) are
in the GetSales guide [Receive webhooks](https://docs.getsales.io/guides/receive-webhooks).

## What are buying signals?

In B2B sales, a buying signal is something a person does that shows interest: a reply, a
click on a link in your email, a visit to your pricing page. In GetSales the signals come from
your own outreach, your own site and the people in your tables, and each one reaches your own
stack as a signed event when it lands. The receiver here turns the event into a Slack message
that lists the fields GetSales sent, mostly ids and never the text of a message, or posts it
unchanged to a URL you own, where your own code decides what to do with it.

## Which events does GetSales send?

36 event types in 12 families. The family is the part of the name before the dot. The receiver
forwards the five marked as defaults unless you choose others, and `node dist/bin.js events`
prints the same list.

| Family | Event | What happened | Default |
|---|---|---|---|
| data-sources | `data-sources.completed` | A data source finished collecting. | |
| data-sources | `data-sources.failed` | A data source failed. | |
| data-sources | `data-sources.paused` | A data source was paused. | |
| data-sources | `data-sources.deleted` | A data source was deleted. | |
| playtable-runs | `playtable-runs.finished` | A table run finished: an enrichment, export, import or bulk run. | |
| playtable-runs | `playtable-runs.cancelled` | A table run was cancelled. | |
| workflows | `workflows.published` | A new version of a workflow was published. | |
| workflow-records | `workflow-records.entered` | A person entered a workflow. | |
| workflow-records | `workflow-records.completed` | A person finished a workflow. | |
| workflow-records | `workflow-records.failed` | A person's journey through a workflow failed. | |
| workflow-records | `workflow-records.exited` | A person left a workflow, removed or by a rule. | |
| workflow-records | `workflow-records.paused` | A person's journey through a workflow was paused. | |
| workflow-records | `workflow-records.resumed` | A person's journey through a workflow resumed, after a pause or a failure. | |
| linkedin-connection-requests | `linkedin-connection-requests.sent` | A connection request went from a sender profile to a person. | |
| linkedin-connection-requests | `linkedin-connection-requests.accepted` | A person accepted a sender profile's connection request. | |
| messages | `messages.sent` | A message from your workspace went out. | |
| messages | `messages.received` | A new inbound message came in, such as a reply to your outreach. | yes |
| messages | `messages.bounced` | An email bounced. | |
| conversations | `conversations.created` | A new conversation started. | |
| conversations | `conversations.state-changed` | A conversation moved to another state in the inbox. | |
| conversations | `conversations.scenario-changed` | Your AI SDR sorted a conversation into a new scenario. | yes |
| conversations | `conversations.merged` | Two conversations were merged into one. | |
| conversations | `conversations.person-linked` | A participant in a conversation was linked to a person. | |
| conversations | `conversations.person-unlinked` | A participant's link to a person was removed. | |
| conversations | `conversations.signals-changed` | The signals on a conversation changed, for example an email opened without a reply. | yes |
| tasks | `tasks.created` | A task was created, including a hand-off from your AI SDR. | yes |
| tasks | `tasks.completed` | A task was marked done. | |
| sender-profiles | `sender-profiles.created` | A sender profile was created. | |
| sender-profiles | `sender-profiles.deleted` | A sender profile was deleted. | |
| sender-profiles | `sender-profiles.health-changed` | The status of a sender profile's LinkedIn account changed. | |
| sender-profiles | `sender-profiles.limit-reached` | A sending limit of a sender profile's LinkedIn account was reached. | |
| sender-profiles | `sender-profiles.limit-released` | A sending limit of a sender profile's LinkedIn account opened again. | |
| signals | `signals.website-visited` | A visit to your website was matched to a person or a company in your workspace. | yes |
| website-sites | `website-sites.broken` | The tracking script on one of your sites stopped reporting. | |
| website-sites | `website-sites.recovered` | The tracking script on one of your sites reports again. | |
| webhooks | `webhooks.failed` | GetSales switched off a webhook subscription after failed deliveries. | |

A subscription lists the exact types it wants, or names `["*"]` alone for every type, later
ones included. The `subscribe` command below always sends a list. The test call sends one more
type, `webhooks.test`, which no subscription asks for.

## What does a delivery look like?

Each delivery is a `POST` with a JSON body and these headers:

| Header | Content |
|---|---|
| `X-Webhook-Event` | The event type, for example `messages.received` |
| `X-Webhook-Signature` | `t={unix_seconds},v1={hex_hmac}` |
| `X-Webhook-Timestamp` | The same unix timestamp as `t` |
| `X-Webhook-Id` | The subscription's sid (`wh_hk_...`) |
| `X-Webhook-Log-Id` | This delivery's sid in the delivery log (`wh_lg_...`), the same on every retry |
| `X-Trace-Id` | The trace id, also in the body |

The body is a fixed envelope, with a few fields of the record the event is about under
`payload`. Here is a reply by email, indented for reading (GetSales sends it on one line):

```json
{
  "webhook_log_sid": "wh_lg_Q8rT2vW4xY6z",
  "type": "messages.received",
  "emitted_at": "2026-11-01T09:12:44+00:00",
  "occurred_at": "2026-11-01T09:12:44+00:00",
  "team_sid": "ts_tm_Hx7kQ3mN2pL4",
  "trace_id": "0198f2ab-7c11-7e32-9a41-d2b64f2a91c3",
  "payload": {
    "sid": "ub_ms_Jk2mP9nR4qW1",
    "team_sid": "ts_tm_Hx7kQ3mN2pL4",
    "conversation_sid": "ub_cv_Bv9nK4xP1sD7",
    "channel": "email",
    "kind": "email",
    "provider_message_sid": "em_ms_Wd5tY8uP2kL6",
    "created_at": "2026-11-01T09:12:41+00:00",
    "person_sid": "cr_pp_Tq4wE8rY2uI6",
    "sender_profile_sid": "ub_sp_Ab12Cd34Ef56"
  }
}
```

The envelope has seven fields, and six of them are always there. `occurred_at` is the moment
of the change itself, equal to `emitted_at` today, and only a delivery stored before
2026-11-03 that GetSales sends again goes without it. The payload is a short projection of the
record, not the whole record: `messages.received` carries the message sid, its
`conversation_sid`, `channel`, `kind`, `provider_message_sid` and `created_at`, the person the
thread is with (`person_sid`) and its sender profile (`sender_profile_sid`), and never the
text. For the words of a reply, look the message up by its sid with the `search_messages` call
of the GetSales API. `webhook_log_sid` is the key to drop duplicates on: a retry from GetSales
sends the same envelope again.

## What does each event carry?

The contract gives every event a payload of its own. The table lists its keys in the order the
contract gives them. Each key is always there, the keys in the last column can be null, and the
schemas let through a key the contract adds later. Every payload also repeats the workspace as
`team_sid`, except `signals.website-visited` and `webhooks.failed`, which leave it to the
envelope. The `trace_id` of a `workflow-records` payload is always null.

GetSales trims every string in a payload on its way out, and it sends an empty string as null
and an empty object as `[]`. So a key the contract types as a string can still arrive as null
when it was empty.

| Event | Payload keys besides `team_sid` | Can be null |
|---|---|---|
| `data-sources.completed` | `sid`, `playtable_sid`, `type`, `items_collected`, `items_promoted`, `items_duplicate`, `items_stoplisted`, `items_disqualified`, `items_failed` | `playtable_sid` |
| `data-sources.failed`, `data-sources.paused` | `sid`, `status_reason`, `updated_at` | `status_reason` |
| `data-sources.deleted` | `sid`, `deleted_at`, `deleted_by`, `discarded_pending_count` | `deleted_by` |
| `playtable-runs.finished` | `sid`, `playtable_sid`, `type`, `file_url`, `finished_at`, `total_jobs`, `failed_jobs` | `file_url` |
| `playtable-runs.cancelled` | `sid`, `playtable_sid`, `type`, `finished_at`, `reason`, `spent_usd` | |
| `workflows.published` | `sid`, `published_version_sid`, `version`, `previous_version_sid`, `steps_count` | `previous_version_sid` |
| `workflow-records.entered` | `event`, `sid`, `workflow_sid`, `people_sid`, `workflow_version_sid`, `entered_via_source_sid`, `sender_profile_sid`, `created_by`, `created_at`, `trace_id` | `entered_via_source_sid`, `sender_profile_sid`, `trace_id` |
| `workflow-records.completed`, `workflow-records.exited` | `event`, `sid`, `workflow_sid`, `people_sid`, `status`, `finished_at`, `trace_id` | `trace_id` |
| `workflow-records.failed` | `event`, `sid`, `workflow_sid`, `people_sid`, `status`, `finished_at`, `trace_id`, `error_code`, `error_message` | `trace_id`, `error_code`, `error_message` |
| `workflow-records.paused` | `event`, `sid`, `workflow_sid`, `people_sid`, `status`, `pause_kind`, `reason`, `trace_id` | `reason`, `trace_id` |
| `workflow-records.resumed` | `event`, `sid`, `workflow_sid`, `people_sid`, `resumed_from`, `reason`, `trace_id` | `reason`, `trace_id` |
| `linkedin-connection-requests.sent` | `sid`, `people_sid`, `sender_profile_sid`, `workflow_sid`, `workflow_record_sid`, `workflow_step_id`, `workflow_task_sid`, `play_sid`, `note_sent`, `sent_at` | `sender_profile_sid`, `workflow_sid`, `workflow_record_sid`, `workflow_step_id`, `workflow_task_sid`, `play_sid`, `note_sent` |
| `linkedin-connection-requests.accepted` | `sid`, `people_sid`, `sender_profile_sid`, `workflow_sid`, `workflow_record_sid`, `workflow_step_id`, `workflow_task_sid`, `note_delivered`, `accepted_at` | `sender_profile_sid`, `workflow_sid`, `workflow_record_sid`, `workflow_step_id`, `workflow_task_sid`, `note_delivered` |
| `messages.sent` | `sid`, `conversation_sid`, `channel`, `kind`, `author`, `approved_by_user_sid`, `workflow_task_sid`, `sent_at`, `person_sid`, `sender_profile_sid` | `approved_by_user_sid`, `workflow_task_sid`, `person_sid`, `sender_profile_sid` |
| `messages.received` | `sid`, `conversation_sid`, `channel`, `kind`, `provider_message_sid`, `created_at`, `person_sid`, `sender_profile_sid` | `person_sid`, `sender_profile_sid` |
| `messages.bounced` | `sid`, `conversation_sid`, `bounced_at`, `person_sid`, `sender_profile_sid` | `person_sid`, `sender_profile_sid` |
| `conversations.created` | `sid`, `origin`, `channels`, `sender_profile_sid`, `created_by`, `created_at` | `sender_profile_sid` |
| `conversations.state-changed` | `sid`, `state`, `previous_state`, `snoozed_until` | `snoozed_until` |
| `conversations.scenario-changed` | `sid`, `scenario_key`, `confidence`, `run_sid` | `scenario_key` |
| `conversations.merged` | `sid`, `source_sid`, `moved_messages_count`, `moved_events_count`, `moved_participants_count` | |
| `conversations.person-linked` | `sid`, `primary_person_sid`, `participant_sid`, `person_sid`, `auto` | `primary_person_sid` |
| `conversations.person-unlinked` | `sid`, `primary_person_sid`, `participant_sid`, `person_sid` | `primary_person_sid` |
| `conversations.signals-changed` | `sid`, `primary_person_sid`, `signals`, `added`, `removed` | `primary_person_sid` |
| `tasks.created` | `sid`, `conversation_sid`, `person_sid`, `title`, `due_at`, `assignee_user_sid`, `created_by`, `created_at` | `conversation_sid`, `person_sid`, `due_at`, `assignee_user_sid` |
| `tasks.completed` | `sid`, `conversation_sid`, `completed_at`, `chosen_option_id` | `conversation_sid`, `chosen_option_id` |
| `sender-profiles.created` | `sid`, `name`, `linkedin_account_sid`, `email_account_sid`, `created_by`, `created_at` | `linkedin_account_sid`, `email_account_sid` |
| `sender-profiles.deleted` | `sid`, `deleted_by`, `deleted_at` | `deleted_by` |
| `sender-profiles.health-changed` | `sid`, `linkedin_status`, `linkedin_status_reason` | `linkedin_status_reason` |
| `sender-profiles.limit-reached` | `sid`, `linkedin_account_sid`, `limit_type`, `status`, `cause`, `done_today_count`, `daily_limit`, `hold_till`, `linkedin_quota_hit_till`, `reached_at` | `linkedin_account_sid`, `status`, `cause`, `done_today_count`, `daily_limit`, `hold_till`, `linkedin_quota_hit_till`, `reached_at` |
| `sender-profiles.limit-released` | `sid`, `linkedin_account_sid`, `limit_type`, `status`, `released_via`, `released_at` | `linkedin_account_sid`, `status`, `released_via`, `released_at` |
| `signals.website-visited` | `session_sid`, `site_domain`, `entry_path`, `key_pages`, `forms`, `attribution`, `pageviews_count`, `engaged_seconds`, `person_sid`, `company_sid`, `live` | `person_sid`, `company_sid` |
| `website-sites.broken` | `sid`, `domain`, `verified_at`, `last_hit_at`, `created_by`, `status`, `broken_reason`, `last_check_at` | `verified_at`, `last_hit_at`, `broken_reason`, `last_check_at` |
| `website-sites.recovered` | `sid`, `domain`, `verified_at`, `last_hit_at`, `created_by`, `status` | `verified_at`, `last_hit_at` |
| `webhooks.failed` | `sid`, `target_url`, `reason`, `consecutive_failures`, `last_response_code`, `last_attempted_at`, `disabled_at` | `last_response_code` |

The type of each key, its format and what it means are in the schema of the event.

## How do I verify a webhook signature?

GetSales signs every delivery with the secret it returned once, when the subscription was
created (32 hex characters). The signature is HMAC-SHA256 with that secret over the
timestamp, a dot and the raw request body: `"{t}.{raw_body}"`. To verify:

1. Keep the body exactly as it arrived and check it before you parse it. GetSales writes the
   JSON on one line with every non-ASCII character as a `\u` escape, so parsing the body and
   writing it out again gives different bytes, and the signature stops matching.
2. Split `X-Webhook-Signature` on commas into `t` and one or more `v1` values.
3. Compute the HMAC yourself and compare it with each `v1` in constant time.
4. Refuse the request when `t` is more than 5 minutes away from your clock, which stops an old
   delivery from being replayed.

Both versions below refuse the request outright when the body, the header or the secret is
missing. Never let an empty secret through: anyone can compute an HMAC under an empty key.

Node, with nothing but `node:crypto`:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the request body as received (a Buffer or string), before any JSON parsing.
export function verifyGetSalesSignature(rawBody, header, secret, toleranceSeconds = 300) {
  const isBytes = typeof rawBody === "string" || rawBody instanceof Uint8Array;
  if (!isBytes || !header || !secret) return false;
  const fields = String(header).split(",").map((part) => part.trim().split("="));
  const stamps = fields.filter(([key]) => key === "t").map(([, value]) => value);
  const signatures = fields.filter(([key]) => key === "v1").map(([, value]) => value);
  if (stamps.length !== 1 || !/^\d+$/.test(stamps[0]) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(stamps[0])) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${stamps[0]}.`).update(rawBody).digest();
  return signatures.some((value) => {
    const received = Buffer.from(value ?? "", "hex");
    return received.length === expected.length && timingSafeEqual(received, expected);
  });
}
```

Python, with the standard library:

```python
import hashlib, hmac, time

def verify_getsales_signature(raw_body: bytes, header: str, secret: str, tolerance: int = 300) -> bool:
    if not isinstance(raw_body, (bytes, bytearray)) or not header or not secret:
        return False
    fields = [part.strip().split("=", 1) for part in header.split(",") if "=" in part]
    stamps = [value for key, value in fields if key == "t"]
    signatures = [value for key, value in fields if key == "v1"]
    if len(stamps) != 1 or not (stamps[0].isascii() and stamps[0].isdigit()) or not signatures:
        return False
    if abs(time.time() - int(stamps[0])) > tolerance:
        return False
    expected = hmac.new(secret.encode(), stamps[0].encode() + b"." + bytes(raw_body), hashlib.sha256).hexdigest()
    return any(sig.isascii() and hmac.compare_digest(expected, sig.lower()) for sig in signatures)
```

The package exports the same check as `verifySignature`. It also tells you why a request
failed (`missing_header`, `missing_body`, `malformed_header`, `timestamp_mismatch`,
`no_match` or `stale_timestamp`), accepts a list of secrets and skips an empty one:

```ts
import { verifySignature } from "@getsales/buying-signals";

const result = verifySignature(rawBody, req.headers["x-webhook-signature"], process.env.GETSALES_WEBHOOK_SECRET ?? "", {
  timestampHeader: req.headers["x-webhook-timestamp"],
});
if (!result.ok) console.warn("refused:", result.reason);
```

GetSales waits 30 seconds for an answer and retries one that does not come, so answer first
and do the work after. Any `2xx` counts as delivered. A `3xx` (GetSales follows no redirect),
a `5xx`, a `408`, a `429` or no answer is retried, 5 attempts in all, 1 minute, 5 minutes,
30 minutes and 2 hours apart, and any other `4xx` fails the delivery at once. A `410` or 20
failures in a row switch the subscription off, and GetSales sends `webhooks.failed`. There is
no self-service secret rotation: to replace a secret, delete the subscription and create a new
one.

## How do I forward buying signals to Slack or to a URL I own?

Run the receiver, give it a public https address, subscribe that address, and send a test.

**1. Build and start the receiver.** With Docker, from a checkout of this repository:

```bash
docker build -t buying-signals .
docker run --rm -p 8080:8080 \
  -e GETSALES_WEBHOOK_SECRET="$GETSALES_WEBHOOK_SECRET" \
  -e SLACK_WEBHOOK_URL="$SLACK_WEBHOOK_URL" \
  buying-signals
```

Or with Node 20 or later: `npm install && npm run build`, then `node dist/bin.js serve` with
the same variables set. `SLACK_WEBHOOK_URL` is the incoming webhook URL Slack gives you when
you add one to a channel ([Slack's guide](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)).
The receiver listens on `POST /webhooks/getsales` and answers `GET /healthz`.

**2. Put it on a public https address.** GetSales delivers only to https URLs on a public
host. Any HTTPS front end works: a load balancer, a tunnel or your hosting platform, pointed at
port 8080.

**3. Subscribe.** The `subscribe` command creates the GetSales subscription and prints its
secret, the only time GetSales shows it. Without `--events` it asks for the five default
events:

```bash
export GETSALES_API_KEY="gs_live_..."   # a key allowed to manage webhooks in the workspace
node dist/bin.js subscribe --url "$RECEIVER_URL/webhooks/getsales"
# or: docker run --rm -e GETSALES_API_KEY buying-signals subscribe --url "$RECEIVER_URL/webhooks/getsales"
```

Set `GETSALES_WEBHOOK_SECRET` to the printed secret where the receiver runs. To subscribe by
hand instead, the [guide](https://docs.getsales.io/guides/receive-webhooks) walks through the
`create_webhook` call, and [Authentication](https://docs.getsales.io/authentication) covers the
key.

`--account-sid ub_sp_...` narrows a subscription to one sender profile.
A sender profile is the identity your team sends as, with its LinkedIn account and its mailboxes.
GetSales stamps a sender profile on the events of the sender profile itself and on the
messages, conversations and tasks of its threads, so a narrowed subscription receives those
and nothing else. It never gets a website visit, a table, import or workflow event,
`webhooks.failed` or a task without a thread. With the flag and no
`--events`, the command asks for the four defaults a sender profile carries, all but
`signals.website-visited`. It refuses the flag next to an event outside the `messages`,
`conversations`, `tasks` and `sender-profiles` families.

**4. Send a test.** GetSales posts one signed delivery right away and reports what your
receiver answered. Name a forwarded type to see the whole path end to end:

```bash
node dist/bin.js test wh_hk_... --event signals.website-visited
```

A test delivery carries a synthetic payload under whatever type it names, so it passes
`schemas/envelope.schema.json` and not the schema of that type.
`node dist/bin.js unsubscribe wh_hk_...` deletes the subscription.

**What Slack gets.** One message per event: the line from the table above, the event type, up
to ten of the payload's top-level fields as GetSales sent them, and the delivery identifiers.
The receiver reads no payload field by name, so the message shows what the event carries:
mostly ids, and never the text of a message.

**What your URL gets.** Set `FORWARD_URL` and the receiver posts the delivery body unchanged,
byte for byte, with `X-Webhook-Event` and `X-Webhook-Log-Id`. With `FORWARD_URL_SECRET` set it
also signs the request over those same bytes the way GetSales does, with `X-Webhook-Signature`
and `X-Webhook-Timestamp` under your own secret, so the receiving side verifies it with the
code above. `FORWARD_URL_AUTHORIZATION` is sent as the `Authorization` header, for a URL that
wants a token instead. The receiver changes nothing in a CRM or any other tool by itself: the
code behind the URL decides what each event does there.

**Retries and dead letters.** The receiver answers GetSales with `202` once the signature
checks out, then forwards in the background. A network error, a timeout, `408`, `425`, `429`
or a `5xx` is retried with exponential backoff and jitter, and `Retry-After` is honored.
Any other answer, or the last failed attempt, writes one `dead_letter` line to the log with
the reason, the destination, the event type, the `webhook_log_sid` and, by default, the
envelope. GetSales counts such a delivery as made, since the receiver answered `202`. To send
it again, call `replay_webhook` on the subscription over a window that holds it, with
`statuses: ["success"]` (the delivery log section of the
[guide](https://docs.getsales.io/guides/receive-webhooks)). GetSales sends every stored
envelope of the window again as it was, and the receiver forwards the ones it dead-lettered,
since a dead letter is never counted as a duplicate, and drops the ones it forwarded within the
dedup window. A delivery GetSales sends twice within the dedup window is forwarded once. On
`SIGTERM` the receiver stops taking requests, gives attempts in progress a few seconds, and
dead-letters whatever is still waiting for a retry.

The receiver refuses a missing, malformed, wrong or stale signature with `401`, a body over
`MAX_BODY_BYTES` with `413`, and a signed body that is not an envelope with `400`. When
`MAX_IN_FLIGHT` deliveries are still being forwarded it answers `503` with `Retry-After`, so
GetSales sends the event again later instead of the receiver dropping it.

## How do I configure the receiver?

All settings come from environment variables.

| Variable | Default | What it does |
|---|---|---|
| `GETSALES_WEBHOOK_SECRET` | required | The subscription secret. Several, comma-separated, when more than one subscription delivers here. |
| `SLACK_WEBHOOK_URL` | unset | Slack incoming webhook URL (https). |
| `FORWARD_URL` | unset | Any URL that gets the delivery body unchanged. |
| `FORWARD_EVENTS` | the five defaults | Comma-separated event types to forward, or `all` for the whole catalog. |
| `SLACK_EVENTS`, `FORWARD_URL_EVENTS` | `FORWARD_EVENTS` | The same, for one destination only. |
| `FORWARD_URL_SECRET` | unset | Signs forwarded requests with the GetSales scheme under this secret. |
| `FORWARD_URL_AUTHORIZATION` | unset | Sent as the `Authorization` header to `FORWARD_URL`. |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Where the receiver listens. |
| `WEBHOOK_PATH` | `/webhooks/getsales` | The path GetSales posts to. |
| `SIGNATURE_TOLERANCE_SECONDS` | `300` | Allowed distance between the signed timestamp and the clock. |
| `MAX_BODY_BYTES` | `1048576` | The largest body accepted. |
| `MAX_IN_FLIGHT` | `1000` | Deliveries forwarded at once before new ones get `503`. |
| `FORWARD_MAX_ATTEMPTS` | `5` | Attempts per destination, the first one included. |
| `FORWARD_TIMEOUT_MS` | `10000` | How long one attempt may take. |
| `FORWARD_RETRY_BASE_MS`, `FORWARD_RETRY_MAX_MS` | `1000`, `60000` | The first wait between attempts, and the longest. |
| `DEDUP_WINDOW_SECONDS` | `10800` | How long a forwarded delivery is remembered, to drop a repeat. `0` turns it off. |
| `DEAD_LETTER_INCLUDE_ENVELOPE` | `true` | Whether a `dead_letter` line carries the whole envelope. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs are JSON lines. |

An event name outside the catalog stops the receiver at start-up, with the list of valid names.

## How do I use the schemas and types?

Each event has its own schema, `schemas/<family>/<type>.schema.json`: the envelope with the
payload the contract gives that event. `schemas/envelope.schema.json` takes any delivery, the
test delivery included, with the payload left open. `schemas/catalog.json` lists the families,
their events and the schema files. Any draft 2020-12 validator reads them, for example Ajv:

```js
import Ajv2020 from "ajv/dist/2020.js";
import schema from "@getsales/buying-signals/schemas/signals/signals.website-visited.schema.json" with { type: "json" };

const validate = new Ajv2020().compile(schema);
if (!validate(delivery)) console.log(validate.errors);
```

The TypeScript export gives the event names, the families and a delivery type you can narrow
by `type`, the payload with it:

```ts
import { isEventType, type GetSalesWebhookEvent } from "@getsales/buying-signals";

function handle(event: GetSalesWebhookEvent) {
  switch (event.type) {
    case "messages.received":
      // ids only: look the message up by event.payload.sid for its words
      console.log(event.payload.conversation_sid, event.payload.channel);
      break;
    case "signals.website-visited":
      console.log(event.payload.site_domain, event.payload.person_sid ?? event.payload.company_sid);
      break;
  }
}

const body = JSON.parse(rawBody.toString("utf8"));
if (isEventType(body.type)) handle(body as GetSalesWebhookEvent);
```

`GetSalesWebhookPayloadOf<"tasks.created">` names the payload of one event.

## How do the schemas stay in step with GetSales?

`scripts/build-schemas.mjs` generates the schemas, `schemas/catalog.json` and
`src/generated/catalog.ts` from the GetSales integrations contract (OpenAPI). It reads the
event catalog from the `events` list of the create-webhook request, each event's delivery from
the typed schema the create-webhook delivery callback posts, and the envelope that takes any
delivery from the delivery log's stored request body. It fails when two parts of the contract
disagree: the event lists of the create and update calls, the typed deliveries among themselves
or with the delivery log, or the delivery log's two copies of the envelope.

```bash
node scripts/build-schemas.mjs           # write the generated files
node scripts/build-schemas.mjs --check   # change nothing, exit 1 if a file differs
```

Inside the GetSales monorepo it reads the contract from
`product/openapi/gs.openapi.public`. A standalone clone uses the vendored copy in
`spec/integrations-webhooks.json`, which records its source path and the date it was taken.
CI runs `--check`, so a hand edit to a generated file fails the build.

## Links

- [GetSales](https://getsales.io/)
- [Buying signals in GetSales](https://getsales.io/buying-signals/)
- [GetSales developer docs](https://docs.getsales.io)
- [Receive webhooks, the GetSales guide](https://docs.getsales.io/guides/receive-webhooks)
- [Authentication](https://docs.getsales.io/authentication)

## License

MIT. See [LICENSE](LICENSE).

## Trademarks

GetSales is an independent product and is not affiliated with, endorsed by, or sponsored by LinkedIn Corporation. LinkedIn and the LinkedIn logo are trademarks of LinkedIn Corporation. Use of GetSales is at your own risk and subject to the applicable third-party platform terms.
