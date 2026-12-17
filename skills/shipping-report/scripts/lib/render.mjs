/**
 * The renderer: report model to a self-contained HTML dashboard (inline SVG, no external assets,
 * no JavaScript) and to a short Markdown summary for chat.
 *
 * PR titles and repo names come from GitHub and may hold markup, so every value passes through
 * esc(), every link through safeHref(), and the page carries a CSP that allows only its own
 * hashed stylesheet.
 */

import crypto from 'node:crypto';

import { CHANNELS, Confidence } from './analyze.mjs';
import { ARCHON_COST_KEYS } from './effort.mjs';
import { RATE_FIELDS } from './quality.mjs';
import { isCount } from './volume.mjs';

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

/**
 * How each channel reads on the dashboard: its label and its colour. Every label on the page comes
 * from here. `local` is inferred terminal-or-Quay work.
 */
const CHANNEL_STYLE = {
  factory: { label: 'factory', color: '#8250df' },
  archon: { label: 'archon', color: '#2f6fdb' },
  cloud: { label: 'cloud', color: '#1a7f37' },
  quay: { label: 'quay', color: '#bf8700' },
  terminal: { label: 'terminal', color: '#cf222e' },
  local: { label: 'local (terminal or Quay)', color: '#8c959f' },
};

/** The dashboard label for a channel, or the raw key for one the table doesn't know. */
function channelLabel(channel) {
  return Object.hasOwn(CHANNEL_STYLE, channel) ? CHANNEL_STYLE[channel].label : String(channel ?? '');
}

/** How many of `n` PRs are stamped and how many inferred, such as "1 stamped, 2 inferred". */
function stampSplit(n, stamped) {
  const parts = [];
  if (stamped > 0) parts.push(`${stamped} stamped`);
  if (n - stamped > 0) parts.push(`${n - stamped} inferred`);
  return parts.join(', ');
}

/**
 * A channel figure marked as stamped or inferred: `n` PRs, of which `stamped` carry a Shipped-Via
 * stamp, such as "3 (1 stamped, 2 inferred)". Zero reads as a plain "0".
 */
export function channelFigure(n, stamped = 0) {
  return n ? `${n} (${stampSplit(n, stamped)})` : '0';
}

/** How many of a week's or the totals' PRs in channel `c` are stamped; zero when the model has no split. */
function stampedOf(row, c) {
  return row.stampedByChannel?.[c] ?? 0;
}

export function formatPercent(rate) {
  return rate === null || rate === undefined ? '—' : `${Math.round(rate * 100)}%`;
}

export function formatHours(hours) {
  if (hours === null || hours === undefined) return '—';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

/** A per-PR average to one decimal place, or a dash when there was nothing to average. */
export function formatPerPr(value) {
  if (value === null || value === undefined) return '—';
  return value.toFixed(1);
}

const RATE_FORMATS = { percent: formatPercent, perPr: formatPerPr };

/** A count with thousands separators, signed with `sign` (`+`, `−` or none), or a dash for none. */
export function formatCount(n, sign = '') {
  if (n === null || n === undefined) return '—';
  return `${sign}${n.toLocaleString('en-US')}`;
}

/** Merged PRs per hands-on hour to two decimal places, or a dash when there were no hours. */
export function formatPerHour(value) {
  if (value === null || value === undefined) return '—';
  return value.toFixed(2);
}

/** A token count in short form (`950`, `12.3k`, `4.5M`, `1.2B`), or a dash for no record. */
export function formatTokens(value) {
  if (value === null || value === undefined) return '—';
  for (const [size, suffix] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ]) {
    if (value >= size) return `${(value / size).toFixed(1)}${suffix}`;
  }
  return String(Math.round(value));
}

/**
 * A dollar figure. Every dollar amount on the dashboard and in chat comes from Archon's own
 * per-run cost, which is what the API would have charged, not what was paid, so the label is part
 * of the figure and no dollar amount can be shown without it.
 */
export function formatUsd(value) {
  if (value === null || value === undefined) return '—';
  const amount = value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `$${amount} API-equivalent`;
}

/** Hands-on time in hours to one decimal place, however long it is. */
export function formatHandsOn(hours) {
  return `${hours.toFixed(1)} h`;
}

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


/** Problems with the optional direct-push bucket (see pushes.mjs). */
function pushProblems(pushes) {
  if (pushes === undefined) return [];
  if (!pushes || typeof pushes !== 'object') return ['pushes: must be an object'];
  const problems = [];
  if (!isCount(pushes.total)) problems.push('pushes.total: must be a non-negative integer');
  if (!Array.isArray(pushes.weeks) || pushes.weeks.some((w) => typeof w?.week !== 'string' || !isCount(w.pushes))) {
    problems.push('pushes.weeks: must be a list of { week, pushes }');
  }
  if (!Array.isArray(pushes.repos) || pushes.repos.some((r) => typeof r?.repo !== 'string' || !isCount(r.pushes))) {
    problems.push('pushes.repos: must be a list of { repo, pushes }');
  }
  if (!Array.isArray(pushes.recent)) problems.push('pushes.recent: must be a list');
  return problems;
}

