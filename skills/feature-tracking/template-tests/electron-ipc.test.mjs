import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { setupTrackingMain } from '../templates/electron/main.ts';
import { exposeTracking } from '../templates/electron/preload.ts';
import { startRendererTracking } from '../templates/electron/renderer.ts';
import { isV1Record } from './v1-format.mjs';
import { readZip } from './zip-reader.mjs';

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
function fakeElectron({ isPackaged = true } = {}) {
  const handlers = new Map();
  const listeners = new Map();
  const appListeners = new Map();
  const event = { sender: {} };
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
  return { app, ipcMain, ipcRenderer, contextBridge, world };
}

function launch(options = {}) {
  const electron = fakeElectron(options);
  const errors = [];
  const main = setupTrackingMain({
    app: electron.app,
    ipcMain: electron.ipcMain,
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

describe('renderer to main-process writer', () => {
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

describe('the IPC boundary', () => {
  it('rejects a value that is not a v1 record, and reports it', async () => {
    const { ipcRenderer, errors, main } = launch();
    ipcRenderer.send('feature-tracking:append', { name: 'x' });
    ipcRenderer.send('feature-tracking:append', 'not an object');
    assert.equal(errors.length, 2);
    assert.match(errors[0], /not a v1 record/);
    assert.deepEqual(await main.writer.finished(), []);
    assert.equal(existsSync(main.writer.currentFile()), false);
  });

  it('rejects a record for another install or run', async () => {
    const { bridge, ipcRenderer, errors, main } = launch();
    const tracker = await startRendererTracking({ bridge, enabled: () => true });
    tracker.track('app.opened');
    const [good] = logRecords();
    ipcRenderer.send('feature-tracking:append', { ...good, seq: 2, run: '99999999-9999-4999-8999-999999999999' });
    ipcRenderer.send('feature-tracking:append', { ...good, seq: 3, install: '99999999-9999-4999-8999-999999999999' });
    assert.equal(errors.length, 2);
    assert.match(errors[0], /this run/);
    assert.equal(logRecords().length, 1);
    assert.equal(main.session.run, good.run);
  });

  it('passes finished, markSent and export through to the writer', async () => {
    const earlier = launch();
    (await startRendererTracking({ bridge: earlier.bridge, enabled: () => true })).track('app.opened');
    earlier.app.emit('will-quit');

    const { bridge, main } = launch();
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');

    const finished = await bridge.finished();
    assert.deepEqual(
      finished.map((b) => b.id),
      [`events-2026-12-18-${earlier.main.session.run}.jsonl`],
    );
    await bridge.markSent(finished[0]);
    assert.deepEqual(await bridge.finished(), []);

    const names = readZip(await bridge.export()).map((e) => e.name).sort();
    assert.deepEqual(names, [`events-2026-12-18-${main.session.run}.jsonl`, `sent/events-2026-12-18-${earlier.main.session.run}.jsonl`]);
  });

  it('refuses, over IPC, to mark the current file as sent', async () => {
    const { bridge, main } = launch();
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    const id = `events-2026-12-18-${main.session.run}.jsonl`;
    await assert.rejects(bridge.markSent({ id, file: main.writer.currentFile() }), /not a finished run file/);
  });
});
