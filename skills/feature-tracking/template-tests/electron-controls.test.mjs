import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { readZip } from './zip-reader.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { createTrackingControls, exportFileName } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/controls.ts');
const { setupTrackingMain, trustOrigins } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/main.ts');
const { exposeTracking } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/preload.ts');
const { startRendererTracking } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/renderer.ts');
const { openTrackingSetting, SETTING_FILE } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/setting.ts');

const TRUSTED_URL = 'app://main/index.html';
const STARTED = Date.UTC(2026, 11, 18, 9, 0, 0, 0);

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ft-controls-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const settingFolder = () => join(root, 'userData', 'feature-tracking');
const logs = () => join(root, 'logs');

/** One launch of the app: fake Electron, the main-process wiring and a window's bridge. */
function launch() {
  const handlers = new Map();
  const listeners = new Map();
  const event = { sender: {}, senderFrame: { url: TRUSTED_URL } };
  const ipcMain = { handle: (c, fn) => handlers.set(c, fn), on: (c, fn) => listeners.set(c, fn) };
  const ipcRenderer = {
    invoke: async (c, ...args) => structuredClone(await handlers.get(c)(event, ...args.map((a) => structuredClone(a)))),
    send: (c, ...args) => listeners.get(c)(event, ...args.map((a) => structuredClone(a))),
  };
  const world = {};
  const app = { getPath: (name) => join(root, name), getVersion: () => '0.4.0', isPackaged: true, on: () => {} };
  const errors = [];
  const main = setupTrackingMain({
    app,
    ipcMain,
    isTrustedSender: trustOrigins('app://main'),
    os: 'windows 11',
    now: () => STARTED,
    onError: (error) => errors.push(error),
  });
  exposeTracking({ contextBridge: { exposeInMainWorld: (k, api) => (world[k] = api) }, ipcRenderer });
  return { main, errors, bridge: world.featureTracking, handlers, listeners };
}

/** Stand-ins for Electron's `dialog` and `shell`, recording each call. */
function fakeHost({ savePath = join(root, 'chosen', 'usage.zip') } = {}) {
  const calls = { dialog: [], reveal: [] };
  const dialog = {
    showSaveDialog: async (options) => {
      calls.dialog.push(options);
      return savePath === null ? { canceled: true, filePath: '' } : { canceled: false, filePath: savePath };
    },
  };
  const shell = { showItemInFolder: (path) => calls.reveal.push(path) };
  return { dialog, shell, calls };
}

/** Every file under `dir`, as `relative/path` → contents. */
function snapshot(dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[path.slice(dir.length + 1).split('\\').join('/')] = readFileSync(path, 'utf8');
  }
  return out;
}

function runFileRecords() {
  if (!existsSync(logs())) return [];
  return readdirSync(logs())
    .filter((name) => name.endsWith('.jsonl'))
    .flatMap((name) => readFileSync(join(logs(), name), 'utf8').split('\n').filter(Boolean));
}

function tryLink(target, link, type) {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch {
    return false;
  }
}

