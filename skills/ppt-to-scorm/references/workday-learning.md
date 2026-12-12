# Workday Learning + SCORM: Research Summary

Research compiled 2026-08-03. Sourcing quality flagged throughout — Workday's authoritative admin docs are customer-gated, so some items should be confirmed via Workday Community login (marked ⚠️).

## 1. Supported standards

**Well-sourced:**
- **SCORM 1.2 and SCORM 2004** — confirmed by iSpring's official supported-LMS page ("verified compatibility... tested and proven by iSpring engineers").
- **AICC** — confirmed by Workday's own Learning datasheet and the Oregon DOT eLearning developer manual; Skillsoft delivers Percipio content into Workday as AICC packages.
- **xAPI / cmi5: no evidence of support for uploaded packages.** Treat as unsupported.

**Anecdotal but consistent:**
- **SCORM 2004 4th Edition** is what Workday's own (customer-gated) guidelines reportedly recommend (Articulate community, Aug 2024: "SCORM 2004, 4th edition, per Workday's published guidelines"). Captivate users also report SCORM 2004 V4 working. ⚠️ confirm edition in Workday Community.
- **Workday Learning's player is believed to be the Rustici SCORM Engine** — never publicly confirmed, but consistent with observed behavior: SCORM Cloud reproduces Workday's grading results exactly. This makes SCORM Cloud the ideal pre-flight test bench.

## 2. Limits and quirks

**Well-sourced (ODOT production-tenant developer manual, 2022):**
- File size limits: **SCORM and AICC: 4 GB; Video: 20 GB; other media files: 30 MB; images: 10 MB.** Stay well under 4 GB — remote users can't download large courses; uploads can fail.
- **Completion-by-slides quirk:** when completion is based on slides viewed, do NOT use 100% — use one-less-than-all or ~90%, "otherwise the module may not register as complete." (Most actionable Workday-specific setting found.)
- Captivate quirks: always enable reporting even with no quiz; **Shuffle Answers** and **Allow Backward Movement** "both cause errors" in Workday.
- Include an explicit exit/finish message and an Exit button — fewer completion issues.

**Anecdotal, multiple independent reports (Articulate/Adobe/ELB/Evolve communities, 2017–2024):**
- **Completed/Incomplete reporting → Workday grade "failed"**: content reports `completion_status=completed` but `success_status=failed/unknown`; Workday's grade derives from success status. **Fix: report passed/failed properly (never leave success_status failed/ambiguous on a completed course).**
- **Fail-then-pass retake bug**: learner fails attempt 1, re-enrolls, passes — Workday keeps "Course Unsuccessfully Completed" / grade 0. Mitigation: reset quiz results before re-submitting on retake.
- **Score drift overnight**: Storyline reports a running per-question average; a Workday **overnight batch job** ("ETC") re-reads registration data and can capture the *highest interim* score rather than the final one. **Fix: submit all quiz interactions + final score at once at the end, never incrementally.**
- **Intermittent lost completions**: long-running class of reports; plausible mechanism: corporate idle-timeout/proxy severs the session and some data only commits at close — learners finish locally but nothing reaches Workday. **Mitigation: commit early and often at meaningful checkpoints (slide changes, quiz submit), not only at exit.**
- **Popup windows break the SCORM API** (`InvalidArgumentError` / `NotInitialized`): popups can't reach the API in the parent window. **Never open child windows; never use "launch in new window" style options.**
- **Suspend/resume**: no Workday-specific suspend_data limit documented; standard limits apply (4,096 chars SCORM 1.2 vs 64,000 SCORM 2004 3rd+). ODOT's checklist requires verifying mid-course and mid-quiz resume in the TEST tenant.
- **Multi-SCO**: no public evidence Workday supports multi-SCO packages or 2004 sequencing. All vendor traffic is single-SCO. **Target single-SCO.** ⚠️ confirm if multi-SCO ever needed.
- **Mobile**: Workday native app can consume packaged eLearning; Skillsoft notes content completed on mobile cannot be relaunched on mobile. No credible public doc of the app's SCORM webview behavior.

## 3. How content gets in

