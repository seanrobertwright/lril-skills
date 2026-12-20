/**
 * The renderer: report model to a self-contained HTML report (no external assets, no
 * JavaScript) and to a short Markdown summary for chat. The report is an evidence matrix: one row
 * per feature, each rate drawn as an inline SVG chart on a 0-100% scale (a dot for the value, a
 * translucent bar for its 90% range, a black tick at its bar, coloured by state) with its counts
 * under it, frequency as a coloured number against its bar, and a verdict pill (solid when firm,
 * dashed and "Leaning ..." when leaning) with its reasons. The SVGs are styled only through
 * classes in the hashed stylesheet, so the CSP needs no inline styles. Retired features follow
 * the table in a "Retired" list with their lifetime numbers (every record up to the window's end)
 * and no verdict. A feature with qualitative notes gets a "Notes" line after its reasons, a
 * `<details>` that expands to the notes dated in the window (for a retired feature, up to the
 * window's end); `## app` notes, when the plan declares no `app` feature, get the same block
 * above the features table.
 *
 * Feature ids, event names, descriptions and inbox file names come from the plan, the records and
 * the inbox, so every value passes through esc(), every link through safeHref(), and the page
 * carries a CSP that allows only its own hashed stylesheet. Note text and headings come from the
 * hand-kept `notes.md` and are escaped the same way.
 */

import crypto from 'node:crypto';

import { parseTimestamp, readableUtc } from './dates.mjs';
import { MAX_LISTED } from './capped.mjs';
import { count } from './text.mjs';
import { MIN_EXPOSURE_DAYS } from './verdict.mjs';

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

function percent(rate) {
  return `${Math.round(rate * 100)}%`;
}

/** Adoption in words, such as `3 of 7 people (43%)`. */
function adoptionText({ adopters, eligible, rate }) {
  if (rate === null) return 'no eligible people';
  return `${adopters} of ${count(eligible, 'person', 'people')} (${percent(rate)})`;
}

/**
 * The window in words. Records outside it are left out, except that a retired feature's numbers
 * also count the records before it, so with retired features the sentence says so.
 */
function windowText({ weeks, from, to, recordsOutside }, hasRetired) {
  let outside = '';
  if (recordsOutside > 0) {
    outside = hasRetired
      ? `, ${count(recordsOutside, 'record')} outside it left out, except that the Retired list also counts those before it`
      : `, ${count(recordsOutside, 'record')} outside it left out`;
  }
  return `the ${count(weeks, 'ISO week')} from ${from} to ${to}${outside}`;
}

function periodText(period) {
  if (period === null) return 'no records';
  return `${readableUtc(parseTimestamp(period.from))} to ${readableUtc(parseTimestamp(period.to))}`;
}

const STYLE = `
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; margin: 2rem auto; max-width: 1080px; padding: 0 1rem; }
h1 { font-size: 1.6rem; margin-bottom: .25rem; }
h2 { font-size: 1.15rem; margin-top: 2rem; }
.meta { color: #59636e; margin: .25rem 0; }
.warning { color: #9a6700; font-weight: 600; margin: .5rem 0; }
table { border-collapse: collapse; width: 100%; margin-top: 1rem; }
th, td { text-align: left; vertical-align: top; padding: .5rem .75rem; border-bottom: 1px solid #d1d9e0; }
th { font-size: .85rem; color: #59636e; font-weight: 600; }
.id { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-weight: 600; }
.desc { display: block; }
.facts, .events { display: block; color: #59636e; font-size: .85rem; }
.count { font-variant-numeric: tabular-nums; }
.empty { color: #59636e; font-style: italic; }
.measure span { display: block; }
.measure .value { display: inline; font-weight: 700; font-size: 1.1rem; font-variant-numeric: tabular-nums; }
.measure .count, .bar, .note { color: #59636e; font-size: .85rem; }
.chart { display: block; width: 150px; height: 22px; }
.chart .track { stroke: #d1d9e0; stroke-width: 2; }
.chart .range { stroke-width: 6; stroke-linecap: round; opacity: .4; }
.chart .tick { stroke: #000; stroke-width: 1.5; }
.meets .dot { fill: #1a7f37; } .meets .range { stroke: #1a7f37; } .meets .value { color: #1a7f37; }
.borderline .dot { fill: #9a6700; } .borderline .range { stroke: #9a6700; } .borderline .value { color: #9a6700; }
.misses .dot { fill: #cf222e; } .misses .range { stroke: #cf222e; } .misses .value { color: #cf222e; }
.sample .dot { fill: #59636e; } .sample .range { stroke: #59636e; }
.legend { display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; list-style: none; padding: 0; margin: 1rem 0 0; color: #59636e; font-size: .85rem; align-items: center; }
.legend li { display: flex; align-items: center; gap: .4rem; }
.legend svg { width: 28px; height: 22px; }
.swatch { display: inline-block; width: .8rem; height: .8rem; border-radius: 50%; }
.meets .swatch { background: #1a7f37; } .borderline .swatch { background: #9a6700; } .misses .swatch { background: #cf222e; }
.pill { display: inline-block; padding: .1rem .6rem; border: 2px solid; border-radius: 999px; font-size: .85rem; font-weight: 600; color: #fff; white-space: nowrap; }
.pill.keep { background: #1a7f37; border-color: #1a7f37; }
.pill.improve { background: #9a6700; border-color: #9a6700; }
.pill.cut { background: #cf222e; border-color: #cf222e; }
.pill.not-enough-data { background: #59636e; border-color: #59636e; }
.pill.leaning { background: transparent; border-style: dashed; }
.pill.leaning.keep { color: #1a7f37; }
.pill.leaning.improve { color: #9a6700; }
.pill.leaning.cut { color: #cf222e; }
.retired { list-style: none; padding: 0; margin: .5rem 0 0; }
.retired li { padding: .5rem 0; border-bottom: 1px solid #d1d9e0; }
.reason { display: block; margin-top: .25rem; }
.note { display: block; }
.notes { display: block; margin: .25rem 0 0; font-size: .85rem; }
.notes summary { cursor: pointer; }
.notes ul { margin: .25rem 0 0; padding-left: 1.25rem; list-style: disc; }
.notes li, .retired .notes li { border: 0; padding: 0; }
.note-date { color: #59636e; font-variant-numeric: tabular-nums; }
`;