describe('the persisted tracking setting', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('is on when no setting has been saved', () => {
    assert.equal(openTrackingSetting(settingFolder()).enabled(), true);
  });

  it('keeps tracking off across restarts', () => {
    const first = openTrackingSetting(settingFolder());
    first.setEnabled(false);
    assert.equal(first.enabled(), false);
    assert.equal(openTrackingSetting(settingFolder()).enabled(), false);
    openTrackingSetting(settingFolder()).setEnabled(true);
    assert.equal(openTrackingSetting(settingFolder()).enabled(), true);
  });

  it('replaces the file whole and leaves no temporary file behind', () => {
    const setting = openTrackingSetting(settingFolder());
    setting.setEnabled(false);
    setting.setEnabled(true);
    setting.setEnabled(false);
    assert.deepEqual(readdirSync(settingFolder()), [SETTING_FILE]);
    assert.deepEqual(JSON.parse(readFileSync(join(settingFolder(), SETTING_FILE), 'utf8')), { enabled: false });
  });

  for (const [what, text] of [
    ['is not JSON', '{"enabled": fal'],
    ['is empty', ''],
    ['holds a non-boolean', '{"enabled":"no"}'],
    ['is not an object', 'false'],
  ]) {
    it(`is on when the file ${what}`, () => {
      mkdirSync(settingFolder(), { recursive: true });
      writeFileSync(join(settingFolder(), SETTING_FILE), text);
      assert.equal(openTrackingSetting(settingFolder()).enabled(), true);
    });
  }

  it('does not follow a link named like the setting file', (t) => {
    const elsewhere = join(root, 'elsewhere.json');
    writeFileSync(elsewhere, '{"enabled":false}');
    mkdirSync(settingFolder(), { recursive: true });
    if (!tryLink(elsewhere, join(settingFolder(), SETTING_FILE), 'file')) return t.skip('the OS refused a file link');
    assert.equal(openTrackingSetting(settingFolder()).enabled(), true);
  });

  it('refuses to save through a setting folder that is a link', (t) => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(root, 'userData'));
    if (!tryLink(elsewhere, settingFolder(), 'junction')) return t.skip('the OS refused a folder link');
    const setting = openTrackingSetting(settingFolder());
    assert.throws(() => setting.setEnabled(false), /link/);
    assert.deepEqual(readdirSync(elsewhere), []);
    assert.equal(setting.enabled(), false, 'the choice still holds for this run');
  });

  it('rejects a value that is not a boolean', () => {
    assert.throws(() => openTrackingSetting(settingFolder()).setEnabled('false'), TypeError);
  });
});

describe('the off switch in the main process', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('writes nothing from any window while tracking is off', async () => {
    const { main, bridge } = launch();
    main.setting.setEnabled(false);
    const tracker = await startRendererTracking({ bridge, enabled: () => true });
    tracker.track('export.finished', { format: 'pdf', ms: 1 });
    tracker.track('app.opened');
    assert.deepEqual(runFileRecords(), []);

    main.setting.setEnabled(true);
    tracker.track('app.opened');
    assert.equal(runFileRecords().length, 1);
  });

  it('stays off after a restart', async () => {
    launch().main.setting.setEnabled(false);
    const { main, bridge } = launch();
    assert.equal(main.setting.enabled(), false);
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    assert.deepEqual(runFileRecords(), []);
  });

  it('adds no IPC channel for the controls', () => {
    const { main, handlers, listeners } = launch();
    createTrackingControls({ writer: main.writer, setting: main.setting, ...fakeHost() });
    assert.deepEqual([...handlers.keys()], ['feature-tracking:session']);
    assert.deepEqual([...listeners.keys()], ['feature-tracking:append']);
  });
});

