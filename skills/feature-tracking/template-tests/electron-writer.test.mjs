import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { isV1Record } from './v1-format.mjs';
import { readZip } from './zip-reader.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { createRunWriter, moveNoReplace } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/writer.ts');

const STARTED = Date.UTC(2026, 11, 18, 9, 30, 0, 0);
const RUN_A = '11111111-1111-4111-8111-111111111111';
const RUN_B = '22222222-2222-4222-8222-222222222222';
const INSTALL = '3f2c9a1e-0000-4000-8000-000000000001';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ft-writer-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function record(seq, run = RUN_A, extra = {}) {
  return {
    v: 1,
    ts: '2026-12-18T09:30:00.000Z',
    seq,
    name: 'export.finished',
    props: { format: 'pdf', ms: seq },
    install: INSTALL,
    run,
    app: '0.4.0',
    os: 'windows 11',
    runtime: 'electron',
    dev: false,
    ...extra,
  };
}

function writer(run = RUN_A, options = {}) {
  return createRunWriter({ dir, run, startedAt: STARTED, ...options });
}

/** Every file under the log folder, as `relative/path` → contents. */
function snapshot() {
  const files = {};
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = join(dir, name);
    if (statSync(path).isFile()) files[name.split('\\').join('/')] = readFileSync(path, 'utf8');
  }
  return files;
}

function lines(text) {
  return text.split('\n').filter(Boolean);
}

describe('run files', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('writes one file per run, named events-<date>-<run id>.jsonl, one record per line', () => {
    const w = writer();
    w.append(record(1));
    w.append(record(2));
    w.close();
    const files = snapshot();
    assert.deepEqual(Object.keys(files), [`events-2026-12-18-${RUN_A}.jsonl`]);
    const parsed = lines(files[`events-2026-12-18-${RUN_A}.jsonl`]).map((line) => JSON.parse(line));
    assert.deepEqual(parsed, [record(1), record(2)]);
    assert.ok(parsed.every(isV1Record));
  });

  it('stamps its own per-run seq on every record, ignoring the seq it was given', () => {
    const w = writer();
    w.append(record(7));
    w.append(record(7));
    w.append(record(1));
    w.close();
    const seqs = lines(snapshot()[`events-2026-12-18-${RUN_A}.jsonl`]).map((line) => JSON.parse(line).seq);
    assert.deepEqual(seqs, [1, 2, 3]);
  });

  it('gives a second run its own file', () => {
    const a = writer(RUN_A);
    a.append(record(1, RUN_A));
    a.close();
    const b = writer(RUN_B);
    b.append(record(1, RUN_B));
    b.close();
    assert.deepEqual(Object.keys(snapshot()).sort(), [
      `events-2026-12-18-${RUN_A}.jsonl`,
      `events-2026-12-18-${RUN_B}.jsonl`,
    ]);
  });

  it('appends to the file that is already there for the run', () => {
    const first = writer();
    first.append(record(1));
    first.close();
    const again = writer();
    again.append(record(2));
    again.close();
    assert.equal(lines(snapshot()[`events-2026-12-18-${RUN_A}.jsonl`]).length, 2);
  });

  it('creates the log folder if it does not exist', () => {
    const nested = join(dir, 'logs', 'deeper');
    const w = createRunWriter({ dir: nested, run: RUN_A, startedAt: STARTED });
    w.append(record(1));
    w.close();
    assert.equal(readdirSync(nested).length, 1);
  });

  it('starts a new part at the size cap and never splits a record', () => {
    const lineBytes = Buffer.byteLength(`${JSON.stringify(record(1))}\n`);
    const w = writer(RUN_A, { maxBytes: lineBytes * 2 });
    for (let seq = 1; seq <= 5; seq += 1) w.append(record(seq));
    w.close();
    const files = snapshot();
    assert.deepEqual(Object.keys(files).sort(), [
      `events-2026-12-18-${RUN_A}.jsonl`,
      `events-2026-12-18-${RUN_A}.part2.jsonl`,
      `events-2026-12-18-${RUN_A}.part3.jsonl`,
    ]);
    const seqs = Object.keys(files)
      .sort()
      .map((name) => lines(files[name]).map((line) => JSON.parse(line).seq));
    assert.deepEqual(seqs, [[1, 2], [3, 4], [5]]);
  });

  it('writes a record larger than the cap into its own part rather than dropping it', () => {
    const w = writer(RUN_A, { maxBytes: 10 });
    w.append(record(1));
    w.append(record(2));
    w.close();
    const files = snapshot();
    assert.equal(Object.keys(files).length, 2);
    assert.equal(Object.values(files).flatMap(lines).length, 2);
  });

  it('rejects a run id that could escape the log folder', () => {
    assert.throws(() => createRunWriter({ dir, run: '../evil', startedAt: STARTED }), /run id/);
    assert.throws(() => createRunWriter({ dir, run: '', startedAt: STARTED }), /run id/);
  });

  it('rejects a size cap that is not a positive integer', () => {
    for (const maxBytes of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => createRunWriter({ dir, run: RUN_A, startedAt: STARTED, maxBytes }), /maxBytes/);
    }
  });
});

