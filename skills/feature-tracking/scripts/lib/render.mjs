/**
 * The renderer: report model to a self-contained HTML report (no external assets, no
 * JavaScript) and to a short Markdown summary for chat. Each feature row shows its measures,
 * counts first, and a verdict pill (solid when firm, dashed and "Leaning ..." when leaning) with
 * its reasons. Retired features follow the table in a "Retired" list with their last measured
 * numbers and no verdict. A feature with qualitative notes gets a "Notes" line after its reasons,
 * a `<details>` that expands to the notes dated in the window; `## app` notes, when the plan
 * declares no `app` feature, get the same block above the features table.
 *
 * Feature ids, event names, descriptions, notes and inbox file names come from the plan, the records and
 * the inbox, so every value passes through esc(), every link through safeHref(), and the page
 * carries a CSP that allows only its own hashed stylesheet. Note text and headings come from the
 * hand-kept `notes.md` and are escaped the same way.
 */

import crypto from 'node:crypto';

import { readableUtc, parseTimestamp } from './dates.mjs';
import { MAX_LISTED } from './records.mjs';

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * A link that is safe to put in an `href`: an http, https or mailto URL (normalised), or a
 * relative path or fragment (unchanged). Anything else (javascript:, data:, file:,
 * protocol-relative `//host`, whitespace, control characters or backslashes) gives null.
 */
export function safeHref(url) {
  if (typeof url !== 'string' || url === '') return null;
  if (/[\u0000-\u0020\u007f\\]/.test(url) || url.startsWith('//')) return null;
  if (!SCHEME_RE.test(url)) return url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return ALLOWED_SCHEMES.has(parsed.protocol) ? parsed.href : null;
}