/** Problems with the optional line-count settings. */
function lineCountProblems(lineCounts) {
  if (lineCounts === undefined) return [];
  if (!lineCounts || !Array.isArray(lineCounts.exclude) || !isCount(lineCounts.measuredPrs)) {
    return ['lineCounts: needs an exclude list and a non-negative integer measuredPrs'];
  }
  return [];
}

/** A non-negative number, integer or not (hours, tokens, dollars). */
const isNonNegative = (v) => Number.isFinite(v) && v >= 0;
const isNonNegativeOrNull = (v) => v === null || isNonNegative(v);

/** Problems with the effort section (see effort.mjs). An absent section is allowed. */
function effortProblems(effort) {
  if (effort === undefined) return [];
  if (!effort || typeof effort !== 'object') return ['effort: must be an object'];
  const problems = [];
  for (const key of ['gapMinutes', 'handsOnHours', 'sessions']) {
    if (!isNonNegative(effort[key])) problems.push(`effort.${key}: must be a non-negative number`);
  }
  const rowProblems = (r, where) => {
    if (!r || typeof r !== 'object') return [`${where}: must be an object`];
    const out = [];
    if (!Number.isInteger(r.merged) || r.merged < 0) out.push(`${where}.merged: must be a non-negative integer`);
    for (const key of ['prsPerHandsOnHour', 'tokens', 'tokensPerPr']) {
      if (!isNonNegativeOrNull(r[key])) out.push(`${where}.${key}: must be null or a non-negative number`);
    }
    return out;
  };
  if (!Array.isArray(effort.channels)) problems.push('effort.channels: must be a list');
  else effort.channels.forEach((r, i) => problems.push(...rowProblems(r, `effort.channels[${i}]`)));
  problems.push(...rowProblems(effort.total, 'effort.total'));
  const a = effort.archon;
  if (!a || typeof a !== 'object' || typeof a.available !== 'boolean') problems.push('effort.archon: needs available');
  else
    for (const key of ARCHON_COST_KEYS) {
      if (!isNonNegativeOrNull(a[key])) problems.push(`effort.archon.${key}: must be null or a non-negative number`);
    }
  return problems;
}

/** Problems with the same-period comparison (see analyze.mjs comparisonOf). An absent one is allowed. */
function comparisonProblems(c) {
  if (c === undefined) return [];
  if (!c || typeof c !== 'object') return ['comparison: must be an object'];
  const problems = [];
  if (typeof c.since !== 'string') problems.push('comparison.since: must be a date');
  if (!Array.isArray(c.weeks)) problems.push('comparison.weeks: must be a list');
  if (!Array.isArray(c.channels)) problems.push('comparison.channels: must be a list');
  else
    c.channels.forEach((r, i) => {
      if (!r || !Number.isInteger(r.merged) || r.merged < 0) problems.push(`comparison.channels[${i}].merged: must be a non-negative integer`);
    });
  if (!c.total || !Number.isInteger(c.total.merged)) problems.push('comparison.total.merged: must be an integer');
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
  if (Array.isArray(model.weeks))
    model.weeks.forEach((w, i) => {
      if (!w.byChannel || typeof w.byChannel !== 'object') problems.push(`weeks[${i}]: needs byChannel`);
    });
  if (!model.archon || !model.archon.matchRate || !Array.isArray(model.archon.matchRate.repos)) {
    problems.push('archon: needs matchRate with a repos list');
  }
  if (!Array.isArray(model.prs)) problems.push('prs: must be a list');
  if (model.events !== undefined) {
    if (!Array.isArray(model.events)) problems.push('events: must be a list');
    else
      model.events.forEach((e, i) => {
        if (!e || !['name', 'date', 'week'].every((k) => typeof e[k] === 'string')) problems.push(`events[${i}]: needs name, date and week`);
      });
  }
  problems.push(...qualityProblems(model.quality));
  problems.push(...pushProblems(model.pushes));
  problems.push(...lineCountProblems(model.lineCounts));
  problems.push(...effortProblems(model.effort));
  problems.push(...comparisonProblems(model.comparison));
  const f = model.factory;
  if (f !== undefined && (!f || typeof f.configured !== 'boolean' || !(f.runs === null || isCount(f.runs)) || !isCount(f.mergedPrs) || !isCount(f.stampedPrs))) {
    problems.push('factory: needs configured, runs, mergedPrs and stampedPrs');
  }
  if (problems.length) throw new Error(`report model is not valid:\n  - ${problems.join('\n  - ')}`);
  return model;
}

