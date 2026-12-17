# Build our own logger or adopt one?

Labels: wayfinder:grilling
Status: open
Assignee: unassigned
Blocked by: none
Map: [Feature Tracking skill](../MAP.md)

## Question

Given the research in [Build or adopt a local-first event logger?](01-build-or-adopt.md) and [Where and how do desktop apps write a local event log?](02-desktop-local-storage.md), decide: does the skill generate a small home-grown logger (JSONL whose fields map onto OpenTelemetry log records and the Aptabase event body), wrap an existing plugin such as tauri-plugin-log or electron-log as the file writer, or adopt an SDK? If a plugin is chosen as the writer, a quick prototype must first prove it can emit clean JSONL without deleting history.
