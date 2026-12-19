import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InputError, parseArgs } from './lib/args.mjs';
import { MIN_YEAR, parseDay, parseTimestamp } from './lib/dates.mjs';

describe('dates: the year floor', () => {
  it('rejects days and timestamps before MIN_YEAR, which Date.UTC would move to the 1900s', () => {
    assert.equal(MIN_YEAR, 1970);
    assert.equal(parseDay('0099-01-01'), null);
    assert.equal(parseDay('1969-12-31'), null);
    assert.equal(parseTimestamp('0050-06-01T10:00:00Z'), null);
    assert.equal(parseDay('1970-01-01'), 0);
    assert.equal(parseTimestamp('1970-01-01T00:00:01Z'), 1000);
  });

  it('stops --until before the floor with a message that names the floor', () => {
    for (const bad of ['0099-01-01', '0000-01-01', '1969-12-31']) {
      assert.throws(
        () => parseArgs(['demo-app', '--plan', 'plan.ts', '--until', bad]),
        (err) => err instanceof InputError && err.message.startsWith(`--until must be in ${MIN_YEAR} or later, not "${bad}"`),
        bad,
      );
    }
  });
});