describe('currentFile and finished', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('treats every run file except the current one as finished', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();

    const lineBytes = Buffer.byteLength(`${JSON.stringify(record(1))}\n`);
    const w = writer(RUN_A, { maxBytes: lineBytes });
    w.append(record(1));
    w.append(record(2));

    assert.equal(w.currentFile(), join(dir, `events-2026-12-18-${RUN_A}.part2.jsonl`));
    const finished = await w.finished();
    assert.deepEqual(
      finished.map((b) => b.id),
      [`events-2026-12-18-${RUN_A}.jsonl`, `events-2026-12-18-${RUN_B}.jsonl`],
    );
    for (const batch of finished) assert.equal(batch.file, join(dir, batch.id));
    w.close();
  });

  it('names the current file before anything is written, and does not list it as finished', async () => {
    const w = writer();
    assert.equal(w.currentFile(), join(dir, `events-2026-12-18-${RUN_A}.jsonl`));
    assert.deepEqual(await w.finished(), []);
    w.close();
  });

  it('ignores files in the log folder that are not run files', async () => {
    const w = writer();
    w.append(record(1));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'main.log'), 'other logger');
    writeFileSync(join(dir, 'events-notes.txt'), 'x');
    assert.deepEqual(await w.finished(), []);
    w.close();
  });
});

describe('markSent', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('moves a finished file into sent/ and drops it from finished', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    const w = writer();
    w.append(record(1));

    const before = snapshot();
    const [batch] = await w.finished();
    await w.markSent(batch);

    const after = snapshot();
    assert.equal(after[`sent/${batch.id}`], before[batch.id]);
    assert.equal(Object.hasOwn(after, batch.id), false);
    assert.deepEqual(await w.finished(), []);
    w.close();
  });

  it('refuses the current file', async () => {
    const w = writer();
    w.append(record(1));
    const id = `events-2026-12-18-${RUN_A}.jsonl`;
    await assert.rejects(w.markSent({ id, file: join(dir, id) }), /not a finished run file/);
    w.close();
  });

  it('refuses an id that is not a finished run file in the log folder', async () => {
    const w = writer();
    for (const id of ['../outside.jsonl', 'sent/x.jsonl', 'events-missing.jsonl', 'main.log']) {
      await assert.rejects(w.markSent({ id, file: join(dir, id) }), /not a finished run file/);
    }
    w.close();
  });

  it('never trusts the batch file path: it moves only the run file the writer listed under that id', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    const outside = mkdtempSync(join(tmpdir(), 'ft-outside-'));
    try {
      const { writeFileSync } = await import('node:fs');
      const victim = join(outside, 'precious.txt');
      writeFileSync(victim, 'keep me');
      const w = writer();
      const [listed] = await w.finished();
      await w.markSent({ id: listed.id, file: victim });
      assert.equal(readFileSync(victim, 'utf8'), 'keep me');
      assert.ok(Object.hasOwn(snapshot(), `sent/${listed.id}`));
      await assert.rejects(w.markSent({ id: victim, file: victim }), /not a finished run file/);
      assert.equal(readFileSync(victim, 'utf8'), 'keep me');
      w.close();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses an id that is already in sent/, by either spelling', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    const w = writer();
    const [batch] = await w.finished();
    await w.markSent(batch);
    await assert.rejects(w.markSent(batch), /not a finished run file/);
    await assert.rejects(w.markSent({ id: `sent/${batch.id}`, file: join(dir, 'sent', batch.id) }), /not a finished run file/);
    assert.ok(Object.hasOwn(snapshot(), `sent/${batch.id}`));
    w.close();
  });

  it('refuses a batch that is not an object', async () => {
    const w = writer();
    for (const batch of [null, undefined, 'events-x.jsonl', 42]) {
      await assert.rejects(w.markSent(batch), /not a finished run file/);
    }
    w.close();
  });

  it('refuses to overwrite a file already in sent/', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    const w = writer();
    const [batch] = await w.finished();
    await w.markSent(batch);
    const again = writer(RUN_B);
    again.append(record(2, RUN_B));
    again.close();
    await assert.rejects(w.markSent(batch), /already in sent/);
    assert.equal(lines(snapshot()[`sent/${batch.id}`]).length, 1);
    assert.equal(lines(snapshot()[batch.id]).length, 1);
    w.close();
  });
});

