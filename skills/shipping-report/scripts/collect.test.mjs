import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { collect } from './lib/collect.mjs';
import { dateInZone, parseTimestamp } from './lib/dates.mjs';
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
 * falls in the queried range, and are recorded; any other call fails the test.
 */
function fakeGh(nodes) {
  const calls = { searches: [] };
  const run = (args) => {
    const q = args.find((a) => a.startsWith('q='));
    assert.ok(q !== undefined, `unexpected gh call: ${args.slice(0, 2).join(' ')}`);
    const [from, to] = q.split('merged:')[1].split('..');
    calls.searches.push(`${from}..${to}`);
    const hits = nodes.filter((n) => {
      const merged = dateInZone(parseTimestamp(n.mergedAt), 'UTC');
      return merged >= from && merged <= to;
    });
    return JSON.stringify({
      data: { search: { issueCount: hits.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: hits } },
    });
  };
  return { run, calls };
}

function runAt(dir, gh, iso, { sleep = () => {}, log = () => {} } = {}) {
  const nowMs = parseTimestamp(iso);
  const todayDate = dateInZone(nowMs, config.timeZone);
  const backoff = { sleep, log, clock: () => nowMs };
  return collect({
    dir,
    readers: [githubReader({ config, todayDate, nowMs, run: gh.run, login: 'me', backoff })],
  });
}

/**
 * What `gh api --include` leaves behind when GitHub refuses a call: gh exits non-zero, and its
 * stdout holds the status line, the response headers and the body.
 */
