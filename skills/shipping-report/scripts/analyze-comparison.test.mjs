import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-09-28', exclude: [], timeZone: 'UTC' };
const ARCHON = { name: 'Archon adopted', date: '2026-10-09', channel: 'archon' };
const FACTORY = { name: 'Software Factory adopted', date: null, channel: 'factory' };

let next = 1;
function pr(mergedAt, extra = {}) {
  const number = next++;
  const repo = extra.repo ?? 'acme/app';
  return {
    id: `${repo}#${number}`,
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: mergedAt.replace(/T\d\d/, 'T00'),
    mergedAt,
    headRepo: repo,
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

describe('analyze: events', () => {
  it('puts each dated event in the range on the model with its week, and leaves undated ones out', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-25',
      prs: [],
      events: [ARCHON, FACTORY, { name: 'Before the range', date: '2026-09-01', channel: null }],
    });
    assert.deepEqual(model.events, [{ name: 'Archon adopted', date: '2026-10-09', week: '2026-W41', channel: 'archon' }]);
  });

  it('shows the factory entry once it is given a date', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-25',
      prs: [],
      events: [ARCHON, { ...FACTORY, date: '2026-10-20' }],
    });
    assert.deepEqual(
      model.events.map((e) => [e.name, e.week]),
      [
        ['Archon adopted', '2026-W41'],
        ['Software Factory adopted', '2026-W43'],
      ],
    );
  });
});
