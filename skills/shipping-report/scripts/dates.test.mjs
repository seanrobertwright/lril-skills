import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  addDays,
  dateInZone,
  isDate,
  isTimeZone,
  isoWeek,
  isoWeekOfDate,
  monthRanges,
  parseTimestamp,
  splitRange,
  today,
  weekRange,
  weekStart,
} from './lib/dates.mjs';

describe('parseTimestamp', () => {
  it('reads Z timestamps as UTC', () => {
    assert.equal(parseTimestamp('2026-03-04T12:00:00Z'), Date.UTC(2026, 2, 4, 12));
  });
  it('reads a timestamp with no zone as UTC, not local time', () => {
    assert.equal(parseTimestamp('2026-03-04T12:00:00'), Date.UTC(2026, 2, 4, 12));
  });
  it('applies an explicit offset', () => {
    assert.equal(parseTimestamp('2026-03-04T12:00:00-05:00'), Date.UTC(2026, 2, 4, 17));
  });
  it('keeps milliseconds', () => {
    assert.equal(parseTimestamp('2026-03-04T12:00:00.250Z'), Date.UTC(2026, 2, 4, 12, 0, 0, 250));
  });
  it('rejects junk and impossible values', () => {
    for (const bad of ['', 'yesterday', '2026-02-30T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01', null, 5]) {
      assert.equal(parseTimestamp(bad), null, String(bad));
    }
  });
});

describe('isDate', () => {
  it('accepts real dates and rejects others', () => {
    assert.equal(isDate('2028-02-29'), true);
    assert.equal(isDate('2026-02-29'), false);
    assert.equal(isDate('2026-1-01'), false);
    assert.equal(isDate(''), false);
  });
});

describe('time zones', () => {
  it('knows IANA zones', () => {
    assert.equal(isTimeZone('America/New_York'), true);
    assert.equal(isTimeZone('Mars/Olympus'), false);
    assert.equal(isTimeZone(''), false);
  });
  it('gives the wall-clock date in a zone', () => {
    const ms = parseTimestamp('2026-03-02T03:00:00Z');
    assert.equal(dateInZone(ms, 'UTC'), '2026-03-02');
    assert.equal(dateInZone(ms, 'America/New_York'), '2026-03-01');
  });
  it('gives today in a zone from an injected clock', () => {
    assert.equal(today('Asia/Tokyo', parseTimestamp('2026-12-31T20:00:00Z')), '2027-01-01');
  });
});

describe('ISO weeks', () => {
  it('handles weeks that cross a year boundary', () => {
    assert.equal(isoWeekOfDate('2026-01-01'), '2026-W01');
    assert.equal(isoWeekOfDate('2027-01-01'), '2026-W53');
    assert.equal(isoWeekOfDate('2024-12-30'), '2025-W01');
  });
  it('buckets an instant by its date in the configured zone', () => {
    // Monday 03:00 UTC is still Sunday evening in New York.
    const ms = parseTimestamp('2026-03-02T03:00:00Z');
    assert.equal(isoWeek(ms, 'UTC'), '2026-W10');
    assert.equal(isoWeek(ms, 'America/New_York'), '2026-W09');
  });
  it('finds the Monday of a week', () => {
    assert.equal(weekStart('2026-W01'), '2025-12-29');
    assert.equal(weekStart('2026-W53'), '2026-12-28');
  });
  it('lists contiguous weeks', () => {
    assert.deepEqual(weekRange('2026-W52', '2027-W01'), ['2026-W52', '2026-W53', '2027-W01']);
  });
  it('adds days', () => {
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  });
});

describe('monthRanges', () => {
  it('splits a span into calendar months that cover it exactly', () => {
    assert.deepEqual(monthRanges('2026-01-15', '2026-03-10'), [
      { from: '2026-01-15', to: '2026-01-31' },
      { from: '2026-02-01', to: '2026-02-28' },
      { from: '2026-03-01', to: '2026-03-10' },
    ]);
  });
  it('crosses years', () => {
    assert.equal(monthRanges('2026-12-01', '2027-01-05').length, 2);
  });
  it('is empty when the span is backwards', () => {
    assert.deepEqual(monthRanges('2027-01-01', '2026-12-01'), []);
  });
});

describe('splitRange', () => {
  it('halves a range without gaps or overlap', () => {
    assert.deepEqual(splitRange({ from: '2026-01-01', to: '2026-01-31' }), [
      { from: '2026-01-01', to: '2026-01-16' },
      { from: '2026-01-17', to: '2026-01-31' },
    ]);
  });
  it('cannot split a single day', () => {
    assert.equal(splitRange({ from: '2026-01-01', to: '2026-01-01' }), null);
  });
});
