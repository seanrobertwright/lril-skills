import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SKIP_WITHOUT_STRIPPING, splitJsonOutput, startupEnv, withTempDir } from './test-support.mjs';

const SETUP = fileURLToPath(new URL('./setup.mjs', import.meta.url));
const TEMPLATES = fileURLToPath(new URL('../templates/', import.meta.url));
const HEADER_RE = /^\/\/ feature-tracking template: (\S+) v([1-9]\d*)$/;
const DEFAULT_FOLDER = path.join('src', 'feature-tracking');

/** Spawn the setup script with `args`, and optionally another templates folder. */
function runSetup(args, { templates } = {}) {
  const env = startupEnv();
  if (templates !== undefined) env.FEATURE_TRACKING_TEMPLATES = templates;
  const result = spawnSync(process.execPath, [SETUP, ...args], { env, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Every file under `dir`, as `/`-separated paths relative to it, sorted. */
function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
    .sort();
}

/** Every file under `dir` with its content, to compare before and after a run. */
function snapshot(dir) {
  return Object.fromEntries(listFiles(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
}

/** The template files setup copies into an Electron app: everything in core/ and electron/. */
function electronTemplates(root = TEMPLATES) {
  return listFiles(root).filter((f) => f.startsWith('core/') || f.startsWith('electron/'));
}

/** A fake Electron project: a package.json listing electron under `field`. */
function fakeElectronApp(dir, field = 'devDependencies') {
  const app = path.join(dir, 'app');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', [field]: { electron: '^33.0.0' } }));
  return app;
}

/** Copy the real templates into `dest`, as an app's existing copy. */
function copyTemplatesInto(dest, root = TEMPLATES) {
  for (const file of electronTemplates(root)) {
    fs.mkdirSync(path.dirname(path.join(dest, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(dest, file));
  }
}

/** The version in the header of the skill's template `file`, such as `electron/writer.ts`. */
function templateVersion(file) {
  return Number(HEADER_RE.exec(fs.readFileSync(path.join(TEMPLATES, file), 'utf8').split(/\r?\n/, 1)[0])[2]);
}

/** `<path> v<version>` from the template header on the first line of `text`, or null. */
function readHeaderOf(text) {
  const match = HEADER_RE.exec(text.split(/\r?\n/, 1)[0]);
  return match ? `${match[1]} v${match[2]}` : null;
}

/** `text` with the version in its first-line header set to `version`. */
function withVersion(text, version) {
  return text.replace(/ v\d+(\r?\n)/, ` v${version}$1`);
}

/** A templates folder like the real one, with `electron/writer.ts` raised one version and changed. */
function newerTemplates(dir) {
  const root = path.join(dir, 'templates');
  copyTemplatesInto(root);
  const writer = path.join(root, 'electron', 'writer.ts');
  const lines = fs.readFileSync(writer, 'utf8').split('\n');
  lines[0] = `// feature-tracking template: electron/writer.ts v${templateVersion('electron/writer.ts') + 1}`;
  lines.splice(5, 0, ' * An added line.', ' * Another added line.');
  lines.splice(lines.length - 3, 1);
  fs.writeFileSync(writer, lines.join('\n'));
  return root;
}

function fileState(model, file) {
  const found = model.files.find((f) => f.path === file);
  assert.ok(found, `${file} in the report`);
  return found;
}

describe('setup: a fresh Electron project', () => {
  it('copies the core and Electron templates and an empty plan with --yes', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);

      const folder = path.join(app, DEFAULT_FOLDER);
      const expected = [...electronTemplates(), 'plan.ts'].sort();
      assert.deepEqual(listFiles(folder), expected);
      for (const file of electronTemplates()) {
        const copied = fs.readFileSync(path.join(folder, file), 'utf8');
        assert.equal(copied, fs.readFileSync(path.join(TEMPLATES, file), 'utf8'), `${file} is a byte copy`);
        const match = HEADER_RE.exec(copied.split(/\r?\n/, 1)[0]);
        assert.ok(match, `${file} keeps its version header`);
        assert.equal(match[1], file);
      }

      assert.equal(model.runtime, 'electron');
      assert.equal(model.folder, folder);
      assert.equal(model.wrote, true);
      for (const f of model.files) assert.equal(f.state, 'new', f.path);
      assert.equal(model.plan.state, 'new');
      assert.match(summary, /Electron/);
    });
  });

  it('copies the in-app control templates (setting and controls) with their version headers', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model } = splitJsonOutput(result.stdout);
      for (const file of ['electron/setting.ts', 'electron/controls.ts']) {
        const copied = fs.readFileSync(path.join(app, DEFAULT_FOLDER, file), 'utf8');
        assert.equal(readHeaderOf(copied), `${file} v${templateVersion(file)}`);
        assert.equal(fileState(model, file).state, 'new');
        assert.equal(fileState(model, file).to, templateVersion(file));
      }
    });
  });

  it('creates a plan module that exports an empty plan', { skip: SKIP_WITHOUT_STRIPPING }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-tracking-'));
    try {
      const app = fakeElectronApp(dir);
      assert.equal(runSetup([app, '--yes']).status, 0);
      const mod = await import(pathToFileURL(path.join(app, DEFAULT_FOLDER, 'plan.ts')).href);
      assert.deepEqual({ ...mod.plan }, {});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects electron listed under dependencies too', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir, 'dependencies');
      const result = runSetup([app, '--json']);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(splitJsonOutput(result.stdout).model.runtime, 'electron');
    });
  });

  it('writes nothing without --yes, and says what it would copy', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const before = snapshot(app);
      const result = runSetup([app, '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      assert.deepEqual(snapshot(app), before);
      assert.equal(model.wrote, false);
      assert.deepEqual(model.files.map((f) => f.path).sort(), electronTemplates());
      assert.match(summary, /Nothing written/);
      assert.match(summary, /--yes/);
      assert.match(summary, /electron\/writer\.ts/);
    });
  });

  it('copies into the folder named by --into', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const result = runSetup([app, '--into', 'lib/tracking', '--yes']);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(fs.existsSync(path.join(app, 'lib', 'tracking', 'core', 'track.ts')));
      assert.ok(fs.existsSync(path.join(app, 'lib', 'tracking', 'plan.ts')));
      assert.ok(!fs.existsSync(path.join(app, DEFAULT_FOLDER)));
    });
  });

  it('reports an up-to-date copy and writes nothing', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      assert.equal(runSetup([app, '--yes']).status, 0);
      const before = snapshot(app);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      for (const f of model.files) assert.equal(f.state, 'current', f.path);
      assert.equal(model.plan.state, 'exists');
      assert.equal(model.wrote, false);
      assert.match(summary, /up to date/i);
      assert.deepEqual(snapshot(app), before);
    });
  });
});

