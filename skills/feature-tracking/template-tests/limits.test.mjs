import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { RECORD_LIMITS as PLAN_LIMITS } from '../scripts/lib/limits.mjs';
import { validatePlan } from '../scripts/lib/plan.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { RECORD_LIMITS: TRACK_LIMITS, parseRecord } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/core/track.ts');

/** `RECORD_LIMITS` in the Rust record template, read from its source with camelCase keys. */
function rustLimits() {
  const source = readFileSync(new URL('../templates/tauri-rust/record.rs', import.meta.url), 'utf8');
  const body = /pub const RECORD_LIMITS: RecordLimits =\s*RecordLimits \{([^}]*)\}/.exec(source);
  assert.ok(body, 'RECORD_LIMITS in record.rs');
  const out = {};
  for (const [, key, value] of body[1].matchAll(/(\w+):\s*(\d+)/g)) {
    out[key.replace(/_(\w)/g, (_, c) => c.toUpperCase())] = Number(value);
  }
  return out;
}

describe('record limits agree everywhere', () => {
  it('the plan check uses the Rust writer\'s limits', () => {
    assert.deepEqual(rustLimits(), { ...PLAN_LIMITS });
  });

  it('the plan check uses the TypeScript writers\' limits', { skip: SKIP_WITHOUT_STRIPPING }, () => {
    assert.deepEqual({ ...TRACK_LIMITS }, { ...PLAN_LIMITS });
  });

  it('SKILL.md states the same limits', () => {
    const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    const { nameLength, propsKeys, propKeyLength, stringPropLength, userLength } = PLAN_LIMITS;
    const stated =
      `name longer than ${nameLength} characters, more than ${propsKeys} props on one event, ` +
      `a prop key longer than ${propKeyLength} characters, and a listed prop value longer than ${stringPropLength} characters`;
    assert.ok(skill.includes(stated), stated);
    assert.match(skill, new RegExp(`a \`user\` label is limited to ${userLength} characters`));
  });
});

/**
 * The characters the Rust writer's `is_space` refuses in a name: Rust's `char::is_whitespace`
 * (the Unicode White_Space property) plus U+FEFF. `tauri-writer/tests/core.rs` pins the Rust side
 * to the same list, so the plan check, the TypeScript writer and the Rust writer agree.
 */
const WRITER_WHITESPACE = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007,
  0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];

describe('whitespace agrees everywhere', () => {
  /** Whether the plan check refuses an id with whitespace, as a feature id and as an event id. */
  function planRefuses(id) {
    return [{ [id]: { description: 'd', added: '1.0.0', events: { used: {} } } }, { f: { description: 'd', added: '1.0.0', events: { [id]: {} } } }].map(
      (raw) => {
        try {
          validatePlan(raw, 'plan.ts');
          return false;
        } catch (err) {
          return err.message.includes('must not contain whitespace');
        }
      },
    );
  }

  function record(name) {
    return {
      v: 1,
      ts: '2026-12-18T09:30:00.000Z',
      seq: 1,
      name,
      props: {},
      install: '3f2c9a1e-0000-4000-8000-000000000001',
      run: '11111111-1111-4111-8111-111111111111',
      app: '1.0.0',
      os: 'windows 11',
      runtime: 'electron',
      dev: false,
    };
  }

  it('the plan check refuses exactly the Rust writer\'s whitespace in an id', () => {
    const refused = new Set(WRITER_WHITESPACE);
    for (let code = 0; code <= 0xffff; code += 1) {
      if (code === 0x2e || (code >= 0xd800 && code <= 0xdfff)) continue;
      const expected = refused.has(code);
      assert.deepEqual(planRefuses(`a${String.fromCodePoint(code)}b`), [expected, expected], `U+${code.toString(16)}`);
    }
  });

  it('the TypeScript writer refuses exactly the Rust writer\'s whitespace in a name', { skip: SKIP_WITHOUT_STRIPPING }, () => {
    const refused = new Set(WRITER_WHITESPACE);
    for (let code = 0; code <= 0xffff; code += 1) {
      if (code === 0x2e || (code >= 0xd800 && code <= 0xdfff)) continue;
      const c = String.fromCodePoint(code);
      for (const name of [`a${c}b.used`, `feature.a${c}b`]) {
        let ok = true;
        try {
          parseRecord(record(name));
        } catch {
          ok = false;
        }
        assert.equal(ok, !refused.has(code), `U+${code.toString(16)} in ${JSON.stringify(name)}`);
      }
    }
  });
});
