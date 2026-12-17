# Map: Feature Tracking skill

Labels: wayfinder:map

## Destination

A spec for a `feature-tracking` skill in lril-skills, ready to hand to `/to-spec` then `/to-tickets`. It defines the **tracking plan** (format, how features and events are declared), the **event format** (local file mode on desktop, Tauri or Electron, with seams for batch upload and a web adapter), the **instrumentation workflow** (adding tracking calls as a solo developer builds a feature), and the **analysis workflow** (reading events and giving a keep, improve, or cut verdict with evidence).

## Notes

- Domain: feature usage telemetry for apps built by **solo developers**, used by a **known group** of people. The skill is one loop of two halves, instrument and analyse, joined by a shared tracking plan.
- Targets: desktop first (Tauri or Electron), web second. Local file mode first; batch upload to a developer-owned endpoint comes later.
- Skills to consult: `/grilling`, `/domain-modeling` for decisions; `/research` for research tickets; `/prototype` for the report mock; `/writing-great-skills` when shaping the skill itself.
- Tracker: local markdown (no tracker configured). Research findings live in `research/` at the repo root. Tickets are `issues/NN-slug.md`. Blocking uses a `Blocked by:` line, claims use an `Assignee:` line, and resolution is a `## Resolution` section with `Status: closed`.
- Plan, don't do: building the skill happens after this map.

## Decisions so far

<!-- one line per closed ticket -->

- [Where and how do desktop apps write a local event log?](issues/02-desktop-local-storage.md): the per-user log folder from each framework's path API; append-only JSONL with one write per record from a single writer process; existing log plugins are unproven for structured events; an in-app reveal or export is needed.
- [Build or adopt a local-first event logger?](issues/01-build-or-adopt.md): no existing SDK writes a durable local file (Aptabase keeps events in memory, PostHog is too heavy); OTel's log model is Stable and a good field shape; a home-grown logger is estimated at 300–500 lines.

## Not yet specified

- **Feature identity over time.** What happens to tracking and history when a feature is renamed, split, or merged across app versions.
- **Seam shapes.** What the batch-upload seam and the web adapter seam must look like in the event format and logger, without designing them.
- **Qualitative input.** Whether the analysis should take in user feedback notes alongside the event data.

## Out of scope

- **Building the skill.** It starts after the spec.
- **Public-user privacy and consent** (consent screens, privacy policy, anonymisation for unknown users). The target is known groups.
- **Designing the upload endpoint and the web adapter.** Only their seams are in scope.
