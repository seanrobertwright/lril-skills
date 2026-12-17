import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collect } from './lib/collect.mjs';
import { volumeReader } from './lib/github-volume.mjs';
import { readPrs, savePrs } from './lib/store.mjs';

const config = { baseline: '2026-01-01', exclude: ['acme/sandbox'], timeZone: 'UTC' };

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-volume-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function storedPr(number, extra = {}) {
  const repo = extra.repo ?? 'acme/app';
  return { id: `${repo}#${number}`, repo, number, title: `PR ${number}`, mergedAt: '2026-03-02T04:00:00Z', ...extra };
}

/** The shape `gh api graphql` returns for one PR's volume, recorded from a real response. */
function volumeResponse(number) {
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          additions: 100 * number,
          deletions: 10 * number,
          changedFiles: 2,
          commits: { totalCount: number },
          files: {
            nodes: [
              { path: 'src/a.js', additions: 20, deletions: 1 },
              { path: 'package-lock.json', additions: 80, deletions: 9 },
            ],
          },
        },
      },
    },
  });
}

function fakeGh(calls, reply = (number) => volumeResponse(number)) {
  return (args) => {
    calls.push(args);
    const number = Number(args.find((a) => a.startsWith('number=')).slice('number='.length));
    return reply(number, args);
  };
}

describe('volumeReader', () => {
  it('reads the volume of each stored PR that lacks it, once', () =>
    withStore((dir) => {
      const known = { commits: 1, additions: 1, deletions: 0, changedFiles: 1, files: [] };
      savePrs(dir, [storedPr(1), storedPr(2, { volume: known }), storedPr(3, { repo: 'acme/sandbox' })]);
      const calls = [];
      collect({ dir, readers: [volumeReader({ dir, config, run: fakeGh(calls) })] });
      assert.equal(calls.length, 1, 'only PR 1 needs its volume read');
      assert.ok(calls[0].includes('owner=acme') && calls[0].includes('name=app'));
      const byId = new Map(readPrs(dir).map((p) => [p.id, p]));
      assert.deepEqual(byId.get('acme/app#1').volume, {
        commits: 1,
        additions: 100,
        deletions: 10,
        changedFiles: 2,
        files: [
          { path: 'src/a.js', additions: 20, deletions: 1 },
          { path: 'package-lock.json', additions: 80, deletions: 9 },
        ],
      });
      assert.equal(byId.get('acme/app#1').title, 'PR 1', 'the rest of the record is kept');
      assert.deepEqual(byId.get('acme/app#2').volume, known);

      collect({ dir, readers: [volumeReader({ dir, config, run: fakeGh(calls) })] });
      assert.equal(calls.length, 1, 'a second run reads nothing again');
    }));

  it('logs a PR GitHub has no volume for and goes on with the rest', () =>
    withStore((dir) => {
      savePrs(dir, [storedPr(1), storedPr(2)]);
      const logs = [];
      // gh exits non-zero on a GraphQL error, keeping the response body on stdout.
      const run = fakeGh([], (number) => {
        if (number !== 1) return volumeResponse(number);
        const failure = new Error('gh api graphql failed: GraphQL: Could not resolve to a Repository');
        failure.stdout = JSON.stringify({ data: { repository: null }, errors: [{ message: 'Could not resolve to a Repository' }] });
        throw failure;
      });
      collect({ dir, readers: [volumeReader({ dir, config, run, log: (m) => logs.push(m) })] });
      const byId = new Map(readPrs(dir).map((p) => [p.id, p]));
      assert.equal(byId.get('acme/app#1').volume, undefined);
      assert.equal(byId.get('acme/app#2').volume.commits, 2);
      assert.match(logs.join('\n'), /acme\/app#1: no volume \(Could not resolve to a Repository\)/);
    }));

  it('keeps the volumes read before a failed call, and stops the run', () =>
    withStore((dir) => {
      savePrs(dir, [storedPr(1), storedPr(2), storedPr(3)]);
      const run = fakeGh([], (number) => {
        if (number === 3) throw new Error('gh api graphql failed: network down');
        return volumeResponse(number);
      });
      assert.throws(() => collect({ dir, readers: [volumeReader({ dir, config, run, batchSize: 1 })] }), /network down/);
      const withVolume = readPrs(dir).filter((p) => p.volume).map((p) => p.id);
      assert.deepEqual(withVolume, ['acme/app#1', 'acme/app#2']);
    }));
});
