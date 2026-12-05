import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const ENGINE_INDEX = here('../engine/src/index.ts');
const REPO_ROOT = here('../..');

// The Voxel World tab is OPT-IN: it draws with the Gahalla engine's SOURCE from a
// sibling checkout (no install). `@gahalla/lab-voxel-view` is the one aliased
// module — Gahalla's LabVoxelView when the checkout is there, a local stub when
// it is not, so builds without Gahalla are unchanged. GAHALLA_CHECKOUT overrides
// where the checkout is looked for.
const GAHALLA_ROOT = process.env['GAHALLA_CHECKOUT']
  ? resolve(process.env['GAHALLA_CHECKOUT'])
  : here('../../../GahallaGameEngine');
const GAHALLA_VIEW = resolve(GAHALLA_ROOT, 'packages/boot/src/lab/LabVoxelView.ts');
const gahalla = existsSync(GAHALLA_VIEW);
const gahallaAliases = gahalla
  ? [
      { find: /^@gahalla\/lab-voxel-view$/, replacement: GAHALLA_VIEW },
      // `/3d` before the bare id, or the bare alias swallows it.
      { find: /^@gahalla\/engine\/3d$/, replacement: resolve(GAHALLA_ROOT, 'engine/src/render3d/index.ts') },
      { find: /^@gahalla\/engine$/, replacement: resolve(GAHALLA_ROOT, 'engine/src/index.ts') },
    ]
  : [{ find: /^@gahalla\/lab-voxel-view$/, replacement: here('src/renderer/voxel/gahallaAbsent.ts') }];

export default defineConfig({
  main: {
    // Bundle the engine into main (it's pure TS) so the LLM backend is
    // available without runtime workspace resolution.
    plugins: [externalizeDepsPlugin({ exclude: ['@yggdrasil/engine'] })],
    resolve: { alias: { '@yggdrasil/engine': ENGINE_INDEX } },
    build: {
      outDir: 'out/main',
      rollupOptions: { input: { index: resolve(here('.'), 'src/main/index.ts') } },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      rollupOptions: { input: { index: resolve(here('.'), 'src/preload/index.ts') } },
    },
  },
  renderer: {
    root: resolve(here('.'), 'src/renderer'),
    plugins: [react()],
    resolve: {
      alias: [...gahallaAliases, { find: '@yggdrasil/engine', replacement: ENGINE_INDEX }],
    },
    server: { fs: { allow: gahalla ? [REPO_ROOT, GAHALLA_ROOT] : [REPO_ROOT] } },
    // The sim worker is a module worker (`new Worker(url, { type: 'module' })`),
    // so its own bundle has to be ES too. This is what keeps the engine out of
    // the UI chunk: the worker build pulls it in, the page build does not.
    worker: {
      format: 'es',
      rollupOptions: { output: { entryFileNames: 'assets/[name]-[hash].js', chunkFileNames: 'assets/[name]-[hash].js' } },
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: { input: { index: resolve(here('.'), 'src/renderer/index.html') } },
    },
  },
});
