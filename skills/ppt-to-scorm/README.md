# ppt-to-scorm

A [Claude Code](https://claude.com/claude-code) **skill** that converts a
PowerPoint deck (`.pptx`) into a ready-to-upload **SCORM package** for
**Workday Learning**, wrapped in a themeable HTML5 player.

You don't run the pipeline by hand — you talk to Claude Code. It reads
[`SKILL.md`](SKILL.md), inspects your deck, proposes a course plan, waits for
your approval, then builds the package, a local preview, and the upload
paperwork. The Python scripts under [`scripts/`](scripts/) are the tools it
drives; you *can* run them directly (see [Manual pipeline](#manual-pipeline)),
but the intended entry point is a conversation.

---

## What it produces

For each course, in a workdir of your choosing:

| Deliverable | What it is |
|---|---|
| `<identifier>.zip` | The SCORM PIF — `imsmanifest.xml` at the zip root, player + assets inside. Upload this to Workday. |
| `package/` | The same package, unzipped and servable, for local preview. |
| `course.json` | The **durable, editable course spec**. Re-build from this anytime without re-rendering slides. |
| `upload-guide.md` | Per-course, step-by-step Workday upload instructions. |
| `test-checklist.md` | A SCORM Cloud / Workday-sandbox test script (resume, pass, fail-then-retake). |

---

## Features & capabilities

### Smart hybrid slide rendering

Every slide is inspected and rendered the cheapest way that preserves fidelity:

- **Static slides → PNG (2× DPI) + synced narration MP3.** Small, fast, crisp.
- **Animated or embedded-video slides → MP4** via PowerPoint's `CreateVideo`,
  which bakes in animations, transitions, recorded narration, and timing
  exactly as PowerPoint plays them.

Detection is automatic: `analyze_pptx.py` reads the OOXML directly and flags a
slide `needs_video` only when it has *real* visual animation (media-playback
timing nodes are correctly ignored) or embedded video.

### Rendering engine

Slides are rendered through **PowerPoint COM automation** (`win32com`) — the
same engine that created the deck, so what you see in PowerPoint is what you
get. No LibreOffice/Impress fidelity gaps.

### Dual SCORM support

Emits either **SCORM 1.2** or **SCORM 2004 4th Edition**, selectable per course.
2004 4th Edition is the default (Workday's recommendation; 64 KB `suspend_data`).
Single-SCO packages (Workday's reliably-supported structure).

### AI-drafted quizzes (optional)

When a course wants a knowledge check, Claude drafts questions from slide text
and speaker notes for you to edit and approve. Supported types:

- `choice` — single correct answer
- `multiple` — multiple correct answers
- `true-false`

Default passing score 80%. Results are reported to the LMS as SCORM
interactions with a score.

### Configurable completion & navigation

- **Completion rule:** `quiz` (pass drives completion) or `slides` (default
  90% of slides viewed). **Never 100%** — that avoids Workday's completion bug.
  The slide count is rounded up but never covers every slide on a deck of 2+
  slides, so 90% of a 9-slide deck means 8 slides.
- **Navigation:** `free` (jump anywhere) or `locked`/sequential (must finish
  the current slide's media before advancing — typical for compliance courses).
  Enforced in the player, not via manifest sequencing.

### Themeable player

An HTML5 player ([`templates/player/`](templates/player/)) with a slide stage,
table of contents with progress ticks, progress bar, replay, resume, and an
explicit **Save & Exit**. It ships with a neutral theme
([`themes/default/`](themes/default/): `theme.css` colour variables plus
`logo.svg`). To use your own brand, copy that folder to `themes/<name>/`,
change the colours, replace `logo.svg` (keep the file name), and build with
`--theme <name>`.

### Local fake-LMS preview

`preview.py` serves a `/preview` harness that installs **both** SCORM APIs
(1.2 `API` and 2004 `API_1484_11`), runs the course in an iframe, **logs every
SCORM call**, and persists CMI to `localStorage` so you can test
suspend/resume across reloads — with **Dump CMI** and **Reset attempt**
buttons. Verify a course end-to-end before it ever touches Workday.

### Workday-hardened by construction

These rules are baked into the generated player and manifest (see
[`references/workday-learning.md`](references/workday-learning.md)):

- Quiz interactions + score + status written in **one burst at submit**, not
  incrementally (Workday's overnight batch otherwise captures interim scores).
- No-quiz completion leaves 2004 `success_status` untouched (`completed` +
  `unknown` reads as a clean pass; an explicit non-passed value can surface as
  a failed grade).
- **Commit on every slide change**, not just at exit (corporate proxy idle
  timeouts silently kill exit-only commits).
- `Terminate` wired to `pagehide`; `cmi.exit=suspend` until complete.
- **No popups or new windows** anywhere (breaks Workday's API discovery).
- Interaction IDs prefixed with the course identifier + attempt number (reused
  IDs corrupt Workday quiz reports).
- Package-size guardrails: warns over 500 MB; over Workday's 4 GB cap the
  build fails and deletes the zip.
- `suspend_data` is never cut off mid-value: if the saved state is over the
  LMS limit, stored quiz answers are dropped first, and if it still does not
  fit the previous save is kept, so resume never restarts from slide 1.

---

## Requirements

- **Windows** with desktop **PowerPoint** installed (slide rendering via COM).
- **Python 3.10+** — `pip install -r requirements.txt` (`lxml`, `pywin32`).
- **ffmpeg** on `PATH` (narration transcoding; only needed when a deck's audio
  isn't already `.mp3`/`.m4a`).

> Analysis (`analyze_pptx.py`) is pure Python and needs neither PowerPoint nor
> ffmpeg — only rendering and audio extraction do.

---

## Install as a Claude Code skill

The easiest way is the lril-skills installer; pick `ppt-to-scorm` from the list:

```bash
npx github:seanrobertwright/lril-skills
```

Or copy this folder to your skills directory by hand:

```powershell
# per-user
Copy-Item -Recurse . "$env:USERPROFILE\.claude\skills\ppt-to-scorm"
```

Or just open this project in Claude Code and work inside it — Claude reads
`SKILL.md` either way. Then simply ask, e.g.:

> Convert `Forklift-Safety.pptx` into a SCORM course for Workday.

Claude will analyze the deck, propose a plan (per-slide rendering, quiz,
completion rule, navigation, SCORM version, title/identifier), and build once
you approve.

---

## How it works — the workflow

Claude follows this loop (full detail in [`SKILL.md`](SKILL.md)):

1. **Analyze** — `analyze_pptx.py` inventories the deck: titles, text, speaker
   notes, narration, embedded video, real animations, auto-advance timings, and
   warnings (e.g. linked-not-embedded video that can't be packaged).
2. **Propose** — Claude presents a per-slide rendering table, a drafted quiz (if
   wanted), completion rule, navigation mode, SCORM version, and a course
   title/identifier, and **waits for your approval**.
3. **Build assets** — `render_slides.py` (PNG + MP4 via COM) and
   `extract_media.py` (narration → browser-safe MP3).
4. **Write `course.json`** — the approved plan as a durable spec.
5. **Package & preview** — `build_package.py` validates the spec, stages the
   player + assets + manifest, and zips the PIF; `preview.py` serves the
   fake-LMS.
6. **Generate docs** — fills the upload-guide and test-checklist templates.
7. **Verify** — you're pointed to SCORM Cloud (same Rustici engine Workday is
   believed to use) to run the checklist before Workday.

### Rebuilding a course

`course.json` is the source of truth. To retitle, edit the quiz, or change the
completion rule, edit it and re-run the package step — **no re-render needed**
unless the slides themselves changed. If the deck changed, re-run from analysis.

---

## Manual pipeline

For debugging or running outside Claude Code:

```powershell
python scripts/analyze_pptx.py deck.pptx -o work/analysis.json
python scripts/render_slides.py deck.pptx -o work/assets/slides --analysis work/analysis.json
python scripts/extract_media.py deck.pptx --analysis work/analysis.json -o work/assets/audio
# write work/course.json  (schema in SKILL.md)
python scripts/build_package.py work
python scripts/preview.py work/package
```

`render_slides.py` also accepts `--video-slides 3,7` and `--width 1920` for
manual control when you're not driving it from an analysis file.

---

## Repository layout

```text
ppt-to-scorm/
├── SKILL.md               # the skill workflow Claude follows (entry point)
├── DESIGN.md              # locked design decisions + build log
├── README.md              # this file
├── requirements.txt       # lxml, pywin32
├── references/            # research grounding
│   ├── scorm-standards.md
│   ├── workday-learning.md
│   └── conversion-pipeline.md
├── scripts/
│   ├── analyze_pptx.py    # OOXML inventory (no PowerPoint needed)
│   ├── render_slides.py   # PNG + MP4 via PowerPoint COM
│   ├── extract_media.py   # narration → browser-safe MP3 (ffmpeg)
│   ├── build_package.py   # manifest gen (1.2/2004), validate, stage, zip
│   └── preview.py         # local fake-LMS preview server
├── templates/
│   ├── player/            # index.html, player.js, quiz.js, scorm-wrapper.js, css
│   └── docs/              # workday-upload-guide + test-checklist templates
└── themes/default/        # neutral theme (theme.css + logo.svg); add your own alongside
```

---

## Course spec (`course.json`) at a glance

```json
{
  "meta": { "title": "...", "identifier": "forklift-safety-2026", "scormVersion": "2004", "language": "en" },
  "completion": { "rule": "quiz" | "slides", "slidesViewedPercent": 90 },
  "navigation": "free" | "locked",
  "audio": { "autoAdvance": true },
  "slides": [
    { "index": 1, "title": "...", "type": "image",
      "media": "assets/slides/slide001.png", "audio": "assets/audio/slide001.mp3" },
    { "index": 3, "title": "...", "type": "video",
      "media": "assets/slides/slide003.mp4", "audio": null }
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

`quiz` may be `null`. For `true-false`, `correct: [0]` = True, `[1]` = False.
Video slides must have `audio: null` — narration is baked into the MP4. Full
schema and field notes live in [`SKILL.md`](SKILL.md).

---

## Status

v1 is built and smoke-tested end-to-end (analyze → COM render → package →
browser-verified preview with the fake LMS). Player, quiz engine, dual-version
SCORM wrapper, manifest generator, and preview harness all work. See
[`DESIGN.md`](DESIGN.md) for the decision log and open items.
