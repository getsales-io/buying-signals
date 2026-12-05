# Changelog

## 2.0.0 (2026-12-05)

From this day the GetSales public API counts money in US dollars: every field that counted credits of $0.05 moved to a field named for its unit, `_usd`. The schemas and the TypeScript types follow the contract of that day, with the events the catalog gained and lost since 1.0.0.

Breaking:

- `playtable-runs.cancelled` carries `spent_usd`, what the run had spent before it stopped, in US dollars, in place of `spent_credits`.
- `agents.mode-changed` left the catalog with the AI SDR's modes, and its schema with it.

Added:

- The `linkedin-connection-requests` family: `linkedin-connection-requests.sent` and `linkedin-connection-requests.accepted`.
- `sender-profiles.limit-reached` and `sender-profiles.limit-released`. They are the sender profile's own events, so a subscription narrowed to it receives them.
- `messages.sent`, `messages.received` and `messages.bounced` carry the thread's `person_sid` and `sender_profile_sid`.

## 1.0.0 (2026-11-08)

The first release.
