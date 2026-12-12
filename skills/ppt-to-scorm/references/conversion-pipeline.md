# PPT → SCORM Conversion Pipeline: Research Summary

Research compiled 2026-08-03. Technical grounding for the ppt-to-scorm skill's conversion engine.

## 1. Commercial feature landscape (what we're competing with)

- **iSpring Suite** (PowerPoint add-in): preserves animations/transitions/triggers/media via its own HTML5 engine; SCORM 1.2/2004(2nd–4th)/AICC/xAPI/cmi5; per-slide narration sync timeline; TTS; 14 quiz types with mastery score; restricted/sequential navigation; completion by slides-viewed %, quiz, or both.
- **Articulate Presenter/Studio/Storyline**: PPT import is lossy (re-authored into own model); completion = slides viewed or Results slide (required to report score); free/restricted/locked navigation.
- **Adobe Captivate**: PPT import with "high-fidelity" mode; quizzing; TOC-based locking.
- **isEazy Author**: AI import of PPTX up to 100 MB into editable HTML blocks (recreation, not pixel-faithful); TTS, translation; SCORM 1.2/2004/xAPI/HTML5.

Feature checklist a converter competes against: (a) SCORM version choice, (b) animation handling, (c) quiz engine wired to mastery score, (d) navigation modes (free/sequential/locked), (e) completion criteria = % slides viewed and/or quiz passed.

## 2. Programmatic extraction & rendering (Windows)

### python-pptx (PPTX only, not legacy .ppt)
- Reliable: slide text (all shape text frames, tables), speaker notes (`slide.notes_slide.notes_text_frame.text`), images (`shape.image.blob`), shape geometry/position, hyperlinks.
- **No animation API at all** (cannot read/edit `<p:timing>`); no rendering; charts/SmartArt partially opaque.
- Bypass: PPTX is a ZIP of OOXML. Animation data lives in each slide's `<p:timing>` tree, transitions in `<p:transition>` (auto-advance timing in `advTm` attribute), embedded audio/video are files under `ppt/media/` linked via each slide's `.rels`. PowerPoint "Record Slideshow" stores **one audio file per slide** + timing — extractable with stdlib `zipfile` + `lxml`.

### PowerPoint COM automation (win32com) — the high-fidelity path (PRIMARY for this skill)
- `Slide.Export(path, "PNG", width, height)` → pixel-perfect PNG per slide (final animation state).
- `Presentation.CreateVideo(FileName, UseTimingsAndNarrations, DefaultSlideDuration, VertResolution, FramesPerSecond, Quality)` → MP4 including all recorded narration, animations, transitions, ink. Async — poll `Presentation.CreateVideoStatus`. Per-slide video = split deck into single-slide copies and CreateVideo each, or render whole deck and segment.
- `SaveAs` with `ppSaveAsPDF`; `Slide.SlideShowTransition.AdvanceTime` for timings.
- Caveats: needs interactive session; one instance at a time; fine on a local Windows workstation, fragile on servers.

### LibreOffice headless fallback (no PowerPoint)
- `soffice --headless --convert-to pdf --outdir out deck.pptx` works on Windows; then rasterize PDF via `pdftoppm -png -r 150` (Poppler) or PyMuPDF.
- Gotcha: `--convert-to png` exports only the FIRST slide — always go via PDF.
- Font substitution and layout drift are the top silent killers; install corporate fonts on the converting machine.
- Cannot export narrated video; animations flattened.

## 3. Reusable open-source pieces

- **scorm-again** (jcputney, MIT, actively maintained): JS implementation of the LMS side (AICC/1.2/2004 API objects). Use as the fake LMS for the local preview harness and dev testing.
- **pipwerks SCORM API Wrapper** (MIT-style): classic content-side wrapper (API discovery, init/get/set/commit for both versions). Unmaintained since ~2018 but tiny, battle-tested, dependency-free — vendor it or reimplement (~200 lines).
- **Manifest generation**: no canonical Python lib; the manifest is ~50 lines of templatable XML — write our own generator + `zipfile` packaging (manifest at zip root). pipwerks/SCORM-Manifests has reference manifests for both versions.
- **Adapt Framework** (GPLv3): full HTML5 course engine — too heavyweight/opinionated for slide-faithful conversion; its `adapt-contrib-spoor` SCORM plugin is a good tracking-code reference.
- **H5P**: native packaging is .h5p, not SCORM; only relevant for interactive content types.
- **Test tooling**: SCORM Cloud free tier; ADL golf examples; ADL conformance test suites.