const VERDICT_LABELS = { keep: 'Keep', improve: 'Improve', cut: 'Cut', 'not-enough-data': 'Not enough data' };

/** A verdict's pill text: `Keep`, or `Leaning keep` when it rests on a borderline measure. */
function verdictLabel({ kind, leaning }) {
  const label = VERDICT_LABELS[kind];
  return leaning ? `Leaning ${label.toLowerCase()}` : label;
}

const STATE_TEXT = { meets: 'clearly meets', borderline: 'borderline', misses: 'clearly misses' };

/** Under this many eligible people a rate shows its counts first, then its percentage. */
export const COUNTS_FIRST_BELOW = 20;

/** A frequency to at most one decimal place. */
function decimal(value) {
  return String(Math.round(value * 10) / 10);
}

/** Chart geometry, in SVG user units: the 0-100% scale runs from PAD to WIDTH - PAD. */
const WIDTH = 150;
const HEIGHT = 22;
const PAD = 6;
const MID = HEIGHT / 2;

/** A rate (0..1) as an x position on the chart, to two decimals. */
function xOf(rate) {
  return Math.round((PAD + rate * (WIDTH - 2 * PAD)) * 100) / 100;
}

/**
 * The inline SVG for one judged rate: a grey track, the translucent 90% range, a black tick at the
 * bar and a dot at the value. Colour comes from the state class on the enclosing cell.
 */
function rateChart(name, m, k, n) {
  const label = `${name}: ${percent(m.rate)} (${k} of ${n}), 90% range ${percent(m.interval.low)} to ${percent(
    m.interval.high,
  )}, bar ${percent(m.bar)}, ${STATE_TEXT[m.state]}`;
  const tick = xOf(m.bar);
  return (
    `<svg class="chart" role="img" aria-label="${esc(label)}" viewBox="0 0 ${esc(WIDTH)} ${esc(HEIGHT)}" width="${esc(WIDTH)}" height="${esc(HEIGHT)}">` +
    `<title>${esc(label)}</title>` +
    `<line class="track" x1="${esc(PAD)}" x2="${esc(WIDTH - PAD)}" y1="${esc(MID)}" y2="${esc(MID)}"/>` +
    `<line class="range" x1="${esc(xOf(m.interval.low))}" x2="${esc(xOf(m.interval.high))}" y1="${esc(MID)}" y2="${esc(MID)}"/>` +
    `<line class="tick" x1="${esc(tick)}" x2="${esc(tick)}" y1="2" y2="${esc(HEIGHT - 2)}"/>` +
    `<circle class="dot" cx="${esc(xOf(m.rate))}" cy="${esc(MID)}" r="4.5"/>` +
    `</svg>`
  );
}

/** A rate's counts line: `7 of 9 · 78%` under COUNTS_FIRST_BELOW eligible people, `78% · 7 of 9` from there. */
function countsText(k, n, rate, eligible) {
  return eligible < COUNTS_FIRST_BELOW ? `${k} of ${n} · ${percent(rate)}` : `${percent(rate)} · ${k} of ${n}`;
}

const empty = (text) => `<span class="empty">${esc(text)}</span>`;

