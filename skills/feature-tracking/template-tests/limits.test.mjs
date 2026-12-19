import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { RECORD_LIMITS as PLAN_LIMITS } from '../scripts/lib/limits.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { RECORD_LIMITS: TRACK_LIMITS } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/core/track.ts');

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