**Verdict**: nothing open-source does "PPT in → SCORM out." Reuse: vendored pipwerks-style wrapper + scorm-again for preview + own manifest templates. The player shell (slide viewer + audio sync + quiz) is thin enough that custom build < bending Adapt.

## 4. Generated package architecture

```
package.zip
├── imsmanifest.xml          # at zip ROOT (hard requirement)
├── (XSD schema files per SCORM version)
├── index.html               # launch file (single SCO)
├── js/
│   ├── scorm-wrapper.js     # API discovery, init/commit/terminate, 1.2 + 2004 profiles
│   ├── player.js            # slide navigation, menu, progress, resume, completion rules
│   └── quiz.js              # question rendering, scoring → score/interactions in one burst
├── data/course.json         # generated: slide list, media map, timings, quiz items, config
├── assets/slides/slide001.png | slide003.mp4 ...
├── assets/audio/slide001.mp3 ...
├── assets/brand/logo.svg
└── css/theme.css            # brand variables
```

Runtime call pattern: `Initialize` on load → restore from `cmi.suspend_data` (slide index + visited set + quiz state; 4KB limit 1.2 / 64KB 2004) → bookmark via `lesson_location`/`location` → `Commit` on slide change and quiz submit → completion status per rules → `cmi.exit=suspend` (or normal when complete) → `Terminate` wired to `pagehide`/`visibilitychange` (not just `beforeunload`).

## 5. Fidelity trade-offs

| Approach | Animations | Text | Size | Effort |
|---|---|---|---|---|
| Static PNG/slide | Lost (final state) | Raster (crisp at 2x DPI) | Small–medium | Lowest |
| HTML recreation | Lost unless re-implemented | Vector/selectable | Small | High; layout drift, font hell |
| Video (CreateVideo) | Fully preserved incl. narration sync | Raster | Large | Low with COM |

**Chosen approach — smart hybrid**: PNG (2x DPI) + extracted per-slide narration MP3 + advance timings from OOXML for static slides; MP4 only for slides that actually contain animations or embedded video (detectable via `<p:timing>` content / media rels in the slide XML). Old decks may contain WMV/WMA — transcode to MP4/MP3 (ffmpeg) for browser safety. Speaker notes = free transcript/caption source (deferred; a11y not currently a priority).

## Sources
- iSpring: https://www.ispringsolutions.com/ppt-to-scorm , https://www.ispringsolutions.com/blog/how-to-convert-ppt-to-scorm
- isEazy: https://www.iseazy.com/blog/convert-powerpoint-to-scorm/
- python-pptx limits: https://slideforge.dev/blog/python-pptx-limitations-we-solved
- LibreOffice pipeline: https://jdhao.github.io/2020/03/30/pptx_to_image/
- CreateVideo: https://learn.microsoft.com/en-us/previous-versions/office/developer/office-2010/ff759971(v=office.14)
- Slide export via win32com: https://sukhbinder.wordpress.com/2022/09/18/export-powerpoint-slides-with-python/
- pipwerks: https://github.com/pipwerks/scorm-api-wrapper , https://pipwerks.com/packaging-a-scorm-course/ , https://github.com/pipwerks/SCORM-Manifests
- scorm-again: https://github.com/jcputney/scorm-again
- Packagers: https://github.com/lmihaidaniel/simple-scorm-packager , https://github.com/jaysalOC3/simple-scorm-maker
- Adapt: https://github.com/adaptlearning/adapt_framework
- Rustici packaging: https://scorm.com/scorm-explained/technical-scorm/content-packaging/
