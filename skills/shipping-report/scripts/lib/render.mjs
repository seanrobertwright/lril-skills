/**
 * The renderer: report model to a self-contained HTML dashboard (inline SVG, no external assets,
 * no JavaScript) and to a short Markdown summary for chat.
 *
 * PR titles and repo names come from GitHub and may hold markup, so every value passes through
 * esc(), every link through safeHref(), and the page carries a CSP that allows only its own
 * hashed stylesheet.
 */

import crypto from 'node:crypto';

import { CHANNELS } from './analyze.mjs';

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

/** How each channel reads on the dashboard. `local` is inferred terminal-or-Quay work. */
export const CHANNEL_LABELS = {
  factory: 'factory',
  archon: 'archon',
  cloud: 'cloud',
  quay: 'quay',
  terminal: 'terminal',
  local: 'local (terminal or Quay)',
};
const CHANNEL_COLORS = {
  factory: '#8250df',
  archon: '#2f6fdb',
  cloud: '#1a7f37',
  quay: '#bf8700',
  terminal: '#cf222e',
  local: '#8c959f',
};

export function formatPercent(rate) {
  return rate === null || rate === undefined ? '—' : `${Math.round(rate * 100)}%`;
}

export function formatHours(hours) {
  if (hours === null || hours === undefined) return '—';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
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
  if (Array.isArray(model.weeks))
    model.weeks.forEach((w, i) => {
      if (!w.byChannel || typeof w.byChannel !== 'object') problems.push(`weeks[${i}]: needs byChannel`);
    });
  if (!model.archon || !model.archon.matchRate || !Array.isArray(model.archon.matchRate.repos)) {
    problems.push('archon: needs matchRate with a repos list');
  }
  if (!Array.isArray(model.prs)) problems.push('prs: must be a list');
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

/** Channels with at least one PR in the range, highest priority first. */
function channelsPresent(model) {
  return CHANNELS.filter((c) => (model.totals.byChannel?.[c] ?? 0) > 0);
}

/** A stacked bar chart: one bar per week, one segment per channel in `channels`. */
export function channelChartSvg({ weeks, channels, label }) {
  const width = 960;
  const height = 240;
  const pad = { top: 16, right: 12, bottom: 36, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...weeks.map((w) => w.merged)));
  const slot = weeks.length ? plotW / weeks.length : plotW;
  const barW = Math.max(1, slot * 0.8);
  const out = [];

  out.push(
    `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`,
  );
  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + plotH - (plotH * i) / 4;
    out.push(`<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`);
    out.push(`<text class="tick" x="${pad.left - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${esc(String((max * i) / 4))}</text>`);
  }
  let lastMonth = null;
  weeks.forEach((w, i) => {
    const x = pad.left + i * slot + (slot - barW) / 2;
    let base = pad.top + plotH;
    for (const channel of channels) {
      const n = w.byChannel?.[channel] ?? 0;
      if (n <= 0) continue;
      const h = (plotH * n) / max;
      base -= h;
      out.push(
        `<rect class="bar ch-${channel}" x="${x.toFixed(1)}" y="${base.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${esc(`Week of ${w.start} (${w.week}): ${n} ${CHANNEL_LABELS[channel]}`)}</title></rect>`,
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

function legend(channels) {
  const items = channels.map((c) => `<li><span class="sw ch-${c}"></span>${esc(CHANNEL_LABELS[c])}</li>`);
  return `<ul class="legend">${items.join('')}</ul>`;
}

function matchRateSection(archon) {
  const intro =
    '<p class="note">The share of completed Archon implement runs matched to a merged PR, by the run\'s repo and ticket. ' +
    'A low rate means the Archon numbers rest on few confirmed matches.</p>';
  if (!archon.available) {
    return `${intro}<p class="note">Archon runs could not be read (${esc(archon.problem)}), so no PR was matched to an Archon run.</p>`;
  }
  const { repos, total } = archon.matchRate;
  if (repos.length === 0) return `${intro}<p class="note">No completed Archon implement runs in this range.</p>`;
  const row = (r) =>
    `<td class="n">${esc(r.completedRuns)}</td><td class="n">${esc(r.matchedRuns)}</td><td class="n">${esc(formatPercent(r.rate))}</td>`;
  const rows = repos.map((r) => `<tr><td>${esc(r.repo)}</td>${row(r)}</tr>`).join('');
  return (
    `${intro}<table><thead><tr><th scope="col">Repo</th><th scope="col">Completed implement runs</th>` +
    `<th scope="col">Matched to a merged PR</th><th scope="col">Match rate</th></tr></thead>` +
    `<tbody>${rows}</tbody><tfoot><tr><th scope="row">All repos</th>${row(total)}</tr></tfoot></table>`
  );
}

const CHANNEL_CSS = Object.entries(CHANNEL_COLORS)
  .map(([c, color]) => `.chart .ch-${c}, .legend .ch-${c} { fill: ${color}; background: ${color}; }`)
  .join('\n');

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
.legend { list-style: none; display: flex; flex-wrap: wrap; gap: 16px; padding: 0; margin: 4px 0 8px; font-size: 13px; }
.legend .sw { display: inline-block; width: 12px; height: 12px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
${CHANNEL_CSS}
`;

function prRow(pr) {
  const href = safeHref(pr.url);
  const title = href ? `<a href="${esc(href)}" rel="noopener noreferrer">${esc(pr.title)}</a>` : esc(pr.title);
  const channel = `${esc(pr.channel)} <span class="note">(${esc(pr.confidence)} from ${esc(pr.inferredFrom)})</span>`;
  return `<tr><td>${esc(pr.mergedDate)}</td><td>${esc(pr.repo)}#${esc(pr.number)}</td><td>${title}</td><td>${channel}</td><td class="n">${esc(formatHours(pr.prTimeHours))}</td></tr>`;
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
  const channels = channelsPresent(model);
  const channelChart = channelChartSvg({ weeks, channels, label: 'Merged pull requests per week, by channel' });
  const channelHeads = channels.map((c) => `<th scope="col">${esc(c)}</th>`).join('');
  const weekRows = [...weeks]
    .reverse()
    .map(
      (w) =>
        `<tr><td>${esc(w.week)}</td><td>${esc(w.start)}</td><td class="n">${esc(w.merged)}</td>` +
        channels.map((c) => `<td class="n">${esc(w.byChannel[c])}</td>`).join('') +
        `<td class="n">${esc(formatHours(w.medianPrTimeHours))}</td></tr>`,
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
</div>
<h2>Merged PRs per week</h2>
${mergedChart}
<h2>Merged PRs per week by channel</h2>
${legend(channels)}
${channelChart}
<p class="note">Every channel here is inferred from past evidence: an Archon run on the PR's ticket, a Claude Code session in an Archon worktree on its branch, or a claude.ai/code session trailer (cloud). Anything else is local, terminal or Quay, which past work cannot tell apart.</p>
<h2>Archon match rate</h2>
${matchRateSection(model.archon)}
<h2>Median PR time per week</h2>
${timeChart}
<details>
<summary>Weekly numbers</summary>
<table><thead><tr><th scope="col">Week</th><th scope="col">Starts</th><th scope="col">Merged</th>${channelHeads}<th scope="col">Median PR time</th></tr></thead><tbody>${weekRows}</tbody></table>
</details>
<h2>Recent merged PRs</h2>
<p class="note">${shown.length < prs.length ? `The ${esc(shown.length)} most recent of ${esc(prs.length)}.` : `All ${esc(prs.length)}.`}</p>
<table><thead><tr><th scope="col">Merged</th><th scope="col">PR</th><th scope="col">Title</th><th scope="col">Channel</th><th scope="col">PR time</th></tr></thead><tbody>${shown.map(prRow).join('')}</tbody></table>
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
  ];
  const split = channelsPresent(model).map((c) => `${CHANNEL_LABELS[c]} ${totals.byChannel[c]}`);
  if (split.length) lines.push(`- By channel (inferred): ${split.join(', ')}`);
  const { archon } = model;
  if (!archon.available) lines.push(`- Archon runs not read: ${archon.problem}`);
  else if (archon.matchRate.total.completedRuns === 0) lines.push('- Archon match rate: no completed implement runs in range');
  else {
    const t = archon.matchRate.total;
    lines.push(
      `- Archon match rate: **${formatPercent(t.rate)}** (${t.matchedRuns} of ${t.completedRuns} completed implement runs matched to a merged PR)`,
    );
  }
  const dropped = Object.entries(totals.dropped ?? {}).filter(([, n]) => n > 0);
  if (dropped.length) lines.push(`- Left out: ${dropped.map(([why, n]) => `${n} ${why}`).join(', ')}`);
  const recent = weeks.slice(-8).reverse();
  if (recent.length) {
    lines.push('', '| Week | Starts | Merged | Median PR time |', '|---|---|---:|---:|');
    for (const w of recent) lines.push(`| ${w.week} | ${w.start} | ${w.merged} | ${formatHours(w.medianPrTimeHours)} |`);
  }
  if (htmlPath) lines.push('', `Dashboard: \`${htmlPath}\``);
  return lines.join('\n');
}
