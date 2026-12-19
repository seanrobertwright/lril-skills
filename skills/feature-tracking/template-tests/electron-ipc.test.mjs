import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { isV1Record } from './v1-format.mjs';
import { readZip } from './zip-reader.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { RECORD_LIMITS } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/core/track.ts');
const { setupTrackingMain, trustOrigins } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/main.ts');
const { exposeTracking } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/preload.ts');
const { startRendererTracking } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/renderer.ts');

const TRUSTED_URL = 'app://main/index.html';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ft-ipc-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/**
 * Stand-ins for Electron's `app`, `ipcMain`, `ipcRenderer` and `contextBridge`. Values crossing
 * the fake IPC are structured-cloned, as Electron does.
 */
function fakeElectron({ isPackaged = true, frameUrl = TRUSTED_URL } = {}) {
  const handlers = new Map();
  const listeners = new Map();
  const appListeners = new Map();
  const event = { sender: {}, senderFrame: { url: frameUrl } };
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => listeners.set(channel, fn),
  };
  const ipcRenderer = {
    invoke: async (channel, ...args) => structuredClone(await handlers.get(channel)(event, ...args.map((a) => structuredClone(a)))),
    send: (channel, ...args) => listeners.get(channel)(event, ...args.map((a) => structuredClone(a))),
  };
  const world = {};
  const contextBridge = { exposeInMainWorld: (key, api) => (world[key] = api) };
  const app = {
    getPath: (name) => join(root, name),
    getVersion: () => '0.4.0',
    isPackaged,
    on: (name, fn) => appListeners.set(name, fn),
    emit: (name) => appListeners.get(name)?.(),
  };
  return { app, ipcMain, ipcRenderer, contextBridge, world, handlers, listeners };
}

/** The app's own check: only frames loaded from the app's bundled pages are trusted. */
const isTrustedSender = SKIP_WITHOUT_STRIPPING ? null : trustOrigins('app://main');

function launch(options = {}) {
  const electron = fakeElectron(options);
  const errors = [];
  const main = setupTrackingMain({
    app: electron.app,
    ipcMain: electron.ipcMain,
    isTrustedSender,
    os: 'windows 11',
    now: () => Date.UTC(2026, 11, 18, 9, 0, 0, 0),
    onError: (error) => errors.push(error.message),
  });
  exposeTracking({ contextBridge: electron.contextBridge, ipcRenderer: electron.ipcRenderer });
  return { ...electron, main, errors, bridge: electron.world.featureTracking };
}

function logRecords() {
  const logs = join(root, 'logs');
  return readdirSync(logs)
    .filter((name) => name.endsWith('.jsonl'))
    .flatMap((name) => readFileSync(join(logs, name), 'utf8').split('\n').filter(Boolean))
    .map((line) => JSON.parse(line));
}

