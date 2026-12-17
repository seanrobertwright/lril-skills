import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readArchonTranscripts, readTranscriptActivity } from './lib/transcripts.mjs';

// Recorded Claude Code session files, trimmed and anonymised: one interactive session (`cli`)
// and one Archon run's session (`sdk-ts`) in an Archon worktree.
const RECORDED = fileURLToPath(new URL('./fixtures/transcripts', import.meta.url));

function withProjects(layout, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-projects-'));
  try {
    for (const [file, lines] of Object.entries(layout)) {
      fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Lines shaped like Claude Code session files: a header with no cwd, then entries with cwd and gitBranch.
const session = (cwd, ...branches) => [
  { type: 'session-owner', sessionId: 's' },
  ...branches.map((gitBranch) => ({ type: 'user', cwd, gitBranch, timestamp: '2026-11-19T11:27:13.999Z' })),
];

describe('readArchonTranscripts', () => {
  it('lists the branches of sessions run in Archon worktrees, skipping other folders', () => {
    const archonCwd = 'C:\\Users\\me\\.archon\\workspaces\\acme\\app\\worktrees\\ticket-5';
    const layout = {
      'C--Users-me--archon-workspaces-acme-app-worktrees-ticket-5/a.jsonl': session(archonCwd, 'ticket-5', 'ticket-5'),
      'C--Users-me--archon-workspaces-acme-app-worktrees-ticket-5/b.jsonl': session(archonCwd, 'ticket-5', 'other'),
      'C--Users-me--archon-workspaces-acme-app-worktrees-ticket-5/notes.txt': ['not a transcript'],
      'E--Projects-app/c.jsonl': session('E:\\Projects\\app', 'main'),
      'broken/d.jsonl': ['{not json', '{"cwd": 3}'],
    };
    withProjects(layout, (dir) => {
      const found = readArchonTranscripts(dir).sort((a, b) => a.file.localeCompare(b.file));
      assert.deepEqual(
        found.map(({ cwd, branches }) => ({ cwd, branches })),
        [
          { cwd: archonCwd, branches: ['ticket-5'] },
          { cwd: archonCwd, branches: ['ticket-5', 'other'] },
        ],
      );
    });
  });

  it('returns nothing when the projects folder does not exist', () => {
    assert.deepEqual(readArchonTranscripts(path.join(os.tmpdir(), 'no-such-claude-projects-folder')), []);
  });
});

describe('readTranscriptActivity', () => {
  it('reads the interactive timestamps of every recorded session (smoke test)', () => {
    const found = readTranscriptActivity(RECORDED).sort((a, b) => a.file.localeCompare(b.file));
    assert.deepEqual(
      found.map(({ file, cwd, timestamps }) => ({ file: path.relative(RECORDED, file), cwd, timestamps })),
      [
        {
          file: path.join('C--Users-me--archon-workspaces-octo-app-worktrees-feat-issue-5', '00000000-0000-4000-8000-000000000002.jsonl'),
          cwd: 'C:\\Users\\me\\.archon\\workspaces\\octo\\app\\worktrees\\feat\\issue-5',
          timestamps: [], // an Archon run talks to Claude Code through the SDK, so nothing here is interactive
        },
        {
          file: path.join('E--Projects-app', '00000000-0000-4000-8000-000000000001.jsonl'),
          cwd: 'E:\\Projects\\app',
          // The user and assistant entries, in time order; attachments and bookkeeping lines are left out.
          timestamps: [
            '2026-12-17T09:52:34.449Z',
            '2026-12-17T09:52:37.771Z',
            '2026-12-17T09:52:38.028Z',
            '2026-12-17T09:52:38.469Z',
            '2026-12-17T09:52:38.898Z',
            '2026-12-17T09:52:40.631Z',
            '2026-12-17T09:52:43.288Z',
            '2026-12-17T09:52:44.719Z',
            '2026-12-17T09:52:45.812Z',
            '2026-12-17T09:52:47.570Z',
          ],
        },
      ],
    );
  });

  it('skips sidechain and SDK entries, unparsable lines and files that are not sessions', () => {
    const entry = (timestamp, extra = {}) => ({ type: 'user', cwd: 'E:\\app', entrypoint: 'cli', isSidechain: false, timestamp, ...extra });
    const layout = {
      'E--app/a.jsonl': [
        entry('2026-03-02T10:00:00Z'),
        entry('2026-03-02T10:01:00Z', { isSidechain: true }),
        entry('2026-03-02T10:02:00Z', { entrypoint: 'sdk-cli' }),
        entry('not a time'),
        '{not json',
        entry('2026-03-02T10:03:00Z', { type: 'assistant', entrypoint: undefined }),
      ],
      'E--app/notes.txt': ['not a transcript'],
    };
    withProjects(layout, (dir) => {
      assert.deepEqual(
        readTranscriptActivity(dir).map(({ cwd, timestamps }) => ({ cwd, timestamps })),
        [{ cwd: 'E:\\app', timestamps: ['2026-03-02T10:00:00Z', '2026-03-02T10:03:00Z'] }],
      );
    });
  });

  it('returns nothing when the projects folder does not exist', () => {
    assert.deepEqual(readTranscriptActivity(path.join(os.tmpdir(), 'no-such-claude-projects-folder')), []);
  });
});