- Admin flow: create a **Course** (digital or blended); digital courses contain **Lessons**; lesson types include **Media** (video, "packaged content" = SCORM/AICC zip, documents), **External Link/Content**, and **Survey**. Hierarchy: Learning Content → Lesson → Course → Program → Learning Campaign.
- Content lives in **Workday Drive / Media Cloud**. Video is transcoded; **no evidence Workday repackages SCORM zips** — played as-is.
- Practical flow (ODOT): publish → zip → upload to Workday **TEST/sandbox tenant** → test in all browsers → promote to PRODUCTION.
- Captivate community: ensure **unique Interaction IDs and consistent Objective IDs** — reused IDs from copied projects cause Workday reports to show questions/answers from different quizzes.

## 4. Recommended publish settings (community consensus)

1. **SCORM 2004 4th Edition** (matches Workday's reported guidelines; larger suspend_data).
2. Status reporting equivalent to **Passed/Incomplete or Passed/Failed** — never Completed/Incomplete.
3. If tracking by slides viewed: **~90%, not 100%**.
4. Quizzes: **submit all at once at the end**; reset results before re-scoring on retakes.
5. No new-window launches; no in-course popups.
6. HTML5 only; explicit end/exit affordance.
7. **Validate in SCORM Cloud first, then Workday sandbox** — SCORM Cloud reproduces Workday's engine behavior almost exactly.
8. Question-level (interaction) reporting in Workday is weak — don't design around per-question Workday reports.

## 5. Completion criteria and grading mapping

(Secondary source — samawds Workday configuration blog; internally consistent with all observed bugs.)
- **SCORM 1.2**: Workday records completion when `cmi.core.lesson_status` = **passed or completed**.
- **SCORM 2004**: Workday requires `cmi.completion_status = completed` **AND** `cmi.success_status = passed or unknown`. `success_status = failed` marks the completion unsuccessful ("Course Unsuccessfully Completed", Fail grade).
- A **minimum passing score** can be configured on the Learning Content record, evaluated against the SCORM-reported score.
- A **nightly batch process** re-evaluates completion/score data (source of delayed score changes).

## Player-design implications for our generated packages
- Single SCO only.
- SCORM 2004 profile: on completion without quiz → set `completion_status=completed`, leave `success_status=unknown` (safe per mapping) or set `passed` if a quiz was passed. Never write `failed` unless the learner definitively failed a graded attempt and business rules want that recorded.
- SCORM 1.2 profile: set `lesson_status=completed` (no quiz) or `passed`/`failed` (quiz).
- Quiz engine: hold all interactions in memory; write `cmi.interactions.*`, score, and status in one burst at quiz submit.
- Retake handling: on relaunch after a failed attempt, clear prior result state before re-submitting.
- Commit at every slide change and at quiz submit; full exit handling on `pagehide`/`visibilitychange`.
- Slide-viewed completion threshold default 90%.
- No popups, no new windows, everything in the launch frame.
- Keep packages small (hybrid rendering); hard-warn above ~500 MB, refuse/confirm near 4 GB.

## Sources
- https://www.workday.com/content/dam/web/en-us/documents/datasheets/datasheet-workday-learning-us.pdf
- https://www.oregon.gov/odot/Business/LMS/WDLeLearningDeveloperManual.pdf
- https://www.ispringsolutions.com/supported-lms
- https://documentation.skillsoft.com/en_us/percipio/Content/Integration/LMS-Integration/Workday/int-wd-faq.htm
- https://www.edume.com/blog/workday-learning-guide
- https://community.articulate.com/discussions/discuss/courses-with-lms-reporting-set-to-completedincomplete-return-a-grade-of-failed-e/771987
- https://community.articulate.com/discussions/discuss/articulate-courses-not-consistently-tracking-in-workday-lms/1246721
- https://community.articulate.com/discussions/discuss/storyline-and-workday-learning-issue-with-reporting-correct-score/852129
- https://community.articulate.com/discussions/discuss/scorm-packages-and-workday-data/889148
- https://community.adobe.com/t5/captivate-discussions/inaccurate-scorm-reporting-in-workday-lms/td-p/12446520
- https://community.elblearning.com/topics/api-errors-and-workday-l19-when-scorm-published-47d5c895
- https://community.evolveauthoring.com/t/workday-learning-lms/2058
- https://samawds.com/insightblog/workday-advanced-learning-management-system-configuration/
- https://das.nebraska.gov/personnel/docs/NE_DAS_Personnel_Workday_User_Guides-Create_a_Course.pdf
- https://support.scorm.com/hc/en-us/articles/206167396-Bookmarking-and-Suspend-Data-Limitations