describe('renderer to main-process writer', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('writes records tracked in a window to the run file in the logs folder', async () => {
    const { bridge, main } = launch();
    const tracker = await startRendererTracking({ bridge, enabled: () => true });
    tracker.track('export.finished', { format: 'pdf', ms: 412 });
    tracker.track('app.opened');

    assert.equal(main.writer.currentFile(), join(root, 'logs', `events-2026-12-18-${main.session.run}.jsonl`));
    const records = logRecords();
    assert.deepEqual(
      records.map((r) => [r.seq, r.name]),
      [
        [1, 'export.finished'],
        [2, 'app.opened'],
      ],
    );
    for (const r of records) {
      assert.ok(isV1Record(r));
      assert.equal(r.runtime, 'electron');
      assert.equal(r.app, '0.4.0');
      assert.equal(r.os, 'windows 11');
      assert.equal(r.dev, false);
      assert.equal(r.install, main.session.install);
      assert.equal(r.run, main.session.run);
    }
  });

  it('gives records from several windows unique seq numbers in one run', async () => {
    const electron = fakeElectron();
    const main = setupTrackingMain({ app: electron.app, ipcMain: electron.ipcMain, isTrustedSender, os: 'windows 11' });
    const windows = [];
    for (let n = 0; n < 2; n += 1) {
      const world = {};
      exposeTracking({ contextBridge: { exposeInMainWorld: (key, api) => (world[key] = api) }, ipcRenderer: electron.ipcRenderer });
      windows.push(await startRendererTracking({ bridge: world.featureTracking, enabled: () => true }));
    }
    for (let i = 0; i < 3; i += 1) {
      windows[0].track('export.started', { format: 'pdf' });
      windows[1].track('app.opened');
    }
    const records = logRecords();
    assert.equal(records.length, 6);
    assert.deepEqual(
      records.map((r) => r.seq),
      [1, 2, 3, 4, 5, 6],
    );
    assert.ok(records.every((r) => r.run === main.session.run && r.install === main.session.install));
    assert.deepEqual(
      records.map((r) => r.name),
      ['export.started', 'app.opened', 'export.started', 'app.opened', 'export.started', 'app.opened'],
    );
  });

  it('marks records from an unpackaged (development) build as dev', async () => {
    const { bridge } = launch({ isPackaged: false });
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    assert.equal(logRecords()[0].dev, true);
  });

  it('keeps the install id in the data folder across launches, with a new run id each launch', () => {
    const first = launch().main.session;
    const second = launch().main.session;
    assert.match(first.install, UUID_RE);
    assert.equal(second.install, first.install);
    assert.notEqual(second.run, first.run);
    assert.equal(readFileSync(join(root, 'userData', 'feature-tracking', 'install-id'), 'utf8').trim(), first.install);
  });

  it('writes nothing while the off switch is off', async () => {
    const { bridge, main } = launch();
    const tracker = await startRendererTracking({ bridge, enabled: () => false });
    tracker.track('app.opened');
    assert.equal(existsSync(main.writer.currentFile()), false);
    assert.deepEqual(await main.writer.finished(), []);
  });

  it('still writes events the plan does not declare', async () => {
    const { bridge } = launch();
    (await startRendererTracking({ bridge, enabled: () => true })).track('nobody.declared-this');
    assert.equal(logRecords()[0].name, 'nobody.declared-this');
  });
});