describe('export', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('zips every run file, including sent/ and the current file so far', async () => {
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    const w = writer();
    w.append(record(1));
    const [batch] = await w.finished();
    await w.markSent(batch);
    w.append(record(2));

    const files = snapshot();
    const entries = readZip(await w.export());
    assert.deepEqual(
      Object.fromEntries(entries.map((e) => [e.name, e.data.toString('utf8')])),
      files,
    );
    assert.deepEqual(entries.map((e) => e.name).sort(), [
      `events-2026-12-18-${RUN_A}.jsonl`,
      `sent/events-2026-12-18-${RUN_B}.jsonl`,
    ]);
    w.close();
  });

  it('copies rather than moves: the folder is unchanged after an export', async () => {
    const w = writer();
    w.append(record(1));
    const before = snapshot();
    await w.export();
    assert.deepEqual(snapshot(), before);
    w.close();
  });

  it('takes the current file as it stood when export was called, never part of a later line', async () => {
    const w = writer();
    w.append(record(1));
    const pending = w.export();
    w.append(record(2));
    const [entry] = readZip(await pending);
    assert.equal(entry.name, `events-2026-12-18-${RUN_A}.jsonl`);
    assert.deepEqual(lines(entry.data.toString('utf8')).map((l) => JSON.parse(l).seq), [1]);
    w.close();
  });

  it('exports an empty zip when nothing has been written', async () => {
    const w = writer();
    assert.deepEqual(readZip(await w.export()), []);
    w.close();
  });
});

describe('moving without hard links', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const noHardLinks = () => {
    throw Object.assign(new Error('no hard links here'), { code: 'EPERM' });
  };

  it('copies, then removes the old name', () => {
    writeFileSync(join(dir, 'from.jsonl'), 'a record\n');
    assert.equal(moveNoReplace(join(dir, 'from.jsonl'), join(dir, 'to.jsonl'), noHardLinks), true);
    assert.deepEqual(snapshot(), { 'to.jsonl': 'a record\n' });
  });

  it('never replaces what is already at the target', () => {
    writeFileSync(join(dir, 'from.jsonl'), 'new\n');
    writeFileSync(join(dir, 'to.jsonl'), 'already there\n');
    assert.equal(moveNoReplace(join(dir, 'from.jsonl'), join(dir, 'to.jsonl'), noHardLinks), false);
    assert.deepEqual(snapshot(), { 'from.jsonl': 'new\n', 'to.jsonl': 'already there\n' });
  });
});