/** One rate cell: the chart and its counts, or why it has none. */
function rateCell(name, m, k, n, eligible, noData, extra = '') {
  if (m.state === 'not-judged') return cell(empty('not judged'), m.state);
  if (m.state === 'no-data') return cell(empty(noData), m.state);
  return cell(`${rateChart(name, m, k, n)}<span class="count">${esc(countsText(k, n, m.rate, eligible))}</span>${extra}`, m.state);
}

/** Completion counts finishes capped at starts; when more finishes were recorded, say so. */
function completionCell(m, eligible) {
  if (m.starts === null) return rateCell('Completion', m, 0, 0, eligible, 'no starts');
  const counted = Math.min(m.finishes, m.starts);
  const extra =
    m.finishes > counted
      ? `<span class="note">${esc(`${count(m.finishes, 'finish', 'finishes')} recorded; counted as ${counted}, the number of starts`)}</span>`
      : '';
  return rateCell('Completion', m, counted, m.starts, eligible, 'no starts', extra);
}

function frequencyCell(m) {
  if (m.state === 'no-data') return cell(empty('no adopters'), m.state);
  if (m.value === null) return cell(empty('not judged'), m.state);
  const value = `<span><span class="value">${esc(decimal(m.value))}</span> uses per active week</span>`;
  if (m.state === 'not-judged') return cell(`${value}${empty('not judged')}`, m.state);
  return cell(`${value}<span class="bar">${esc(`bar ${decimal(m.bar)} per week, ${STATE_TEXT[m.state]}`)}</span>`, m.state);
}

function cell(body, state) {
  return `<td class="measure ${esc(state)}">${body}</td>`;
}

function verdictCell(f) {
  const { verdict } = f;
  const style = verdict.leaning ? 'leaning' : 'firm';
  const pill = `<span class="pill ${esc(verdict.kind)} ${style}">${esc(verdictLabel(verdict))}</span>`;
  const reasons = verdict.reasons.map((r) => `<span class="reason">${esc(r)}</span>`).join('');
  const borderline = verdict.leaning
    ? `<span class="note">${esc(`Leaning because borderline: ${verdict.borderline.join(', ')}`)}</span>`
    : '';
  return `<td>${pill}${reasons}${borderline}${notesBlock(f.notes)}</td>`;
}

function featureRow(f) {
  const { adoption, retention, frequency, completion } = f.measures;
  const facts = `${f.tier} tier · ${count(f.eligible, 'person', 'people')} eligible · ${count(f.exposureDays, 'day')} of exposure · added in ${f.added}`;
  return `<tr>
<td><span class="id">${esc(f.id)}</span><span class="desc">${esc(f.description)}</span><span class="facts">${esc(facts)}</span><span class="events">Events: ${f.events
    .map(esc)
    .join(', ')}</span></td>
${rateCell('Adoption', adoption, adoption.adopters, adoption.eligible, f.eligible, 'no eligible people')}
${rateCell('Retention', retention, retention.retained, retention.adopters, f.eligible, 'no adopters')}
${frequencyCell(frequency)}
${completionCell(completion, f.eligible)}
${verdictCell(f)}
</tr>`;
}

/** A legend sample: a small SVG holding one chart part, hidden from assistive tech. */
function sample(part) {
  return `<svg class="sample" aria-hidden="true" viewBox="0 0 28 ${esc(HEIGHT)}" width="28" height="${esc(HEIGHT)}">${part}</svg>`;
}

const LEGEND = `<ul class="legend" aria-label="How to read the charts">
<li>${sample(`<circle class="dot" cx="14" cy="${esc(MID)}" r="4.5"/>`)}Dot: the value</li>
<li>${sample(`<line class="range" x1="5" x2="23" y1="${esc(MID)}" y2="${esc(MID)}"/>`)}Translucent bar: the 90% range</li>
<li>${sample(`<line class="tick" x1="14" x2="14" y1="2" y2="${esc(HEIGHT - 2)}"/>`)}Black tick: the bar the measure is judged against</li>
<li class="meets"><span class="swatch"></span>Clearly meets: the whole range is at or above the bar</li>
<li class="borderline"><span class="swatch"></span>Borderline: the range straddles the bar (frequency: within 25% of it)</li>
<li class="misses"><span class="swatch"></span>Clearly misses: the whole range is below the bar</li>
</ul>`;

/** What was kept and from where, such as `412 distinct records kept from 3 run files`. */
function recordsText({ records, files, zips }) {
  const inZips = zips > 0 ? `, counting those inside ${count(zips, 'zip export')}` : '';
  return `${count(records, 'distinct record')} kept from ${count(files, 'run file')}${inZips}`;
}

/**
 * A warning when the window is too short for any verdict: exposure runs from a first record to
 * the last, so it is at most one day less than the window's length. Null when a verdict is possible.
 */
