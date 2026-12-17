import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { main } from './shipping-report.mjs';
import { parseTimestamp } from './lib/dates.mjs';
import { readPrs } from './lib/store.mjs';

const SCRIPT = fileURLToPath(new URL('./shipping-report.mjs', import.meta.url));

function withHome(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-home-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeConfig(dir, config) {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
}

function fakeGh(calls = [], revertCommits = []) {
  return (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return 'me\n';
    if (args.includes('search/commits')) {
      return JSON.stringify({ total_count: revertCommits.length, incomplete_results: false, items: revertCommits });
    }
    if (args.some((a) => a.startsWith('number='))) {
      const pullRequest = {
        author: { login: 'me' },
        body: '',
        mergeCommit: { oid: 'abcdef1234567890abcdef1234567890abcdef12' },
        files: { nodes: [{ path: 'a.js' }] },
        reviews: { nodes: [{ author: { login: 'alice' }, state: 'APPROVED', submittedAt: '2026-03-02T03:00:00Z' }] },
        commits: { nodes: [] },
      };
      return JSON.stringify({ data: { repository: { pullRequest } } });
    }
    const q = args.find((a) => a.startsWith('q='));
    const nodes = q.includes('merged:2026-03-01..')
      ? [
          {
            number: 7,
            title: '<b>bold</b>',
            url: 'https://github.com/acme/app/pull/7',
            createdAt: '2026-03-02T00:00:00Z',
            mergedAt: '2026-03-02T04:00:00Z',
            headRepository: { nameWithOwner: 'acme/app' },
            repository: { nameWithOwner: 'acme/app', isFork: false, parent: null },
            closingIssuesReferences: {
              nodes: [
                {
                  number: 3,
                  url: 'https://github.com/acme/app/issues/3',
                  createdAt: '2026-03-01T00:00:00Z',
                  repository: { nameWithOwner: 'acme/app' },
                  timelineItems: { nodes: [] },
                },
              ],
            },
          },
        ]
      : [];
    return JSON.stringify({
      data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
    });
  };
}

describe('main', () => {
  it('fetches, stores, analyzes and writes a dashboard plus a summary', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const result = main([], {
        env: { SHIPPING_REPORT_HOME: dir },
        run: fakeGh(),
        nowMs: parseTimestamp('2026-03-15T12:00:00Z'),
        log: () => {},
      });
      assert.equal(readPrs(dir).length, 1);
      assert.equal(result.model.totals.mergedPrs, 1);
      assert.ok(result.htmlPath.startsWith(path.join(dir, 'reports')));
      const html = fs.readFileSync(result.htmlPath, 'utf8');
      assert.ok(html.includes('&lt;b&gt;bold&lt;/b&gt;'));
      assert.match(result.summary, /Median PR time, opened to merged: \*\*4\.0 h\*\*/);
      assert.match(result.summary, /Median lead time, issue opened to merged: \*\*28\.0 h\*\*/);
      assert.ok(html.includes('<a href="https://github.com/acme/app/issues/3" rel="noopener noreferrer">acme/app#3</a>'));
    }));

  it('stores quality detail once and reports it', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const calls = [];
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, run: fakeGh(calls), nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} };
      const first = main([], opts);
      assert.equal(readPrs(dir)[0].quality.files[0], 'a.js');
      assert.equal(first.model.quality.totals.reviewRoundsPerPr, 1);
      assert.ok(fs.readFileSync(first.htmlPath, 'utf8').includes('<h2>Quality</h2>'));
      assert.match(first.summary, /- Quality: 0% reverted/);
      const detailCalls = () => calls.filter((a) => a.some((x) => x.startsWith('number='))).length;
      assert.equal(detailCalls(), 1);
      main([], opts);
      assert.equal(detailCalls(), 1);
    }));

  it('stores revert commits pushed straight to a branch and reports them, offline too', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const revert = {
        sha: 'feed123',
        repository: { full_name: 'acme/app' },
        commit: { message: 'Revert "bold (#7)"\n\nThis reverts commit 1234567.', committer: { date: '2026-03-03T00:00:00Z' } },
      };
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, run: fakeGh([], [revert]), nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} };
      const online = main([], opts);
      assert.deepEqual(online.model.prs[0].revertedBy, ['acme/app@feed123']);
      const offline = main(['--offline'], opts);
      assert.deepEqual(offline.model.prs[0].revertedBy, ['acme/app@feed123']);
      assert.match(offline.summary, /- Quality: 100% reverted/);
    }));

  it('creates the default config on first run', () =>
    withHome((dir) => {
      const logs = [];
      main(['--offline'], { env: { SHIPPING_REPORT_HOME: dir }, log: (m) => logs.push(m) });
      assert.ok(fs.existsSync(path.join(dir, 'config.json')));
      assert.match(logs[0], /^Created .*config\.json with default settings\.$/);
    }));
});

describe('command line', () => {
  it('stops on a malformed config value, naming the key and the problem', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-30', exclude: [], timeZone: 'UTC' });
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], {
        env: { ...process.env, SHIPPING_REPORT_HOME: dir },
        encoding: 'utf8',
      });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /baseline: "2026-02-30" is not a real date/);
      assert.ok(!fs.existsSync(path.join(dir, 'reports')));
    }));

  it('rejects an unknown argument', () =>
    withHome((dir) => {
      const res = spawnSync(process.execPath, [SCRIPT, '--nope'], {
        env: { ...process.env, SHIPPING_REPORT_HOME: dir },
        encoding: 'utf8',
      });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /unknown argument "--nope"/);
    }));

  it('prints the summary to stdout in offline mode', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' });
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], {
        env: { ...process.env, SHIPPING_REPORT_HOME: dir },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^\*\*Shipping report\*\*, 2026-01-01 to /);
      assert.match(res.stdout, /Dashboard: `.*shipping-report-.*\.html`/);
    }));
});
