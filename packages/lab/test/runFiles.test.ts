import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Experiment, RUN_SAVE_VERSION, buildRunSave } from '@yggdrasil/engine';
import {
  EXPORT_MAX_BYTES,
  RUN_SAVE_MAX_BYTES,
  TEST_DIALOG_ENV,
  checkExportFiles,
  readSaveText,
  runFileHandlers,
  testDialogs,
  type RunFileDialogs,
  type RunFileSystem,
} from '../src/main/runFiles.js';

/**
 * The guards behind `run:save`, `run:open` and `run:export` (main/runFiles.ts),
 * with the dialogs and the file system replaced by fakes. The real native
 * dialogs are not exercised here.
 */

function validSave(): string {
  const exp = new Experiment({ seed: 'run-files', agentCount: 2, sharedGround: true });
  exp.advance(20);
  return JSON.stringify(buildRunSave(exp, null, 'test'));
}

class FakeFs implements RunFileSystem {
  readonly files = new Map<string, string>();
  readonly folders: string[] = [];
  reads = 0;
  async writeFile(file: string, text: string): Promise<void> {
    this.files.set(file, text);
  }
  async readFile(file: string): Promise<string> {
    this.reads++;
    const text = this.files.get(file);
    if (text === undefined) throw new Error('ENOENT');
    return text;
  }
  async fileSize(file: string): Promise<number> {
    return Buffer.byteLength(this.files.get(file) ?? '', 'utf8');
  }
  async makeFolder(folder: string): Promise<void> {
    if (this.folders.includes(folder)) throw new Error('EEXIST');
    this.folders.push(folder);
  }
}

function dialogs(answer: string | null): RunFileDialogs & { asked: number } {
  const d = {
    asked: 0,
    saveFile: async () => (d.asked++, answer),
    openFile: async () => (d.asked++, answer),
    chooseFolder: async () => (d.asked++, answer),
  };
  return d;
}

describe('run:save', () => {
  it('writes a valid save where the dialog says', async () => {
    const fs = new FakeFs();
    const out = await runFileHandlers(dialogs('C:/saves/a.json'), fs).save(validSave());
    expect(out).toEqual({ ok: true, path: 'C:/saves/a.json' });
    expect(fs.files.has('C:/saves/a.json')).toBe(true);
  });

  it('refuses before any dialog: not text, oversize, not JSON, unknown field, another version', async () => {
    const good = JSON.parse(validSave()) as Record<string, unknown>;
    const cases: [unknown, RegExp][] = [
      [42, /SAVE_NOT_TEXT/],
      ['x'.repeat(RUN_SAVE_MAX_BYTES + 1), /SAVE_TOO_LARGE/],
      ['{not json', /SAVE_NOT_JSON/],
      [JSON.stringify({ ...good, apiKey: 'nope' }), /unknown field "apiKey"/],
      [JSON.stringify({ ...good, options: { ...(good['options'] as object), mindBackend: {} } }), /unknown field "mindBackend"/],
      [JSON.stringify({ ...good, version: RUN_SAVE_VERSION + 1 }), /save\.version/],
    ];
    for (const [content, reason] of cases) {
      const fs = new FakeFs();
      const d = dialogs('C:/saves/a.json');
      const out = await runFileHandlers(d, fs).save(content);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.reason).toMatch(reason);
      expect(d.asked).toBe(0);
      expect(fs.files.size).toBe(0);
    }
  });

  it('a cancelled dialog writes nothing', async () => {
    const fs = new FakeFs();
    expect(await runFileHandlers(dialogs(null), fs).save(validSave())).toEqual({ ok: false, reason: 'CANCELLED' });
    expect(fs.files.size).toBe(0);
  });
});

