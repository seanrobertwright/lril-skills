import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadPlan } from '../scripts/lib/plan.mjs';
import { SKIP_WITHOUT_STRIPPING, startupEnv } from '../scripts/test-support.mjs';

/**
 * The worked example in `references/instrument-example.md` is copied into the type fixture, so
 * `tsc -p template-tests/types` type-checks its `track()` calls. Each code block the example marks
 * with `<!-- fixture: <path> -->` must appear verbatim in that fixture file. This suite checks the
 * copies agree, that both plans pass plan validation, and that every `track()` call names a live
 * event with exactly its declared props, so the example stays right between tsc runs.
 */

const SKILL = new URL('../', import.meta.url);
const EXAMPLE = new URL('references/instrument-example.md', SKILL);
const BEFORE = 'template-tests/types/instrument-example/plan-before.ts';
const AFTER = 'template-tests/types/instrument-example/plan-after.ts';
const CALLS = 'template-tests/types/instrument-example/search.ts';
const TSCONFIG = new URL('template-tests/types/tsconfig.json', SKILL);

const lf = (text) => text.replace(/\r\n/g, '\n');
const read = (rel) => lf(fs.readFileSync(new URL(rel, SKILL), 'utf8'));

/** `{ path: block }` for every fenced block the example marks with a fixture comment. */
function markedBlocks() {
  const text = lf(fs.readFileSync(EXAMPLE, 'utf8'));
  const blocks = {};
  for (const match of text.matchAll(/<!-- fixture: (\S+) -->\n+```ts\n([\s\S]*?)\n```/g)) {
    assert.ok(!Object.hasOwn(blocks, match[1]), `${match[1]} is marked twice`);
    blocks[match[1]] = `${match[2]}\n`;
  }
  return blocks;
}

/** Each `tracker.track(...)` call in `text`: `{ name, props }`, props being the keys passed. */
function trackCalls(text) {
  const calls = [];
  for (const match of text.matchAll(/tracker\.track\('([^']+)'(?:, \{([^}]*)\})?\)/g)) {
    const props = (match[2] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.split(':')[0].trim());
    calls.push({ name: match[1], props: props.sort() });
  }
  return calls;
}

describe('instrument worked example', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const blocks = markedBlocks();

  it('marks the plan before, the plan after and the instrumented code', () => {
    assert.deepEqual(Object.keys(blocks).sort(), [AFTER, BEFORE, CALLS].sort());
  });

  it('is copied verbatim into the type fixture, which tsc compiles', () => {
    const compiled = JSON.parse(fs.readFileSync(TSCONFIG, 'utf8')).files;
    for (const [rel, block] of Object.entries(blocks)) {
      assert.ok(read(rel).includes(block), `${rel} does not contain the example's block`);
      assert.ok(compiled.includes(rel.replace('template-tests/types/', '')), `${rel} is not in the tsconfig files`);
    }
  });

  it('has a valid plan before and after, and keeps the existing entries unchanged', async () => {
    const before = await loadPlan(fileURLToPath(new URL(BEFORE, SKILL)));
    const after = await loadPlan(fileURLToPath(new URL(AFTER, SKILL)));
    const rawBefore = (await import(pathToFileURL(fileURLToPath(new URL(BEFORE, SKILL))).href)).plan;
    const rawAfter = (await import(pathToFileURL(fileURLToPath(new URL(AFTER, SKILL))).href)).plan;
    for (const id of Object.keys(rawBefore)) assert.deepEqual(rawAfter[id], rawBefore[id], `${id} changed`);
    const added = after.features.filter((f) => !Object.hasOwn(rawBefore, f.id));
    assert.deepEqual(added.map((f) => f.id), ['search']);
    assert.equal(before.features.length + 1, after.features.length);
  });

  it('calls track() only with live events of the plan after, each with exactly its declared props', async () => {
    const raw = (await import(pathToFileURL(fileURLToPath(new URL(AFTER, SKILL))).href)).plan;
    const calls = trackCalls(blocks[CALLS]);
    assert.ok(calls.length > 0);
    for (const { name, props } of calls) {
      const [feature, event] = name.split('.');
      assert.ok(Object.hasOwn(raw, feature) && Object.hasOwn(raw[feature].events, event), `${name} is not declared`);
      assert.ok(!Object.hasOwn(raw[feature], 'retired'), `${name} belongs to a retired feature`);
      assert.deepEqual(props, Object.keys(raw[feature].events[event].props ?? {}).sort(), `${name} props`);
    }
    const called = new Set(calls.map((c) => c.name));
    for (const event of Object.keys(raw.search.events)) assert.ok(called.has(`search.${event}`), `search.${event} is never called`);
  });

  it('shows the output check-plan really prints for the plan after', () => {
    const text = lf(fs.readFileSync(EXAMPLE, 'utf8'));
    const shown = /```text\n(Plan OK[\s\S]*?)\n```/.exec(text);
    assert.ok(shown, 'the example shows no check-plan output');
    const script = fileURLToPath(new URL('scripts/check-plan.mjs', SKILL));
    const result = spawnSync(process.execPath, [script, fileURLToPath(new URL(AFTER, SKILL))], { env: startupEnv(), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(lf(result.stdout), `${shown[1]}\n`);
  });
});
