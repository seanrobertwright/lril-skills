import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startupEnv, trailers } from './test-support.mjs';

const HOOK = fileURLToPath(new URL('./stamp-hook.mjs', import.meta.url));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-hook-'));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

let seq = 0;
function freshDir(...parts) {
  seq += 1;
  const dir = path.join(tmpRoot, `case-${seq}`, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The environment a commit runs in, built from nothing so the variables of whatever shell runs
 * the tests (an Archon run, a Quay pane, a cloud session) never leak into a case.
 */
function cleanEnv(extra = {}) {
  const env = startupEnv();
  for (const key of ['HOME', 'USERPROFILE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  // A data folder with no config unless a case writes one.
  env.SHIPPING_REPORT_HOME = freshDir('data');
  return { ...env, ...extra };
}

/** Run the hook as git would, from `cwd`, against a commit-message file holding `message`. */
function runHook({ message = 'Add a feature\n', env = cleanEnv(), cwd = freshDir('repo'), args } = {}) {
  const msgFile = path.join(freshDir('msg'), 'COMMIT_EDITMSG');
  fs.writeFileSync(msgFile, message);
  const result = spawnSync(process.execPath, [HOOK, ...(args ?? [msgFile, 'message'])], {
    cwd,
    env,
    encoding: 'utf8',
  });
  const written = fs.existsSync(msgFile) ? fs.readFileSync(msgFile, 'utf8') : null;
  return { status: result.status, stderr: result.stderr, message: written, msgFile, cwd, env };
}

describe('stamp hook', () => {
  it('stamps terminal when no channel signal is present', () => {
    const run = runHook();
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['terminal']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), []);
    assert.match(run.message, /^Add a feature\n\nShipped-Via: terminal\n$/);
  });

  it('stamps quay when QUAY_TERMINAL_ID is set, with no launched-from trailer', () => {
    const run = runHook({ env: cleanEnv({ QUAY_TERMINAL_ID: 'pane-7' }) });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['quay']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), []);
  });

  it('stamps cloud when CLAUDE_CODE_REMOTE is set', () => {
    const run = runHook({ env: cleanEnv({ CLAUDE_CODE_REMOTE: 'true' }) });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['cloud']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), []);
  });

  it('lets cloud win over quay and records the launch from quay', () => {
    const run = runHook({ env: cleanEnv({ CLAUDE_CODE_REMOTE: 'true', QUAY_TERMINAL_ID: 'pane-7' }) });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['cloud']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), ['quay']);
  });

  it('stamps archon inside an Archon worktree path, ahead of cloud and quay', () => {
    const cwd = freshDir('.archon', 'workspaces', 'acme', 'widget', 'worktrees', 'archon', 'task-1');
    const run = runHook({ cwd, env: cleanEnv({ CLAUDE_CODE_REMOTE: '1', QUAY_TERMINAL_ID: 'pane-2' }) });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['archon']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), ['quay']);
  });

  it('stamps archon under the workspaces of a custom ARCHON_HOME', () => {
    const home = freshDir('archon-home');
    const cwd = path.join(home, 'workspaces', 'acme', 'widget', 'worktrees', 'task-2');
    fs.mkdirSync(cwd, { recursive: true });
    const run = runHook({ cwd, env: cleanEnv({ ARCHON_HOME: home }) });
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['archon']);
  });

  it('stamps archon inside an Archon run outside a workspace', () => {
    const run = runHook({ env: cleanEnv({ ARCHON_NODE_EXECUTION: '1' }) });
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['archon']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), []);
  });

  function envWithConfig(config, extra = {}) {
    const env = cleanEnv(extra);
    const text = typeof config === 'string' ? config : JSON.stringify(config);
    fs.writeFileSync(path.join(env.SHIPPING_REPORT_HOME, 'config.json'), text);
    return env;
  }

  it('stamps factory when the configured workflow matcher applies, ahead of archon', () => {
    const env = envWithConfig(
      { factory: { workflows: ['software-factory*'] } },
      { ARCHON_NODE_EXECUTION: '1', ARCHON_WORKFLOW_NAME: 'software-factory-build', QUAY_TERMINAL_ID: 'p1' },
    );
    const run = runHook({ env });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['factory']);
    assert.deepEqual(trailers(run.message, 'Shipped-Launched-From'), ['quay']);
  });

  it('stamps factory when the configured pack matcher applies', () => {
    const env = envWithConfig({ factory: { packs: ['factory'] } }, { ARCHON_PACK_NAME: 'factory' });
    assert.deepEqual(trailers(runHook({ env }).message, 'Shipped-Via'), ['factory']);
  });

  it('does not stamp factory when the workflow does not match the matcher', () => {
    const env = envWithConfig(
      { factory: { workflows: ['software-factory*'] } },
      { ARCHON_NODE_EXECUTION: '1', ARCHON_WORKFLOW_NAME: 'lril-sdlc:implement' },
    );
    assert.deepEqual(trailers(runHook({ env }).message, 'Shipped-Via'), ['archon']);
  });

  it('skips the factory check, without failing, when the config is malformed', () => {
    const env = envWithConfig('{ not json', { ARCHON_WORKFLOW_NAME: 'software-factory-build' });
    const run = runHook({ env });
    assert.equal(run.status, 0);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['terminal']);
  });

  it('skips the factory check, without failing, when SHIPPING_REPORT_HOME is blank', () => {
    const env = cleanEnv({ SHIPPING_REPORT_HOME: '  ', ARCHON_WORKFLOW_NAME: 'software-factory-build' });
    const run = runHook({ env });
    assert.equal(run.status, 0);
    assert.deepEqual(trailers(run.message, 'Shipped-Via'), ['terminal']);
  });

  it('leaves a single trailer when it runs twice on the same message (amend, rebase)', () => {
    const first = runHook({ env: cleanEnv({ CLAUDE_CODE_REMOTE: '1', QUAY_TERMINAL_ID: 'p' }) });
    const second = runHook({ message: first.message, env: cleanEnv({ CLAUDE_CODE_REMOTE: '1', QUAY_TERMINAL_ID: 'p' }) });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.message, first.message);
    assert.deepEqual(trailers(second.message, 'Shipped-Via'), ['cloud']);
    assert.deepEqual(trailers(second.message, 'Shipped-Launched-From'), ['quay']);
  });

  it('never changes an existing Shipped-Via trailer, even from another channel', () => {
    const message = 'Fix the thing\n\nCloses #4\n\nShipped-Via: archon\nCo-Authored-By: A <a@example.com>\n';
    const run = runHook({ message, env: cleanEnv({ QUAY_TERMINAL_ID: 'p' }) });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.message, message);
  });

  it('adds no launched-from trailer to a message that is already stamped', () => {
    const message = 'Fix the thing\n\nShipped-Via: terminal\n';
    const run = runHook({ message, env: cleanEnv({ CLAUDE_CODE_REMOTE: '1', QUAY_TERMINAL_ID: 'p' }) });
    assert.equal(run.message, message);
  });

  it('leaves a message with no content yet alone, so an empty commit still aborts', () => {
    const message = '\n# Please enter the commit message for your changes.\n# Lines starting with # are ignored.\n';
    const run = runHook({ message });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.message, message);
  });

  describe('when something goes wrong', () => {
    it('exits 0 and writes no trailer when git cannot be run', () => {
      const env = cleanEnv();
      for (const key of ['PATH', 'Path']) if (Object.hasOwn(env, key)) env[key] = path.join(tmpRoot, 'no-such-bin');
      const run = runHook({ env });
      assert.equal(run.status, 0);
      assert.equal(run.message, 'Add a feature\n');
    });

    it('exits 0 when the message file does not exist, and does not create it', () => {
      const missing = path.join(freshDir('gone'), 'COMMIT_EDITMSG');
      const run = runHook({ args: [missing, 'message'] });
      assert.equal(run.status, 0);
      assert.equal(fs.existsSync(missing), false);
    });

    it('exits 0 when called with no arguments', () => {
      assert.equal(runHook({ args: [] }).status, 0);
    });
  });
});