describe('setup: an older copy', () => {
  /** An app with a copy of the current templates and user files, checked against templates where writer.ts is one version newer. */
  function olderCopy(dir) {
    const templates = newerTemplates(dir);
    const app = fakeElectronApp(dir);
    const folder = path.join(app, DEFAULT_FOLDER);
    copyTemplatesInto(folder);
    fs.writeFileSync(path.join(folder, 'plan.ts'), "export const plan = { mine: {} } as const;\n");
    fs.writeFileSync(path.join(folder, 'core', 'my-helper.ts'), 'export const mine = 1;\n');
    fs.writeFileSync(path.join(folder, 'NOTES.md'), 'my notes\n');
    return { templates, app, folder };
  }

  it('reports the stale files and a diff summary, and writes nothing without --yes', () => {
    withTempDir((dir) => {
      const { templates, app } = olderCopy(dir);
      const before = snapshot(app);
      const result = runSetup([app, '--json'], { templates });
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);

      const writer = fileState(model, 'electron/writer.ts');
      assert.equal(writer.state, 'stale');
      const current = templateVersion('electron/writer.ts');
      assert.equal(writer.from, current);
      assert.equal(writer.to, current + 1);
      assert.equal(writer.added, 3);
      assert.equal(writer.removed, 2);
      for (const f of model.files.filter((x) => x.path !== 'electron/writer.ts')) assert.equal(f.state, 'current', f.path);
      assert.equal(model.plan.state, 'exists');
      assert.equal(model.wrote, false);

      assert.match(summary, new RegExp(`electron/writer\\.ts.*v${current} -> v${current + 1}.*\\+3 -2`));
      assert.match(summary, /Nothing written/);
      assert.deepEqual(snapshot(app), before);
    });
  });

  it('upgrades the stale files with --yes and leaves the user\'s own files alone', () => {
    withTempDir((dir) => {
      const { templates, app, folder } = olderCopy(dir);
      const before = snapshot(folder);
      const result = runSetup([app, '--yes', '--json'], { templates });
      assert.equal(result.status, 0, result.stderr);
      const { model } = splitJsonOutput(result.stdout);
      assert.equal(model.wrote, true);

      const after = snapshot(folder);
      const writer = fs.readFileSync(path.join(templates, 'electron', 'writer.ts'), 'utf8');
      assert.equal(after['electron/writer.ts'], writer);
      for (const file of Object.keys(before).filter((f) => f !== 'electron/writer.ts')) {
        assert.equal(after[file], before[file], `${file} is untouched`);
      }
      assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
    });
  });

  it('leaves a newer copy and a file without a header alone, even with --yes', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const folder = path.join(app, DEFAULT_FOLDER);
      copyTemplatesInto(folder);
      const writer = path.join(folder, 'electron', 'writer.ts');
      const newer = withVersion(fs.readFileSync(writer, 'utf8'), templateVersion('electron/writer.ts') + 7);
      fs.writeFileSync(writer, newer);
      const zip = path.join(folder, 'electron', 'zip.ts');
      fs.writeFileSync(zip, 'export const mine = true;\n');

      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      assert.equal(fileState(model, 'electron/writer.ts').state, 'newer');
      assert.equal(fileState(model, 'electron/zip.ts').state, 'unrecognised');
      assert.equal(fs.readFileSync(writer, 'utf8'), newer);
      assert.equal(fs.readFileSync(zip, 'utf8'), 'export const mine = true;\n');
      assert.match(summary, /electron\/zip\.ts/);
    });
  });
});

