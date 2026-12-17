import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { collect } from './lib/collect.mjs';
import { parseTimestamp } from './lib/dates.mjs';
import { githubReader } from './lib/github.mjs';
import { readCursors, readPrs } from './lib/store.mjs';

const COLLECT_URL = pathToFileURL(path.resolve(import.meta.dirname, 'lib/collect.mjs')).href;

/**
 * Run a collector in a child process that is killed (SIGKILL) halfway through its first store
 * write: half the file's text is written, then the process dies before anything is renamed.
 */
function killedMidWrite(dir, records) {
  const code = `
    import fs from 'node:fs';
    import { collect } from ${JSON.stringify(COLLECT_URL)};
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, text) => {
      write(file, text.slice(0, Math.floor(text.length / 2)));
      process.kill(process.pid, 'SIGKILL');
    };
    collect({
      dir: ${JSON.stringify(dir)},
      readers: [{ source: 'github', file: 'prs.jsonl', read: ({ save }) => save(${JSON.stringify(records)}, { baseline: '2026-01-01', searchedThrough: '2026-12-31' }) }],
    });
    process.stdout.write('finished');
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
}

const config = { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' };

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-store-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function node(repo, number, mergedAt) {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: '2026-01-02T00:00:00Z',
    mergedAt,
    headRepository: { nameWithOwner: repo },
    repository: { nameWithOwner: repo, isFork: false, parent: null },
  };
}

/**
 * A fake `gh` over a list of merged PR nodes. Searches answer with the nodes whose UTC merge date
 * falls in the queried range; detail queries answer for one PR. Every call is recorded.
 */
function fakeGh(nodes) {
  const calls = { searches: [], details: [] };
  const run = (args) => {
    const field = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
    const q = field('q');
    if (q !== undefined) {
      const [from, to] = q.split('merged:')[1].split('..');
      calls.searches.push(`${from}..${to}`);
      const hits = nodes.filter((n) => n.mergedAt.slice(0, 10) >= from && n.mergedAt.slice(0, 10) <= to);
      return JSON.stringify({
        data: { search: { issueCount: hits.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: hits } },
      });
    }
    const id = `${field('owner')}/${field('name')}#${field('number')}`;
    calls.details.push(id);
    return JSON.stringify({
      data: {
        repository: {
          pullRequest: { headRefName: `feat/${field('number')}`, additions: 10, deletions: 2, changedFiles: 3, commits: { totalCount: 4 } },
        },
      },
    });
  };
  return { run, calls };
}

function runAt(dir, gh, iso) {
  const nowMs = parseTimestamp(iso);
  const todayDate = iso.slice(0, 10);
  return collect({
    dir,
    readers: [githubReader({ config, todayDate, nowMs, run: gh.run, login: 'me', sleep: () => {}, log: () => {} })],
  });
}

describe('collect with the GitHub reader', () => {
  it('fetches PR details once; a second run with no new data makes no detail calls', () =>
    withStore((dir) => {
      const gh = fakeGh([node('acme/app', 1, '2026-02-03T10:00:00Z'), node('acme/app', 2, '2026-03-04T10:00:00Z')]);
      runAt(dir, gh, '2026-03-10T12:00:00Z');
      assert.deepEqual(gh.calls.details.sort(), ['acme/app#1', 'acme/app#2']);
      assert.deepEqual(
        readPrs(dir).map((p) => [p.id, p.headRef, p.additions, p.deletions, p.changedFiles, p.commitCount]),
        [
          ['acme/app#1', 'feat/1', 10, 2, 3, 4],
          ['acme/app#2', 'feat/2', 10, 2, 3, 4],
        ],
      );

      gh.calls.details.length = 0;
      gh.calls.searches.length = 0;
      runAt(dir, gh, '2026-03-11T12:00:00Z');
      assert.deepEqual(gh.calls.details, []);
      // Only the dates since the last run are searched again.
      assert.deepEqual(gh.calls.searches, ['2026-03-10..2026-03-12']);
      assert.equal(readPrs(dir).length, 2);
    }));
});

describe('an interrupted run', () => {
  it('a run killed mid-write leaves the store readable, and the next run completes', () =>
    withStore((dir) => {
      const first = node('acme/app', 1, '2026-02-03T10:00:00Z');
      const second = node('acme/app', 2, '2026-03-04T10:00:00Z');
      runAt(dir, fakeGh([first]), '2026-03-01T12:00:00Z');
      const cursorBefore = readCursors(dir);

      const killed = killedMidWrite(dir, [{ id: 'acme/app#2', repo: 'acme/app', number: 2 }]);
      assert.notEqual(killed.stdout, 'finished');
      assert.ok(fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'the killed run left its temporary file');

      // The store still holds what the last good run wrote, and its cursor did not move.
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);
      assert.deepEqual(readCursors(dir), cursorBefore);

      const gh = fakeGh([first, second]);
      runAt(dir, gh, '2026-03-10T12:00:00Z');
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1', 'acme/app#2']);
      assert.deepEqual(gh.calls.details, ['acme/app#2']);
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    }));

  it('a run that fails partway keeps the months it finished, and the next run resumes from there', () =>
    withStore((dir) => {
      const nodes = [node('acme/app', 1, '2026-01-10T10:00:00Z'), node('acme/app', 2, '2026-02-10T10:00:00Z')];
      const failing = fakeGh(nodes);
      const run = (args) => {
        if (args.some((a) => a === 'number=2')) throw new Error('network down');
        return failing.run(args);
      };
      assert.throws(() => runAt(dir, { run }, '2026-02-20T12:00:00Z'), /network down/);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);

      const gh = fakeGh(nodes);
      runAt(dir, gh, '2026-02-20T12:00:00Z');
      assert.deepEqual(gh.calls.searches, ['2026-01-31..2026-01-31', '2026-02-01..2026-02-21']);
      assert.deepEqual(gh.calls.details, ['acme/app#2']);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1', 'acme/app#2']);
    }));
});
