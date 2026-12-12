# SCORM Technical Reference

Research compiled 2026-08-03 from ADL, scorm.com/Rustici, and pipwerks sources. This is the standards grounding for the ppt-to-scorm skill.

## 1. SCORM 1.2 (released 2001; still the most universally supported version)

### Package structure (PIF)
- Delivery format is the **Package Interchange File (PIF)** — a plain ZIP. **`imsmanifest.xml` must sit at the root of the ZIP**, not inside a subfolder (the #1 import failure: zipping the containing folder instead of its contents).
- Conformant packages should also carry the controlling schema files at the root: `imsmanifest.xml`, `adlcp_rootv1p2.xsd`, `imscp_rootv1p1p2.xsd`, `ims_xml.xsd`, `imsmd_rootv1p2p1.xsd`. Most LMSs don't enforce their presence, but the ADL Conformance Test Suite does.
- All content files (HTML, JS, media) are referenced relatively from the manifest.

### CAM (Content Aggregation Model)
The manifest has three parts:
- `<metadata>` — `<schema>ADL SCORM</schema>`, `<schemaversion>1.2</schemaversion>` (plus optional LOM metadata, inline or referenced).
- `<organizations default="ORG-ID">` → one or more `<organization>` → nested `<item identifier=... identifierref=...>` tree. Leaf items must reference a resource; non-leaf items are pure containers (folders in the LMS table of contents).
- `<resources>` → `<resource identifier=... type="webcontent" adlcp:scormtype="sco|asset" href="launch.html">` with child `<file href=.../>` entries for every physical file and optional `<dependency identifierref=.../>`.
- Namespaces: default `xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"`, `xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"`.
- **SCO vs asset**: a SCO (`adlcp:scormtype="sco"`) is launchable and must communicate with the LMS API; an asset (`"asset"`) is static content with no API contract. Only items referencing SCO resources are tracked.
- Item-level ADL extensions: `<adlcp:masteryscore>` (0–100; drives LMS pass/fail override), `<adlcp:datafromlms>` (surfaced as `cmi.launch_data`), `<adlcp:maxtimeallowed>`, `<adlcp:timelimitaction>`, `<adlcp:prerequisites>` (AICC-script prerequisites — optional and rarely implemented by LMSs). Mastery score must be set per `<item>`; it is not inherited.

### RTE — JavaScript API
- The LMS exposes a JS object named **`API`** on a window that is an ancestor (parent chain) of the SCO's window or of its `window.opener` chain. Content runs the standard ADL discovery algorithm: walk `window.parent` upward until `API` is found or the top window is reached; if not found, repeat from `window.opener`. (SCORM 2004 uses the same algorithm for `API_1484_11`.)
- Eight functions, all taking/returning strings; the no-arg calls require an **empty-string argument** (`LMSInitialize("")`):
  - `LMSInitialize("")` — must be first call; returns `"true"`/`"false"`.
  - `LMSFinish("")` — mandatory session end; best practice is to also wire it to unload handlers (missing this is a classic cause of lost tracking).
  - `LMSGetValue(element)`, `LMSSetValue(element, value)`, `LMSCommit("")` (persistence hint — no guaranteed semantics; don't spam it).
  - `LMSGetLastError()`, `LMSGetErrorString(code)`, `LMSGetDiagnostic(code)`. Key codes: `0` no error, `101` general exception, `201` invalid argument, `301` not initialized, `401` undefined element, `403` read-only, `404` write-only, `405` data type mismatch.

### CMI data model (exact names)
- `cmi.core.student_id` (RO), `cmi.core.student_name` (RO, "Last, First"), `cmi.core.lesson_location` (RW, CMIString255 — bookmark), `cmi.core.credit` (RO: `credit`/`no-credit`), `cmi.core.entry` (RO: `ab-initio`, `resume`, `""`), `cmi.core.lesson_mode` (RO: `browse`/`normal`/`review`).
- **`cmi.core.lesson_status`** (RW) — single conflated status, vocabulary: `passed`, `completed`, `failed`, `incomplete`, `browsed`, `not attempted`. Spec quirk: if the SCO never sets it, the LMS is supposed to set `completed` on exit; if a mastery score exists and a raw score was reported, the LMS may override to `passed`/`failed`.
- **`cmi.core.score.raw`**, `cmi.core.score.min`, `cmi.core.score.max` — CMIDecimal, normatively **0–100** for raw (strict LMSs reject out-of-range with 405). No scaled score exists in 1.2.
- **`cmi.core.session_time`** (WO) — CMITimespan format **`HHHH:MM:SS.SS`** (e.g. `0000:12:30.5`); LMS accumulates into `cmi.core.total_time` (RO).
- `cmi.core.exit` (WO): `time-out`, `suspend`, `logout`, `""`. Set `suspend` to get `entry=resume` next launch.
- **`cmi.suspend_data`** (RW) — CMIString4096: **4,096-character limit** for resume state. `cmi.launch_data` (RO, from `adlcp:datafromlms`).
- `cmi.objectives.n.id`, `cmi.objectives.n.score.raw/min/max`, `cmi.objectives.n.status` (same vocab as lesson_status); `cmi.objectives._count`.
- `cmi.interactions.n.id`, `.time`, `.type` (`true-false`, `choice`, `fill-in`, `matching`, `performance`, `sequencing`, `likert`, `numeric`), `.correct_responses.n.pattern`, `.weighting`, `.student_response`, `.result` (`correct`/`wrong`/`unanticipated`/`neutral`/decimal), `.latency`. **Interactions are write-only in 1.2** (journaling model — you cannot read them back).
- `_children`/`_count` meta-elements; optional groups (`cmi.comments`, `cmi.student_data.mastery_score`, `cmi.student_preference.*`) — support varies, so probe with `_children`.

### Known limitations
Single conflated status (can't express "completed but failed"), 4,096-char suspend_data, no scaled score, write-only interactions, no real sequencing (prerequisites optional/rarely implemented), vague Commit semantics, and inconsistent LMS behavior around mastery-score overrides.

## 2. SCORM 2004 (2nd/3rd/4th Editions)

### Differences from 1.2
- API object is **`API_1484_11`**; functions drop the LMS prefix: `Initialize("")`, `Terminate("")` (replaces LMSFinish), `GetValue`, `SetValue`, `Commit("")`, `GetLastError`, `GetErrorString`, `GetDiagnostic`. Richer error space (e.g. `112` already initialized, `122` retrieve-before-init, `132`/`133` store/terminate ordering, `301` general get failure, `351` general set failure, `406` type mismatch).
- **Status split**: `cmi.completion_status` (`completed`, `incomplete`, `not attempted`, `unknown`) and `cmi.success_status` (`passed`, `failed`, `unknown`) — independent axes; also `cmi.progress_measure` (real 0..1) and manifest `<adlcp:completionThreshold>`.
- **`cmi.score.scaled`** — real in **−1..1** (this drives success rollup), plus `cmi.score.raw/min/max` (now unbounded reals).
- **`cmi.session_time`** is an **ISO 8601 duration** (`PT1H30M5S`), not `HH:MM:SS`. `cmi.total_time` RO.
- `cmi.exit` adds `normal`; renames: `cmi.learner_id`, `cmi.learner_name` replace `cmi.core.*`; `cmi.location` replaces `cmi.core.lesson_location` (SPM 1000).
- **`cmi.suspend_data`** SPM: **4,000 chars in 2nd Edition; raised to 64,000 in 3rd Edition** (and kept in 4th). SPM = "smallest permitted maximum": LMSs must support at least that many chars.
- Interactions are **read/write**, add `.type` value `long-fill-in` and `other`, `.learner_response` (replaces student_response), `.description`, `.timestamp` (replaces `.time`), and typed correct_responses patterns. Objectives add `cmi.objectives.n.success_status`, `.completion_status`, `.progress_measure`, `.score.scaled`, `.description`.
- Navigation data model: **`adl.nav.request`** (`continue`, `previous`, `choice`/`jump` with `{target=<itemID>}`, `exit`, `exitAll`, `abandon`, `abandonAll`, `suspendAll`) and read-only `adl.nav.request_valid.continue` etc. `jump` is **4th Edition only**.
- 4th Edition also adds **shared data buckets**: manifest `<adlcp:data><adlcp:map targetID=.../></adlcp:data>` surfaced as `adl.data.n.id`/`adl.data.n.store`, letting SCOs share state.

### Sequencing & Navigation (IMS SS)
Manifest-driven: `<imsss:sequencing>` on items/organization defines control modes (`choice`, `flow`, `forwardOnly`), `<imsss:sequencingRules>` (pre/post/exit condition rules), `<imsss:limitConditions>` (attempt limits), `<imsss:rollupRules>`, and `<imsss:objectives>` with `<imsss:mapInfo>` to read/write **global objectives** across SCOs. The LMS maintains an activity tree and processes navigation requests through the sequencing loop. In practice this is SCORM 2004's most notorious feature: complex, inconsistently implemented across LMSs, and many authoring tools emit only trivial sequencing. Real-world practice: enforce navigation inside the player, keep manifest sequencing trivial.

### Edition support in the wild
- 1st Edition (2004): broken, never adopt. 2nd Edition (2004): first usable. **3rd Edition (2006): the most widely supported 2004 edition** — the safe generic 2004 target. 4th Edition (2009): best spec, but LMS support is spotty. Overall market reality: **SCORM 1.2 remains the lowest-common-denominator default**; Workday reportedly recommends 2004 4th Edition (see workday-learning.md).
- Manifest namespaces change for 2004: default `http://www.imsglobal.org/xsd/imscp_v1p1`, plus `adlcp` = `http://www.adlnet.org/xsd/adlcp_v1p3`, `adlseq_v1p3`, `adlnav_v1p3`, `imsss` = `http://www.imsglobal.org/xsd/imsss`; `<schemaversion>` is e.g. `2004 3rd Edition` / `2004 4th Edition`; `adlcp:scormtype` becomes `adlcp:scormType` (capital T). `adlcp:masteryscore` is replaced by `<imsss:minNormalizedMeasure>` inside a primary objective with `satisfiedByMeasure="true"`.

## 3. Manifest checklist
1. `imsmanifest.xml` at ZIP root; well-formed XML; correct namespaces + `xsi:schemaLocation`.
2. Version-appropriate XSDs included at root (1.2 set: `imscp_rootv1p1p2.xsd`, `adlcp_rootv1p2.xsd`, `ims_xml.xsd`, `imsmd_rootv1p2p1.xsd`; 2004: `imscp_v1p1.xsd`, `adlcp_v1p3.xsd`, `adlseq_v1p3.xsd`, `adlnav_v1p3.xsd`, `imsss_v1p0.xsd` + LOM xsds).
3. `<organizations default>` points at a real `<organization identifier>`; every leaf `<item identifierref>` resolves to a `<resource identifier>`; all identifiers unique.
4. Each SCO resource: `type="webcontent"`, `adlcp:scormtype="sco"` (1.2) / `adlcp:scormType="sco"` (2004), `href` to launch file; every referenced file listed in `<file>` elements and physically present.
5. Mastery: `<adlcp:masteryscore>` per item (1.2) vs `imsss` objective `minNormalizedMeasure` (2004).

## 4. Practical conformance gotchas
- **ADL CTS** (official suites for 1.2, 2004 3rd Ed, 2004 4th Ed; 4th-ed suite on GitHub `adlnet/SCORM-2004-4ed-Test-Suite`) validates: manifest schema conformance, file inventory, SCO API call ordering (Initialize before anything, no calls after Terminate), data-model vocabulary/type/range correctness, and read-only/write-only enforcement.
- **SCORM Cloud** (Rustici) is the de facto industry test bench — its debug log shows every API call; it is what most vendors mean by "SCORM conformant."
- Frequent **import failures**: manifest not at ZIP root; malformed XML (unescaped `&`, BOM issues); wrong/missing namespaces or `schemaversion`; `identifierref` pointing at nothing; files referenced but missing; >2 GB or path-length/zip-encoding oddities.
- Frequent **"completion never reported"** causes: SCO never sets `cmi.core.lesson_status` (1.2) or sets only one of `completion_status`/`success_status` (2004) while the LMS requires both; relying on score alone; `LMSFinish`/`Terminate` never called because the user closes the window (no unload handler — use `pagehide`/`visibilitychange`, not just `beforeunload`) or the content lost the API (cross-domain frame, popup blocker); `cmi.exit` not set to `suspend`/`suspendAll` so the LMS starts a fresh attempt and discards `suspend_data`; suspend_data over the limit silently truncated → resume corrupts; wrong `session_time` format (ISO 8601 vs `HHHH:MM:SS.SS`) rejected with a 405; setting status *after* Terminate; mastery-score override flipping an authored `completed` to `failed`.

## 5. Successors (context only)
- **xAPI (Tin Can, 2013; now IEEE 9274.1.1)** — a pure *tracking* spec, not a packaging/launch spec. Content POSTs JSON statements (`actor–verb–object`) to a Learning Record Store over REST. No defined launch mechanism, no standardized completion semantics. Matters when you need tracking beyond the LMS sandbox. No evidence Workday accepts xAPI package uploads.
- **cmi5 (ADL/AICC, 2016)** — "xAPI with rules": course package (`cmi5.xml`, Assignable Units instead of SCOs), LMS-controlled launch handshake, defined session verbs, per-AU `moveOn` completion criteria — stored as xAPI statements in an LRS. LMS support still far behind SCORM 1.2's ubiquity; not relevant for Workday today.

## Sources
- https://scorm.com/scorm-explained/technical-scorm/run-time/run-time-reference/
- https://scorm.com/scorm-explained/technical-scorm/run-time/
- https://scorm.com/scorm-explained/technical-scorm/content-packaging/
- https://scorm.com/blog/scorm-2004-4th-edition/
- https://scorm.com/blog/scorm-2004-completion/
- https://scorm.com/scorm-explained/business-of-scorm/scorm-versions/
- https://scorm.com/scorm-explained/business-of-scorm/comparing-scorm-1-2-and-scorm-2004/
- https://github.com/adlnet/SCORM-2004-4ed-Test-Suite
- https://rusticisoftware.com/resources/test-scorm/
- https://xapi.com/cmi5/comparison-of-scorm-xapi-and-cmi5/
- https://github.com/pipwerks/SCORM-Manifests/blob/master/SCORM%201.2%20Manifest/imsmanifest.xml
- https://support.learnupon.com/hc/en-us/articles/360004744477-SCORM-content-troubleshooting-errors
