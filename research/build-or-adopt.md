# Research: build a small logger or adopt an existing SDK?

Question: should a Claude Code skill that adds feature-usage telemetry to desktop
apps (Tauri v2 or Electron first, web later) generate its own small logger, or
wrap an existing SDK? The app's users are a small, known group. Mode 1 writes
events to a local file that the skill reads later. A later mode batch-uploads to
an endpoint the developer owns.

This note gathers facts for the decision. It does not make the decision.

Sources were read in December 2026. Every factual claim links to the page or
source file it came from. Where a source was silent, the note says so rather than
guessing.

## Summary table

| Option | Writes to a local file offline? | Raw events readable for analysis? | Licence / hosting | Tauri v2 | Electron | Web |
| --- | --- | --- | --- | --- | --- | --- |
| Aptabase SDKs | No. In-memory queue only | Only through the server (CSV export listed on pricing) | SDKs MIT; server AGPL-3.0; cloud free to 20k events/month | Official plugin | Official SDK | Official SDK |
| PostHog (self-hosted hobby) | No local-file mode found in docs | Yes, SQL over `events` via Query API | MIT outside `ee/`; 4 vCPU / 16 GB VM; unsupported | No first-party SDK listed | Listed | Yes |
| OpenTelemetry logs/events | Not from the JS SDK directly; the Collector's file exporter writes OTLP JSON lines | Yes, OTLP JSON lines, and a receiver reads them back | Licence not checked here; you run your own collector/backend | No first-party SDK | Node SDK (logs in Development) | Browser support experimental |
| Plain log plugins (tauri-plugin-log, electron-log) | Yes, that is their job | Yes, but text format by default | Tauri plugin is official; electron-log MIT | Official plugin | electron-log | n/a |
| Build our own | Yes, by design | Yes, by design (JSON Lines) | Ours | Write it | Write it | Write it |

The OpenTelemetry licence was not checked from a fetched page for this note.
Check it before relying on it.

## Aptabase

### What it is

