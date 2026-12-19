/**
 * The renderer: report model to a self-contained HTML report (no external assets, no
 * JavaScript) and to a short Markdown summary for chat.
 *
 * Feature ids, event names and descriptions come from the plan and the records, so every value
 * passes through esc(), every link through safeHref(), and the page carries a CSP that allows
 * only its own hashed stylesheet.
 */

import crypto from 'node:crypto';

import { readableUtc, parseTimestamp } from './dates.mjs';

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
  if (rate === null) return 'no active people';
  return `${adopters} of ${count(eligible, 'person', 'people')} (${percent(rate)})`;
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
`;

function featureRow(f) {
  return `<tr>
<td><span class="id">${esc(f.id)}</span><span class="desc">${esc(f.description)}</span><span class="events">Added in ${esc(f.added)}. Events: ${f.events.map(esc).join(', ')}</span></td>
<td class="count">${esc(adoptionText(f.adoption))}</td>
</tr>`;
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
<p class="meta">Records from ${esc(periodText(model.period))}. Generated ${esc(readableUtc(parseTimestamp(model.generatedAt)))}.</p>
<p class="meta">${esc(count(people.active, 'person', 'people'))} active on ${esc(count(people.installs, 'install'))}. ${esc(count(inputs.records, 'record'))} read from ${esc(count(inputs.files, 'file'))}. Dev builds are excluded. <a href="${esc(notesHref)}">Data notes</a></p>
</header>
<main>
<h2>Adoption</h2>
<p class="meta">Adoption is the people who used a feature out of everyone active. A person is counted by their user label when the app sets one, and by install otherwise.</p>
<table>
<thead><tr><th scope="col">Feature</th><th scope="col">Adoption</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<h2 id="data-notes">Data notes</h2>
<ul>
<li>Inbox read: <span class="id">${esc(inputs.folder)}</span></li>
<li>Run files read: ${esc(inputs.files)}</li>
<li>Records read: ${esc(inputs.records)}</li>
<li>Lines skipped (not a v1 record): ${esc(inputs.skippedLines)}</li>
<li>Dev records excluded: ${esc(inputs.devExcluded)}</li>
</ul>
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
    lines.push('', ...model.features.map((f) => `- ${code(f.id)}: ${adoptionText(f.adoption)}`));
  }
  if (inputs.skippedLines > 0) lines.push('', `${count(inputs.skippedLines, 'line')} skipped as not v1 records.`);
  lines.push('', `Report: ${htmlPath}`);
  return lines.join('\n');
}
