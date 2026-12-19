import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isV1Record } from './v1-format.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { RECORD_LIMITS, createTracker, parseRecord, startSession } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/core/track.ts');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A `Sink` that keeps records in memory. */
function memorySink() {
  const records = [];
  return {
    records,
    append(record) {
      records.push(record);
    },
    async finished() {
      return [];
    },
    async markSent() {},
    async export() {
      return new Uint8Array();
    },
  };
}

/** An install-id store that keeps the id in memory, standing in for a file in the app's data folder. */
function memoryStore(initial = null) {
  let value = initial;
  return {
    read: () => value,
    write: (id) => {
      value = id;
    },
  };
}

function environment(overrides = {}) {
  return { app: '0.4.0', os: 'windows 11', runtime: 'electron', dev: false, ...overrides };
}

function tracker({ sink = memorySink(), store = memoryStore(), enabled = () => true, now } = {}) {
  const session = { ...startSession({ store }), ...environment() };
  return { sink, store, session, track: createTracker({ sink, session, enabled, now }) };
}

describe('record assembly', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('assembles every v1 field, well-formed', () => {
    const { sink, session, track } = tracker({ now: () => Date.UTC(2026, 11, 18, 14, 3, 22, 418) });
    track.track('export.finished', { format: 'pdf', ms: 412 });

    assert.equal(sink.records.length, 1);
    const record = sink.records[0];
    assert.deepEqual(record, {
      v: 1,
      ts: '2026-12-18T14:03:22.418Z',
      seq: 1,
      name: 'export.finished',
      props: { format: 'pdf', ms: 412 },
      install: session.install,
      run: session.run,
      app: '0.4.0',
      os: 'windows 11',
      runtime: 'electron',
      dev: false,
    });
    assert.match(record.install, UUID_RE);
    assert.match(record.run, UUID_RE);
    assert.ok(isV1Record(record));
  });

  it('writes ts as ISO 8601 UTC with milliseconds even on a whole second', () => {
    const { sink, track } = tracker({ now: () => Date.UTC(2026, 0, 2, 3, 4, 5, 0) });
    track.track('app.opened');
    assert.equal(sink.records[0].ts, '2026-01-02T03:04:05.000Z');
  });

  it('gives an event with no props an empty props object', () => {
    const { sink, track } = tracker();
    track.track('app.opened');
    assert.deepEqual(sink.records[0].props, {});
  });

  it('keeps only flat string, number and boolean props', () => {
    const { sink, track } = tracker();
    track.track('export.finished', { format: 'pdf', ms: 3, ok: true, nested: { a: 1 }, list: [1], gone: undefined, nan: Number.NaN });
    assert.deepEqual(sink.records[0].props, { format: 'pdf', ms: 3, ok: true });
  });

  it('increments seq per run, starting at 1', () => {
    const { sink, track } = tracker();
    track.track('app.opened');
    track.track('export.started', { format: 'csv' });
    track.track('export.finished', { format: 'csv', ms: 1 });
    assert.deepEqual(
      sink.records.map((r) => r.seq),
      [1, 2, 3],
    );
  });

  it('starts seq again at 1 in the next run', () => {
    const store = memoryStore();
    const first = tracker({ store });
    first.track.track('app.opened');
    first.track.track('app.opened');
    const second = tracker({ store });
    second.track.track('app.opened');
    assert.equal(second.sink.records[0].seq, 1);
  });

  it('adds the user label only once the app sets one, and drops it when cleared', () => {
    const { sink, track } = tracker();
    track.track('app.opened');
    track.setUser('sam');
    track.track('app.opened');
    track.setUser(undefined);
    track.track('app.opened');
    assert.equal(Object.hasOwn(sink.records[0], 'user'), false);
    assert.equal(sink.records[1].user, 'sam');
    assert.equal(Object.hasOwn(sink.records[2], 'user'), false);
  });

  it('rejects an empty user label', () => {
    const { track } = tracker();
    assert.throws(() => track.setUser(''), /user label/);
  });

  it('rejects a user label longer than RECORD_LIMITS.userLength and keeps the one it had', () => {
    const { sink, track } = tracker();
    track.setUser('x'.repeat(RECORD_LIMITS.userLength));
    assert.throws(() => track.setUser('y'.repeat(RECORD_LIMITS.userLength + 1)), TypeError);
    track.track('app.opened');
    assert.equal(sink.records[0].user, 'x'.repeat(RECORD_LIMITS.userLength));
    // The record it carries is one the writers accept.
    assert.doesNotThrow(() => parseRecord(sink.records[0]));
  });
});

