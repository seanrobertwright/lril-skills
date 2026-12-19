import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RECORD_LIMITS } from './lib/limits.mjs';
import { validatePlan } from './lib/plan.mjs';

/** A plan of one feature `id` with one event `eventId` declaring `props`. */
function planWith({ id = 'export', eventId = 'started', props } = {}) {
  const event = props === undefined ? {} : { props };
  return { [id]: { description: 'Export', added: '0.1.0', events: { [eventId]: event } } };
}

/** The problems validatePlan lists for `raw`, or [] when it passes. */
function problems(raw) {
  try {
    validatePlan(raw, 'plan.ts');
    return [];
  } catch (err) {
    return err.message.split('\n').slice(1).map((line) => line.replace(/^ {2}- /, ''));
  }
}

function manyProps(n) {
  return Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, 'number']));
}

describe('plan: what the writers would refuse', () => {
  it('passes names and props at every limit', () => {
    const id = 'f'.repeat(100);
    const eventId = 'e'.repeat(RECORD_LIMITS.nameLength - id.length - 1);
    const props = { ...manyProps(RECORD_LIMITS.propsKeys - 1), ['k'.repeat(RECORD_LIMITS.propKeyLength)]: ['v'.repeat(RECORD_LIMITS.stringPropLength)] };
    assert.deepEqual(problems(planWith({ id, eventId, props })), []);
  });

  it('refuses whitespace in a feature id', () => {
    assert.deepEqual(problems(planWith({ id: 'my export' })), ['"my export": feature id must not contain whitespace']);
    assert.equal(problems(planWith({ id: 'export\t' })).length, 1);
  });

  it('refuses whitespace in an event id', () => {
    assert.deepEqual(problems(planWith({ eventId: 'was started' })), ['export: event id "was started" must not contain whitespace']);
  });

  it('refuses a full event name longer than the writers accept', () => {
    const eventId = 'e'.repeat(RECORD_LIMITS.nameLength - 'export.'.length + 1);
    const [problem, ...rest] = problems(planWith({ eventId }));
    assert.deepEqual(rest, []);
    assert.match(problem, new RegExp(`full event name is longer than ${RECORD_LIMITS.nameLength} characters`));
  });

  it('refuses more props than the writers accept', () => {
    assert.deepEqual(problems(planWith({ props: manyProps(RECORD_LIMITS.propsKeys + 1) })), [
      `export.started: declares ${RECORD_LIMITS.propsKeys + 1} props; the writers accept at most ${RECORD_LIMITS.propsKeys}`,
    ]);
  });

  it('refuses a prop key longer than the writers accept', () => {
    const key = 'k'.repeat(RECORD_LIMITS.propKeyLength + 1);
    assert.deepEqual(problems(planWith({ props: { [key]: 'string' } })), [
      `export.started: prop "${key}" is longer than ${RECORD_LIMITS.propKeyLength} characters`,
    ]);
  });

  it('refuses a listed prop value longer than the writers accept', () => {
    const value = 'v'.repeat(RECORD_LIMITS.stringPropLength + 1);
    assert.deepEqual(problems(planWith({ props: { format: ['pdf', value] } })), [
      `export.started: prop "format" lists a value longer than ${RECORD_LIMITS.stringPropLength} characters`,
    ]);
  });
});
