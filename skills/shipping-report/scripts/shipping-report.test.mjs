import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { main } from './shipping-report.mjs';
import { parseTimestamp } from './lib/dates.mjs';
import { ArchonUnavailable } from './lib/archon.mjs';
import { readPrs } from './lib/store.mjs';
import { startupEnv } from './test-support.mjs';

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

/** An archon that has no runs, so a test never reads the real Archon history. */
const noArchon = () => JSON.stringify({ runs: [], total: 0 });

/**
 * The environment for spawning the script: no PATH, so the real `archon` is never found, and
 * CLAUDE_CONFIG_DIR in the temporary folder, so real transcripts are never read.
 */
function cliEnv(dir) {
  const env = startupEnv();
  delete env.PATH;
  delete env.Path;
  return { ...env, SHIPPING_REPORT_HOME: dir, CLAUDE_CONFIG_DIR: dir };
}

function fakeGh(calls = [], revertCommits = [], pushes = []) {
  return (args) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return 'me\n';
    const query = args.find((a) => a.startsWith('query=')) ?? '';
    if (query.includes('repositories(')) {
      const nodes = [{ nameWithOwner: 'me/dotfiles', pushedAt: '2026-03-10T00:00:00Z', defaultBranchRef: { name: 'main' } }];
      return JSON.stringify({ data: { viewer: { id: 'U_me', repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } });
    }
    if (query.includes('history(')) {
      const history = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: pushes };
      return JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main', target: { history } } } } });
    }
    if (query.includes('changedFiles')) {
      const pullRequest = {
        additions: 900,
        deletions: 100,
        changedFiles: 2,
        commits: { totalCount: 4 },
        files: { nodes: [{ path: 'a.js', additions: 50, deletions: 20 }, { path: 'yarn.lock', additions: 850, deletions: 80 }] },
      };
      return JSON.stringify({ data: { repository: { pullRequest } } });
    }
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
            headRefName: 'feat/issue-3',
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
        env: { SHIPPING_REPORT_HOME: dir, CLAUDE_CONFIG_DIR: dir },
        run: fakeGh(),
        archon: noArchon,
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

  it('infers channels from Archon runs and reports the Archon match rate', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const archonArgs = [];
      const archon = (args) => {
        archonArgs.push(args);
        return JSON.stringify({
          runs: [
            {
              id: 'r1',
              workflow_name: 'octo/lril-sdlc:implement',
              codebase_name: 'acme/app',
              status: 'completed',
              outcome: 'succeeded',
              user_message: 'Implement GitHub issue #3 (thing).',
              metadata: { inputs: { pr: 'true', ticket: '' } },
              started_at: '2026-03-01T20:00:00.000Z',
              completed_at: '2026-03-01T21:00:00.000Z',
            },
          ],
          total: 1,
        });
      };
      const result = main([], {
        env: { SHIPPING_REPORT_HOME: dir },
        run: fakeGh(),
        archon,
        projects: path.join(dir, 'no-projects'),
        nowMs: parseTimestamp('2026-03-15T12:00:00Z'),
        log: () => {},
      });
      assert.equal(archonArgs.length, 1);
      assert.equal(result.model.prs[0].channel, 'archon');
      assert.deepEqual(result.model.archon.matchRate.total, { completedRuns: 1, matchedRuns: 1, rate: 1 });
      assert.match(fs.readFileSync(result.htmlPath, 'utf8'), /Archon match rate/);
    }));

  it('measures hands-on hours from the Claude Code sessions and reports leverage', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const projects = path.join(dir, 'projects');
      const entry = (timestamp) => JSON.stringify({ type: 'user', cwd: 'E:\\app', entrypoint: 'cli', isSidechain: false, timestamp });
      fs.mkdirSync(path.join(projects, 'E--app'), { recursive: true });
      fs.writeFileSync(
        path.join(projects, 'E--app', 's.jsonl'),
        ['2026-03-02T09:00:00Z', '2026-03-02T09:20:00Z', '2026-03-02T09:40:00Z', '2026-03-02T10:00:00Z'].map(entry).join('\n'),
      );
      const result = main(['--offline'], { env: { SHIPPING_REPORT_HOME: dir }, archon: noArchon, projects, nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} });
      assert.equal(result.model.effort.handsOnHours, 1);
      assert.match(fs.readFileSync(result.htmlPath, 'utf8'), /<h2>Leverage and cost<\/h2>/);
      assert.match(result.summary, /- Leverage: /);
    }));

  it('still reports when Archon cannot be read, and says why', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const logs = [];
      const result = main(['--offline'], {
        env: { SHIPPING_REPORT_HOME: dir },
        archon: () => {
          throw new ArchonUnavailable('the archon command is not installed');
        },
        projects: path.join(dir, 'no-projects'),
        nowMs: parseTimestamp('2026-03-15T12:00:00Z'),
        log: (m) => logs.push(m),
      });
      assert.equal(result.model.archon.available, false);
      assert.ok(logs.some((m) => /Archon runs not read: the archon command is not installed/.test(m)));
    }));

  it('stores quality detail once and reports it', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const calls = [];
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, archon: noArchon, projects: path.join(dir, 'no-projects'), run: fakeGh(calls), nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} };
      const first = main([], opts);
      assert.equal(readPrs(dir)[0].quality.files[0], 'a.js');
      assert.equal(first.model.quality.totals.reviewRoundsPerPr, 1);
      assert.ok(fs.readFileSync(first.htmlPath, 'utf8').includes('<h2>Quality</h2>'));
      assert.match(first.summary, /- Quality: 0% reverted/);
      const detailCalls = () => calls.filter((a) => a.some((x) => x.startsWith('number=')) && !a.some((x) => x.includes('changedFiles'))).length;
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
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, archon: noArchon, projects: path.join(dir, 'no-projects'), run: fakeGh([], [revert]), nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} };
      const online = main([], opts);
      assert.deepEqual(online.model.prs[0].revertedBy, ['acme/app@feed123']);
      const offline = main(['--offline'], opts);
      assert.deepEqual(offline.model.prs[0].revertedBy, ['acme/app@feed123']);
      assert.match(offline.summary, /- Quality: 100% reverted/);
    }));

  it('shows the Software Factory as "no runs yet" until a recorded Archon run matches the factory matcher', () =>
    withHome((dir) => {
      const recorded = fs.readFileSync(new URL('./fixtures/archon-runs.json', import.meta.url), 'utf8');
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, archon: () => recorded, projects: path.join(dir, 'no-projects'), nowMs: parseTimestamp('2026-12-20T12:00:00Z'), log: () => {} };

      writeConfig(dir, { baseline: '2026-10-01', exclude: [], timeZone: 'UTC' });
      const before = main(['--offline'], opts);
      assert.match(fs.readFileSync(before.htmlPath, 'utf8'), /Software Factory: no runs yet/);
      assert.match(before.summary, /^- Software Factory: no runs yet$/m);

      writeConfig(dir, { baseline: '2026-10-01', exclude: [], timeZone: 'UTC', factory: { packs: ['octo.lril-sdlc'] } });
      const after = main(['--offline'], opts);
      const runs = after.model.factory.runs;
      assert.ok(runs > 0, 'the recorded runs from the octo.lril-sdlc pack match');
      const html = fs.readFileSync(after.htmlPath, 'utf8');
      assert.doesNotMatch(html, /no runs yet/);
      assert.match(html, new RegExp(`${runs} factory runs?; 0 merged PRs`));
      assert.match(after.summary, new RegExp(`^- Software Factory: ${runs} factory runs?, 0 merged PRs$`, 'm'));
    }));

  it('reports PR volume without lockfiles, and direct pushes apart from every PR number', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC' });
      const pushes = [
        {
          oid: 'beef01',
          committedDate: '2026-03-10T09:00:00Z',
          messageHeadline: 'tweak <prompt>',
          url: 'https://github.com/me/dotfiles/commit/beef01',
          associatedPullRequests: { nodes: [] },
        },
      ];
      const calls = [];
      const opts = { env: { SHIPPING_REPORT_HOME: dir }, archon: noArchon, projects: path.join(dir, 'no-projects'), run: fakeGh(calls, [], pushes), nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: () => {} };
      const result = main([], opts);
      assert.deepEqual(result.model.prs[0].volume, { commits: 4, additions: 50, deletions: 20, files: 1, excludedFiles: 1 });
      assert.equal(result.model.totals.mergedPrs, 1);
      assert.equal(result.model.pushes.total, 1);
      const html = fs.readFileSync(result.htmlPath, 'utf8');
      assert.ok(html.includes('<td class="n">4</td><td class="n">+50</td><td class="n">−20</td><td class="n">1</td>'));
      assert.ok(html.includes('<h2>Unreviewed shipping</h2>'));
      assert.ok(html.includes('tweak &lt;prompt&gt;</a>'));
      assert.match(result.summary, /Unreviewed shipping \(direct pushes to a default branch, in no PR number\): \*\*1\*\* commits in 1 repo/);

      const volumeCalls = () => calls.filter((a) => a.some((x) => x.includes('changedFiles'))).length;
      assert.equal(volumeCalls(), 1);
      const offline = main(['--offline'], opts);
      assert.equal(offline.model.pushes.total, 1, 'stored pushes are reported offline');
      assert.equal(volumeCalls(), 1, 'offline reads nothing from GitHub');
    }));

  it('creates the default config on first run', () =>
    withHome((dir) => {
      const logs = [];
      main(['--offline'], { env: { SHIPPING_REPORT_HOME: dir, CLAUDE_CONFIG_DIR: dir }, archon: noArchon, log: (m) => logs.push(m) });
      assert.ok(fs.existsSync(path.join(dir, 'config.json')));
      assert.match(logs[0], /^Created .*config\.json with default settings\.$/);
    }));

  it('seeds events.yaml on first run and says so', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' });
      const logs = [];
      main(['--offline'], { env: { SHIPPING_REPORT_HOME: dir, CLAUDE_CONFIG_DIR: dir }, archon: noArchon, nowMs: parseTimestamp('2026-03-15T12:00:00Z'), log: (m) => logs.push(m) });
      assert.ok(fs.existsSync(path.join(dir, 'events.yaml')));
      assert.ok(logs.some((m) => /^Created .*events\.yaml with Archon adoption \(2026-10-09\) and an undated Software Factory entry\.$/.test(m)));
    }));
});

