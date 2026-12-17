import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { ConfigError } from './lib/config.mjs';
import { EVENTS_FILE, loadEvents } from './lib/events.mjs';

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-events-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function load(dir, text) {
  fs.writeFileSync(path.join(dir, EVENTS_FILE), text);
  return loadEvents(dir);
}

function problemsOf(text) {
  return withDir((dir) => {
    try {
      load(dir, text);
    } catch (err) {
      assert.ok(err instanceof ConfigError, `expected a ConfigError, got ${err}`);
      assert.ok(err.message.includes(EVENTS_FILE), 'the message names the file');
      return err.problems;
    }
    assert.fail('expected the events file to be rejected');
  });
}

describe('loadEvents', () => {
  it('seeds events.yaml with Archon adoption and an undated Software Factory entry on first run', () =>
    withDir((dir) => {
      const { events, created, file } = loadEvents(dir);
      assert.equal(created, true);
      assert.equal(file, path.join(dir, EVENTS_FILE));
      assert.ok(fs.existsSync(file));
      assert.deepEqual(events, [
        { name: 'Archon adopted', date: '2026-10-09', channel: 'archon' },
        { name: 'Software Factory adopted', date: null, channel: 'factory' },
      ]);
      assert.equal(loadEvents(dir).created, false, 'a second run reads the file it wrote');
    }));

  it('reads quoted and unquoted values, comments and entries without a channel', () =>
    withDir((dir) => {
      const { events } = load(
        dir,
        [
          '# My events',
          '',
          '- name: "Archon adopted"   # quoted',
          '  date: 2026-10-09',
          '  channel: archon',
          "- name: 'Switched to a new model'",
          '  date: "2026-11-02"',
          '- name: Software Factory adopted',
          '  channel: factory',
          '  date:',
        ].join('\n'),
      );
      assert.deepEqual(events, [
        { name: 'Archon adopted', date: '2026-10-09', channel: 'archon' },
        { name: 'Switched to a new model', date: '2026-11-02', channel: null },
        { name: 'Software Factory adopted', date: null, channel: 'factory' },
      ]);
    }));

  it('accepts an empty file as no events', () =>
    withDir((dir) => {
      assert.deepEqual(load(dir, '# nothing yet\n').events, []);
    }));

  it('rejects a malformed date, naming the entry', () => {
    const [p] = problemsOf('- name: Archon adopted\n  date: 2026-13-09\n');
    assert.match(p, /^entry 1 \("Archon adopted"\): date "2026-13-09" is not a real date in YYYY-MM-DD form/);
  });

  it('rejects an entry with no name, naming it by position', () => {
    const [p] = problemsOf('- name: A\n  date: 2026-10-09\n- date: 2026-11-01\n');
    assert.match(p, /^entry 2: name: missing/);
  });

  it('rejects an unknown key and an unknown channel, naming the entry', () => {
    const problems = problemsOf('- name: Quay\n  when: 2026-09-01\n  channel: teleport\n');
    assert.match(problems[0], /^entry 1 \("Quay"\): when: unknown key \(allowed: name, date, channel\)/);
    assert.match(problems[1], /^entry 1 \("Quay"\): channel "teleport" is not one of factory, archon, cloud, quay, terminal/);
  });

  it('rejects two entries for the same channel', () => {
    const [p] = problemsOf('- name: A\n  channel: archon\n- name: B\n  channel: archon\n');
    assert.match(p, /^entry 2 \("B"\): channel "archon" is already given by entry 1/);
  });

  it('rejects a line it cannot read, naming the line and the entry', () => {
    const problems = problemsOf('- name: A\n  date 2026-10-09\n');
    assert.match(problems[0], /^entry 1 \("A"\), line 2: expected "key: value"/);
    assert.match(problemsOf('name: A\n')[0], /^line 1: each entry starts with "- "/);
  });
});
