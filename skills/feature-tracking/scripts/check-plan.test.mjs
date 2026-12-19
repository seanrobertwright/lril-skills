import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { EMPTY_PLAN } from './lib/copy-plan.mjs';
import { FIXTURE_PLAN, SCRIPT as ANALYSE, SKIP_WITHOUT_STRIPPING, startupEnv, withTempDir } from './test-support.mjs';

const CHECK = fileURLToPath(new URL('./check-plan.mjs', import.meta.url));

function runCheck(args) {
  const result = spawnSync(process.execPath, [CHECK, ...args], { env: startupEnv(), encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function writePlan(dir, body) {
  const file = path.join(dir, 'plan.ts');
  fs.writeFileSync(file, body);
  return file;
}

describe('check-plan arguments', () => {
  it('needs a plan file', () => {
    const { status, stderr } = runCheck([]);
    assert.equal(status, 2);
    assert.match(stderr, /plan file is required/);
    assert.match(stderr, /usage: node check-plan\.mjs <plan file>/);
  });

  it('refuses a second argument and an unknown flag', () => {
    assert.equal(runCheck([FIXTURE_PLAN, FIXTURE_PLAN]).status, 2);
    const { status, stderr } = runCheck([FIXTURE_PLAN, '--json']);
    assert.equal(status, 2);
    assert.match(stderr, /unknown argument "--json"/);
  });

  it('refuses an empty argument, a missing file and a folder', () => {
    assert.match(runCheck(['  ']).stderr, /plan file must not be empty/);
    withTempDir((dir) => {
      const missing = runCheck([path.join(dir, 'nope.ts')]);
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /plan file does not exist/);
      const folder = runCheck([dir]);
      assert.equal(folder.status, 2);
      assert.match(folder.stderr, /plan file is not a file/);
    });
  });
});

describe('check-plan', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('passes a valid plan and lists its features, events and versions', () => {
    const { status, stdout, stderr } = runCheck([FIXTURE_PLAN]);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^Plan OK: 3 features \(3 live, 0 retired\)/);
    assert.match(stdout, /- export \(added 0\.4\.0, regular\): started, finished/);
    assert.match(stdout, /- search \(added 0\.2\.0, regular\): run/);
  });

  it('shows the tier, retired version and former ids', () => {
    withTempDir((dir) => {
      const file = writePlan(
        dir,
        `export const plan = {
  calm: { description: 'Calm mode', added: '0.3.0', formerly: ['zen'], success: { expect: 'core' }, events: { entered: { formerly: ['on'] } } },
  print: { description: 'Print', added: '0.1.0', retired: '0.9.0', events: { printed: {} } },
} as const;
`,
      );
      const { status, stdout } = runCheck([file]);
      assert.equal(status, 0);
      assert.match(stdout, /^Plan OK: 2 features \(1 live, 1 retired\)/);
      assert.match(stdout, /- calm \(added 0\.3\.0, core, formerly zen\): entered \(formerly on\)/);
      assert.match(stdout, /- print \(added 0\.1\.0, retired 0\.9\.0\): printed/);
    });
  });

  it('lists every problem in a malformed plan and exits 2', () => {
    withTempDir((dir) => {
      const file = writePlan(
        dir,
        `export const plan = {
  search: { description: 'Search', added: '0.6', colour: 'red', events: { opened: { props: { scope: 'text' } } } },
  print: { description: 'Print', added: '0.9.0', retired: '0.9.0', events: { printed: {} } },
  labels: { description: 'Labels', added: '0.5.0', formerly: ['print'], events: { applied: {} } },
} as const;
`,
      );
      const { status, stdout, stderr } = runCheck([file]);
      assert.equal(status, 2);
      assert.equal(stdout, '');
      assert.match(stderr, /is not valid/);
      assert.match(stderr, /search: added must be a version like 1\.2\.3/);
      assert.match(stderr, /search: unknown key "colour"/);
      assert.match(stderr, /prop "scope" has an unknown type "text"/);
      assert.match(stderr, /print: retired \(0\.9\.0\) must be a later version than added \(0\.9\.0\)/);
      assert.match(stderr, /print is both a live feature and a former id of labels/);
    });
  });

  it('refuses the empty plan that setup writes, saying it declares no features', () => {
    withTempDir((dir) => {
      const { status, stderr } = runCheck([writePlan(dir, EMPTY_PLAN)]);
      assert.equal(status, 2);
      assert.match(stderr, /the plan declares no features/);
    });
  });

  it('reports a module that does not load', () => {
    withTempDir((dir) => {
      const { status, stderr } = runCheck([writePlan(dir, 'export const plan = {\n')]);
      assert.equal(status, 2);
      assert.match(stderr, /the module could not be loaded/);
    });
  });
});

describe('without type stripping', () => {
  // Turn stripping off where this Node knows the flag; an older Node has no stripping to turn off.
  const flag = '--no-experimental-strip-types';
  const off = spawnSync(process.execPath, [flag, '-e', '0']).status === 0 ? [flag] : [];
  const run = (script, args) => spawnSync(process.execPath, [...off, script, ...args], { env: startupEnv(), encoding: 'utf8' });

  it('check-plan stops and names itself', () => {
    const { status, stderr } = run(CHECK, [FIXTURE_PLAN]);
    assert.equal(status, 2);
    assert.match(stderr, /feature-tracking check-plan needs Node\.js 22\.18 or newer/);
  });

  it('analyse stops and names itself', () => {
    withTempDir((home) => {
      const result = spawnSync(process.execPath, [...off, ANALYSE, 'demo-app', '--plan', FIXTURE_PLAN], {
        env: { ...startupEnv(), FEATURE_TRACKING_HOME: home },
        encoding: 'utf8',
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /feature-tracking analyse needs Node\.js 22\.18 or newer/);
    });
  });
});