function niceMax(value) {
  if (value <= 5) return Math.max(value, 1);
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

/**
 * The frame every weekly chart shares: grid lines with value ticks, month labels, the x axis and
 * a marker for each dated event (see analyze.mjs `events`) in the middle of its week.
 * `bars(week, i, { x, barW, baseline, scale })` returns the SVG for one week's bars, where
 * `baseline` is the y of the x axis and `scale(v)` is the height in pixels of a bar worth `v`.
 */
function weeklyChartSvg({ weeks, max, label, format = String, bars, events = [] }) {
  const width = 960;
  const height = 240;
  const pad = { top: 16, right: 12, bottom: 36, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const baseline = pad.top + plotH;
  const slot = weeks.length ? plotW / weeks.length : plotW;
  const barW = Math.max(1, slot * 0.8);
  const scale = (v) => (plotH * v) / max;
  const out = [];

  out.push(
    `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">`,
  );
  for (let i = 0; i <= 4; i += 1) {
    const v = (max * i) / 4;
    const y = baseline - (plotH * i) / 4;
    out.push(`<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`);
    out.push(`<text class="tick" x="${pad.left - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${esc(format(v))}</text>`);
  }
  let lastMonth = null;
  weeks.forEach((w, i) => {
    const x = pad.left + i * slot + (slot - barW) / 2;
    out.push(bars(w, i, { x, barW, baseline, scale }));
    const month = w.start.slice(0, 7);
    if (month !== lastMonth) {
      lastMonth = month;
      const m = Number(w.start.slice(5, 7));
      const text = m === 1 || i === 0 ? `${MONTHS[m - 1]} ${w.start.slice(0, 4)}` : MONTHS[m - 1];
      out.push(`<text class="tick" x="${(pad.left + i * slot).toFixed(1)}" y="${height - pad.bottom + 18}">${esc(text)}</text>`);
    }
  });
  out.push(`<line class="axis" x1="${pad.left}" x2="${width - pad.right}" y1="${baseline}" y2="${baseline}"/>`);
  for (const event of events) {
    const i = weeks.findIndex((w) => w.week === event.week);
    if (i === -1) continue;
    const x = (pad.left + i * slot + slot / 2).toFixed(1);
    out.push(
      `<g class="event"><title>${esc(`${event.name} (${event.date})`)}</title>` +
        `<line x1="${x}" x2="${x}" y1="${pad.top}" y2="${baseline}"/>` +
        `<text x="${x}" y="${pad.top - 4}" text-anchor="middle">${esc(event.name)}</text></g>`,
    );
  }
  out.push('</svg>');
  return out.join('');
}

function barRect({ cls, x, y, barW, h, title }) {
  return `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${esc(title)}</title></rect>`;
}

/** A bar chart over the weekly series. `pick(week)` gives the bar value (null for no bar). */
export function barChartSvg({ weeks, pick, label, describe, format = String, events = [] }) {
  const values = weeks.map(pick);
  const max = niceMax(Math.max(0, ...values.filter((v) => v !== null)));
  return weeklyChartSvg({
    weeks,
    max,
    label,
    format,
    events,
    bars: (w, i, { x, barW, baseline, scale }) => {
      const v = values[i];
      if (v === null || v <= 0) return '';
      const h = scale(v);
      return barRect({ cls: 'bar', x, y: baseline - h, barW, h, title: describe(w) });
    },
  });
}

/** Channels with at least one PR in the range, highest priority first. */
function channelsPresent(model) {
  return CHANNELS.filter((c) => (model.totals.byChannel?.[c] ?? 0) > 0);
}

/** A stacked bar chart: one bar per week, one segment per channel in `channels`. */
export function channelChartSvg({ weeks, channels, label, events = [] }) {
  const max = niceMax(Math.max(0, ...weeks.map((w) => w.merged)));
  return weeklyChartSvg({
    weeks,
    max,
    label,
    events,
    bars: (w, _i, { x, barW, baseline, scale }) => {
      let base = baseline;
      const out = [];
      for (const channel of channels) {
        const n = w.byChannel?.[channel] ?? 0;
        if (n <= 0) continue;
        const h = scale(n);
        base -= h;
        const title = `Week of ${w.start} (${w.week}): ${n} ${channelLabel(channel)} (${stampSplit(n, stampedOf(w, channel))})`;
        out.push(barRect({ cls: `bar ch-${channel}`, x, y: base, barW, h, title }));
      }
      return out.join('');
    },
  });
}

function legend(channels) {
  const items = channels.map((c) => `<li><span class="sw ch-${c}"></span>${esc(channelLabel(c))}</li>`);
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

/** Merged PRs per channel present, split into stamped and inferred, with human touch-ups. */
function channelTable(model, channels) {
  const { byChannel, humanTouchUps = {} } = model.totals;
  const rows = channels
    .map((c) => {
      const stamped = stampedOf(model.totals, c);
      const cells = [byChannel[c], stamped, byChannel[c] - stamped, humanTouchUps[c] ?? 0];
      return `<tr><td>${esc(channelLabel(c))}</td>${cells.map((v) => `<td class="n">${esc(v)}</td>`).join('')}</tr>`;
    })
    .join('');
  return (
    '<table><thead><tr><th scope="col">Channel</th><th scope="col">Merged PRs</th><th scope="col">Stamped</th>' +
    `<th scope="col">Inferred</th><th scope="col">Human touch-ups</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

const CHANNEL_CSS = Object.entries(CHANNEL_STYLE)
  .map(([c, { color }]) => `.chart .ch-${c}, .legend .ch-${c} { fill: ${color}; background: ${color}; }`)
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
.chart .event line { stroke: #d1242f; stroke-width: 1.5; stroke-dasharray: 4 3; }
.chart .event text { fill: #d1242f; font-size: 11px; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
a { color: var(--bar); }
.note { color: var(--muted); font-size: 13px; }
.legend { list-style: none; display: flex; flex-wrap: wrap; gap: 16px; padding: 0; margin: 4px 0 8px; font-size: 13px; }
.legend .sw { display: inline-block; width: 12px; height: 12px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
${CHANNEL_CSS}
.tag { color: var(--muted); font-size: 12px; border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; white-space: nowrap; }
.tag.warn { color: #b35900; border-color: #b35900; }
code { font-size: 12px; }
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

/** How a PR's channel was decided: the trailer that stamped it, or what it was inferred from. */
function channelNote(pr) {
  if (pr.confidence !== Confidence.STAMPED) return `${pr.confidence} from ${pr.inferredFrom}`;
  const parts = ['stamped by a Shipped-Via trailer'];
  if (pr.launchedFrom) parts.push(`launched from ${pr.launchedFrom}`);
  if (pr.humanTouchUps > 0) parts.push(`${pr.humanTouchUps} human touch-up${pr.humanTouchUps === 1 ? '' : 's'}`);
  return parts.join('; ');
}

function prRow(pr) {
  const channel = `${esc(channelLabel(pr.channel))} <span class="note">(${esc(channelNote(pr))})</span>`;
  return `<tr><td>${esc(pr.mergedDate)}</td><td>${esc(pr.repo)}#${esc(pr.number)}</td><td>${link(pr.url, pr.title)}</td><td>${issuesCell(pr)}</td><td>${channel}</td><td class="n">${esc(formatHours(pr.prTimeHours))}</td><td class="n">${esc(formatHours(pr.leadTimeHours))}</td>${volumeCells(pr.volume)}</tr>`;
}

/** Commits, lines added, lines deleted and files changed, or dashes for a PR with no volume. */
function volumeCells(volume) {
  const v = volume ?? {};
  return [formatCount(v.commits), formatCount(v.additions, '+'), formatCount(v.deletions, '−'), formatCount(v.files)]
    .map((text) => `<td class="n">${esc(text)}</td>`)
    .join('');
}

/** What the volume columns leave out, or nothing for a model without line-count settings. */
function lineCountNote(lineCounts, prCount) {
  if (!lineCounts) return '';
  const globs = lineCounts.exclude.map((g) => `<code>${esc(g)}</code>`).join(', ');
  const left = globs ? `Lines and files changed leave out files matching ${globs}.` : 'No files are left out of line counts.';
  return `<p class="note">Volume is supporting detail, not a measure of value. ${left} Volume was read for ${esc(lineCounts.measuredPrs)} of ${esc(prCount)} PRs.</p>`;
}

/** The unreviewed-shipping section: direct pushes, apart from every PR number. */
function pushSection(pushes) {
  if (!pushes) return '';
  const intro =
    '<p class="note">Commits pushed straight to the default branch of a repo you own, with no pull request. They are not counted in any PR number above.</p>';
  if (pushes.total === 0) return `<h2>Unreviewed shipping</h2>\n${intro}<p class="note">No direct pushes to a default branch in this range.</p>`;
  const chart = barChartSvg({
    weeks: pushes.weeks,
    pick: (w) => w.pushes,
    label: 'Direct pushes per week',
    describe: (w) => `Week of ${w.start} (${w.week}): ${w.pushes} direct pushes`,
  });
  const repoRows = pushes.repos.map((r) => `<tr><td>${esc(r.repo)}</td><td class="n">${esc(r.pushes)}</td></tr>`).join('');
  const shown = pushes.recent.slice(0, TABLE_LIMIT);
  const pushRows = shown
    .map((p) => `<tr><td>${esc(p.date)}</td><td>${esc(p.repo)}</td><td>${link(p.url, p.title)}</td></tr>`)
    .join('');
  const count = shown.length < pushes.recent.length ? `The ${esc(shown.length)} most recent of ${esc(pushes.recent.length)}.` : `All ${esc(pushes.recent.length)}.`;
  return `<h2>Unreviewed shipping</h2>
${intro}
<div class="tiles"><div class="tile"><div class="k">Direct pushes</div><div class="v">${esc(pushes.total)}</div></div></div>
${chart}
<table><thead><tr><th scope="col">Repo</th><th scope="col">Direct pushes</th></tr></thead><tbody>${repoRows}</tbody></table>
<details>
<summary>Direct pushes</summary>
<p class="note">${count}</p>
<table><thead><tr><th scope="col">Committed</th><th scope="col">Repo</th><th scope="col">Commit</th></tr></thead><tbody>${pushRows}</tbody></table>
</details>`;
}

function rateCells(r, merged = r.merged) {
  return [merged, ...RATE_FIELDS.map(({ key, kind }) => RATE_FORMATS[kind](r[key]))]
    .map((v) => `<td class="n">${esc(v)}</td>`)
    .join('');
}

const RATE_HEADERS = ['Merged', ...RATE_FIELDS.map((f) => f.label)].map((label) => `<th scope="col">${esc(label)}</th>`).join('');

/**
 * The quality section: rates per channel and per week, each channel's merged figure marked as
 * stamped or inferred. Empty when the model has no quality.
 */
function qualitySection(quality, totals, events) {
  if (!quality) return '';
  const charts = RATE_FIELDS.map(({ key, label, kind }) => {
    const percent = kind === 'percent';
    const chart = barChartSvg({
      weeks: quality.weeks,
      pick: (w) => (w[key] === null || w[key] === undefined ? null : percent ? w[key] * 100 : w[key]),
      label: `${label} per week`,
      describe: (w) => `Week of ${w.start} (${w.week}): ${label.toLowerCase()} ${RATE_FORMATS[kind](w[key])} of ${w.merged} merged`,
      format: percent ? (v) => `${Math.round(v)}%` : (v) => formatPerPr(v),
      events,
    });
    return `<h3>${esc(label)} per week</h3>\n${chart}`;
  }).join('\n');
  const channelRows = quality.channels
    .map((c) => `<tr><td>${esc(c.channel)}</td>${rateCells(c, channelFigure(c.merged, stampedOf(totals, c.channel)))}</tr>`)
    .join('');
  const weekRows = [...quality.weeks]
    .reverse()
    .map((w) => `<tr><td>${esc(w.week)}</td><td>${esc(w.start)}</td>${rateCells(w)}</tr>`)
    .join('');
  return `<h2>Quality</h2>
<p class="note">Reverted: a later revert PR, or a revert commit in a merged PR or on a default branch, names the PR or its merge commit. Followed up: a fix: PR within ${esc(quality.followUpDays)} days, in the same repo, touches the same files or names an issue the PR closes, so the latest ${esc(quality.followUpDays)} days are not final yet. Closed issue reopened: an issue the PR closes was reopened after the merge. Human touch-ups: terminal or Quay commits on a factory, archon or cloud PR, averaged over every merged PR; only stamped PRs can have them. Review rounds and failed CI check runs count only those before the merge, over the ${esc(quality.totals.detailed)} of ${esc(quality.totals.merged)} PRs whose detail was fetched.</p>
<h3>By channel</h3>
<table><thead><tr><th scope="col">Channel</th>${RATE_HEADERS}</tr></thead><tbody>${channelRows}</tbody></table>
${charts}
<details>
<summary>Quality by week</summary>
<table><thead><tr><th scope="col">Week</th><th scope="col">Starts</th>${RATE_HEADERS}</tr></thead><tbody>${weekRows}</tbody></table>
</details>`;
}

/**
 * The weekly token series in the effort model, one chart each. The factory chart is drawn only
 * once a factory run has a token record (see effort.mjs weeklySeries).
 */
const TOKEN_SERIES = [
  { channel: 'archon', tokens: 'archonTokens', perPr: 'tokensPerArchonPr' },
  { channel: 'factory', tokens: 'factoryTokens', perPr: 'tokensPerFactoryPr' },
];

/** The leverage and cost section. Empty when the model has no effort. */
function effortSection(effort, events) {
  if (!effort) return '';
  const weeks = effort.weeks ?? [];
  const leverageChart = barChartSvg({
    weeks,
    pick: (w) => w.prsPerHandsOnHour,
    label: 'Merged PRs per hands-on hour per week',
    describe: (w) => `Week of ${w.start} (${w.week}): ${w.merged} merged over ${formatHandsOn(w.handsOnHours)} hands-on, ${formatPerHour(w.prsPerHandsOnHour)} per hour`,
    format: (v) => v.toFixed(1),
    events,
  });
  const tokenCharts = TOKEN_SERIES.filter(({ channel, tokens }) => channel === 'archon' || weeks.some((w) => typeof w[tokens] === 'number'))
    .map(({ channel, tokens, perPr }) => {
      const chart = barChartSvg({
        weeks,
        pick: (w) => w[perPr],
        label: `Tokens per merged ${channel} PR per week`,
        describe: (w) => `Week of ${w.start} (${w.week}): ${formatTokens(w[tokens])} ${channel} tokens, ${formatTokens(w[perPr])} per merged ${channel} PR`,
        format: formatTokens,
        events,
      });
      return `<h3>Tokens per merged ${channel} PR per week</h3>
<p class="note">The tokens of the ${channel} runs started in a week, failed and cancelled ones included, over the ${channel} PRs merged that week. A week with no merged ${channel} PR has no bar.</p>
${chart}`;
    })
    .join('\n');
  const shown = effort.channels.filter((c) => c.merged > 0 || (c.tokens ?? 0) > 0);
  const cellsOf = (r) =>
    [r.merged, formatPerHour(r.prsPerHandsOnHour), formatTokens(r.tokens), formatTokens(r.tokensPerPr)]
      .map((v) => `<td class="n">${esc(v)}</td>`)
      .join('');
  const rows = shown.map((c) => `<tr><td>${esc(channelLabel(c.channel))}</td>${cellsOf(c)}</tr>`).join('');
  return `<h2>Leverage and cost</h2>
<p class="note">Hands-on hours: ${esc(formatHandsOn(effort.handsOnHours))} over ${esc(effort.sessions)} sessions, from the timestamps of interactive Claude Code sessions, joined into one session while the gap stays under ${esc(effort.gapMinutes)} minutes. Sessions in Archon worktrees are machine time and add no hours. Hours are not split by channel, so each channel's merged PRs are set against all hands-on hours. Tokens come only from Archon run metadata, failed and cancelled runs included, so channels other than archon (and factory, once a run matches the factory matcher) have no token record, and the all-channels tokens per merged PR is left blank while any merged PR is in such a channel.</p>
<table><thead><tr><th scope="col">Channel</th><th scope="col">Merged</th><th scope="col">Merged PRs per hands-on hour</th><th scope="col">Tokens</th><th scope="col">Tokens per merged PR</th></tr></thead>
<tbody>${rows}</tbody><tfoot><tr><th scope="row">All channels</th>${cellsOf(effort.total)}</tr></tfoot></table>
${archonRunsNote(effort.archon)}
<h3>Merged PRs per hands-on hour per week</h3>
<p class="note">A week's hands-on hours are those of the sessions that started in it. A week with no hands-on hours has no bar.</p>
${leverageChart}
${tokenCharts}`;
}

/** The Archon wasted-run rate and cost, as one note. */
function archonRunsNote(archon) {
  if (!archon.available) return '<p class="note">Archon runs could not be read, so there is no token or cost figure.</p>';
  if (archon.runs === 0 && archon.tokens === 0) return '<p class="note">No Archon runs in this range.</p>';
  return `<p class="note">${esc(archon.wastedRuns)} of ${esc(archon.runs)} Archon runs (${esc(formatPercent(archon.wastedRate))}) were cancelled or failed, spending ${esc(formatTokens(archon.wastedTokens))} tokens that shipped nothing. Archon runs cost ${esc(formatUsd(archon.costUsd))} in all, ${esc(formatUsd(archon.costPerPrUsd))} per merged archon PR: Archon's own estimate of what the API would charge, not what was paid. Run counts are of runs that ended; tokens and cost count every run in range.</p>`;
}

/** One row of the same-period comparison: a channel's figures over the comparison weeks. */
function comparisonCells(r) {
  return [
    channelFigure(r.merged, r.stamped),
    r.perWeek === null ? '—' : r.perWeek.toFixed(1),
    formatHours(r.medianPrTimeHours),
    formatHours(r.medianLeadTimeHours),
    formatShare(r.issueClosingShare),
    ...RATE_FIELDS.map(({ key, kind }) => RATE_FORMATS[kind](r[key])),
    formatPerHour(r.prsPerHandsOnHour),
    formatTokens(r.tokensPerPr),
  ]
    .map((v) => `<td class="n">${esc(v)}</td>`)
    .join('');
}

const COMPARISON_HEADERS = [
  'Channel',
  'Merged PRs',
  'Per week',
  'Median PR time',
  'Median lead time',
  'Issue-closing',
  ...RATE_FIELDS.map((f) => f.label),
  'Merged PRs per hands-on hour',
  'Tokens per merged PR',
]
  .map((label) => `<th scope="col">${esc(label)}</th>`)
  .join('');

/**
 * "Did Archon help?": each channel over the same weeks, the whole weeks since Archon was adopted,
 * so no channel is measured over weeks the other could not have used. Empty when the model has no
 * comparison.
 */
function comparisonSection(comparison) {
  if (!comparison) return '';
  const head = '<h2>Did Archon help?</h2>';
  if (comparison.weeks.length === 0) {
    return `${head}\n<p class="note">No whole week since ${esc(comparison.since)} yet, when Archon was adopted, so there is nothing to compare. The comparison starts with the first week that begins on or after that date.</p>`;
  }
  const n = comparison.weeks.length;
  const rows = comparison.channels.map((c) => `<tr><td>${esc(channelLabel(c.channel))}</td>${comparisonCells(c)}</tr>`).join('');
  return `${head}
<p class="note">Every channel over the same ${esc(n)} week${n === 1 ? '' : 's'} from ${esc(comparison.from)} to ${esc(comparison.to)}: only the whole weeks that start on or after ${esc(comparison.since)}, when Archon was adopted, so each channel is measured over weeks in which Archon could have been used. Compare a channel's rows, not the whole report against the weeks before Archon, which also differ in model, project mix and tools. Hands-on hours over these weeks: ${esc(formatHandsOn(comparison.handsOnHours))}, not split by channel. Read it with the limitations below.</p>
<table><thead><tr>${COMPARISON_HEADERS}</tr></thead><tbody>${rows}</tbody><tfoot><tr><th scope="row">All channels</th>${comparisonCells(comparison.total)}</tr></tfoot></table>`;
}

/**
 * The factory channel's state for both renderers: null while it has no runs and no merged PRs
 * ("no runs yet"), else `{ runs, prs }` phrases, with `runs` null when Archon could not be read.
 */
function factoryState(factory) {
  if (factory.runs === 0 && factory.mergedPrs === 0) return null;
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  return { runs: factory.runs === null ? null : count(factory.runs, 'factory run'), prs: count(factory.mergedPrs, 'merged PR') };
}

/** The Software Factory channel: a "no runs yet" placeholder until a run or a PR matches. */
function factorySection(factory) {
  if (!factory) return '';
  const head = '<h2>Software Factory</h2>';
  const matcher = factory.configured
    ? 'The factory matcher in config.json is set.'
    : 'No factory matcher is set: add a "factory" key to config.json with the workflow or pack names to match.';
  const state = factoryState(factory);
  if (state === null) {
    return `${head}\n<p><strong>Software Factory: no runs yet.</strong></p>\n<p class="note">No Archon run in this range matches the factory matcher on its workflow or pack name, and no PR is stamped factory. ${esc(matcher)} Give the Software Factory entry in events.yaml a date when you adopt it, and it appears as a marker on every chart.</p>`;
  }
  const runs = state.runs ?? 'Archon runs could not be read';
  const prs = state.prs;
  const split = factory.mergedPrs ? ` (${stampSplit(factory.mergedPrs, factory.stampedPrs)})` : '';
  return `${head}\n<p>${esc(runs)}; ${esc(prs)}${esc(split)}.</p>\n<p class="note">Factory runs are Archon runs that match the factory matcher in config.json on their workflow or pack name. A PR is factory when its commits are stamped factory or a factory run matches its ticket. Its figures are in every channel table above and below.</p>`;
}

/** What the numbers cannot tell, so the comparison is read with the right caveats. */
function limitationsSection(model) {
  const { totals, archon } = model;
  const inferred = totals.mergedPrs - (totals.stampedPrs ?? 0);
  const since = model.comparison?.since;
  let match;
  if (!archon.available) match = `Archon runs could not be read (${esc(archon.problem)}), so no PR is matched to an Archon run.`;
  else if (archon.matchRate.total.completedRuns === 0) match = 'Archon match rate: no completed implement runs in this range.';
  else {
    const t = archon.matchRate.total;
    match = `Archon match rate: ${esc(formatPercent(t.rate))} (${esc(t.matchedRuns)} of ${esc(t.completedRuns)} completed implement runs matched to a merged PR). Archon runs that match no PR leave their PRs counted under another channel.`;
  }
  const items = [
    `Past channels are inferred: ${esc(inferred)} of ${esc(totals.mergedPrs)} merged PRs have an inferred channel, because they carry no Shipped-Via stamp. Only commits made after the stamp hook was installed are stamped.`,
    'Past Quay work cannot be told apart from plain-terminal work: an unstamped PR with no Archon or cloud signal is counted as local (terminal or Quay).',
    since ? `Archon history starts ${esc(since)}: the weeks before it are the pre-Archon baseline, and they differ in more than Archon.` : null,
    match,
  ].filter(Boolean);
  return `<h2>Limitations</h2>\n<ul class="limits">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
}

export function renderHtml(model) {
  validateModel(model);
  const { range, totals, weeks, prs } = model;
  const events = model.events ?? [];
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
    events,
  });
  const timeChart = barChartSvg({
    weeks,
    pick: (w) => w.medianPrTimeHours,
    label: 'Median PR time per week, in hours',
    describe: (w) => `Week of ${w.start} (${w.week}): median PR time ${formatHours(w.medianPrTimeHours)}`,
    format: (v) => `${Math.round(v)} h`,
    events,
  });
  const channels = channelsPresent(model);
  const channelChart = channelChartSvg({ weeks, channels, label: 'Merged pull requests per week, by channel', events });
  const channelHeads = channels.map((c) => `<th scope="col">${esc(channelLabel(c))}</th>`).join('');
  const shareChart = barChartSvg({
    weeks,
    pick: (w) => (w.issueClosingShare === null || w.issueClosingShare === undefined ? null : w.issueClosingShare * 100),
    label: 'Share of merged PRs per week that close an issue',
    describe: (w) =>
      `Week of ${w.start} (${w.week}): ${w.issueClosingPrs} of ${w.merged} close an issue (${formatShare(w.issueClosingShare)}), ${w.noIssuePrs} no issue`,
    format: (v) => `${Math.round(v)}%`,
    events,
  });
  const leadChart = barChartSvg({
    weeks,
    pick: (w) => w.medianLeadTimeHours ?? null,
    label: 'Median lead time per week, in hours',
    describe: (w) => `Week of ${w.start} (${w.week}): median lead time ${formatHours(w.medianLeadTimeHours)}`,
    format: (v) => `${Math.round(v)} h`,
    events,
  });
  const weekRows = [...weeks]
    .reverse()
    .map(
      (w) =>
        `<tr><td>${esc(w.week)}</td><td>${esc(w.start)}</td><td class="n">${esc(w.merged)}</td>` +
        channels.map((c) => `<td class="n">${esc(channelFigure(w.byChannel[c], stampedOf(w, c)))}</td>`).join('') +
        `<td class="n">${esc(formatHours(w.medianPrTimeHours))}</td><td class="n">${esc(formatShare(w.issueClosingShare))}</td><td class="n">${esc(w.noIssuePrs)}</td><td class="n">${esc(formatHours(w.medianLeadTimeHours))}</td></tr>`,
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
<h2>Merged PRs per week by channel</h2>
${legend(channels)}
${channelChart}
${channelTable(model, channels)}
<p class="note">A stamped channel comes from the Shipped-Via trailers the stamp hook writes on each commit: a PR takes the highest-priority channel among its commits (factory, archon, cloud, quay, terminal), and each terminal or Quay commit on a factory, archon or cloud PR is a human touch-up. A PR with no stamp is inferred from past evidence: an Archon run on the PR's ticket, a Claude Code session in an Archon worktree on its branch, or a claude.ai/code session trailer (cloud). Anything else is local, terminal or Quay, which past work cannot tell apart.</p>
<h2>Archon match rate</h2>
${matchRateSection(model.archon)}
${comparisonSection(model.comparison)}
${factorySection(model.factory)}
${limitationsSection(model)}
<h2>Median PR time per week</h2>
${timeChart}
<h2>Issue-closing share per week</h2>
<p class="note">Merged PRs that close a linked issue, as a share of all merged PRs that week. PRs with no linked issue still count as shipped.</p>
${shareChart}
<h2>Median lead time per week</h2>
<p class="note">Issue opened to PR merged, for the issue-closing PRs merged that week.</p>
${leadChart}
<details>
<summary>Weekly numbers</summary>
<table><thead><tr><th scope="col">Week</th><th scope="col">Starts</th><th scope="col">Merged</th>${channelHeads}<th scope="col">Median PR time</th><th scope="col">Issue-closing</th><th scope="col">No issue</th><th scope="col">Median lead time</th></tr></thead><tbody>${weekRows}</tbody></table>
</details>
${qualitySection(model.quality, totals, events)}
${effortSection(model.effort, events)}
<h2>Recent merged PRs</h2>
<p class="note">${shown.length < prs.length ? `The ${esc(shown.length)} most recent of ${esc(prs.length)}.` : `All ${esc(prs.length)}.`}</p>
<table><thead><tr><th scope="col">Merged</th><th scope="col">PR</th><th scope="col">Title</th><th scope="col">Closes</th><th scope="col">Channel</th><th scope="col">PR time</th><th scope="col">Lead time</th><th scope="col">Commits</th><th scope="col">Lines added</th><th scope="col">Lines deleted</th><th scope="col">Files changed</th></tr></thead><tbody>${shown.map(prRow).join('')}</tbody></table>
${lineCountNote(model.lineCounts, prs.length)}
<p class="note">${dropped ? `Left out of every number: ${esc(dropped)}.` : 'Nothing was left out.'}</p>
${pushSection(model.pushes)}
</main>
</body>
</html>
`;
}

/** The chat lines for leverage and cost. */
function effortLines(effort) {
  const split = effort.channels
    .filter((c) => c.merged > 0)
    .map((c) => `${channelLabel(c.channel)} ${formatPerHour(c.prsPerHandsOnHour)}`);
  const lines = [
    `- Leverage: **${formatPerHour(effort.total.prsPerHandsOnHour)}** merged PRs per hands-on hour (${formatHandsOn(effort.handsOnHours)} hands-on over ${effort.sessions} sessions)${split.length ? `; ${split.join(', ')}` : ''}`,
  ];
  const { archon } = effort;
  if (archon.available) {
    const perPr = effort.channels.find((c) => c.channel === 'archon')?.tokensPerPr ?? null;
    lines.push(
      `- Cost: **${formatTokens(perPr)}** tokens per merged archon PR; ${archon.wastedRuns} of ${archon.runs} Archon runs (${formatPercent(archon.wastedRate)}) cancelled or failed; ${formatUsd(archon.costUsd)} in all, ${formatUsd(archon.costPerPrUsd)} per merged archon PR`,
    );
  }
  return lines;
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
  const present = channelsPresent(model);
  const split = present.map((c) => `${channelLabel(c)} ${channelFigure(totals.byChannel[c], stampedOf(totals, c))}`);
  if (split.length) lines.push(`- By channel: ${split.join(', ')}`);
  const touchUps = present.filter((c) => (totals.humanTouchUps?.[c] ?? 0) > 0).map((c) => `${channelLabel(c)} ${totals.humanTouchUps[c]}`);
  if (touchUps.length) lines.push(`- Human touch-ups on agent PRs: ${touchUps.join(', ')}`);
  const { archon } = model;
  if (!archon.available) lines.push(`- Archon runs not read: ${archon.problem}`);
  else if (archon.matchRate.total.completedRuns === 0) lines.push('- Archon match rate: no completed implement runs in range');
  else {
    const t = archon.matchRate.total;
    lines.push(
      `- Archon match rate: **${formatPercent(t.rate)}** (${t.matchedRuns} of ${t.completedRuns} completed implement runs matched to a merged PR)`,
    );
  }
  const { comparison, factory } = model;
  if (comparison) {
    if (comparison.weeks.length === 0) lines.push(`- Since Archon: no whole week since ${comparison.since} yet`);
    else {
      const perWeek = comparison.channels.map((c) => `${channelLabel(c.channel)} ${c.perWeek.toFixed(1)}`);
      lines.push(
        `- Since Archon, same ${comparison.weeks.length} weeks from ${comparison.from}: merged PRs a week by channel${perWeek.length ? `: ${perWeek.join(', ')}` : ': none'}`,
      );
    }
  }
  if (factory) {
    const state = factoryState(factory);
    lines.push(state === null ? '- Software Factory: no runs yet' : `- Software Factory: ${state.runs ?? 'runs not read'}, ${state.prs}`);
  }
  const dropped = Object.entries(totals.dropped ?? {}).filter(([, n]) => n > 0);
  if (model.quality) {
    const q = model.quality.totals;
    lines.push(
      `- Quality: ${formatPercent(q.revertRate)} reverted, ${formatPercent(q.followUpRate)} followed up by a fix within ${model.quality.followUpDays} days, ${formatPerPr(q.reviewRoundsPerPr)} review rounds and ${formatPerPr(q.failedChecksPerPr)} failed CI runs per PR`,
    );
  }
  if (model.effort) lines.push(...effortLines(model.effort));
  if (dropped.length) lines.push(`- Left out: ${dropped.map(([why, n]) => `${n} ${why}`).join(', ')}`);
  if (model.pushes) {
    const repos = model.pushes.repos.length;
    lines.push(
      `- Unreviewed shipping (direct pushes to a default branch, in no PR number): **${model.pushes.total}** commits in ${repos} ${repos === 1 ? 'repo' : 'repos'}`,
    );
  }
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