describe('startSession', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('keeps the install id stable across runs and makes a new run id per launch', () => {
    const store = memoryStore();
    const first = startSession({ store });
    const second = startSession({ store });
    assert.match(first.install, UUID_RE);
    assert.equal(second.install, first.install);
    assert.notEqual(second.run, first.run);
    assert.equal(store.read(), first.install);
  });

  it('replaces a stored install id that is not a UUID', () => {
    const store = memoryStore('not-a-uuid');
    const { install } = startSession({ store });
    assert.match(install, UUID_RE);
    assert.equal(store.read(), install);
  });
});

describe('createTracker boundary', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('rejects a session with a missing field', () => {
    const sink = memorySink();
    const session = { ...startSession({ store: memoryStore() }), ...environment() };
    delete session.app;
    assert.throws(() => createTracker({ sink, session, enabled: () => true }), /app/);
  });

  it('rejects an unknown runtime', () => {
    const sink = memorySink();
    const session = { ...startSession({ store: memoryStore() }), ...environment({ runtime: 'flutter' }) };
    assert.throws(() => createTracker({ sink, session, enabled: () => true }), /runtime/);
  });
});

describe('off switch', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('appends nothing while tracking is off', () => {
    const { sink, track } = tracker({ enabled: () => false });
    track.track('app.opened');
    track.track('export.finished', { format: 'pdf', ms: 1 });
    assert.equal(sink.records.length, 0);
  });

  it('checks the switch on every call, and does not spend seq numbers while off', () => {
    let on = true;
    const { sink, track } = tracker({ enabled: () => on });
    track.track('app.opened');
    on = false;
    track.track('app.opened');
    on = true;
    track.track('app.opened');
    assert.deepEqual(
      sink.records.map((r) => r.seq),
      [1, 2],
    );
  });
});

describe('undeclared events', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('still appends records for events the plan does not declare', () => {
    const { sink, track } = tracker();
    // Plain JavaScript, so nothing type-checks the name against a plan.
    track.track('nobody.declared-this', { why: 'drift' });
    assert.equal(sink.records.length, 1);
    assert.equal(sink.records[0].name, 'nobody.declared-this');
    assert.ok(isV1Record(sink.records[0]));
  });
});

describe('sink failures', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('never throws into the app, and reports the failure to onError', async () => {
    const errors = [];
    const sink = {
      ...memorySink(),
      append() {
        throw new Error('disk full');
      },
    };
    const asyncSink = {
      ...memorySink(),
      append: async () => {
        throw new Error('ipc closed');
      },
    };
    const session = { ...startSession({ store: memoryStore() }), ...environment() };
    const onError = (error) => errors.push(error.message);
    createTracker({ sink, session, enabled: () => true, onError }).track('app.opened');
    createTracker({ sink: asyncSink, session, enabled: () => true, onError }).track('app.opened');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(errors, ['disk full', 'ipc closed']);
  });

  it('does not throw even when onError itself throws', () => {
    const sink = {
      ...memorySink(),
      append() {
        throw new Error('disk full');
      },
    };
    const session = { ...startSession({ store: memoryStore() }), ...environment() };
    const onError = () => {
      throw new Error('handler broke');
    };
    assert.doesNotThrow(() => createTracker({ sink, session, enabled: () => true, onError }).track('app.opened'));
  });
});