describe('the IPC boundary', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('rejects a value that is not a v1 record, and reports it', async () => {
    const { ipcRenderer, errors, main } = launch();
    ipcRenderer.send('feature-tracking:append', { name: 'x' });
    ipcRenderer.send('feature-tracking:append', 'not an object');
    assert.equal(errors.length, 2);
    assert.match(errors[0], /not a v1 record/);
    assert.deepEqual(await main.writer.finished(), []);
    assert.equal(existsSync(main.writer.currentFile()), false);
  });

  it("stamps install, run, app, os, runtime and dev from main's own session, ignoring the renderer's", async () => {
    const { ipcRenderer, errors, main } = launch();
    const forged = {
      v: 1,
      ts: '2026-12-18T09:00:00.000Z',
      seq: 99,
      name: 'export.finished',
      props: { format: 'pdf' },
      install: '99999999-9999-4999-8999-999999999999',
      run: '88888888-8888-4888-8888-888888888888',
      app: '9.9.9',
      os: 'plan9',
      runtime: 'web',
      dev: true,
      user: 'sam',
    };
    ipcRenderer.send('feature-tracking:append', forged);
    assert.deepEqual(errors, []);
    assert.deepEqual(logRecords(), [
      {
        ...forged,
        seq: 1,
        install: main.session.install,
        run: main.session.run,
        app: '0.4.0',
        os: 'windows 11',
        runtime: 'electron',
        dev: false,
      },
    ]);
  });

  it('refuses the session to a frame the app does not trust', async () => {
    const { bridge, main } = launch({ frameUrl: 'https://evil.example/' });
    await assert.rejects(bridge.session(), /untrusted sender/);
    await assert.rejects(startRendererTracking({ bridge, enabled: () => true }), /untrusted sender/);
    assert.equal(existsSync(main.writer.currentFile()), false);
  });

  it('drops and reports records from a frame the app does not trust', async () => {
    const trusted = launch();
    const tracker = await startRendererTracking({ bridge: trusted.bridge, enabled: () => true });
    tracker.track('app.opened');
    const [good] = logRecords();

    const { ipcRenderer, errors, main } = launch({ frameUrl: 'https://evil.example/' });
    ipcRenderer.send('feature-tracking:append', { ...good, install: main.session.install, run: main.session.run });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /untrusted sender/);
    assert.equal(existsSync(main.writer.currentFile()), false);
  });

  it('treats a sender check that throws, or a missing frame, as untrusted', async () => {
    const electron = fakeElectron();
    setupTrackingMain({
      app: electron.app,
      ipcMain: electron.ipcMain,
      isTrustedSender: () => {
        throw new Error('boom');
      },
      onError: () => {},
    });
    await assert.rejects(async () => electron.handlers.get('feature-tracking:session')({ sender: {} }), /untrusted sender/);
    const strict = fakeElectron();
    setupTrackingMain({ app: strict.app, ipcMain: strict.ipcMain, isTrustedSender, onError: () => {} });
    await assert.rejects(async () => strict.handlers.get('feature-tracking:session')({ sender: {}, senderFrame: null }), /untrusted sender/);
  });

  it('requires the app to pass a sender check', () => {
    const electron = fakeElectron();
    assert.throws(() => setupTrackingMain({ app: electron.app, ipcMain: electron.ipcMain }), /isTrustedSender/);
  });

  it('exposes only session and append to renderers; finished, markSent and export stay in the main process', async () => {
    const { bridge, handlers, listeners } = launch();
    assert.deepEqual(Object.keys(bridge).sort(), ['append', 'session']);
    assert.deepEqual([...handlers.keys()], ['feature-tracking:session']);
    assert.deepEqual([...listeners.keys()], ['feature-tracking:append']);

    const tracker = await startRendererTracking({ bridge, enabled: () => true });
    assert.ok(tracker);
    const { createIpcSink } = await import('../templates/electron/renderer.ts');
    const sink = createIpcSink(bridge);
    await assert.rejects(sink.finished(), /main process/);
    await assert.rejects(sink.markSent({ id: 'x', file: 'x' }), /main process/);
    await assert.rejects(sink.export(), /main process/);
  });

  it('gives the main process the writer for the export menu and any uploader', async () => {
    const earlier = launch();
    (await startRendererTracking({ bridge: earlier.bridge, enabled: () => true })).track('app.opened');
    earlier.app.emit('will-quit');

    const { bridge, main } = launch();
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    const [batch] = await main.writer.finished();
    assert.equal(batch.id, `events-2026-12-18-${earlier.main.session.run}.jsonl`);
    await main.writer.markSent(batch);
    const names = readZip(await main.writer.export()).map((e) => e.name).sort();
    assert.deepEqual(names, [`events-2026-12-18-${main.session.run}.jsonl`, `sent/${batch.id}`]);
  });
});

