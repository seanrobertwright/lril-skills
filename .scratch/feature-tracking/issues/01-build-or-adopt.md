# Build or adopt a local-first event logger?

Labels: wayfinder:research
Status: closed
Assignee: research subagent
Blocked by: none
Map: [Feature Tracking skill](../MAP.md)

## Question

Should the skill generate its own small logger, or wrap an existing SDK? Compare Aptabase (Tauri plugin), self-hosted PostHog, the OpenTelemetry events/logs model, and any other local-first option. For each, establish: does it work offline with a local file, can events be read back raw for analysis, licence and hosting cost, lock-in, Tauri and Electron support, and how it would later carry batch upload and web. End with the facts a build-or-adopt decision needs, not the decision itself.

## Context

Findings: `research/build-or-adopt.md` in the repo root.

## Resolution

Findings are in `research/build-or-adopt.md` in the repo root. Gist:

- **Aptabase** can't write events to a local file. Its Tauri queue lives in memory and is lost when the app quits; its Electron SDK drops events that fail to send. Its SDKs are MIT and its server is AGPL. Its small event body is a good model for a future upload format.
- **Self-hosted PostHog** is too heavy for a small known group (a 16 GB VM, ClickHouse and Kafka) and has no Tauri SDK and no local-file mode.
- **OpenTelemetry**'s log data model is Stable, and a log record with an `EventName` counts as an event. OTLP/HTTP `/v1/logs` is a Stable upload protocol. The JS SDK's logs are still in Development, and its file exporter needs a Collector running locally.
- **tauri-plugin-log and electron-log** can write the file, but they are text loggers whose defaults delete history.
- **A home-grown logger** is estimated at about 300–500 lines: a `track()` call, JSONL that maps onto both the Aptabase and OTel fields, a single writer, rotation that never deletes data, a session id and a consent flag. Most of the risk is in rotation and crash safety.

This ticket gathered facts only. The decision itself moves to [Build our own logger or adopt one?](09-build-or-adopt-decision.md).
