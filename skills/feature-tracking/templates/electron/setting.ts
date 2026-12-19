// feature-tracking template: electron/setting.ts v1
/**
 * The persisted tracking setting, the off switch a person controls. It is kept in
 * `<userData>/feature-tracking/settings.json` as `{"enabled":false}` or `{"enabled":true}`.
 *
 * - Tracking is on by default. A missing, unreadable or corrupt file, or one that does not hold
 *   a boolean `enabled`, means on.
 * - Links are never followed: a setting file or folder that is a symbolic link or junction is
 *   not read (so it means on), and a save through a setting folder that is a link is refused.
 * - A save writes a new file beside the old one and renames it over the old, so a crash never
 *   leaves a half-written setting.
 * - The file is read once, when the setting is opened. `enabled()` answers from memory, so it is
 *   cheap enough to check on every record.
 */

import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const SETTING_FILE = 'settings.json';

export interface TrackingSetting {
  /** Whether tracking is on. */
  enabled(): boolean;
  /**
   * Turns tracking on or off and saves the choice. The choice holds for this run even when
   * saving fails; the failure is thrown so the caller can report it.
   */
  setEnabled(on: boolean): void;
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** The saved choice in `folder`, or true when there is none that can be read safely. */
function readEnabled(folder: string): boolean {
  const dir = lstatOrNull(folder);
  if (dir === null || dir.isSymbolicLink() || !dir.isDirectory()) return true;
  const file = join(folder, SETTING_FILE);
  const stat = lstatOrNull(file);
  if (stat === null || stat.isSymbolicLink() || !stat.isFile()) return true;
  let fd: number | null = null;
  try {
    // O_NOFOLLOW where the platform has it, against a link swapped in after the check above.
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const enabled = (value as { enabled?: unknown }).enabled;
      if (typeof enabled === 'boolean') return enabled;
    }
    return true;
  } catch {
    return true;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function writeEnabled(folder: string, on: boolean): void {
  if (lstatOrNull(folder) === null) mkdirSync(folder, { recursive: true });
  const dir = lstatOrNull(folder);
  if (dir === null || dir.isSymbolicLink() || !dir.isDirectory()) {
    throw new Error(`feature-tracking: ${folder} is a link or not a folder; refusing to save the setting there`);
  }
  const temp = join(folder, `.${SETTING_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temp, `${JSON.stringify({ enabled: on })}\n`, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temp, join(folder, SETTING_FILE));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Opens the setting kept in `folder`, normally `<userData>/feature-tracking`. Never throws. */
export function openTrackingSetting(folder: string): TrackingSetting {
  let enabled = readEnabled(folder);
  return {
    enabled: () => enabled,
    setEnabled(on: boolean): void {
      if (typeof on !== 'boolean') throw new TypeError(`feature-tracking: enabled must be true or false: ${JSON.stringify(on)}`);
      enabled = on;
      writeEnabled(folder, on);
    },
  };
}
