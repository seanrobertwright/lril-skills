/**
 * The renderer: report model to a self-contained HTML dashboard (inline SVG, no external assets,
 * no JavaScript) and to a short Markdown summary for chat.
 *
 * PR titles and repo names come from GitHub and may hold markup, so every value passes through
 * esc(), every link through safeHref(), and the page carries a CSP that allows only its own
 * hashed stylesheet.
 */

import crypto from 'node:crypto';

import { RATE_FIELDS } from './quality.mjs';

export const TABLE_LIMIT = 100;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** A normalised http(s) URL, or null for anything else (javascript:, data:, relative, junk). */
export function safeHref(url) {
  if (typeof url !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
}

export function formatHours(hours) {
  if (hours === null || hours === undefined) return '—';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

/** A share as a whole percentage, or a dash when there was nothing to rate. */
export function formatPercent(rate) {
  if (rate === null || rate === undefined) return '—';
  return `${Math.round(rate * 100)}%`;
}

/** A per-PR average to one decimal place, or a dash when there was nothing to average. */
export function formatPerPr(value) {
  if (value === null || value === undefined) return '—';
  return value.toFixed(1);
}

const RATE_FORMATS = { percent: formatPercent, perPr: formatPerPr };

function rateProblems(row, where) {
  const problems = [];
  if (!Number.isInteger(row?.merged) || row.merged < 0) problems.push(`${where}: needs a non-negative integer merged`);
  for (const { key } of RATE_FIELDS) {
    const v = row?.[key];
    if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) problems.push(`${where}.${key}: must be null or a non-negative number`);
  }
  return problems;
}

function listProblems(list, where) {
  if (!Array.isArray(list)) return [`${where}: must be a list`];
  return list.flatMap((row, i) => rateProblems(row, `${where}[${i}]`));
}

function qualityProblems(quality) {
  if (quality === undefined) return [];
  if (!quality || typeof quality !== 'object') return ['quality: must be an object'];
  const problems = [];
  if (!Number.isInteger(quality.followUpDays)) problems.push('quality.followUpDays: must be an integer');
  problems.push(...rateProblems(quality.totals, 'quality.totals'));
  problems.push(...listProblems(quality.weeks, 'quality.weeks'));
  problems.push(...listProblems(quality.channels, 'quality.channels'));
  return problems;
}

/** A 0..1 share as a whole percentage, or a dash for no value. */
export function formatShare(share) {
  if (share === null || share === undefined) return '—';
  return `${Math.round(share * 100)}%`;
}

/** Throw if the model is not the shape the renderer expects. */
export function validateModel(model) {
  const problems = [];
  if (!model || typeof model !== 'object') throw new Error('report model: not an object');
  if (!model.range || typeof model.range.from !== 'string' || typeof model.range.to !== 'string') {
    problems.push('range: needs from and to');
  }
  if (!model.totals || !Number.isInteger(model.totals.mergedPrs)) problems.push('totals.mergedPrs: must be an integer');
  if (!Array.isArray(model.weeks)) problems.push('weeks: must be a list');
  else
    model.weeks.forEach((w, i) => {
      if (typeof w.week !== 'string' || !Number.isInteger(w.merged) || w.merged < 0) {
        problems.push(`weeks[${i}]: needs week and a non-negative integer merged`);
      }
    });
  if (!Array.isArray(model.prs)) problems.push('prs: must be a list');
  problems.push(...qualityProblems(model.quality));
  if (problems.length) throw new Error(`report model is not valid:\n  - ${problems.join('\n  - ')}`);
  return model;
}

function niceMax(value) {
  if (value <= 5) return Math.max(value, 1);
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

/** A bar chart over the weekly series. `pick(week)` gives the bar value (null for no bar). */
export function barChartSvg({ weeks, pick, label, describe, format = String }) {
  const width = 960;
  const height = 240;
  const pad = { top: 16, right: 12, bottom: 36, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const values = weeks.map(pick);
  const max = niceMax(Math.max(0, ...values.filter((v) => v !== null)));
  const slot = weeks.length ? plotW / weeks.length : plotW;
  const barW = Math.max(1, slot * 0.8);
  const out = [];

  out.push(
    `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`,
  );
  for (let i = 0; i <= 4; i += 1) {
    const v = (max * i) / 4;
    const y = pad.top + plotH - (plotH * i) / 4;
    out.push(`<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`);
    out.push(`<text class="tick" x="${pad.left - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${esc(format(v))}</text>`);
  }
  let lastMonth = null;
  weeks.forEach((w, i) => {
    const x = pad.left + i * slot + (slot - barW) / 2;
    const v = values[i];
    if (v !== null && v > 0) {
      const h = (plotH * v) / max;
      out.push(
        `<rect class="bar" x="${x.toFixed(1)}" y="${(pad.top + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${esc(describe(w))}</title></rect>`,
      );
    }
    const month = w.start.slice(0, 7);
    if (month !== lastMonth) {
      lastMonth = month;
      const m = Number(w.start.slice(5, 7));
      const text = m === 1 || i === 0 ? `${MONTHS[m - 1]} ${w.start.slice(0, 4)}` : MONTHS[m - 1];
      out.push(`<text class="tick" x="${(pad.left + i * slot).toFixed(1)}" y="${height - pad.bottom + 18}">${esc(text)}</text>`);
    }
  });
  out.push(`<line class="axis" x1="${pad.left}" x2="${width - pad.right}" y1="${pad.top + plotH}" y2="${pad.top + plotH}"/>`);
  out.push('</svg>');
  return out.join('');
}

const CSS = `
:root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #ffffff; --card: #f6f8fa; --line: #d1d9e0; --bar: #2f6fdb; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #9198a1; --bg: #0d1117; --card: #151b23; --line: #3d444d; --bar: #4c8df6; } }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); }
main { max-width: 1040px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { font-size: 26px; margin: 0 0 4px; }
h2 { font-size: 18px; margin: 36px 0 8px; }
.sub { color: var(--muted); margin: 0 0 24px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.tile { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
.tile .k { color: var(--muted); font-size: 13px; }
.tile .v { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
.chart { width: 100%; height: auto; display: block; }
.chart .bar { fill: var(--bar); }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .axis { stroke: var(--muted); stroke-width: 1; }
.chart .tick { fill: var(--muted); font-size: 12px; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
a { color: var(--bar); }
.note { color: var(--muted); font-size: 13px; }
.tag { color: var(--muted); font-size: 12px; border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; white-space: nowrap; }
.tag.warn { color: #b35900; border-color: #b35900; }
`;

function link(url, text) {
  const href = safeHref(url);
  return href ? `<a href="${esc(href)}" rel="noopener noreferrer">${esc(text)}</a>` : esc(text);
}

/** The issues a PR closes, each linked and flagged when reopened, or a "no issue" label. */
function issuesCell(pr) {
  const issues = pr.issues ?? [];
  if (issues.length === 0) return '<span class="tag">no issue</span>';
  return issues
    .map((issue) => {
      const flag = issue.reopened ? ' <span class="tag warn">reopened</span>' : '';
      return `${link(issue.url, `${issue.repo}#${issue.number}`)}${flag}`;
    })
    .join(', ');
}

function prRow(pr) {
  return `<tr><td>${esc(pr.mergedDate)}</td><td>${esc(pr.repo)}#${esc(pr.number)}</td><td>${link(pr.url, pr.title)}</td><td>${issuesCell(pr)}</td><td class="n">${esc(formatHours(pr.prTimeHours))}</td><td class="n">${esc(formatHours(pr.leadTimeHours))}</td></tr>`;
}

function rateCells(r) {
  return [r.merged, ...RATE_FIELDS.map(({ key, kind }) => RATE_FORMATS[kind](r[key]))]
    .map((v) => `<td class="n">${esc(v)}</td>`)
    .join('');
}

const RATE_HEADERS = ['Merged', ...RATE_FIELDS.map((f) => f.label)].map((label) => `<th scope="col">${esc(label)}</th>`).join('');

/** The quality section: rates per channel and per week. Empty when the model has no quality. */
function qualitySection(quality) {
  if (!quality) return '';
  const channelRows = quality.channels.map((c) => `<tr><td>${esc(c.channel)}</td>${rateCells(c)}</tr>`).join('');
  const weekRows = [...quality.weeks]
    .reverse()
    .map((w) => `<tr><td>${esc(w.week)}</td><td>${esc(w.start)}</td>${rateCells(w)}</tr>`)
    .join('');
  return `<h2>Quality</h2>
<p class="note">Reverted: a later revert PR, or a revert commit in a merged PR or on a default branch, names the PR or its merge commit. Followed up: a fix: PR within ${esc(quality.followUpDays)} days, in the same repo, touches the same files or names an issue the PR closes, so the latest ${esc(quality.followUpDays)} days are not final yet. Review rounds and failed CI check runs count only those before the merge, over the ${esc(quality.totals.detailed)} of ${esc(quality.totals.merged)} PRs whose detail was fetched.</p>
<h3>By channel</h3>
<table><thead><tr><th scope="col">Channel</th>${RATE_HEADERS}</tr></thead><tbody>${channelRows}</tbody></table>
<details>
<summary>Quality by week</summary>
<table><thead><tr><th scope="col">Week</th><th scope="col">Starts</th>${RATE_HEADERS}</tr></thead><tbody>${weekRows}</tbody></table>
</details>`;
}

export function renderHtml(model) {
  validateModel(model);
  const { range, totals, weeks, prs } = model;
  const styleHash = crypto.createHash('sha256').update(CSS).digest('base64');
  const avg = weeks.length ? (totals.mergedPrs / weeks.length).toFixed(1) : '0';
  const dropped = Object.entries(totals.dropped ?? {})
    .filter(([, n]) => n > 0)
    .map(([why, n]) => `${n} ${why}`)
    .join(', ');

  const mergedChart = barChartSvg({
    weeks,
    pick: (w) => w.merged,
    label: 'Merged pull requests per week',
    describe: (w) => `Week of ${w.start} (${w.week}): ${w.merged} merged`,
  });
  const timeChart = barChartSvg({
    weeks,
    pick: (w) => w.medianPrTimeHours,
    label: 'Median PR time per week, in hours',
    describe: (w) => `Week of ${w.start} (${w.week}): median PR time ${formatHours(w.medianPrTimeHours)}`,
    format: (v) => `${Math.round(v)} h`,
  });
  const shareChart = barChartSvg({
    weeks,
    pick: (w) => (w.issueClosingShare === null || w.issueClosingShare === undefined ? null : w.issueClosingShare * 100),
    label: 'Share of merged PRs per week that close an issue',
    describe: (w) =>
      `Week of ${w.start} (${w.week}): ${w.issueClosingPrs} of ${w.merged} close an issue (${formatShare(w.issueClosingShare)}), ${w.noIssuePrs} no issue`,
    format: (v) => `${Math.round(v)}%`,
  });
  const weekRows = [...weeks]
    .reverse()
    .map(
      (w) =>
        `<tr><td>${esc(w.week)}</td><td>${esc(w.start)}</td><td class="n">${esc(w.merged)}</td><td class="n">${esc(formatHours(w.medianPrTimeHours))}</td><td class="n">${esc(formatShare(w.issueClosingShare))}</td><td class="n">${esc(w.noIssuePrs)}</td><td class="n">${esc(formatHours(w.medianLeadTimeHours))}</td></tr>`,
    )
    .join('');
  const shown = prs.slice(0, TABLE_LIMIT);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'; img-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Shipping report ${esc(range.from)} to ${esc(range.to)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>Shipping report</h1>
<p class="sub">Merged pull requests from ${esc(range.from)} to ${esc(range.to)}. Weeks are ISO weeks in ${esc(range.timeZone)}.</p>
<div class="tiles">
<div class="tile"><div class="k">Merged PRs</div><div class="v">${esc(totals.mergedPrs)}</div></div>
<div class="tile"><div class="k">Per week (average)</div><div class="v">${esc(avg)}</div></div>
<div class="tile"><div class="k">Median PR time (opened to merged)</div><div class="v">${esc(formatHours(totals.medianPrTimeHours))}</div></div>
<div class="tile"><div class="k">Median lead time (issue opened to merged)</div><div class="v">${esc(formatHours(totals.medianLeadTimeHours))}</div></div>
<div class="tile"><div class="k">Issue-closing PRs</div><div class="v">${esc(totals.issueClosingPrs)}</div></div>
<div class="tile"><div class="k">No issue</div><div class="v">${esc(totals.noIssuePrs)}</div></div>
<div class="tile"><div class="k">Closed issue reopened</div><div class="v">${esc(totals.reopenedPrs)}</div></div>
</div>
<h2>Merged PRs per week</h2>
${mergedChart}
<h2>Median PR time per week</h2>
${timeChart}
<h2>Issue-closing share per week</h2>
<p class="note">Merged PRs that close a linked issue, as a share of all merged PRs that week. PRs with no linked issue still count as shipped.</p>
${shareChart}
<details>
<summary>Weekly numbers</summary>
<table><thead><tr><th scope="col">Week</th><th scope="col">Starts</th><th scope="col">Merged</th><th scope="col">Median PR time</th><th scope="col">Issue-closing</th><th scope="col">No issue</th><th scope="col">Median lead time</th></tr></thead><tbody>${weekRows}</tbody></table>
</details>
${qualitySection(model.quality)}
<h2>Recent merged PRs</h2>
<p class="note">${shown.length < prs.length ? `The ${esc(shown.length)} most recent of ${esc(prs.length)}.` : `All ${esc(prs.length)}.`}</p>
<table><thead><tr><th scope="col">Merged</th><th scope="col">PR</th><th scope="col">Title</th><th scope="col">Closes</th><th scope="col">PR time</th><th scope="col">Lead time</th></tr></thead><tbody>${shown.map(prRow).join('')}</tbody></table>
<p class="note">${dropped ? `Left out of every number: ${esc(dropped)}.` : 'Nothing was left out.'}</p>
</main>
</body>
</html>
`;
}

/** The short chat summary. Holds no PR titles, so it needs no Markdown escaping of GitHub text. */
export function renderMarkdown(model, htmlPath) {
  validateModel(model);
  const { range, totals, weeks } = model;
  const avg = weeks.length ? (totals.mergedPrs / weeks.length).toFixed(1) : '0';
  const lines = [
    `**Shipping report**, ${range.from} to ${range.to} (${range.timeZone})`,
    '',
    `- Merged PRs: **${totals.mergedPrs}** over ${weeks.length} weeks (${avg} a week on average)`,
    `- Median PR time, opened to merged: **${formatHours(totals.medianPrTimeHours)}**`,
    `- Median lead time, issue opened to merged: **${formatHours(totals.medianLeadTimeHours)}**`,
    `- Issue-closing PRs: **${totals.issueClosingPrs}**; no issue: **${totals.noIssuePrs}**; closed issue later reopened: **${totals.reopenedPrs}**`,
  ];
  const dropped = Object.entries(totals.dropped ?? {}).filter(([, n]) => n > 0);
  if (model.quality) {
    const q = model.quality.totals;
    lines.push(
      `- Quality: ${formatPercent(q.revertRate)} reverted, ${formatPercent(q.followUpRate)} followed up by a fix within ${model.quality.followUpDays} days, ${formatPerPr(q.reviewRoundsPerPr)} review rounds and ${formatPerPr(q.failedChecksPerPr)} failed CI runs per PR`,
    );
  }
  if (dropped.length) lines.push(`- Left out: ${dropped.map(([why, n]) => `${n} ${why}`).join(', ')}`);
  const recent = weeks.slice(-8).reverse();
  if (recent.length) {
    lines.push(
      '',
      '| Week | Starts | Merged | Issue-closing | Median PR time | Median lead time |',
      '|---|---|---:|---:|---:|---:|',
    );
    for (const w of recent) {
      lines.push(
        `| ${w.week} | ${w.start} | ${w.merged} | ${formatShare(w.issueClosingShare)} | ${formatHours(w.medianPrTimeHours)} | ${formatHours(w.medianLeadTimeHours)} |`,
      );
    }
  }
  if (htmlPath) lines.push('', `Dashboard: \`${htmlPath}\``);
  return lines.join('\n');
}
