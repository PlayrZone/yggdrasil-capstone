import path from 'node:path';
import { parseRunSave } from '@yggdrasil/engine';
import type { RunSave } from '@yggdrasil/engine';
import type { Check } from './ipcGuards.js';

/**
 * SAVES AND EXPORTS ON DISK (docs/unified-lab/SAVE-EXPORT-2026-12-19.md).
 *
 * The renderer never names a path: main asks the person with a dialog and
 * writes or reads only what they chose. What the renderer hands over is
 * checked first — a save must be a valid save of this format and version
 * (every field checked, unknown fields refused) and under a size cap; an export
 * may only hold files of the fixed names below, under a total cap. Pure apart
 * from the injected dialogs and file system, so it is tested without Electron.
 */

/** A save file larger than this is refused, written or read. */
export const RUN_SAVE_MAX_BYTES = 32 * 1024 * 1024;
/** All files of one export together. */
export const EXPORT_MAX_BYTES = 256 * 1024 * 1024;
/** The only names an export may write. */
export const EXPORT_FILE_NAMES = [
  'manifest.json',
  'decisions.jsonl',
  'interactions.jsonl',
  'conversation.jsonl',
  'ground-edits.jsonl',
  'person-log.jsonl',
  'beings.json',
  'discovery.json',
  'HIDDEN-TABLE.researcher-only.json',
] as const;

/**
 * When this environment variable names a folder (and the lab is not a packaged
 * build), the three dialogs are answered from it instead of being shown: a save
 * goes to and is opened from `<folder>/run.yggsave.json`, an export goes into
 * `<folder>`. It exists for driving the lab in tests; a normal launch does not set it.
 */
export const TEST_DIALOG_ENV = 'YGG_TEST_DIALOG_DIR';
export const TEST_SAVE_NAME = 'run.yggsave.json';

export interface RunFileDialogs {
  /** Where to write a save, or null when the person cancelled. */
  saveFile(): Promise<string | null>;
  openFile(): Promise<string | null>;
  /** The folder an export goes into (a new subfolder is made in it), or null. */
  chooseFolder(): Promise<string | null>;
}

export interface RunFileSystem {
  writeFile(file: string, text: string): Promise<void>;
  readFile(file: string): Promise<string>;
  fileSize(file: string): Promise<number>;
  /** Make a new folder; fails if it exists. */
  makeFolder(folder: string): Promise<void>;
}

const OK: Check = { ok: true };
const fail = (reason: string): Check => ({ ok: false, reason });

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** The text of a save file: size-capped, JSON, and a valid save of this format and version. */
export function readSaveText(text: unknown): { ok: true; save: RunSave } | { ok: false; reason: string } {
  if (typeof text !== 'string') return { ok: false, reason: 'SAVE_NOT_TEXT' };
  if (bytes(text) > RUN_SAVE_MAX_BYTES) return { ok: false, reason: `SAVE_TOO_LARGE: over ${RUN_SAVE_MAX_BYTES} bytes` };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'SAVE_NOT_JSON' };
  }
  const read = parseRunSave(value);
  return read.ok ? read : { ok: false, reason: `SAVE_INVALID: ${read.reason}` };
}

/** What an export may write: known names, each once, text only, the manifest included, under the total cap. */
export function checkExportFiles(files: unknown): Check {
  if (!Array.isArray(files) || files.length === 0 || files.length > EXPORT_FILE_NAMES.length) return fail('EXPORT_BAD_LIST');
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (typeof file !== 'object' || file === null || Array.isArray(file)) return fail('EXPORT_BAD_FILE');
    const keys = Object.keys(file).sort().join(',');
    if (keys !== 'content,name') return fail('EXPORT_BAD_FILE: fields must be exactly name and content');
    const { name, content } = file as { name: unknown; content: unknown };
    if (typeof name !== 'string' || !(EXPORT_FILE_NAMES as readonly string[]).includes(name)) return fail('EXPORT_BAD_NAME');
    if (seen.has(name)) return fail('EXPORT_DUPLICATE_NAME');
    seen.add(name);
    if (typeof content !== 'string') return fail('EXPORT_BAD_CONTENT');
    total += bytes(content);
    if (total > EXPORT_MAX_BYTES) return fail(`EXPORT_TOO_LARGE: over ${EXPORT_MAX_BYTES} bytes`);
  }
  return seen.has('manifest.json') ? OK : fail('EXPORT_NO_MANIFEST');
}

type Outcome<T> = ({ ok: true } & T) | { ok: false; reason: string };

/** The handlers behind `run:save`, `run:open` and `run:export`. */
export function runFileHandlers(dialogs: RunFileDialogs, fs: RunFileSystem, now: () => Date = () => new Date()) {
  return {
    async save(content: unknown): Promise<Outcome<{ path: string }>> {
      const read = readSaveText(content);
      if (!read.ok) return read;
      const file = await dialogs.saveFile();
      if (!file) return { ok: false, reason: 'CANCELLED' };
      await fs.writeFile(file, content as string);
      return { ok: true, path: file };
    },

    async open(): Promise<Outcome<{ path: string; save: RunSave }>> {
      const file = await dialogs.openFile();
      if (!file) return { ok: false, reason: 'CANCELLED' };
      if ((await fs.fileSize(file)) > RUN_SAVE_MAX_BYTES) return { ok: false, reason: `SAVE_TOO_LARGE: over ${RUN_SAVE_MAX_BYTES} bytes` };
      const read = readSaveText(await fs.readFile(file));
      return read.ok ? { ok: true, path: file, save: read.save } : read;
    },

    async export(files: unknown): Promise<Outcome<{ folder: string; written: { name: string; bytes: number }[] }>> {
      const check = checkExportFiles(files);
      if (!check.ok) return check;
      const parent = await dialogs.chooseFolder();
      if (!parent) return { ok: false, reason: 'CANCELLED' };
      const stamp = now().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const folder = path.join(parent, `yggdrasil-run-export-${stamp}`);
      await fs.makeFolder(folder);
      const written: { name: string; bytes: number }[] = [];
      for (const { name, content } of files as { name: string; content: string }[]) {
        await fs.writeFile(path.join(folder, name), content);
        written.push({ name, bytes: bytes(content) });
      }
      return { ok: true, folder, written };
    },
  };
}

/** The dialogs answered from a folder, for test launches (`TEST_DIALOG_ENV`). */
export function testDialogs(folder: string): RunFileDialogs {
  const save = path.join(folder, TEST_SAVE_NAME);
  return {
    saveFile: async () => save,
    openFile: async () => save,
    chooseFolder: async () => folder,
  };
}