describe('trustOrigins', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const event = (url) => ({ senderFrame: { url } });

  it('accepts a frame whose origin equals one of the given origins', () => {
    const check = trustOrigins('app://main', 'http://localhost:5173');
    assert.equal(check(event('app://main/index.html')), true);
    assert.equal(check(event('app://main/settings/#tab')), true);
    assert.equal(check(event('http://localhost:5173/')), true);
  });

  it('compares whole origins, never prefixes', () => {
    const check = trustOrigins('app://main', 'http://localhost:5173');
    for (const url of [
      'app://main.evil/index.html',
      'app://mainx/',
      'https://app/main',
      'http://localhost:5174/',
      'https://localhost:5173/',
      'http://localhost:5173.evil.example/',
      'file:///C:/app/index.html',
      'about:blank',
      'not a url',
    ]) {
      assert.equal(check(event(url)), false, url);
    }
  });

  it('refuses an event with no frame or no URL', () => {
    const check = trustOrigins('app://main');
    assert.equal(check({}), false);
    assert.equal(check({ senderFrame: null }), false);
    assert.equal(check(undefined), false);
  });

  it('throws on an argument that is more than an origin, rather than widening it', () => {
    for (const origin of [
      'http://localhost:5173/admin',
      'app://main/index.html',
      'http://localhost:5173/?x=1',
      'http://localhost:5173?',
      'http://localhost:5173#',
      'http://localhost:5173/#top',
      'http://user@localhost:5173',
      'http://user:secret@localhost:5173',
    ]) {
      assert.throws(() => trustOrigins(origin), /origin only/, origin);
    }
  });

  it('accepts an origin written with a trailing slash', () => {
    const check = trustOrigins('http://localhost:5173/', 'app://main/');
    assert.equal(check(event('http://localhost:5173/x')), true);
    assert.equal(check(event('app://main/index.html')), true);
  });

  it('rejects origins it cannot compare', () => {
    assert.throws(() => trustOrigins(), /at least one origin/);
    for (const origin of ['', 'not a url', 'file:///C:/app/index.html', 'about:blank']) {
      assert.throws(() => trustOrigins(origin), /not an origin/, origin);
    }
  });
});

describe('record limits on append', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  function valid(main, overrides = {}) {
    return {
      v: 1,
      ts: '2026-12-18T09:00:00.000Z',
      seq: 1,
      name: 'export.finished',
      props: {},
      install: main.session.install,
      run: main.session.run,
      app: '0.4.0',
      os: 'windows 11',
      runtime: 'electron',
      dev: false,
      ...overrides,
    };
  }

  function manyProps(count) {
    return Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, i]));
  }

  it('keeps a record exactly at every limit', () => {
    const { ipcRenderer, errors, main } = launch();
    const name = `f.${'e'.repeat(RECORD_LIMITS.nameLength - 2)}`;
    ipcRenderer.send('feature-tracking:append', valid(main, { name, props: manyProps(RECORD_LIMITS.propsKeys) }));
    ipcRenderer.send(
      'feature-tracking:append',
      valid(main, {
        props: { ['k'.repeat(RECORD_LIMITS.propKeyLength)]: 's'.repeat(RECORD_LIMITS.stringPropLength) },
        user: 'u'.repeat(RECORD_LIMITS.userLength),
      }),
    );
    assert.deepEqual(errors, []);
    assert.equal(logRecords().length, 2);
  });

  it('refuses and reports a record over any limit', () => {
    const { ipcRenderer, errors, main } = launch();
    const over = [
      [{ name: `f.${'e'.repeat(RECORD_LIMITS.nameLength - 1)}` }, /name is longer than 200/],
      [{ props: manyProps(RECORD_LIMITS.propsKeys + 1) }, /more than 32 keys/],
      [{ props: { ['k'.repeat(RECORD_LIMITS.propKeyLength + 1)]: 1 } }, /prop key is longer than 64/],
      [{ props: { note: 's'.repeat(RECORD_LIMITS.stringPropLength + 1) } }, /prop note is longer than 256/],
      [{ user: 'u'.repeat(RECORD_LIMITS.userLength + 1) }, /user is longer than 128/],
    ];
    for (const [overrides] of over) ipcRenderer.send('feature-tracking:append', valid(main, overrides));
    assert.equal(errors.length, over.length);
    over.forEach(([, pattern], i) => assert.match(errors[i], pattern));
    assert.equal(existsSync(main.writer.currentFile()), false);
  });

  it('documents the limits it enforces', () => {
    assert.deepEqual(RECORD_LIMITS, { nameLength: 200, propsKeys: 32, propKeyLength: 64, stringPropLength: 256, userLength: 128 });
  });
});