describe('setup: refusals', () => {
  it('refuses a project it cannot identify, and writes nothing', () => {
    withTempDir((dir) => {
      const app = path.join(dir, 'app');
      fs.mkdirSync(app);
      fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'web', dependencies: { react: '19' } }));
      const before = snapshot(app);
      const result = runSetup([app, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /not an Electron or Tauri project/);
      assert.match(result.stderr, /electron/);
      assert.match(result.stderr, /src-tauri/);
      assert.equal(result.stdout, '');
      assert.deepEqual(snapshot(app), before);
    });
  });

  it('refuses a folder with no package.json', () => {
    withTempDir((dir) => {
      const result = runSetup([dir, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /no package\.json/);
      assert.deepEqual(listFiles(dir), []);
    });
  });

  it('refuses a package.json that is not valid JSON', () => {
    withTempDir((dir) => {
      fs.writeFileSync(path.join(dir, 'package.json'), '{ not json');
      const result = runSetup([dir, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /package\.json .*is not valid JSON/);
      assert.deepEqual(listFiles(dir), ['package.json']);
    });
  });

  const badArgs = [
    { name: 'no app folder', args: [], message: /app folder is required/ },
    { name: 'an unknown flag', args: ['APP', '--force'], message: /unknown argument "--force"/ },
    { name: 'a second folder', args: ['APP', 'other'], message: /unexpected argument "other"/ },
    { name: '--yes twice', args: ['APP', '--yes', '--yes'], message: /--yes given twice/ },
    { name: '--into without a value', args: ['APP', '--into'], message: /--into needs a folder/ },
    { name: 'an empty --into', args: ['APP', '--into', ' '], message: /--into must not be empty/ },
    { name: 'an absolute --into', args: ['APP', '--into', 'ABS'], message: /--into must be a folder inside the app folder/ },
    { name: 'an --into outside the app', args: ['APP', '--into', '../elsewhere'], message: /--into must be a folder inside the app folder/ },
    { name: 'an --into of the app folder itself', args: ['APP', '--into', '.'], message: /--into must be a folder inside the app folder/ },
  ];
  for (const { name, args, message } of badArgs) {
    it(`stops on ${name}`, () => {
      withTempDir((dir) => {
        const app = fakeElectronApp(dir);
        const before = snapshot(dir);
        const resolved = args.map((a) => (a === 'APP' ? app : a === 'ABS' ? path.join(dir, 'abs') : a));
        const result = runSetup(resolved);
        assert.equal(result.status, 2, result.stdout);
        assert.match(result.stderr, message);
        assert.deepEqual(snapshot(dir), before);
      });
    });
  }

  it('stops on an app folder that does not exist', () => {
    withTempDir((dir) => {
      const result = runSetup([path.join(dir, 'missing')]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /app folder does not exist/);
    });
  });

  it('stops when the tracking folder is a file', () => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      fs.mkdirSync(path.join(app, 'src'));
      fs.writeFileSync(path.join(app, DEFAULT_FOLDER), 'a file');
      const result = runSetup([app, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /tracking folder is not a folder/);
    });
  });
});