describe('nothing is ever deleted', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('keeps every line ever written through parts, runs, markSent and export', async () => {
    const lineBytes = Buffer.byteLength(`${JSON.stringify(record(1))}\n`);
    const written = [];
    const old = writer(RUN_B, { maxBytes: lineBytes * 2 });
    for (let seq = 1; seq <= 3; seq += 1) {
      old.append(record(seq, RUN_B));
      written.push(JSON.stringify(record(seq, RUN_B)));
    }
    old.close();

    const w = writer(RUN_A, { maxBytes: lineBytes * 2 });
    let seen = new Set(Object.keys(snapshot()));
    for (let seq = 1; seq <= 5; seq += 1) {
      w.append(record(seq));
      written.push(JSON.stringify(record(seq)));
      for (const batch of await w.finished()) {
        await w.markSent(batch);
        seen.delete(batch.id);
        seen.add(`sent/${batch.id}`);
      }
      await w.export();
      const now = new Set(Object.keys(snapshot()));
      for (const name of seen) assert.ok(now.has(name), `${name} disappeared`);
      seen = now;
    }
    w.close();

    const kept = Object.values(snapshot()).flatMap(lines).sort();
    assert.deepEqual(kept, written.sort());
  });
});

/**
 * Make a link at `link` to `target`: a folder (`dir`, a junction on Windows) or a file (`file`).
 * Returns false when the OS refuses, such as Windows without the privilege for file links.
 */
async function tryLink(target, link, kind) {
  const { symlinkSync } = await import('node:fs');
  try {
    symlinkSync(target, link, kind === 'dir' ? 'junction' : 'file');
    return true;
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOSYS') return false;
    throw error;
  }
}

describe('links are never followed', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  let outside;
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'ft-outside-'));
  });
  afterEach(() => {
    rmSync(outside, { recursive: true, force: true });
  });

  it('does not list, move or export a link named like a run file', async (t) => {
    const { writeFileSync } = await import('node:fs');
    const secret = join(outside, 'secret.txt');
    writeFileSync(secret, 'not a run file');
    const link = join(dir, `events-2026-12-18-${RUN_B}.jsonl`);
    if (!(await tryLink(secret, link, 'file'))) return t.skip('this OS refused to create a file link');
    const w = writer();
    w.append(record(1));
    assert.deepEqual(await w.finished(), []);
    await assert.rejects(w.markSent({ id: `events-2026-12-18-${RUN_B}.jsonl`, file: link }), /not a finished run file/);
    assert.deepEqual(readZip(await w.export()).map((e) => e.name), [`events-2026-12-18-${RUN_A}.jsonl`]);
    assert.equal(readFileSync(secret, 'utf8'), 'not a run file');
    w.close();
  });

  it('never writes the current file through a link', async (t) => {
    const { existsSync } = await import('node:fs');
    const target = join(outside, 'elsewhere.jsonl');
    if (!(await tryLink(target, join(dir, `events-2026-12-18-${RUN_A}.jsonl`), 'file'))) {
      return t.skip('this OS refused to create a file link');
    }
    const w = writer();
    assert.throws(() => w.append(record(1)), /link/);
    assert.equal(existsSync(target), false);
    w.close();
  });

  it('refuses a sent/ that is a link, for markSent and export', async (t) => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(outside, `events-2026-12-18-${RUN_B}.jsonl`), 'outside\n');
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    if (!(await tryLink(outside, join(dir, 'sent'), 'dir'))) return t.skip('this OS refused to create a folder link');
    const w = writer();
    const [batch] = await w.finished();
    await assert.rejects(w.markSent(batch), /link or not a folder/);
    await assert.rejects(w.export(), /link or not a folder/);
    assert.equal(lines(readFileSync(join(dir, batch.id), 'utf8')).length, 1);
    assert.equal(readFileSync(join(outside, `events-2026-12-18-${RUN_B}.jsonl`), 'utf8'), 'outside\n');
    w.close();
  });

  it('never replaces a dangling link already in sent/', async (t) => {
    const { lstatSync, mkdirSync } = await import('node:fs');
    const old = writer(RUN_B);
    old.append(record(1, RUN_B));
    old.close();
    mkdirSync(join(dir, 'sent'));
    const dangling = join(dir, 'sent', `events-2026-12-18-${RUN_B}.jsonl`);
    if (!(await tryLink(join(dir, 'missing.jsonl'), dangling, 'file'))) return t.skip('this OS refused to create a file link');
    const w = writer();
    const [batch] = await w.finished();
    await assert.rejects(w.markSent(batch), /already in sent/);
    assert.equal(lines(readFileSync(join(dir, batch.id), 'utf8')).length, 1);
    assert.ok(lstatSync(dangling).isSymbolicLink());
    w.close();
  });
});