describe('command line', () => {
  it('stops on a malformed config value, naming the key and the problem', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-30', exclude: [], timeZone: 'UTC' });
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], {
        env: cliEnv(dir),
        encoding: 'utf8',
      });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /baseline: "2026-02-30" is not a real date/);
      assert.ok(!fs.existsSync(path.join(dir, 'reports')));
    }));

  it('stops on a malformed events.yaml, naming the entry, before writing a report', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' });
      fs.writeFileSync(path.join(dir, 'events.yaml'), '- name: Archon adopted\n  date: 2026-10-09\n- name: Quay first used\n  date: 2026-09-31\n');
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], { env: cliEnv(dir), encoding: 'utf8' });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /events\.yaml is not valid/);
      assert.match(res.stderr, /entry 2 \("Quay first used"\): date "2026-09-31" is not a real date/);
      assert.ok(!fs.existsSync(path.join(dir, 'reports')));
    }));

  it('stops on an invalid line-count glob, naming the entry', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-02-01', exclude: [], timeZone: 'UTC', lineCountExclude: ['*.lock', 'gen/[x'] });
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], { env: cliEnv(dir), encoding: 'utf8' });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /lineCountExclude\[1\]: "gen\/\[x" is not a valid glob \(unclosed "\["\)/);
      assert.ok(!fs.existsSync(path.join(dir, 'reports')));
    }));

  it('rejects an unknown argument', () =>
    withHome((dir) => {
      const res = spawnSync(process.execPath, [SCRIPT, '--nope'], {
        env: cliEnv(dir),
        encoding: 'utf8',
      });
      assert.equal(res.status, 2);
      assert.match(res.stderr, /unknown argument "--nope"/);
    }));

  it('prints the summary to stdout in offline mode', () =>
    withHome((dir) => {
      writeConfig(dir, { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' });
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], {
        env: cliEnv(dir),
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^\*\*Shipping report\*\*, 2026-01-01 to /);
      assert.match(res.stdout, /Dashboard: `.*shipping-report-.*\.html`/);
    }));
});

