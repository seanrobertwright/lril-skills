import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startupEnv, trailers } from './test-support.mjs';

const INSTALLER = fileURLToPath(new URL('./install-hook.mjs', import.meta.url));
const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'install-hook-')));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

let seq = 0;

/**
 * A sandbox with its own home folder, global git config, data folder and Archon home, so neither
 * the installer nor git can reach the real ones. Every repo the tests touch lives inside it.
 */
function sandbox() {
  seq += 1;
  const root = path.join(tmpRoot, `box-${seq}`);
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = startupEnv();
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    SHIPPING_REPORT_HOME: path.join(home, '.productivity'),
    ARCHON_HOME: path.join(home, '.archon'),
  });
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');

  const run = (cmd, args, cwd = root) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  const git = (cwd, ...args) => {
    const r = run('git', args, cwd);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const install = (...args) => run(process.execPath, [INSTALLER, ...args]);
  const repo = (...parts) => {
    const dir = path.join(root, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q');
    return dir;
  };
  /** Commit a file and return the full message git recorded. */
  const commit = (dir, subject) => {
    fs.writeFileSync(path.join(dir, `f${Math.floor(Math.random() * 1e9)}.txt`), subject);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', subject);
    return git(dir, 'log', '-1', '--format=%B');
  };
  return { root, home, env, run, git, install, repo, commit };
}

const shippedVia = (message) => trailers(message, 'Shipped-Via');

describe('install-hook', () => {
  it('sets init.templateDir so a newly initialised repo stamps its commits', () => {
    const box = sandbox();
    const result = box.install();
    assert.equal(result.status, 0, result.stderr);

    const templateDir = box.git(box.root, 'config', '--global', 'init.templateDir');
    assert.ok(templateDir, 'init.templateDir is set');

    const fresh = box.repo('new-clone');
    assert.deepEqual(shippedVia(box.commit(fresh, 'First commit')), ['terminal']);
  });

  it('sweeps existing repos under the Archon workspaces and the projects folder, and nothing else', () => {
    const box = sandbox();
    const archonRepo = box.repo('home', '.archon', 'workspaces', 'acme', 'widget', 'source');
    const project = box.repo('home', 'Projects', 'gadget');
    const nested = box.repo('home', 'Projects', 'clients', 'acme', 'portal');
    const outside = box.repo('elsewhere', 'other');

    const result = box.install();
    assert.equal(result.status, 0, result.stderr);

    assert.deepEqual(shippedVia(box.commit(archonRepo, 'Archon work')), ['archon']);
    assert.deepEqual(shippedVia(box.commit(project, 'Project work')), ['terminal']);
    assert.deepEqual(shippedVia(box.commit(nested, 'Nested work')), ['terminal']);
    assert.deepEqual(shippedVia(box.commit(outside, 'Unswept work')), []);
  });

  it('adds the hook to an init.templateDir the user already has, keeping its own hook', () => {
    const box = sandbox();
    const template = path.join(box.root, 'my-template');
    const counter = path.join(box.root, 'template-hook.log').replaceAll('\\', '/');
    fs.mkdirSync(path.join(template, 'hooks'), { recursive: true });
    const own = path.join(template, 'hooks', 'prepare-commit-msg');
    fs.writeFileSync(own, `#!/bin/sh\necho ran >> '${counter}'\n`, { mode: 0o755 });
    fs.chmodSync(own, 0o755);
    const configured = template.replaceAll('\\', '/');
    box.git(box.root, 'config', '--global', 'init.templateDir', configured);

    assert.equal(box.install().status, 0);
    assert.equal(box.git(box.root, 'config', '--global', 'init.templateDir'), configured);

    const fresh = box.repo('new-clone');
    assert.deepEqual(shippedVia(box.commit(fresh, 'From my template')), ['terminal']);
    assert.equal(fs.readFileSync(counter, 'utf8').trim(), 'ran');
  });

  it('covers a linked Archon worktree whose main checkout lives outside the roots', () => {
    const box = sandbox();
    const main = box.repo('elsewhere', 'widget');
    box.commit(main, 'Initial');
    const worktree = path.join(box.home, '.archon', 'workspaces', 'acme', 'widget', 'worktrees', 'task-1');
    box.git(main, 'worktree', 'add', '-q', '-b', 'task-1', worktree);

    const result = box.install();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(shippedVia(box.commit(worktree, 'Archon task')), ['archon']);
  });

  it('with --dry-run, reports what it would do and changes nothing', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'gadget');

    const result = box.install('--dry-run');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /would set init\.templateDir/);
    assert.match(result.stdout, /would install: .*gadget/);
    assert.notEqual(box.run('git', ['config', '--global', '--get', 'init.templateDir']).status, 0);
    assert.equal(fs.existsSync(box.env.SHIPPING_REPORT_HOME), false);
    assert.equal(fs.existsSync(path.join(dir, '.git', 'hooks', 'prepare-commit-msg')), false);
    assert.equal(fs.existsSync(path.join(dir, '.git', 'hooks', 'commit-msg')), false);
  });

  /**
   * Commit through an editor (no -m), as a person at a terminal does. The editor writes `typed`
   * above git's comment template, or leaves the template alone when `typed` is empty.
   */
  function editorCommit(box, dir, typed) {
    const editor = path.join(box.root, `editor-${seq}.mjs`);
    fs.writeFileSync(
      editor,
      `import fs from 'node:fs';\nconst f = process.argv[2];\nfs.writeFileSync(f, ${JSON.stringify(typed)} + fs.readFileSync(f, 'utf8'));\n`,
    );
    const quote = (p) => `'${p.replaceAll('\\', '/')}'`;
    fs.writeFileSync(path.join(dir, `e${seq}.txt`), typed);
    box.git(dir, 'add', '-A');
    const env = { ...box.env, GIT_EDITOR: `${quote(process.execPath)} ${quote(editor)}` };
    return spawnSync('git', ['commit', '-q'], { cwd: dir, env, encoding: 'utf8' });
  }

  it('stamps a commit whose message is typed in an editor', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'typed');
    assert.equal(box.install().status, 0);

    const result = editorCommit(box, dir, 'Typed in the editor\n');
    assert.equal(result.status, 0, result.stderr);
    const message = box.git(dir, 'log', '-1', '--format=%B');
    assert.match(message, /^Typed in the editor\n/);
    assert.deepEqual(shippedVia(message), ['terminal']);
  });

  it('still aborts an editor commit left empty', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'empty');
    assert.equal(box.install().status, 0);

    const result = editorCommit(box, dir, '');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /empty commit message/);
  });

  it('chains to a repo\'s existing commit-msg hook, which still runs and keeps its veto', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'commit-msg');
    const hook = path.join(dir, '.git', 'hooks', 'commit-msg');
    fs.writeFileSync(hook, '#!/bin/sh\ngrep -q "^Allowed" "$1" || { echo "rejected by commit-msg" >&2; exit 4; }\n', {
      mode: 0o755,
    });
    fs.chmodSync(hook, 0o755);
    assert.equal(box.install().status, 0);

    assert.deepEqual(shippedVia(box.commit(dir, 'Allowed work')), ['terminal']);
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b');
    box.git(dir, 'add', '-A');
    const blocked = box.run('git', ['commit', '-q', '-m', 'Not this one'], dir);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /rejected by commit-msg/);
  });

  function writeConfig(box, config) {
    fs.mkdirSync(box.env.SHIPPING_REPORT_HOME, { recursive: true });
    fs.writeFileSync(path.join(box.env.SHIPPING_REPORT_HOME, 'config.json'), JSON.stringify(config));
  }

  it('sweeps the roots listed in the config instead of the defaults', () => {
    const box = sandbox();
    const custom = box.repo('code', 'tool');
    const defaultOnly = box.repo('home', 'Projects', 'gadget');
    writeConfig(box, { sweepRoots: [path.join(box.root, 'code')] });

    const result = box.install();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(shippedVia(box.commit(custom, 'Custom root')), ['terminal']);
    assert.deepEqual(shippedVia(box.commit(defaultOnly, 'Not swept')), []);
  });

  it('sweeps the --root folders given on the command line instead of the config', () => {
    const box = sandbox();
    const flagged = box.repo('flagged', 'tool');
    const configured = box.repo('code', 'tool');
    writeConfig(box, { sweepRoots: [path.join(box.root, 'code')] });

    const result = box.install('--root', path.join(box.root, 'flagged'));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(shippedVia(box.commit(flagged, 'Flagged root')), ['terminal']);
    assert.deepEqual(shippedVia(box.commit(configured, 'Not swept')), []);
  });

  it('rejects malformed sweep roots and unknown flags with a clear message, changing nothing', () => {
    const box = sandbox();
    writeConfig(box, { sweepRoots: ['  '] });
    const bad = box.install();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /sweepRoots\[0\]/);
    assert.notEqual(box.run('git', ['config', '--global', '--get', 'init.templateDir']).status, 0);

    const unknown = box.install('--frobnicate');
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /--frobnicate/);

    const empty = box.install('--root', '');
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /--root/);

    const blankHome = spawnSync(process.execPath, [INSTALLER], {
      cwd: box.root,
      env: { ...box.env, SHIPPING_REPORT_HOME: ' ' },
      encoding: 'utf8',
    });
    assert.equal(blankHome.status, 1);
    assert.match(blankHome.stderr, /SHIPPING_REPORT_HOME must not be empty/);
  });

  it('refuses, changing nothing, when a global core.hooksPath is already set', () => {
    const box = sandbox();
    box.repo('home', 'Projects', 'gadget');
    box.git(box.root, 'config', '--global', 'core.hooksPath', path.join(box.root, 'global-hooks').replaceAll('\\', '/'));

    const result = box.install();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /core\.hooksPath/);
    assert.notEqual(box.run('git', ['config', '--global', '--get', 'init.templateDir']).status, 0);
  });

  it('skips a repo that sets its own core.hooksPath, and leaves that folder alone', () => {
    const box = sandbox();
    const husky = box.repo('home', 'Projects', 'husky');
    box.git(husky, 'config', 'core.hooksPath', '.husky');
    const plain = box.repo('home', 'Projects', 'plain');

    const result = box.install();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /skipped: .*husky.*core\.hooksPath/);
    assert.equal(fs.existsSync(path.join(husky, '.husky')), false);
    assert.equal(fs.existsSync(path.join(husky, '.git', 'hooks', 'prepare-commit-msg')), false);
    assert.deepEqual(shippedVia(box.commit(plain, 'Plain repo')), ['terminal']);
  });

  /** A repo whose own prepare-commit-msg hook adds a trailer and counts its runs in a file. */
  function repoWithOwnHook(box, ...parts) {
    const dir = box.repo(...parts);
    const counter = path.join(box.root, `runs-${seq}.log`);
    const hook = path.join(dir, '.git', 'hooks', 'prepare-commit-msg');
    fs.writeFileSync(
      hook,
      `#!/bin/sh\necho ran >> '${counter.replaceAll('\\', '/')}'\ngit interpret-trailers --in-place --trailer 'Existing-Hook: ran' "$1"\n`,
      { mode: 0o755 },
    );
    fs.chmodSync(hook, 0o755);
    const runs = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').length : 0);
    return { dir, runs };
  }

  it('chains to a repo\'s existing prepare-commit-msg hook, which still runs', () => {
    const box = sandbox();
    const { dir, runs } = repoWithOwnHook(box, 'home', 'Projects', 'hooked');

    assert.equal(box.install().status, 0);
    const message = box.commit(dir, 'Hooked work');

    assert.equal(runs(), 1);
    assert.match(message, /^Existing-Hook: ran$/m);
    assert.deepEqual(shippedVia(message), ['terminal']);
  });

  it('can run again without chaining the hook to itself', () => {
    const box = sandbox();
    const { dir, runs } = repoWithOwnHook(box, 'home', 'Projects', 'hooked');

    assert.equal(box.install().status, 0);
    const again = box.install();
    assert.equal(again.status, 0, again.stderr);
    const message = box.commit(dir, 'Hooked work');

    assert.equal(runs(), 1);
    assert.deepEqual(shippedVia(message), ['terminal']);
    assert.equal(message.match(/^Existing-Hook: ran$/gm).length, 1);
  });

  it('lets a commit through, with no trailer, when the stamp itself fails', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'broken');
    assert.equal(box.install().status, 0);
    fs.rmSync(path.join(box.env.SHIPPING_REPORT_HOME, 'hooks', 'stamp-hook.mjs'));

    assert.deepEqual(shippedVia(box.commit(dir, 'Still commits')), []);
  });

  it('keeps the veto of the hook it chains to: a failing repo hook still stops the commit', () => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'veto');
    const hook = path.join(dir, '.git', 'hooks', 'prepare-commit-msg');
    fs.writeFileSync(hook, '#!/bin/sh\necho "vetoed" >&2\nexit 3\n', { mode: 0o755 });
    fs.chmodSync(hook, 0o755);
    assert.equal(box.install().status, 0);

    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    box.git(dir, 'add', '-A');
    const result = box.run('git', ['commit', '-q', '-m', 'Blocked by the repo hook'], dir);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /vetoed/);
  });

  /** How to run pre-commit here: on PATH, else through uvx, else not at all. */
  function preCommitCommand(box) {
    if (box.run('pre-commit', ['--version']).status === 0) return ['pre-commit', []];
    if (box.run('uvx', ['pre-commit', '--version']).status === 0) return ['uvx', ['pre-commit']];
    return null;
  }

  it('never sets core.hooksPath, so pre-commit install still succeeds in a swept repo', (t) => {
    const box = sandbox();
    const dir = box.repo('home', 'Projects', 'precommit');
    fs.writeFileSync(path.join(dir, '.pre-commit-config.yaml'), 'repos: []\n');
    assert.equal(box.install().status, 0);

    assert.notEqual(box.run('git', ['config', '--global', '--get', 'core.hooksPath']).status, 0);
    assert.notEqual(box.run('git', ['config', '--get', 'core.hooksPath'], dir).status, 0);

    const preCommit = preCommitCommand(box);
    if (preCommit === null) {
      t.skip('pre-commit is not available (neither pre-commit nor uvx is on PATH)');
      return;
    }
    const [cmd, prefix] = preCommit;
    const installed = box.run(cmd, [...prefix, 'install'], dir);
    assert.equal(installed.status, 0, `${installed.stdout}\n${installed.stderr}`);
    assert.ok(fs.existsSync(path.join(dir, '.git', 'hooks', 'pre-commit')));
    assert.deepEqual(shippedVia(box.commit(dir, 'After pre-commit install')), ['terminal']);
  });
});