/** `n` with its noun, singular or plural. */
function count(n, singular, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`;
}

function percent(rate) {
  return `${Math.round(rate * 100)}%`;
}

/** Adoption in words, such as `3 of 7 people (43%)`. */
function adoptionText({ adopters, eligible, rate }) {
  if (rate === null) return 'no eligible people';
  return `${adopters} of ${count(eligible, 'person', 'people')} (${percent(rate)})`;
}

function windowText({ weeks, from, to, recordsOutside }) {
  const outside = recordsOutside > 0 ? `, ${count(recordsOutside, 'record')} outside it left out` : '';
  return `the ${count(weeks, 'ISO week')} from ${from} to ${to}${outside}`;
}

function periodText(period) {
  if (period === null) return 'no records';
  return `${readableUtc(parseTimestamp(period.from))} to ${readableUtc(parseTimestamp(period.to))}`;
}

const STYLE = `
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; margin: 2rem auto; max-width: 960px; padding: 0 1rem; }
h1 { font-size: 1.6rem; margin-bottom: .25rem; }
h2 { font-size: 1.15rem; margin-top: 2rem; }
.meta { color: #59636e; margin: .25rem 0; }
table { border-collapse: collapse; width: 100%; margin-top: 1rem; }
th, td { text-align: left; vertical-align: top; padding: .5rem .75rem; border-bottom: 1px solid #d1d9e0; }
th { font-size: .85rem; color: #59636e; font-weight: 600; }
.id { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-weight: 600; }
.desc { display: block; }
.events { display: block; color: #59636e; font-size: .85rem; }
.count { font-variant-numeric: tabular-nums; }
.empty { color: #59636e; font-style: italic; }
.measure span { display: block; }
.range, .bar { color: #59636e; font-size: .85rem; }
.misses .bar { color: #cf222e; }
.borderline .bar { color: #9a6700; }
.meets .bar { color: #1a7f37; }
.pill { display: inline-block; padding: .1rem .6rem; border: 2px solid; border-radius: 999px; font-size: .85rem; font-weight: 600; color: #fff; white-space: nowrap; }
.pill.keep { background: #1a7f37; border-color: #1a7f37; }
.pill.improve { background: #9a6700; border-color: #9a6700; }
.pill.cut { background: #cf222e; border-color: #cf222e; }
.pill.not-enough-data { background: #59636e; border-color: #59636e; }
.pill.leaning { background: transparent; border-style: dashed; }
.pill.leaning.keep { color: #1a7f37; }
.pill.leaning.improve { color: #9a6700; }
.pill.leaning.cut { color: #cf222e; }
.reason { display: block; margin-top: .25rem; }
.note { display: block; color: #59636e; font-size: .85rem; }
`;

const VERDICT_LABELS = { keep: 'Keep', improve: 'Improve', cut: 'Cut', 'not-enough-data': 'Not enough data' };

/** A verdict's pill text: `Keep`, or `Leaning keep` when it rests on a borderline measure. */
function verdictLabel({ kind, leaning }) {
  const label = VERDICT_LABELS[kind];
  return leaning ? `Leaning ${label.toLowerCase()}` : label;
}

const STATE_TEXT = { meets: 'meets its bar', borderline: 'borderline', misses: 'misses its bar' };

/** A frequency to at most one decimal place. */
function decimal(value) {
  return String(Math.round(value * 10) / 10);
}

/** The lines of one rate cell: counts first, then the 90% range, the bar and the state. */
function rateLines(m, k, n, noData) {
  if (m.state === 'not-judged') return [['empty', 'not judged']];
  if (m.state === 'no-data') return [['empty', noData]];
  return [
    ['count', `${k} of ${n} (${percent(m.rate)})`],
    ['range', `90% range ${percent(m.interval.low)}–${percent(m.interval.high)}`],
    ['bar', `bar ${percent(m.bar)}, ${STATE_TEXT[m.state]}`],
  ];
}

function frequencyLines(m) {
  if (m.state === 'no-data') return [['empty', 'no adopters']];
  const value = ['count', `${decimal(m.value)} uses per active week`];
  if (m.state === 'not-judged') return [value, ['empty', 'not judged']];
  return [value, ['bar', `bar ${decimal(m.bar)}, ${STATE_TEXT[m.state]}`]];
}

function cell(lines, state) {
  const body = lines.map(([cls, text]) => `<span class="${cls}">${esc(text)}</span>`).join('');
  return `<td class="measure ${esc(state)}">${body}</td>`;
}

function verdictCell(f) {
  const { verdict } = f;
  const style = verdict.leaning ? 'leaning' : 'firm';
  const pill = `<span class="pill ${esc(verdict.kind)} ${style}">${esc(verdictLabel(verdict))}</span>`;
  const reasons = verdict.reasons.map((r) => `<span class="reason">${esc(r)}</span>`).join('');
  const borderline =
    verdict.borderline.length > 0 ? `<span class="note">Borderline: ${esc(verdict.borderline.join(', '))}</span>` : '';
  return `<td>${pill}${reasons}${borderline}${notesBlock(f.notes)}</td>`;
}

function featureRow(f) {
  const { adoption, retention, frequency, completion } = f.measures;
  return `<tr>
<td><span class="id">${esc(f.id)}</span><span class="desc">${esc(f.description)}</span><span class="events">${esc(
    `${f.tier} tier. ${count(f.eligible, 'person', 'people')} eligible, ${count(f.exposureDays, 'day')} of exposure. Added in ${f.added}.`,
  )} Events: ${f.events.map(esc).join(', ')}</span></td>
${cell(rateLines(adoption, adoption.adopters, adoption.eligible, 'no eligible people'), adoption.state)}
${cell(rateLines(retention, retention.retained, retention.adopters, 'no adopters'), retention.state)}
${cell(frequencyLines(frequency), frequency.state)}
${cell(rateLines(completion, completion.finishes, completion.starts, 'no starts'), completion.state)}
${verdictCell(f)}
</tr>`;
}

/** One retired feature: its id, description, retirement version and last measured numbers. */
function retiredItem(f) {
  const { adoption, retention, frequency, completion } = f.measures;
  const parts = [
    `Retired in ${f.retired}, added in ${f.added}.`,
    `Adoption: ${adoptionText(adoption)}.`,
    `Retention: ${retention.rate === null ? 'no adopters' : `${retention.retained} of ${retention.adopters} (${percent(retention.rate)})`}.`,
    `Frequency: ${frequency.value === null ? 'no adopters' : `${decimal(frequency.value)} uses per active week`}.`,
  ];
  if (completion.starts !== null) {
    parts.push(`Completion: ${completion.rate === null ? 'no starts' : `${completion.finishes} of ${completion.starts} (${percent(completion.rate)})`}.`);
  }
  return `<li><span class="id">${esc(f.id)}</span> ${esc(f.description)}<span class="events">${esc(parts.join(' '))}</span>${notesBlock(f.notes)}</li>`;
}

function retiredSection(retired) {
  if (retired.length === 0) return '';
  return `<h2 id="retired">Retired</h2>
<p class="meta">Retired features have no verdict. Their numbers count only records from versions before they were retired.</p>
<ul>
${retired.map(retiredItem).join('\n')}
</ul>
`;
}

/** A `<ul>` of `items` (already HTML, already capped), with a closing "and N more" when cut short. */
function cappedList(items, total) {
  const more = total - items.length;
  const tail = more > 0 ? `\n<li>and ${esc(more)} more</li>` : '';
  return `<ul>\n${items.map((item) => `<li>${item}</li>`).join('\n')}${tail}\n</ul>`;
}

/**
 * A feature's qualitative notes: a "Notes (n, k earlier, j later)" line that expands to the notes
 * dated in the window (at most MAX_LISTED, then "and N more"), a plain line when none are in it,
 * or nothing when the feature has none.
 */
function notesBlock({ inWindow, shown, earlier, later }) {
  if (inWindow + earlier + later === 0) return '';
  const counts = [String(inWindow)];
  if (earlier > 0) counts.push(`${earlier} earlier`);
  if (later > 0) counts.push(`${later} later`);
  const label = `Notes (${counts.join(', ')})`;
  if (inWindow === 0) return `<p class="notes">${esc(label)}</p>`;
  const items = shown.map((n) => `<span class="note-date">${esc(n.date)}</span> ${esc(n.text)}`);
  return `<details class="notes"><summary>${esc(label)}</summary>${cappedList(items, inWindow)}</details>`;
}

/** The app-level `## app` notes, for a plan with no `app` feature, or nothing when there are none. */
function appNotesBlock(app) {
  const block = notesBlock(app);
  return block === '' ? '' : `<section class="app-notes" aria-label="App notes"><h2>App</h2>\n${block}\n</section>\n`;
}

/** The data-notes items about notes.md: a read error, unmatched headings and set-aside lines. */
function notesDataItems({ error, unmatched, setAside }) {
  const items = [];
  if (error !== null) items.push(`<li>${esc(error)}</li>`);
  if (unmatched.count > 0) {
    items.push(
      `<li>Notes headings that match no feature, so their bullets are not shown: ${esc(unmatched.count)}\n${cappedList(
        unmatched.examples.map((u) => `<span class="id">${esc(u.heading)}</span>: ${esc(count(u.bullets, 'bullet'))}`),
        unmatched.count,
      )}</li>`,
    );
  }
  if (setAside.count > 0) {
    items.push(
      `<li>Notes lines set aside: ${esc(setAside.count)}\n${cappedList(
        setAside.examples.map(
          (b) => `line ${esc(b.line)}${b.heading === null ? '' : ` (${esc(b.heading)})`}: ${esc(b.reason)}: <span class="id">${esc(b.text)}</span>`,
        ),
        setAside.count,
      )}</li>`,
    );
  }
  return items.map((item) => `${item}\n`).join('');
}

/** The data notes: what was read, and everything set aside, skipped or not in the plan. */
function dataNotes(model) {
  const { inputs, unknownEvents } = model;
  const { newerSchema, conflicts, unreadable } = inputs;
  const versionList = newerSchema.versions.map((v) => `v${esc(v)}`).join(', ');
  const versions = versionList === '' ? '' : ` (${versionList}${newerSchema.moreVersions ? ' and others' : ''})`;
  const unreadableItem =
    unreadable.count === 0
      ? '<li>Files and folders that could not be read: none</li>'
      : `<li>Files and folders that could not be read, so none of their records are used: ${esc(unreadable.count)}\n${cappedList(
          unreadable.examples.map((u) => `<span class="id">${esc(u.file)}</span>: ${esc(u.reason)}`),
          unreadable.count,
        )}</li>`;
  const conflictItem =
    conflicts.count === 0
      ? '<li>Conflicting duplicates (same install, run and seq, other content; the first read is kept): 0</li>'
      : `<li>Conflicting duplicates (same install, run and seq, other content; the first read is kept): ${esc(conflicts.count)}\n${cappedList(
          conflicts.examples.map(
            (c) =>
              `install <span class="id">${esc(c.install)}</span>, run <span class="id">${esc(c.run)}</span>, seq ${esc(c.seq)}: kept <span class="id">${esc(c.kept)}</span>, dropped <span class="id">${esc(c.dropped)}</span>`,
          ),
          conflicts.count,
        )}</li>`;
  const unknownItem =
    unknownEvents.length === 0
      ? '<li>Unknown events (in the window; dev records excluded): none</li>'
      : `<li>Unknown events (names the plan does not declare, with their record counts, among records in the window; dev records excluded):\n${cappedList(
          unknownEvents.slice(0, MAX_LISTED).map((u) => `<span class="id">${esc(u.name)}</span>: ${esc(u.count)}`),
          unknownEvents.length,
        )}</li>`;
  return `<h2 id="data-notes">Data notes</h2>
<ul>
<li>Inbox read: <span class="id">${esc(inputs.folder)}</span></li>
<li>Run files read: ${esc(inputs.files)}</li>
<li>Zip exports read: ${esc(inputs.zips)}</li>
<li>Distinct records kept, after duplicates are dropped: ${esc(inputs.records)}</li>
<li>Exact duplicates dropped: ${esc(inputs.duplicates)}</li>
${conflictItem}
<li>Lines skipped (unparsable, or not a valid record): ${esc(inputs.skippedLines)}</li>
<li>Records set aside for a newer schema than this analysis reads${versions}: ${esc(newerSchema.records)}</li>
${unreadableItem}
<li>Dev records excluded: ${esc(inputs.devExcluded)}</li>
${unknownItem}
${notesDataItems(model.notes)}</ul>`;
}

/** The whole report page. */
export function renderHtml(model) {
  const styleHash = crypto.createHash('sha256').update(STYLE).digest('base64');
  const notesHref = safeHref('#data-notes');
  const { inputs, people } = model;
  const rows = model.features.map(featureRow).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'; img-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Feature tracking: ${esc(model.app)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<h1>Feature tracking: ${esc(model.app)}</h1>
<p class="meta">Window: ${esc(windowText(model.window))}. Records from ${esc(periodText(model.period))}. Generated ${esc(readableUtc(parseTimestamp(model.generatedAt)))}.</p>
<p class="meta">${esc(count(people.active, 'person', 'people'))} active on ${esc(count(people.installs, 'install'))}. ${esc(count(inputs.records, 'record'))} read from ${esc(count(inputs.files, 'file'))}. Dev builds are excluded. <a href="${esc(notesHref)}">Data notes</a></p>
</header>
<main>
${appNotesBlock(model.notes.app)}<h2>Features</h2>
<p class="meta">A person is eligible for a feature from their first record on a version at or above the one that added it, and is counted by their user label when the app sets one, and by install otherwise. Adoption is eligible people who used the feature. Retention is adopters who used it again in a later week. Frequency is the median uses per active week among adopters. Completion is finishes out of starts. Each rate shows its 90% range; a measure is borderline when that range straddles its bar, or for frequency when it is within 25% of its bar. A verdict resting on a borderline measure is leaning.</p>
<table>
<thead><tr><th scope="col">Feature</th><th scope="col">Adoption</th><th scope="col">Retention</th><th scope="col">Frequency</th><th scope="col">Completion</th><th scope="col">Verdict</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${retiredSection(model.retired)}${dataNotes(model)}
</main>
</body>
</html>
`;
}

/** An id inside Markdown inline code: backticks would end the span, so they become quotes. */
function code(value) {
  return `\`${String(value).replaceAll('`', "'")}\``;
}

/** The short summary for chat. */
export function renderMarkdown(model, htmlPath) {
  const { inputs, people } = model;
  const lines = [`# Feature tracking: ${model.app}`, ''];
  if (people.active === 0) {
    lines.push(`No active people in ${count(inputs.records, 'record')} from ${count(inputs.files, 'file')}. Dev builds are excluded.`);
  } else {
    lines.push(
      `${count(people.active, 'person', 'people')} active on ${count(people.installs, 'install')}, ` +
        `${count(inputs.records, 'record')} from ${count(inputs.files, 'file')}. Dev builds are excluded.`,
    );
    lines.push(
      '',
      ...model.features.map(
        (f) => `- ${code(f.id)}: ${adoptionText(f.measures.adoption)} used it. ${verdictLabel(f.verdict)}: ${f.verdict.reasons.join(' ')}`,
      ),
    );
  }
  if (model.retired.length > 0) lines.push('', `Retired: ${model.retired.map((f) => code(f.id)).join(', ')}.`);
  if (inputs.skippedLines > 0) lines.push('', `${count(inputs.skippedLines, 'line')} skipped as unparsable or not valid records.`);
  lines.push('', `Report: ${htmlPath}`);
  return lines.join('\n');
}