describe('run:open', () => {
  it('reads and checks the chosen file', async () => {
    const fs = new FakeFs();
    fs.files.set('C:/saves/a.json', validSave());
    const out = await runFileHandlers(dialogs('C:/saves/a.json'), fs).open();
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.save.tick).toBe(20);
  });

  it('refuses an oversize file without reading it, and a file with an unknown field or another version', async () => {
    const fs = new FakeFs();
    fs.files.set('C:/big.json', 'x'.repeat(RUN_SAVE_MAX_BYTES + 1));
    const big = await runFileHandlers(dialogs('C:/big.json'), fs).open();
    expect(big).toMatchObject({ ok: false, reason: expect.stringMatching(/SAVE_TOO_LARGE/) });
    expect(fs.reads).toBe(0);
    const good = JSON.parse(validSave()) as Record<string, unknown>;
    fs.files.set('C:/extra.json', JSON.stringify({ ...good, inputs: [{ tick: 0, kind: 'say', text: 'x', x: 1, y: 1, smuggled: true }] }));
    expect(await runFileHandlers(dialogs('C:/extra.json'), fs).open()).toMatchObject({ ok: false, reason: expect.stringMatching(/unknown field "smuggled"/) });
    fs.files.set('C:/v0.json', JSON.stringify({ ...good, version: 0 }));
    expect(await runFileHandlers(dialogs('C:/v0.json'), fs).open()).toMatchObject({ ok: false, reason: expect.stringMatching(/save\.version/) });
  });
});

describe('run:export', () => {
  const manifest = { name: 'manifest.json', content: '{}' };

  it('writes the files into a new subfolder of the chosen folder', async () => {
    const fs = new FakeFs();
    const out = await runFileHandlers(dialogs('C:/exports'), fs, () => new Date('2026-12-19T10:11:12Z')).export([manifest, { name: 'decisions.jsonl', content: '{"a":1}\n' }]);
    const folder = path.join('C:/exports', 'yggdrasil-run-export-20261219-101112');
    expect(out).toEqual({ ok: true, folder, written: [{ name: 'manifest.json', bytes: 2 }, { name: 'decisions.jsonl', bytes: 8 }] });
    expect(fs.files.get(path.join(folder, 'decisions.jsonl'))).toBe('{"a":1}\n');
  });

  it('refuses unknown names, paths, duplicates, extra fields, non-text, no manifest and oversize', () => {
    expect(checkExportFiles([manifest, { name: '../evil.json', content: '' }])).toMatchObject({ ok: false, reason: 'EXPORT_BAD_NAME' });
    expect(checkExportFiles([manifest, { name: 'notes.txt', content: '' }])).toMatchObject({ ok: false, reason: 'EXPORT_BAD_NAME' });
    expect(checkExportFiles([manifest, manifest])).toMatchObject({ ok: false, reason: 'EXPORT_DUPLICATE_NAME' });
    expect(checkExportFiles([{ ...manifest, path: 'C:/x' }])).toMatchObject({ ok: false });
    expect(checkExportFiles([{ name: 'manifest.json', content: 5 }])).toMatchObject({ ok: false, reason: 'EXPORT_BAD_CONTENT' });
    expect(checkExportFiles([{ name: 'decisions.jsonl', content: '' }])).toMatchObject({ ok: false, reason: 'EXPORT_NO_MANIFEST' });
    expect(checkExportFiles([])).toMatchObject({ ok: false, reason: 'EXPORT_BAD_LIST' });
    const half = 'x'.repeat(EXPORT_MAX_BYTES / 2 + 1);
    expect(checkExportFiles([manifest, { name: 'decisions.jsonl', content: half }, { name: 'interactions.jsonl', content: half }])).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/EXPORT_TOO_LARGE/),
    });
  });
});

describe('the test-only dialogs', () => {
  it('answer from the folder they were given', async () => {
    const d = testDialogs('C:/scratch');
    expect(await d.saveFile()).toBe(path.join('C:/scratch', 'run.yggsave.json'));
    expect(await d.openFile()).toBe(path.join('C:/scratch', 'run.yggsave.json'));
    expect(await d.chooseFolder()).toBe('C:/scratch');
  });

  it('are used by main only when the variable is set and the lab is not a packaged build', () => {
    const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
    expect(main).toContain(`process.env[TEST_DIALOG_ENV]`);
    expect(main).toMatch(/envDir\.length > 0 && !app\.isPackaged \? envDir : null/);
    expect(main).toMatch(/testDialogDir \? testDialogs\(testDialogDir\) : electronDialogs\(\)/);
    expect(TEST_DIALOG_ENV).toBe('YGG_TEST_DIALOG_DIR');
  });

  it('readSaveText is the one check on both sides of the disk', () => {
    expect(readSaveText(validSave()).ok).toBe(true);
  });
});