- Privacy-first product analytics. It says it collects "minimal usage data
  without using unique identifiers" and focuses on sessions
  ([aptabase/aptabase README](https://github.com/aptabase/aptabase)).
- Official SDKs include Tauri, Electron and web apps, among others
  ([aptabase/aptabase README](https://github.com/aptabase/aptabase)).

### Tauri v2 plugin

- MIT licence ([tauri-plugin-aptabase](https://github.com/aptabase/tauri-plugin-aptabase)).
- Events queue in memory and are sent in the background. The flush interval is
  60 s in release and 2 s in debug, and `flush_interval` changes it. Each request
  carries up to 25 events
  ([tauri-plugin-aptabase README](https://github.com/aptabase/tauri-plugin-aptabase)).
- Offline: on a network error, timeout or 5xx, events stay queued for the next
  flush. A 4xx drops them. "The queue isn't saved to disk," so events are lost if
  the app quits while offline
  ([tauri-plugin-aptabase README](https://github.com/aptabase/tauri-plugin-aptabase)).
- Custom property values must be strings or numbers
  ([tauri-plugin-aptabase README](https://github.com/aptabase/tauri-plugin-aptabase)).
- `InitOptions` has two fields, `host` and `flush_interval`
  ([src/lib.rs](https://raw.githubusercontent.com/aptabase/tauri-plugin-aptabase/main/src/lib.rs)).
- The app key's region picks the base URL: `US` and `EU` map to Aptabase cloud,
  `DEV` maps to `http://localhost:3000`, and `SH` (self-hosted) uses the `host`
  option. Without `host`, an `SH` key disables tracking. Events go to
  `{base}/api/v0/events`
  ([src/config.rs](https://raw.githubusercontent.com/aptabase/tauri-plugin-aptabase/main/src/config.rs)).
- Each event body carries `timestamp` (RFC 3339 UTC), `sessionId`, `eventName`,
  `systemProps` (`isDebug`, `osName`, `osVersion`, `locale`, `engineName`,
  `engineVersion`, `appVersion`, `sdkVersion`) and `props`. A session times out
  after 4 hours of inactivity
  ([src/client.rs](https://raw.githubusercontent.com/aptabase/tauri-plugin-aptabase/main/src/client.rs)).
- No local-file output is documented
  ([tauri-plugin-aptabase README](https://github.com/aptabase/tauri-plugin-aptabase)).

### Electron SDK

- MIT licence. Call `initialize` in the main process before `app.whenReady()`.
  `trackEvent` is importable from `@aptabase/electron/main` and
  `@aptabase/electron/renderer`
  ([aptabase-electron README](https://github.com/aptabase/aptabase-electron)).
- The only option is `host`, which is required for `SH` keys. The SDK sends one
  HTTP request per event to `{base}/api/v0/event`, with no batching. On a network
  error it logs and drops the event. There is no retry queue and no disk
  persistence. Events tracked before initialisation are buffered in memory
  ([src/main.ts](https://raw.githubusercontent.com/aptabase/aptabase-electron/main/src/main.ts)).
- The repository's Releases section is empty
  ([aptabase-electron](https://github.com/aptabase/aptabase-electron)).

### Web SDK

- Package `@aptabase/web`
  ([packages/web README](https://raw.githubusercontent.com/aptabase/aptabase-js/main/packages/web/README.md)).
- `init` accepts an `apiUrl` override. Each `trackEvent` sends one request.
  No queue or retry is visible in the entry file
  ([packages/web/src/index.ts](https://raw.githubusercontent.com/aptabase/aptabase-js/main/packages/web/src/index.ts)).

### Hosting, cost and data access

- Server licence: AGPL-3.0
  ([LICENSE](https://raw.githubusercontent.com/aptabase/aptabase/main/LICENSE)).
  Self-hosting is free of licence cost, but you maintain it
  ([aptabase/aptabase README](https://github.com/aptabase/aptabase)).
- Self-hosting runs on Docker Compose and includes ClickHouse. It serves on
  `http://localhost:8000` by default. The guide states no minimum hardware
  ([aptabase/self-hosting](https://github.com/aptabase/self-hosting)).
- Cloud pricing: free up to 20,000 events a month, then $10 a month for 200,000.
  There are no overage fees; analytics pause at the limit. "Export to CSV" is
  listed on every plan, but the page does not say whether it exports raw events
  ([aptabase.com/pricing](https://aptabase.com/pricing)).
- The README does not document a raw-event query API
  ([aptabase/aptabase README](https://github.com/aptabase/aptabase)).

### Fit for Mode 1 (local file)

None of the three SDKs writes to a local file. The Tauri plugin keeps events in
memory across failed flushes. Electron and web send one request per event and
drop it on failure (sources above). Mode 1 would need a separate file writer
anyway, so adopting Aptabase would mean using it only for the later upload mode.

### Lock-in

The event shape is small and visible in the SDK source. A self-hosted server is
reachable through the `host` option. A future own-endpoint mode could accept the
same body as `/api/v0/events`, which would make the Aptabase SDK one possible
uploader (see `src/config.rs` and `src/client.rs` above).

## PostHog (self-hosted)

- The hobby deployment runs on one Linux VM, about 4 vCPU, 16 GB RAM and over
  30 GB of storage. It needs a domain name. Containers include ClickHouse, Kafka,
  ZooKeeper, Redis, Postgres, MinIO and Caddy. Self-hosted instances are
  "officially unsupported." The docs suggest PostHog Cloud above about 300k
  events. Cloud's free tier covers 1M events a month
  ([posthog.com/docs/self-host](https://posthog.com/docs/self-host)).
- Licence: MIT for content outside `ee/`. The `ee/` directory has its own licence
  ([PostHog LICENSE](https://raw.githubusercontent.com/PostHog/posthog/master/LICENSE)).
  The self-host docs call the Docker Compose deployment MIT
  ([posthog.com/docs/self-host](https://posthog.com/docs/self-host)).
- Raw events are queryable with SQL (HogQL) through
  `POST /api/projects/:project_id/query`, for example
  `SELECT event, COUNT() FROM events GROUP BY event`
  ([posthog.com/docs/sql](https://posthog.com/docs/sql)).
- SDKs: the library index lists Electron, JavaScript web, Node.js and Rust. No
  Tauri SDK appears in the part of the page that was read
  ([posthog.com/docs/libraries](https://posthog.com/docs/libraries)).
- `posthog-node` queues and batches events. You must call `shutdown()` before
  process exit or the last events may be lost
  ([posthog.com/docs/libraries/node](https://posthog.com/docs/libraries/node)).
- `posthog-js` persistence modes are `localStorage+cookie` (default), `cookie`,
  `localStorage`, `sessionStorage` and `memory`. They store identity, session and
  flag state. The page does not say that unsent events are persisted
  ([persistence docs](https://posthog.com/docs/libraries/js/persistence)).
- Electron apps that block remote code loading may need pre-bundled extensions
  ([posthog.com/docs/libraries/js](https://posthog.com/docs/libraries/js)).

Fit for Mode 1: none of the pages read documents a local-file mode. The 16 GB VM
needed for self-hosting is heavy for a small, known user group. PostHog fits only
as a possible later upload target.

## OpenTelemetry events and logs

- The log data model is Stable. A log record has `Timestamp`, `ObservedTimestamp`,
  `SeverityNumber`, `Body`, `Attributes`, `EventName`, `Resource` and trace
  context. A record with a non-empty `EventName` is an Event
  ([logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)).
- The event semantic conventions are in Development. An event "MUST have an event
  name that uniquely identifies the event structure," and names must not hold
  dynamic values
  ([semconv: events](https://opentelemetry.io/docs/specs/semconv/general/events/)).
- Direction of travel: "New code should write events as logs," and "events are
  logs with names," emitted through the Logs API
  ([blog: deprecating span events](https://opentelemetry.io/blog/2026/deprecating-span-events/)).
  The old standalone Event API spec page now returns 404
  ([event-api page](https://opentelemetry.io/docs/specs/otel/logs/event-api)).
- In the JavaScript SDK, traces and metrics are Stable, logs are Development, and
  browser instrumentation is experimental
  ([OTel JS](https://opentelemetry.io/docs/languages/js/)).
- No first-party SDK for Tauri was found. A Rust app could use the Rust SDK, but
  that was not researched here.
- Local file: the Collector's file exporter is alpha for logs. By default it
  writes newline-delimited OTLP JSON, one line per batch. It supports size-based
  rotation and optional zstd. The OTLP JSON File receiver reads uncompressed
  newline-delimited OTLP JSON back
  ([fileexporter README](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/exporter/fileexporter)).
  This means running a Collector process on the user's machine, or writing the
  same OTLP JSON shape from the app.
- Batch upload: OTLP/HTTP sends logs to `/v1/logs` on port 4318 as protobuf or
  JSON. The protocol is Stable for logs. Clients retry 408, 429, 502, 503 and 504
  with exponential backoff, jitter and `Retry-After`, and must not retry other
  4xx or 5xx codes
  ([OTLP spec](https://opentelemetry.io/docs/specs/otlp/)).

Fit: OTel gives a vendor-neutral record shape and a standard upload protocol,
with no hosting cost of its own. The JS logs SDK is still in Development, and
writing a file needs either a Collector or our own writer. A home-grown logger
could still emit records in the OTel log data model, which keeps the option open.

## Other local-first options

### tauri-plugin-log (official, Tauri v2)

- Targets: Stdout, Stderr, Webview, `LogDir` and `Folder`. It has a
  `max_file_size` limit and a `KeepAll` rotation strategy. Its JS API covers
  `trace`, `debug`, `info`, `warn` and `error`. The default format is plain text,
  `DATE[TARGET][LEVEL] MESSAGE`. A `format` closure can be overridden, but the
  docs show no JSON example. It logs in UTC by default. The default directory is
  `{FOLDERID_LocalAppData}/{bundleIdentifier}/logs` on Windows, with equivalents
  on macOS and Linux. It needs the `log:default` permission
  ([Tauri logging plugin](https://v2.tauri.app/plugin/logging/)).

### electron-log

- MIT licence. The file transport defaults to `~/.config/{app name}/logs/main.log` on Linux, with equivalents
  on macOS and Windows, and `resolvePathFn` changes it. Renderer logs reach the main process
  over IPC. A remote transport POSTs JSON to a URL you set
  ([electron-log README](https://github.com/megahertz/electron-log)).
- File transport defaults: `maxSize` is 1 MB, and on rotation `archiveLogFn`
  renames the file to `{name}.old{ext}`. `format` can be a function, `sync` is
  true, and files are opened with append flag `a`
  ([file transport docs](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md)).

Fit: both are general-purpose log writers, not event APIs. Either could serve as
the file sink under a thin `track(name, props)` wrapper that writes one JSON
object per line. Their defaults keep one file plus one `.old` file for
electron-log, or delete the file at the size limit for the Tauri plugin. So a
telemetry log must change those defaults or it will lose history.

## If we build our own: what a minimal logger needs

These are estimates drawn from the facts above, not measurements.

1. **API:** `track(name, props?)`, with `props` limited to string, number or
   boolean values. Aptabase limits values to strings and numbers
   ([tauri-plugin-aptabase README](https://github.com/aptabase/tauri-plugin-aptabase)).
   Event names must be static, with dynamic values kept in props
   ([semconv: events](https://opentelemetry.io/docs/specs/semconv/general/events/)).
2. **Record shape:** one JSON object per line. Fields: `ts` (UTC RFC 3339),
   `name`, `props`, `sessionId`, `appVersion`, `os`, `schema` version, and a
   per-install random id if the known-user model wants one. This mirrors
   Aptabase's body
   ([src/client.rs](https://raw.githubusercontent.com/aptabase/tauri-plugin-aptabase/main/src/client.rs))
   and maps one-to-one onto OTel `Timestamp` / `EventName` / `Attributes` /
   `Resource`
   ([logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)).
3. **Where to write:** the platform log directory. For Tauri, that is the
   `LogDir` paths above
   ([Tauri logging plugin](https://v2.tauri.app/plugin/logging/)). For Electron,
   use `app.getPath('logs')` or `userData`
   ([Electron app API](https://www.electronjs.org/docs/latest/api/app)).
4. **Writer:** append-only and owned by one process. For Electron, that is main,
   with the renderer sending over IPC, the same pattern electron-log uses
   ([electron-log README](https://github.com/megahertz/electron-log)). For Tauri,
   that is Rust, with the webview calling a command. Rotate by size or day and
   keep every file until it is uploaded or analysed. Tolerate a torn last line on
   crash: the reader skips lines that fail to parse.
5. **Session:** a new id after a period of inactivity. Aptabase uses 4 hours
   ([src/client.rs](https://raw.githubusercontent.com/aptabase/tauri-plugin-aptabase/main/src/client.rs)).
6. **Consent and off switch:** a flag checked before each write.
7. **Later batch upload:** read closed files, POST them in chunks, and delete or
   mark a file only after a 2xx. Follow OTLP's retry rules
   ([OTLP spec](https://opentelemetry.io/docs/specs/otlp/)). Give the client a
   timeout and disable redirects. The body can be our JSON Lines, OTLP JSON, or
   Aptabase's event body (all cited above).
8. **Web target:** no file system, so buffer in browser storage and flush on
   `visibilitychange` to hidden with `navigator.sendBeacon`. It returns false if
   it cannot queue, and the limit is 64 KiB of queued data. For larger payloads,
   use `fetch` with `keepalive`
   ([MDN sendBeacon](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon)).
9. **Analysis side (the skill):** parse JSON Lines, skip bad lines, and group by
   name, session and version.

Rough size, as an estimate: a TypeScript core (API, record, session, consent) of
about 100 to 200 lines. Add a Rust or Electron-main file sink with rotation of
about 100 to 200 lines per platform, and an uploader of about 100 lines. Most of
the risk is in rotation, crash safety and the IPC boundary, not in the API.

## Open questions not settled by the sources read

- Whether Aptabase's "Export to CSV" gives raw, event-level rows.
- Whether `posthog-js` persists unsent events while offline. The pages read do
  not say.
- The exact licence of the OpenTelemetry JS SDK and Collector, which was not
  fetched here.
- Whether the Aptabase Electron SDK is actively released. The GitHub Releases
  section is empty, but npm was not checked.
