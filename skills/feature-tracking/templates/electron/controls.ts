// feature-tracking template: electron/controls.ts v1
/**
 * The in-app controls, run in the main process: the tracking checkbox, "Export usage data" and
 * "Reveal usage data". `createTrackingControls({ writer, setting, dialog, shell })` takes the
 * `writer` and `setting` that `setupTrackingMain` returns and Electron's own `dialog` and `shell`,
 * and `menuItems()` gives the three items for the app's menu:
 *
 *     const controls = createTrackingControls({ writer, setting, dialog, shell });
 *     Menu.setApplicationMenu(Menu.buildFromTemplate([...appMenu, { label: 'Usage data', submenu: controls.menuItems() }]));
 *
 * - The checkbox turns the persisted setting on or off (see `setting.ts`).
 * - Export asks the save dialog where to write and writes the `Sink`'s `export()` zip there:
 *   every run file, in the log folder and in `sent/`, including the current one so far. It is a
 *   copy: nothing in the log folder is moved or removed. The path comes only from the dialog.
 * - Reveal shows the log folder in the file manager (on macOS `~/Library` is hidden otherwise),
 *   with the run file being written selected when there is one.
 *
 * None of this is on IPC. A renderer cannot export, reveal, or name a path.
 */

import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { utcDate } from '../core/clock.ts';
import type { Sink } from '../core/track.ts';
import type { TrackingSetting } from './setting.ts';

/** The part of Electron's `dialog` the controls use. */
export interface SaveDialog {
  showSaveDialog(options: {
    title: string;
    defaultPath: string;
    filters: { name: string; extensions: string[] }[];
  }): Promise<{ canceled: boolean; filePath?: string }>;
}

/** The part of Electron's `shell` the controls use. */
export interface RevealShell {
  showItemInFolder(fullPath: string): void;
}

export interface TrackingControlsOptions {
  /** The writer from `setupTrackingMain`: its `export()` and `currentFile()`. */
  writer: Pick<Sink, 'export'> & { currentFile(): string };
  /** The setting from `setupTrackingMain`. */
  setting: TrackingSetting;
  dialog: SaveDialog;
  shell: RevealShell;
  /** A folder the save dialog starts in, such as `app.getPath('downloads')`. */
  defaultFolder?: string;
  /** Epoch milliseconds, for the suggested file name. Defaults to `Date.now`. */
  now?: () => number;
  /** Where a menu item's failure is reported. Defaults to `console.warn`. */
  onError?: (error: unknown) => void;
}

/** The parts of an Electron menu item template the controls fill in. */
export interface ControlMenuItem {
  id: string;
  label: string;
  type?: 'checkbox';
  checked?: boolean;
  click: (menuItem: { checked?: boolean }) => void;
}

export interface TrackingControls {
  /** Turns tracking on or off and saves the choice. */
  setEnabled(on: boolean): void;
  /** Asks where to save, then writes the export zip there. The path written, or null when cancelled. */
  exportUsageData(): Promise<string | null>;
  /** Shows the log folder in the file manager. */
  revealUsageData(): void;
  /** The checkbox, Export and Reveal, as Electron menu item templates. Build the menu again to refresh the checkbox. */
  menuItems(): ControlMenuItem[];
}

/** The file name the save dialog suggests: `usage-data-<UTC date>.zip`. */
export function exportFileName(ms: number): string {
  return `usage-data-${utcDate(ms)}.zip`;
}

/** Writes `bytes` beside `target` and renames it over `target`, so a half-written zip never lands. */
function writeWhole(target: string, bytes: Uint8Array): void {
  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temp, bytes, { flag: 'wx' });
  try {
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

export function createTrackingControls(options: TrackingControlsOptions): TrackingControls {
  const { writer, setting, dialog, shell } = options;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => console.warn('feature-tracking:', error));

  const setEnabled = (on: boolean) => setting.setEnabled(on);

  async function exportUsageData(): Promise<string | null> {
    const name = exportFileName(now());
    const result = await dialog.showSaveDialog({
      title: 'Export usage data',
      defaultPath: options.defaultFolder ? join(options.defaultFolder, name) : name,
      filters: [{ name: 'Zip', extensions: ['zip'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const target = result.filePath;
    if (typeof target !== 'string' || !isAbsolute(target)) {
      throw new Error(`feature-tracking: the save dialog gave a path that is not absolute: ${JSON.stringify(target)}`);
    }
    const bytes = await writer.export();
    mkdirSync(dirname(target), { recursive: true });
    writeWhole(target, bytes);
    return target;
  }

  function revealUsageData(): void {
    const current = writer.currentFile();
    if (isRegularFile(current)) {
      shell.showItemInFolder(current);
      return;
    }
    const folder = dirname(current);
    mkdirSync(folder, { recursive: true });
    shell.showItemInFolder(folder);
  }

  const report = (fn: () => unknown) => {
    try {
      const result = fn();
      if (result instanceof Promise) result.catch(onError);
    } catch (error) {
      onError(error);
    }
  };

  function menuItems(): ControlMenuItem[] {
    return [
      {
        id: 'feature-tracking.enabled',
        label: 'Track feature usage',
        type: 'checkbox',
        checked: setting.enabled(),
        // Electron flips a checkbox item's `checked` before it calls `click`.
        click: (menuItem) => report(() => setEnabled(menuItem.checked === true)),
      },
      { id: 'feature-tracking.export', label: 'Export usage data…', click: () => report(exportUsageData) },
      { id: 'feature-tracking.reveal', label: 'Reveal usage data', click: () => report(revealUsageData) },
    ];
  }

  return { setEnabled, exportUsageData, revealUsageData, menuItems };
}
