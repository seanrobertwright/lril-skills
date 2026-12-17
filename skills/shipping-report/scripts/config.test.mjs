import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { ConfigError, dataDir, DEFAULT_BASELINE, loadConfig, parseConfig } from './lib/config.mjs';

const good = { baseline: '2026-01-01', exclude: ['Acme/Sandbox'], timeZone: 'America/New_York' };

function problemsOf(raw) {
  try {
    parseConfig(raw);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.problems;
  }
  return [];
}

describe('parseConfig', () => {
  it('accepts a valid config and lowercases the exclude list', () => {
    const { lineCountExclude, ...rest } = parseConfig(good);
    assert.deepEqual(rest, { ...good, exclude: ['acme/sandbox'] });
    assert.ok(Array.isArray(lineCountExclude));
  });
  it('rejects a malformed baseline, naming the key', () => {
    const [p] = problemsOf({ ...good, baseline: '2026-13-01' });
    assert.match(p, /^baseline: "2026-13-01" is not a real date/);
  });
  it('rejects an empty string', () => {
    assert.match(problemsOf({ ...good, timeZone: '' })[0], /^timeZone: must be a non-empty string/);
    assert.match(problemsOf({ ...good, exclude: [''] })[0], /^exclude\[0\]: must not be empty/);
  });
  it('rejects an unknown time zone', () => {
    assert.match(problemsOf({ ...good, timeZone: 'Mars/Olympus' })[0], /^timeZone: "Mars\/Olympus" is not a known/);
  });
  it('rejects an unknown key', () => {
    assert.match(problemsOf({ ...good, basline: '2026-01-01' })[0], /^basline: unknown key/);
  });
  it('rejects a missing key and a bad repo name', () => {
    const problems = problemsOf({ baseline: '2026-01-01', exclude: ['no-slash'] });
    assert.ok(problems.includes('timeZone: missing'));
    assert.ok(problems.some((p) => /^exclude\[0\]: "no-slash" is not in owner\/repo form/.test(p)));
  });
  it('accepts the optional keys the stamp hook and installer read', () => {
    const raw = {
      ...good,
      factory: { workflows: ['software-factory*'], packs: ['factory'] },
      sweepRoots: ['~/Projects', 'E:/Projects'],
    };
    const parsed = parseConfig(raw);
    assert.deepEqual(parsed.factory, raw.factory);
    assert.deepEqual(parsed.sweepRoots, raw.sweepRoots);
    assert.deepEqual(parseConfig({ ...good, factory: { packs: ['factory'] } }).factory, { packs: ['factory'] });
  });
  it('rejects a malformed factory matcher or sweep root, naming the key', () => {
    assert.match(problemsOf({ ...good, factory: ['x'] })[0], /^factory: must be an object/);
    assert.match(problemsOf({ ...good, factory: { flows: [] } })[0], /^factory\.flows: unknown key/);
    assert.match(problemsOf({ ...good, factory: { packs: 'factory' } })[0], /^factory\.packs: must be a list/);
    assert.match(problemsOf({ ...good, factory: { workflows: [''] } })[0], /^factory\.workflows\[0\]: must not be empty/);
    assert.match(problemsOf({ ...good, sweepRoots: '~/Projects' })[0], /^sweepRoots: must be a list/);
    assert.match(problemsOf({ ...good, sweepRoots: [' '] })[0], /^sweepRoots\[0\]: must not be empty/);
  });
  it('reads the line-count exclusion globs, defaulting to lockfiles, generated, vendored and snapshot files', () => {
    const defaults = parseConfig(good).lineCountExclude;
    for (const glob of ['package-lock.json', '*.lock', '**/vendor/**', '**/__snapshots__/**', '*.min.js']) {
      assert.ok(defaults.includes(glob), `default list should hold ${glob}`);
    }
    assert.deepEqual(parseConfig({ ...good, lineCountExclude: ['docs/**'] }).lineCountExclude, ['docs/**']);
    assert.deepEqual(parseConfig({ ...good, lineCountExclude: [] }).lineCountExclude, []);
  });
  it('rejects an invalid line-count glob, naming the entry and the problem', () => {
    assert.match(problemsOf({ ...good, lineCountExclude: 'yarn.lock' })[0], /^lineCountExclude: must be a list/);
    assert.match(problemsOf({ ...good, lineCountExclude: [''] })[0], /^lineCountExclude\[0\]: must not be empty/);
    assert.match(problemsOf({ ...good, lineCountExclude: ['ok/**', 'src/[ab'] })[0], /^lineCountExclude\[1\]: "src\/\[ab" is not a valid glob \(unclosed "\["\)/);
    assert.match(problemsOf({ ...good, lineCountExclude: ['{a,b'] })[0], /^lineCountExclude\[0\]: .* \(unclosed "\{"\)/);
    assert.match(problemsOf({ ...good, lineCountExclude: ['dist\\*.js'] })[0], /^lineCountExclude\[0\]: .* \(use \/ to separate folders/);
    assert.match(problemsOf({ ...good, lineCountExclude: ['!keep.lock'] })[0], /^lineCountExclude\[0\]: .* \(negation with "!" is not supported/);
  });
  it('rejects a non-object', () => {
    assert.throws(() => parseConfig([]), ConfigError);
  });
});

describe('loadConfig', () => {
  it('creates the defaults on first run, then reads them back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-config-'));
    try {
      const first = loadConfig(path.join(dir, 'nested'));
      assert.equal(first.created, true);
      assert.equal(first.config.baseline, DEFAULT_BASELINE);
      assert.deepEqual(first.config.exclude, []);
      const second = loadConfig(path.join(dir, 'nested'));
      assert.equal(second.created, false);
      assert.deepEqual(second.config, first.config);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('reports invalid JSON with the file name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-config-'));
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), '{ nope');
      assert.throws(() => loadConfig(dir), /config\.json is not valid:\n {2}- not valid JSON/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dataDir', () => {
  it('uses the override, rejects an empty one, and defaults to ~/.productivity', () => {
    assert.equal(dataDir({ SHIPPING_REPORT_HOME: '/x/y' }), path.resolve('/x/y'));
    assert.throws(() => dataDir({ SHIPPING_REPORT_HOME: ' ' }), ConfigError);
    assert.equal(dataDir({}), path.join(os.homedir(), '.productivity'));
  });
});