function ghFailure(status, headers, body) {
  const head = [`HTTP/2.0 ${status}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)].join('\r\n');
  const err = new Error(`gh: request failed (HTTP ${status})`);
  err.stdout = `${head}\r\n\r\n${JSON.stringify(body)}`;
  err.stderr = `gh: ${body.message} (HTTP ${status})`;
  return err;
}

/**
 * Wrap a fake gh so its first `times` calls matching `when(args)` answer with `respond()`
 * instead: an Error is thrown, as gh exiting non-zero; a string is returned as gh's output.
 */
function failingFirst(gh, times, when, respond) {
  let left = times;
  return {
    ...gh,
    run(args) {
      if (left > 0 && when(args)) {
        left -= 1;
        const answer = respond();
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return gh.run(args);
    },
  };
}

const isSearch = (args) => args.some((a) => a.startsWith('q='));
/** A search of the month that starts on `from`. */
const searchesMonth = (from) => (args) => args.some((a) => a.startsWith('q=') && a.includes(`merged:${from}..`));

describe('collect with the GitHub reader', () => {
  it('a second run with no new data searches only the dates since the last run and stores nothing new', () =>
    withStore((dir) => {
      const gh = fakeGh([node('acme/app', 1, '2026-02-03T10:00:00Z'), node('acme/app', 2, '2026-03-04T10:00:00Z')]);
      const first = runAt(dir, gh, '2026-03-10T12:00:00Z');
      assert.deepEqual(first.github, { saved: 2, stored: 2 });
      assert.deepEqual(gh.calls.searches, ['2025-12-31..2025-12-31', '2026-01-01..2026-01-31', '2026-02-01..2026-02-28', '2026-03-01..2026-03-11']);

      gh.calls.searches.length = 0;
      const second = runAt(dir, gh, '2026-03-11T12:00:00Z');
      assert.deepEqual(gh.calls.searches, ['2026-03-10..2026-03-12']);
      assert.deepEqual(second.github, { saved: 0, stored: 2 });
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1', 'acme/app#2']);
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

      const result = runAt(dir, fakeGh([first, second]), '2026-03-10T12:00:00Z');
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1', 'acme/app#2']);
      assert.deepEqual(result.github, { saved: 1, stored: 2 });
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    }));

  it('a run that fails partway keeps the months it finished, and the next run resumes from there', () =>
    withStore((dir) => {
      const nodes = [node('acme/app', 1, '2026-01-10T10:00:00Z'), node('acme/app', 2, '2026-02-10T10:00:00Z')];
      const failing = failingFirst(fakeGh(nodes), 1, searchesMonth('2026-02-01'), () => new Error('network down'));
      assert.throws(() => runAt(dir, failing, '2026-02-20T12:00:00Z'), /network down/);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);

      const gh = fakeGh(nodes);
      const result = runAt(dir, gh, '2026-02-20T12:00:00Z');
      assert.deepEqual(gh.calls.searches, ['2026-01-31..2026-01-31', '2026-02-01..2026-02-21']);
      assert.deepEqual(result.github, { saved: 1, stored: 2 });
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1', 'acme/app#2']);
    }));
});

describe('GitHub rate limits', () => {
  it('waits until the primary limit resets, then retries the call', () =>
    withStore((dir) => {
      const iso = '2026-03-10T12:00:00Z';
      const resetSec = parseTimestamp(iso) / 1000 + 90;
      const gh = fakeGh([node('acme/app', 1, '2026-03-04T10:00:00Z')]);
      const limited = failingFirst(gh, 1, isSearch, () =>
        ghFailure(403, { 'X-Ratelimit-Remaining': '0', 'X-Ratelimit-Reset': String(resetSec) }, { message: 'API rate limit exceeded' }),
      );
      const waits = [];
      const logs = [];
      runAt(dir, limited, iso, { sleep: (ms) => waits.push(ms), log: (m) => logs.push(m) });
      // 90 s to the reset, plus a second of margin.
      assert.deepEqual(waits, [91_000]);
      assert.match(logs.join('\n'), /rate limit/i);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);
      assert.equal(gh.calls.searches.length, 4, 'every month was still searched');
    }));

  it('honours retry-after on a secondary limit', () =>
    withStore((dir) => {
      const gh = fakeGh([node('acme/app', 1, '2026-03-04T10:00:00Z')]);
      const limited = failingFirst(gh, 2, isSearch, () =>
        ghFailure(429, { 'Retry-After': '30' }, { message: 'You have exceeded a secondary rate limit' }),
      );
      const waits = [];
      runAt(dir, limited, '2026-03-10T12:00:00Z', { sleep: (ms) => waits.push(ms) });
      assert.deepEqual(waits, [30_000, 30_000]);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);
    }));

  it('waits on a GraphQL RATE_LIMITED answer that comes back with status 200', () =>
    withStore((dir) => {
      const iso = '2026-03-10T12:00:00Z';
      const resetSec = parseTimestamp(iso) / 1000 + 600;
      const gh = fakeGh([node('acme/app', 1, '2026-03-04T10:00:00Z')]);
      const body = { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] };
      const limited = failingFirst(
        gh,
        1,
        isSearch,
        () => `HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${resetSec}\r\n\r\n${JSON.stringify(body)}`,
      );
      const waits = [];
      runAt(dir, limited, iso, { sleep: (ms) => waits.push(ms) });
      assert.deepEqual(waits, [601_000]);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);
    }));

  it('gives up only after repeated limits, keeping what it stored so the next run resumes', () =>
    withStore((dir) => {
      const nodes = [node('acme/app', 1, '2026-01-10T10:00:00Z'), node('acme/app', 2, '2026-02-10T10:00:00Z')];
      const gh = fakeGh(nodes);
      const stuck = failingFirst(gh, Infinity, searchesMonth('2026-02-01'), () =>
        ghFailure(403, { 'Retry-After': '5' }, { message: 'secondary rate limit' }),
      );
      const waits = [];
      assert.throws(
        () => runAt(dir, stuck, '2026-02-20T12:00:00Z', { sleep: (ms) => waits.push(ms) }),
        /still rate limiting after 10 retries; run again later to resume/,
      );
      assert.equal(waits.length, 10);
      assert.deepEqual(readPrs(dir).map((p) => p.id), ['acme/app#1']);
    }));

  it('does not retry a failure that is not a rate limit', () =>
    withStore((dir) => {
      const gh = fakeGh([node('acme/app', 1, '2026-03-04T10:00:00Z')]);
      const broken = failingFirst(gh, 1, isSearch, () => ghFailure(404, {}, { message: 'Not Found' }));
      const waits = [];
      assert.throws(() => runAt(dir, broken, '2026-03-10T12:00:00Z', { sleep: (ms) => waits.push(ms) }), /HTTP 404/);
      assert.deepEqual(waits, []);
    }));
});

describe('collect with several sources', () => {
  /** A fake reader that serves `items` newer than its cursor, recording the cursor it was given. */
  function fakeReader(source, file, items) {
    const seen = [];
    return {
      seen,
      reader: {
        source,
        file,
        read({ cursor, has, save }) {
          seen.push(cursor);
          const since = cursor?.through ?? 0;
          const fresh = items.filter((it) => it.at > since && !has(it.id));
          save(fresh, { through: Math.max(since, ...items.map((it) => it.at)) });
        },
      },
    };
  }

  it('keeps one cursor per source, and each source stores its own records', () =>
    withStore((dir) => {
      const archonItems = [{ id: 'run-1', at: 1 }];
      const transcriptItems = [{ id: 'session-a', at: 5 }];
      const archon = fakeReader('archon', 'archon-runs.jsonl', archonItems);
      const transcripts = fakeReader('transcripts', 'transcripts.jsonl', transcriptItems);

      const first = collect({ dir, readers: [archon.reader, transcripts.reader] });
      assert.deepEqual(first, { archon: { saved: 1, stored: 1 }, transcripts: { saved: 1, stored: 1 } });

      archonItems.push({ id: 'run-2', at: 2 });
      const second = collect({ dir, readers: [archon.reader, transcripts.reader] });
      assert.deepEqual(archon.seen, [null, { through: 1 }]);
      assert.deepEqual(transcripts.seen, [null, { through: 5 }]);
      assert.deepEqual(second, { archon: { saved: 1, stored: 2 }, transcripts: { saved: 0, stored: 1 } });
      assert.deepEqual(readCursors(dir), { archon: { through: 2 }, transcripts: { through: 5 } });
      assert.equal(fs.readFileSync(path.join(dir, 'archon-runs.jsonl'), 'utf8').trim().split('\n').length, 2);
      assert.equal(fs.readFileSync(path.join(dir, 'transcripts.jsonl'), 'utf8').trim().split('\n').length, 1);
    }));
});
