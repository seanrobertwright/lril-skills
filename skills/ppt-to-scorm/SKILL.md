---
name: ppt-to-scorm
description: Convert a PowerPoint deck (.pptx) into a SCORM package for Workday Learning. Use when the user wants to turn a presentation into LMS training content, mentions SCORM, Workday Learning courses, e-learning packaging, or converting training decks.
---

# ppt-to-scorm

Converts a .pptx into a single-SCO SCORM package (1.2 or 2004 4th Edition) with a
themeable HTML5 player, optimized for Workday Learning. Requires desktop
PowerPoint (COM automation), Python with `lxml` + `pywin32`, and `ffmpeg` on PATH.

Background references (read when relevant): `references/scorm-standards.md`,
`references/workday-learning.md`, `references/conversion-pipeline.md`. Design
decisions: `DESIGN.md`. All script paths below are relative to this skill's root.

## Workflow: analyze → propose → approve → build

### 1. Analyze
Create a course workdir (suggested: `courses/<short-name>/` next to the deck or
where the user prefers), then:

```
python scripts/analyze_pptx.py "<deck.pptx>" -o <workdir>/analysis.json
```

Legacy `.ppt` is rejected — ask the user to Save As .pptx first. Surface any
warnings (e.g. linked non-embedded video) to the user immediately.

### 2. Propose a course plan
Read `analysis.json` and present a concise plan for approval. Include:

- **Per-slide rendering table**: slide #, title, PNG vs MP4 (MP4 when
  `needs_video` — animation or embedded video), narration present or silent.
- **Silent slides**: if some/all slides lack narration, ask: leave silent
  (manual advance) or other handling. (Per DESIGN.md this is asked per course.)
- **Quiz**: ask if this course needs one. If yes, draft questions from slide
  text + speaker notes (aim for clear, unambiguous questions covering the key
  points; types: `choice`, `multiple`, `true-false`) and show them for
  editing/approval. Default passing score 80%.
- **Completion rule**: quiz present → `"quiz"` (pass drives completion);
  otherwise `"slides"` at 90% viewed. Never propose 100% (Workday bug). The
  player rounds the required slide count up but never requires every slide on
  a deck of 2+ slides (90% of 9 slides means 8).
- **Navigation**: ask free vs locked (compliance courses are usually locked).
- **SCORM version**: default `"2004"` (4th Edition — Workday's recommendation);
  `"1.2"` only if the user has a reason.
- **Course title + identifier**: identifier is kebab-case ASCII, unique per
  course (e.g. `forklift-safety-2026`) — it prefixes SCORM interaction IDs,
  and reusing one across different courses corrupts Workday quiz reports.

Wait for the user to approve/adjust the plan before building.

### 3. Build assets

```
python scripts/render_slides.py "<deck.pptx>" -o <workdir>/assets/slides --analysis <workdir>/analysis.json
python scripts/extract_media.py "<deck.pptx>" --analysis <workdir>/analysis.json -o <workdir>/assets/audio
```

`render_slides.py` opens PowerPoint (visible-less COM); PNG per slide, MP4 for
`needs_video` slides via CreateVideo (can take a minute per video slide).

### 4. Write course.json
Write `<workdir>/course.json` from the approved plan:

```json
{
  "meta": { "title": "...", "identifier": "forklift-safety-2026", "scormVersion": "2004", "language": "en" },
  "completion": { "rule": "quiz" | "slides", "slidesViewedPercent": 90 },
  "navigation": "free" | "locked",
  "audio": { "autoAdvance": true },
  "slides": [
    { "index": 1, "title": "...", "type": "image", "media": "assets/slides/slide001.png",
      "audio": "assets/audio/slide001.mp3" },
    { "index": 3, "title": "...", "type": "video", "media": "assets/slides/slide003.mp4",
      "audio": null }
  ],
  "quiz": {
    "enabled": true, "title": "Knowledge Check", "passingScore": 80,
    "questions": [
      { "id": "q1", "type": "choice", "text": "...", "options": ["...", "..."], "correct": [1] },
      { "id": "q2", "type": "true-false", "text": "...", "correct": [0] },
      { "id": "q3", "type": "multiple", "text": "...", "options": ["a","b","c"], "correct": [0, 2] }
    ]
  }
}
```

Notes: `quiz` may be `null`. For `true-false`, `correct: [0]` = True, `[1]` =
False. `media`/`audio` paths are package-relative (`assets/...`). Slide audio
must be `null` for video slides (narration is baked into the MP4).

### 5. Package and preview

```
python scripts/build_package.py <workdir>
python scripts/preview.py <workdir>/package
```

`build_package.py` validates the spec, stages the player + assets + manifest in
`<workdir>/package/`, and zips `<workdir>/<identifier>.zip` with
`imsmanifest.xml` at the zip root. It warns over 500 MB and fails over
Workday's 4 GB limit, deleting the zip so it cannot be uploaded by mistake.

The preview serves a fake LMS at `http://localhost:8765/preview` — walk the
course, watch the SCORM call log, reload to test resume, use *Reset attempt*
between test runs. Encourage the user to click through before uploading.

### 6. Generate the per-course docs
Fill `templates/docs/workday-upload-guide.md.tmpl` and
`templates/docs/test-checklist.md.tmpl` (replace `{placeholders}` with course
values) and write them into the workdir as `upload-guide.md` and
`test-checklist.md`.

### 7. Suggest SCORM Cloud verification
Remind the user to upload the zip to their SCORM Cloud account (same Rustici
engine Workday is believed to use) and run the test checklist before Workday.

## Workday rules already baked into the player (do not undo)
- Quiz results (interactions + score + status) written in one burst at submit.
- No-quiz completion leaves 2004 `success_status` untouched (`unknown` is a
  successful completion in Workday; `Completed/Incomplete`-style reporting
  shows a failed grade).
- Commit on every slide change, not just exit (proxy idle-timeouts).
- No popups or new windows anywhere in the content.
- Explicit Save & Exit button; Terminate also wired to `pagehide`.
- Interaction IDs prefixed with course identifier + attempt number.

## Rebuilding a course
`course.json` is the durable spec. To tweak (retitle, edit quiz, change
completion rule), edit it and re-run step 5 — no re-render needed unless slides
changed. If the deck changed, re-run from step 1 (renders overwrite in place).