function shortWindowWarning({ days }) {
  if (days - 1 >= MIN_EXPOSURE_DAYS) return null;
  return `This window is too short for any verdict: it spans ${count(days, 'day')}, and a feature needs at least ${MIN_EXPOSURE_DAYS} days of exposure. Use a longer --window.`;
}

/** One retired feature: its id, description, retirement version and lifetime numbers. */
function retiredItem(f) {
  const { adoption, retention, frequency, completion } = f.measures;
  const parts = [
    `Retired in ${f.retired}, added in ${f.added}.`,
    `Adoption: ${adoptionText(adoption)}.`,
    `Retention: ${retention.rate === null ? 'no adopters' : `${retention.retained} of ${retention.adopters} (${percent(retention.rate)})`}.`,
    `Frequency: ${frequency.value === null ? 'no adopters' : `${decimal(frequency.value)} uses per active week`}.`,
  ];
  if (completion.starts !== null) {
    const counted = Math.min(completion.finishes, completion.starts);
    const more = completion.finishes > counted ? ` ${count(completion.finishes, 'finish', 'finishes')} recorded; counted as ${counted}, the number of starts.` : '';
    parts.push(`Completion: ${completion.rate === null ? 'no starts' : `${counted} of ${completion.starts} (${percent(completion.rate)})`}.${more}`);
  }
  return `<li><span class="id">${esc(f.id)}</span> ${esc(f.description)}<span class="events">${esc(parts.join(' '))}</span>${notesBlock(f.notes)}</li>`;
}

function retiredSection(retired) {
  if (retired.length === 0) return '';
  return `<h2 id="retired">Retired</h2>
<p class="meta">Retired features have no verdict. Their numbers are lifetime totals: they count every record from versions
before they were retired, up to the end of the window, however old. Their notes likewise include those dated before the
window.</p>
<ul class="retired">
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
<li>${esc(`Counts come first ("7 of 9 · 78%") for a feature with fewer than ${COUNTS_FIRST_BELOW} eligible people, because a percentage of so few people swings widely with each one. A dashed "Leaning" pill marks a verdict that rests on a borderline measure.`)}</li>
${unknownItem}
${notesDataItems(model.notes)}</ul>`;
}

/** The whole report page. */
export function renderHtml(model) {
  const styleHash = crypto.createHash('sha256').update(STYLE).digest('base64');
  const notesHref = safeHref('#data-notes');
  const { inputs, people } = model;
  const rows = model.features.map(featureRow).join('\n');
  const warning = shortWindowWarning(model.window);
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
<p class="meta">Window: ${esc(windowText(model.window, model.retired.length > 0))}. Records from ${esc(periodText(model.period))}. Generated ${esc(readableUtc(parseTimestamp(model.generatedAt)))}.</p>
<p class="meta">${esc(count(people.active, 'person', 'people'))} active on ${esc(count(people.installs, 'install'))}. ${esc(recordsText(inputs))}. Dev builds are excluded. <a href="${esc(notesHref)}">Data notes</a></p>
${warning === null ? '' : `<p class="warning">${esc(warning)}</p>\n`}</header>
<main>
${appNotesBlock(model.notes.app)}<h2>Features</h2>
<p class="meta">A person is a user label, or an install with none: once any record from an install carries a user label, all of that install's records count under a label. A person is eligible for a feature from their first record on a version at or above the one that added it. Adoption is eligible people who used the feature. Retention is adopters who used it again in a later week. Frequency is the median uses per active week among adopters. Completion is finishes out of starts. Each rate shows its 90% range; a measure is borderline when that range straddles its bar, or for frequency when it is within 25% of its bar. A verdict resting on a borderline measure is leaning.</p>
${LEGEND}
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
    lines.push(`No active people in ${recordsText(inputs)}. Dev builds are excluded.`);
  } else {
    lines.push(
      `${count(people.active, 'person', 'people')} active on ${count(people.installs, 'install')}, ` +
        `${recordsText(inputs)}. Dev builds are excluded.`,
    );
    lines.push(
      '',
      ...model.features.map(
        (f) => `- ${code(f.id)}: ${adoptionText(f.measures.adoption)} used it. ${verdictLabel(f.verdict)}: ${f.verdict.reasons.join(' ')}`,
      ),
    );
  }
  const warning = shortWindowWarning(model.window);
  if (warning !== null) lines.push('', warning);
  if (model.retired.length > 0) lines.push('', `Retired: ${model.retired.map((f) => code(f.id)).join(', ')}.`);
  if (inputs.skippedLines > 0) lines.push('', `${count(inputs.skippedLines, 'line')} skipped as unparsable or not valid records.`);
  lines.push('', `Report: ${htmlPath}`);
  return lines.join('\n');
}