describe('the tracking controls', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  /** Two launches: the first run's file is finished and moved to sent/, the second's is current. */
  async function withSentAndCurrent() {
    const first = launch();
    (await startRendererTracking({ bridge: first.bridge, enabled: () => true })).track('app.opened');
    first.main.writer.close();
    const second = launch();
    const [finished] = await second.main.writer.finished();
    await second.main.writer.markSent(finished);
    (await startRendererTracking({ bridge: second.bridge, enabled: () => true })).track('export.finished', { format: 'pdf', ms: 3 });
    return { ...second, sentName: finished.id };
  }

  it('exports a zip of every run file, through the Sink, to the path the save dialog gives', async () => {
    const { main, sentName } = await withSentAndCurrent();
    const before = snapshot(logs());
    let exports = 0;
    const sink = { ...main.writer, export: () => ((exports += 1), main.writer.export()) };
    const host = fakeHost();
    const controls = createTrackingControls({ writer: sink, setting: main.setting, dialog: host.dialog, shell: host.shell, now: () => STARTED });

    const written = await controls.exportUsageData();

    assert.equal(written, join(root, 'chosen', 'usage.zip'));
    assert.equal(exports, 1);
    assert.equal(host.calls.dialog.length, 1);
    assert.equal(host.calls.dialog[0].defaultPath, 'usage-data-2026-12-18.zip');
    assert.deepEqual(host.calls.dialog[0].filters, [{ name: 'Zip', extensions: ['zip'] }]);
    const entries = readZip(readFileSync(written));
    const current = basename(main.writer.currentFile());
    assert.deepEqual(entries.map((e) => e.name).sort(), [current, `sent/${sentName}`].sort());
    for (const entry of entries) assert.equal(Buffer.from(entry.data).toString('utf8'), before[entry.name]);
    assert.deepEqual(snapshot(logs()), before, 'exporting removes and changes nothing');
    assert.deepEqual(readdirSync(join(root, 'chosen')), ['usage.zip']);
  });

  it('writes nothing when the save dialog is cancelled', async () => {
    const { main } = await withSentAndCurrent();
    const host = fakeHost({ savePath: null });
    const controls = createTrackingControls({ writer: main.writer, setting: main.setting, ...host });
    assert.equal(await controls.exportUsageData(), null);
    assert.equal(existsSync(join(root, 'chosen')), false);
  });

  it('refuses a save path that is not absolute', async () => {
    const { main } = launch();
    const host = fakeHost({ savePath: 'relative.zip' });
    const controls = createTrackingControls({ writer: main.writer, setting: main.setting, ...host });
    await assert.rejects(controls.exportUsageData(), /absolute/);
  });

  it('reveals the run file being written, in the log folder', async () => {
    const { main, bridge } = launch();
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    const host = fakeHost();
    createTrackingControls({ writer: main.writer, setting: main.setting, ...host }).revealUsageData();
    assert.deepEqual(host.calls.reveal, [main.writer.currentFile()]);
  });

  it('reveals the log folder, made if missing, before anything is written', () => {
    const { main } = launch();
    const host = fakeHost();
    createTrackingControls({ writer: main.writer, setting: main.setting, ...host }).revealUsageData();
    assert.deepEqual(host.calls.reveal, [logs()]);
    assert.ok(existsSync(logs()));
  });

  it('offers a tracking checkbox, Export and Reveal as menu items', async () => {
    const { main, bridge } = launch();
    const host = fakeHost();
    const errors = [];
    const controls = createTrackingControls({ writer: main.writer, setting: main.setting, ...host, onError: (e) => errors.push(e) });
    const [toggle, exportItem, reveal] = controls.menuItems();
    assert.equal(toggle.type, 'checkbox');
    assert.equal(toggle.checked, true);
    assert.equal(exportItem.label, 'Export usage data…');
    assert.equal(reveal.label, 'Reveal usage data');

    // Electron flips a checkbox item's `checked` before it calls `click`.
    toggle.click({ checked: false });
    assert.equal(openTrackingSetting(settingFolder()).enabled(), false);
    assert.equal(controls.menuItems()[0].checked, false);
    (await startRendererTracking({ bridge, enabled: () => true })).track('app.opened');
    assert.deepEqual(runFileRecords(), []);

    exportItem.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(host.calls.dialog.length, 1);
    reveal.click();
    assert.equal(host.calls.reveal.length, 1);
    assert.deepEqual(errors, []);
  });

  it('reports a failed export to onError from the menu', { timeout: 5000 }, async () => {
    const { main } = launch();
    const errors = [];
    let reported;
    const firstError = new Promise((resolve) => {
      reported = resolve;
    });
    const host = fakeHost({ savePath: 'relative.zip' });
    const onError = (e) => {
      errors.push(e);
      reported();
    };
    const controls = createTrackingControls({ writer: main.writer, setting: main.setting, ...host, onError });
    controls.menuItems()[1].click();
    // The click returns at once; wait for the handler to report, not for a fixed time.
    await firstError;
    assert.equal(errors.length, 1);
  });

  it('names the export by the UTC date', () => {
    assert.equal(exportFileName(Date.UTC(2026, 0, 2, 23, 59)), 'usage-data-2026-01-02.zip');
  });
});