describe('install-hook subcommand', () => {
  /**
   * A sandbox with its own home folder, global git config and data folder, so nothing reaches the
   * real ones. PATH is kept so git can run.
   */
  function sandbox(dir) {
    const home = path.join(dir, 'home');
    fs.mkdirSync(home, { recursive: true });
    const env = {
      ...startupEnv(),
      HOME: home,
      USERPROFILE: home,
      GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      SHIPPING_REPORT_HOME: path.join(home, '.productivity'),
      ARCHON_HOME: path.join(home, '.archon'),
      CLAUDE_CONFIG_DIR: home,
    };
    fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: 'utf8' });
    const gitConfig = () => fs.readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8');
    return { home, env, run, gitConfig };
  }

  it('reports a missing hook with --check and changes nothing', () =>
    withHome((dir) => {
      const box = sandbox(dir);
      const res = box.run('install-hook', '--check');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^Stamp hook: not installed/m);
      assert.equal(box.gitConfig(), '');
      assert.ok(!fs.existsSync(box.env.SHIPPING_REPORT_HOME));
    }));

  it('shows exactly what it would change with --dry-run, and changes nothing', () =>
    withHome((dir) => {
      const box = sandbox(dir);
      const res = box.run('install-hook', '--dry-run', '--root', path.join(dir, 'none'));
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^dry run: nothing has been changed$/m);
      assert.match(res.stdout, /^would set init\.templateDir: /m);
      assert.match(res.stdout, /^would install: template hooks in .* \[prepare-commit-msg\]$/m);
      assert.equal(box.gitConfig(), '');
      assert.ok(!fs.existsSync(box.env.SHIPPING_REPORT_HOME));
    }));

  it('installs the hook, re-runs the sweep, and then reports it installed', () =>
    withHome((dir) => {
      const box = sandbox(dir);
      const repo = path.join(dir, 'code', 'app');
      fs.mkdirSync(repo, { recursive: true });
      assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, env: box.env }).status, 0);

      const res = box.run('install-hook', '--root', path.join(dir, 'code'));
      assert.equal(res.status, 0, res.stderr);
      assert.match(box.gitConfig(), /templateDir/);
      assert.match(res.stdout, /^installed: .*app \[prepare-commit-msg\]$/m);

      const check = box.run('install-hook', '--check');
      assert.match(check.stdout, /^Stamp hook: installed$/m);

      const again = box.run('install-hook', '--root', path.join(dir, 'code'));
      assert.equal(again.status, 0, again.stderr);
      assert.match(again.stdout, /^updated: .*app \[prepare-commit-msg\]$/m);
    }));

  it('rejects an unknown install-hook argument without changing anything', () =>
    withHome((dir) => {
      const box = sandbox(dir);
      const res = box.run('install-hook', '--force');
      assert.equal(res.status, 2);
      assert.match(res.stderr, /unknown argument --force/);
      assert.equal(box.gitConfig(), '');
    }));

  it('never changes git config on a report run', () =>
    withHome((dir) => {
      const box = sandbox(dir);
      const env = { ...box.env };
      delete env.PATH; // no archon and no gh: an offline report needs neither
      delete env.Path;
      const res = spawnSync(process.execPath, [SCRIPT, '--offline'], { cwd: dir, env, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(box.gitConfig(), '');
      assert.ok(!fs.existsSync(path.join(box.env.SHIPPING_REPORT_HOME, 'hooks')));
    }));
});
