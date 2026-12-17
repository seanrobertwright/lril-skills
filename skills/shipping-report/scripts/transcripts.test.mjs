import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readArchonTranscripts } from './lib/transcripts.mjs';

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
