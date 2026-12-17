import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { ArchonUnavailable, readArchonRuns } from './lib/archon.mjs';

// Recorded from `archon workflow runs --all --json`, trimmed to a few representative runs, with
// names and ids anonymised and the metadata blocks the reader never reads left out.
const RECORDED = fs.readFileSync(new URL('./fixtures/archon-runs.json', import.meta.url), 'utf8');

function recorded() {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return RECORDED;
  };
  return { run, calls };
}

describe('readArchonRuns', () => {
  it('reads recorded archon output into normalised runs (smoke test)', () => {
    const { run, calls } = recorded();
    const runs = readArchonRuns({ run });

    assert.deepEqual(calls, [['workflow', 'runs', '--all', '--json', '--limit', '1000000']]);
    assert.equal(runs.length, 8);
    assert.deepEqual(runs[0], {
      id: '00000000-0000-4000-8000-000000000000',
      repo: 'octo/lril-skills',
      workflow: 'octo/lril-sdlc:implement',
      pack: 'octo.lril-sdlc',
      status: 'completed',
      outcome: 'succeeded',
      ticket: 20,
      startedAt: '2026-12-17T09:57:47.338Z',
      finishedAt: '2026-12-17T10:18:56.442Z',
      tokens: { input: 9426924, output: 105827, cacheRead: 9091169, cacheWrite: 322289 },
      costUsd: 6.2853805000000005,
    });
  });

  it('takes the ticket from the run message when the ticket input is empty', () => {
    const runs = readArchonRuns(recorded());
    // Recorded with `ticket: ""` and the message "Implement GitHub issue #1189 ...".
    assert.equal(runs[1].repo, 'octo/Quay-2');
    assert.equal(runs[1].ticket, 1189);
  });

  it('keeps runs with no ticket, no repo, no finish time or no token totals', () => {
    const runs = readArchonRuns(recorded());
    const running = runs.find((r) => r.status === 'running');
    assert.equal(running.finishedAt, null);
    assert.equal(running.tokens, null);
    assert.equal(running.costUsd, null);
    const probe = runs.find((r) => r.workflow === 'active-probe');
    assert.equal(probe.repo, null);
    assert.equal(probe.ticket, null);
    const work = runs.find((r) => r.workflow === 'archon-implement');
    assert.equal(work.ticket, null);
  });
});

describe('readArchonRuns failures', () => {
  it('reports Archon JSON errors as ArchonUnavailable', () => {
    const run = () => JSON.stringify({ ok: false, error: 'Error: Not in a git repository.\nRegister this folder' });
    assert.throws(() => readArchonRuns({ run }), (err) => err instanceof ArchonUnavailable && /Not in a git repository\.$/.test(err.message));
  });

  it('refuses a truncated listing', () => {
    const run = () => JSON.stringify({ runs: [], total: 3 });
    assert.throws(() => readArchonRuns({ run }), /listed 0 of 3 runs/);
  });

  it('reads timestamps through the date helper, dropping ones it cannot parse', () => {
    const raw = JSON.parse(RECORDED);
    raw.runs[0].started_at = '2026-12-17 09:57'; // no T, no zone
    raw.runs[0].completed_at = '2026-02-30T00:00:00Z'; // not a real date
    const [first] = readArchonRuns({ run: () => JSON.stringify(raw) });
    assert.equal(first.startedAt, null);
    assert.equal(first.finishedAt, null);
  });
});
