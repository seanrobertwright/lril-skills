import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { COMMANDS, createInvokeSink, startWebviewTracking } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/tauri/webview.ts');


/**
 * The Tauri webview side: a tracker whose `Sink` sends each record to the Rust writer over
 * Tauri IPC. `invoke` is faked here; the Rust side's handling of the two commands is tested by
 * the cargo test in `template-tests/tauri-writer`.
 */
const SESSION = {
  install: '3f2c9a1e-0000-4000-8000-000000000001',
  run: '11111111-1111-4111-8111-111111111111',
  app: '0.6.0',
  os: 'windows',
  runtime: 'tauri',
  dev: false,
};

function fakeInvoke({ session = SESSION, failAppend = null } = {}) {
  const calls = [];
  const invoke = async (command, args) => {
    calls.push({ command, args });
    if (command === COMMANDS.session) return session;
    if (command === COMMANDS.append) {
      if (failAppend) throw failAppend;
      return null;
    }
    throw new Error(`unknown command ${command}`);
  };
  return { invoke, calls };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('Tauri webview tracking', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('uses exactly the two command names the Rust side registers', () => {
    assert.deepEqual({ ...COMMANDS }, { session: 'feature_tracking_session', append: 'feature_tracking_append' });
  });

  it('asks the core for the session and sends each record with the append command', async () => {
    const { invoke, calls } = fakeInvoke();
    const tracker = await startWebviewTracking({ invoke, enabled: () => true, now: () => Date.UTC(2026, 11, 18, 9, 30) });
    tracker.track('export.started', { format: 'pdf' });
    tracker.track('nobody.declared-this');
    await tick();
    assert.deepEqual(calls.map((c) => c.command), [COMMANDS.session, COMMANDS.append, COMMANDS.append]);
    assert.deepEqual(calls[1].args, {
      record: {
        v: 1,
        ts: '2026-12-18T09:30:00.000Z',
        seq: 1,
        name: 'export.started',
        props: { format: 'pdf' },
        ...SESSION,
      },
    });
    assert.equal(calls[2].args.record.name, 'nobody.declared-this');
  });

  it('sends nothing while tracking is off', async () => {
    const { invoke, calls } = fakeInvoke();
    const tracker = await startWebviewTracking({ invoke, enabled: () => false });
    tracker.track('export.started', { format: 'pdf' });
    await tick();
    assert.deepEqual(calls.map((c) => c.command), [COMMANDS.session]);
  });

  it('reports a failed append to onError and never throws', async () => {
    const failure = new Error('ipc down');
    const { invoke } = fakeInvoke({ failAppend: failure });
    const errors = [];
    const tracker = await startWebviewTracking({ invoke, enabled: () => true, onError: (e) => errors.push(e) });
    assert.doesNotThrow(() => tracker.track('export.started', { format: 'pdf' }));
    await tick();
    assert.deepEqual(errors, [failure]);
  });

  it('refuses a session the core did not send whole', async () => {
    const { invoke } = fakeInvoke({ session: { ...SESSION, runtime: 'flutter' } });
    await assert.rejects(startWebviewTracking({ invoke, enabled: () => true }), /session\.runtime/);
  });

  it('needs an invoke function', async () => {
    await assert.rejects(startWebviewTracking({ enabled: () => true }), /invoke/);
  });

  it('keeps finished, markSent and export on the Rust side', async () => {
    const { invoke, calls } = fakeInvoke();
    const sink = createInvokeSink(invoke);
    await assert.rejects(sink.finished(), /Rust side/);
    await assert.rejects(sink.markSent({ id: 'x', file: 'x' }), /Rust side/);
    await assert.rejects(sink.export(), /Rust side/);
    assert.deepEqual(calls, []);
  });
});