/**
 * Make a link at `link` to `target`, a folder (`dir`, a junction on Windows) or a file (`file`).
 * Returns false when the OS refuses, such as Windows without the privilege for file symlinks.
 */
function tryLink(target, link, kind) {
  try {
    fs.symlinkSync(target, link, kind === 'dir' ? 'junction' : 'file');
    return true;
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOSYS') return false;
    throw err;
  }
}

describe('setup: links never lead a write outside the tracking folder', () => {
  it('leaves a template folder that is a link alone, and writes nothing through it', (t) => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const folder = path.join(app, DEFAULT_FOLDER);
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(folder, { recursive: true });
      fs.mkdirSync(outside);
      if (!tryLink(outside, path.join(folder, 'electron'), 'dir')) return t.skip('this OS refused to create a folder link');

      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model } = splitJsonOutput(result.stdout);
      for (const f of model.files) {
        assert.equal(f.state, f.path.startsWith('electron/') ? 'unrecognised' : 'new', f.path);
      }
      assert.deepEqual(listFiles(outside), []);
      assert.ok(fs.existsSync(path.join(folder, 'core', 'track.ts')));
      assert.ok(fs.existsSync(path.join(folder, 'plan.ts')));
    });
  });

  it('leaves a dangling link at a target path alone, and creates nothing where it points', (t) => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const folder = path.join(app, DEFAULT_FOLDER);
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(path.join(folder, 'core'), { recursive: true });
      fs.mkdirSync(outside);
      const pointsAt = path.join(outside, 'track.ts');
      if (!tryLink(pointsAt, path.join(folder, 'core', 'track.ts'), 'file')) return t.skip('this OS refused to create a file link');

      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      assert.equal(fileState(model, 'core/track.ts').state, 'unrecognised');
      assert.ok(!fs.existsSync(pointsAt));
      assert.match(summary, /core\/track\.ts: a symbolic link or junction/);
    });
  });

  it('refuses an --into that leads outside the app through a link, and writes nothing', (t) => {
    withTempDir((dir) => {
      const app = fakeElectronApp(dir);
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(outside);
      if (!tryLink(outside, path.join(app, 'link'), 'dir')) return t.skip('this OS refused to create a folder link');

      const result = runSetup([app, '--into', 'link/tracking', '--yes']);
      assert.equal(result.status, 2, result.stdout);
      assert.match(result.stderr, /--into must be a folder inside the app folder/);
      assert.deepEqual(listFiles(outside), []);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Tauri

const RUST_FOLDER = path.join('src-tauri', 'src', 'feature_tracking');

/** The TypeScript templates setup copies into a Tauri app's tracking folder: core/ and tauri/. */
function tauriTemplates(root = TEMPLATES) {
  return listFiles(root).filter((f) => f.startsWith('core/') || f.startsWith('tauri/'));
}

/** The Rust templates setup copies into `src-tauri/src/feature_tracking/`, by template path. */
function rustTemplates(root = TEMPLATES) {
  return listFiles(root).filter((f) => f.startsWith('tauri-rust/'));
}

/**
 * A fake Tauri v2 project: `src-tauri/` with its config file (`config`) and a `src/lib.rs`, and,
 * unless `pkg` is false, a package.json listing @tauri-apps/api.
 */
function fakeTauriApp(dir, { config = 'tauri.conf.json', pkg = true } = {}) {
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'src-tauri', 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src-tauri', config), config.endsWith('.toml') ? 'identifier = "com.example.demo"\n' : '{ "identifier": "com.example.demo" }\n');
  fs.writeFileSync(path.join(app, 'src-tauri', 'src', 'lib.rs'), 'pub fn run() {}\n');
  if (pkg) {
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { '@tauri-apps/api': '^2.0.0' } }));
  }
  return app;
}

/** The header a copied file must start with, for template path `file`. */
function assertHeader(text, file) {
  const match = HEADER_RE.exec(text.split(/\r?\n/, 1)[0]);
  assert.ok(match, `${file} keeps its version header`);
  assert.equal(match[1], file);
}

describe('setup: a fresh Tauri project', () => {
  it('copies the core and webview templates to the tracking folder and the Rust templates to src-tauri, with --yes', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);

      const folder = path.join(app, DEFAULT_FOLDER);
      assert.deepEqual(listFiles(folder), [...tauriTemplates(), 'plan.ts'].sort());
      for (const file of tauriTemplates()) {
        const copied = fs.readFileSync(path.join(folder, file), 'utf8');
        assert.equal(copied, fs.readFileSync(path.join(TEMPLATES, file), 'utf8'), `${file} is a byte copy`);
        assertHeader(copied, file);
      }

      const rust = path.join(app, RUST_FOLDER);
      const rustFiles = rustTemplates();
      assert.ok(rustFiles.includes('tauri-rust/writer.rs') && rustFiles.includes('tauri-rust/mod.rs'));
      assert.deepEqual(listFiles(rust), rustFiles.map((f) => f.slice('tauri-rust/'.length)).sort());
      for (const file of rustFiles) {
        const copied = fs.readFileSync(path.join(rust, file.slice('tauri-rust/'.length)), 'utf8');
        assert.equal(copied, fs.readFileSync(path.join(TEMPLATES, file), 'utf8'), `${file} is a byte copy`);
        assertHeader(copied, file);
      }
      assert.equal(fs.readFileSync(path.join(app, 'src-tauri', 'src', 'lib.rs'), 'utf8'), 'pub fn run() {}\n');

      assert.equal(model.runtime, 'tauri');
      assert.deepEqual(model.files.map((f) => f.path).sort(), [...tauriTemplates(), ...rustFiles].sort());
      assert.equal(fileState(model, 'tauri-rust/writer.rs').target, 'src-tauri/src/feature_tracking/writer.rs');
      assert.equal(fileState(model, 'tauri/webview.ts').target, 'src/feature-tracking/tauri/webview.ts');
      for (const f of model.files) assert.equal(f.state, 'new', f.path);
      assert.equal(model.plan.state, 'new');
      assert.equal(model.wrote, true);
      assert.match(summary, /Tauri project/);
      assert.match(summary, /src-tauri\/src\/feature_tracking\/writer\.rs/);
      assert.doesNotMatch(summary, /electron\//);
    });
  });

  it('copies the in-app control templates (setting, controls and menu) into src-tauri with their version headers', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model } = splitJsonOutput(result.stdout);
      for (const file of ['tauri-rust/setting.rs', 'tauri-rust/controls.rs', 'tauri-rust/menu.rs']) {
        const name = file.slice('tauri-rust/'.length);
        const copied = fs.readFileSync(path.join(app, RUST_FOLDER, name), 'utf8');
        assert.equal(readHeaderOf(copied), `${file} v${templateVersion(file)}`);
        assert.equal(fileState(model, file).target, `src-tauri/src/feature_tracking/${name}`);
        assert.equal(fileState(model, file).state, 'new');
      }
    });
  });

  for (const config of ['tauri.conf.json5', 'Tauri.toml']) {
    it(`detects a src-tauri/${config}, with or without a package.json`, () => {
      withTempDir((dir) => {
        const app = fakeTauriApp(dir, { config, pkg: false });
        const result = runSetup([app, '--json']);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(splitJsonOutput(result.stdout).model.runtime, 'tauri');
      });
    });
  }

  it('writes nothing without --yes, and says what it would copy where', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      const before = snapshot(app);
      const result = runSetup([app, '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      assert.deepEqual(snapshot(app), before);
      assert.equal(model.wrote, false);
      assert.match(summary, /Nothing written/);
      assert.match(summary, /Rust folder: src-tauri\/src\/feature_tracking/);
    });
  });

  it('keeps the Rust templates in src-tauri when --into moves the tracking folder', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      assert.equal(runSetup([app, '--into', 'lib/tracking', '--yes']).status, 0);
      assert.ok(fs.existsSync(path.join(app, 'lib', 'tracking', 'tauri', 'webview.ts')));
      assert.ok(fs.existsSync(path.join(app, RUST_FOLDER, 'writer.rs')));
    });
  });

  it('reports an up-to-date copy and writes nothing', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      assert.equal(runSetup([app, '--yes']).status, 0);
      const before = snapshot(app);
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      const { model, summary } = splitJsonOutput(result.stdout);
      for (const f of model.files) assert.equal(f.state, 'current', f.path);
      assert.match(summary, /up to date/i);
      assert.deepEqual(snapshot(app), before);
    });
  });

  it('reports a stale Rust copy, and upgrades it only with --yes', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      assert.equal(runSetup([app, '--yes']).status, 0);
      const writer = path.join(app, RUST_FOLDER, 'writer.rs');
      // The app's copy carries a line of its own; the skill's templates raise writer.rs one version.
      const template = fs.readFileSync(writer, 'utf8');
      fs.writeFileSync(writer, template.replace('pub const SENT_FOLDER', '// an old line\npub const SENT_FOLDER'));
      const templates = path.join(dir, 'templates');
      fs.cpSync(TEMPLATES, templates, { recursive: true });
      const raised = path.join(templates, 'tauri-rust', 'writer.rs');
      const current = templateVersion('tauri-rust/writer.rs');
      fs.writeFileSync(raised, withVersion(fs.readFileSync(raised, 'utf8'), current + 1));

      const report = runSetup([app, '--json'], { templates });
      assert.equal(report.status, 0, report.stderr);
      const stale = fileState(splitJsonOutput(report.stdout).model, 'tauri-rust/writer.rs');
      assert.deepEqual({ state: stale.state, from: stale.from, to: stale.to, added: stale.added, removed: stale.removed }, { state: 'stale', from: current, to: current + 1, added: 1, removed: 2 });
      assert.match(fs.readFileSync(writer, 'utf8'), /an old line/);

      assert.equal(runSetup([app, '--yes'], { templates }).status, 0);
      assert.equal(fs.readFileSync(writer, 'utf8'), fs.readFileSync(raised, 'utf8'));
    });
  });
});

describe('setup: Tauri refusals and links', () => {
  it('refuses a package.json listing @tauri-apps/api when there is no src-tauri config', () => {
    withTempDir((dir) => {
      const app = path.join(dir, 'app');
      fs.mkdirSync(app);
      fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { '@tauri-apps/api': '^2.0.0' } }));
      const before = snapshot(app);
      const result = runSetup([app, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /src-tauri/);
      assert.deepEqual(snapshot(app), before);
    });
  });

  it('refuses a project that looks like both Electron and Tauri', () => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ devDependencies: { electron: '^33.0.0' } }));
      const result = runSetup([app, '--yes']);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /more than one kind of app \(Electron, Tauri\)/);
    });
  });

  it('refuses a Rust folder that leads outside the app through a link, and writes nothing', (t) => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(outside);
      if (!tryLink(outside, path.join(app, RUST_FOLDER), 'dir')) return t.skip('this OS refused to create a folder link');
      const result = runSetup([app, '--yes']);
      assert.equal(result.status, 2, result.stdout);
      assert.match(result.stderr, /src-tauri.*outside the app folder/);
      assert.deepEqual(listFiles(outside), []);
      assert.ok(!fs.existsSync(path.join(app, DEFAULT_FOLDER)));
    });
  });

  it('leaves a dangling link at a Rust target alone, and creates nothing where it points', (t) => {
    withTempDir((dir) => {
      const app = fakeTauriApp(dir);
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(path.join(app, RUST_FOLDER), { recursive: true });
      fs.mkdirSync(outside);
      const pointsAt = path.join(outside, 'writer.rs');
      if (!tryLink(pointsAt, path.join(app, RUST_FOLDER, 'writer.rs'), 'file')) return t.skip('this OS refused to create a file link');
      const result = runSetup([app, '--yes', '--json']);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(fileState(splitJsonOutput(result.stdout).model, 'tauri-rust/writer.rs').state, 'unrecognised');
      assert.ok(!fs.existsSync(pointsAt));
    });
  });
});
