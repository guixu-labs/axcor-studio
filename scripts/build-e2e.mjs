import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const desktop = process.argv.includes('--collaboration-desktop');
const output = desktop ? '.runtime/desktop-build/app' : 'dist/e2e';
mkdirSync(path.join(output, 'build'), { recursive: true });
await build({
  entryPoints: [desktop ? 'examples/collaboration/studio.ts' : 'src/main.ts'],
  outfile: path.join(output, 'build/main.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  define: {
    AXCOR_E2E_BUILD: String(!desktop),
    AXCOR_COLLABORATION_DESKTOP: String(desktop),
    MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined',
    MAIN_WINDOW_VITE_NAME: '"main_window"',
  },
  plugins: [
    {
      name: 'remote-script-source',
      setup(builder) {
        builder.onResolve({ filter: /\/remote\/(?:axcor-workspace-helper|[^/]+\.(?:py|sh))\?raw$/ }, args => ({
          path: path.resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: 'remote-script',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'remote-script' }, async args => ({
          contents: await readFile(args.path),
          loader: 'text',
        }));
      },
    },
    {
      name: 'fixture-service-ports',
      setup(builder) {
        if (desktop) return;
        // Give parallel Electron tests isolated ports in the test bundle only.
        builder.onLoad({ filter: /[\\/]localServicePorts\.ts$/ }, () => ({
          contents: `
          const argument = prefix => process.argv.find(value => value.startsWith(prefix)).slice(prefix.length);
          export const DEFAULT_EXECUTION_BACKEND_PORT = argument('--fixture-controller-port=');
          export const DEFAULT_INSIGHT_PORT = Number(argument('--fixture-insight-port='));
        `,
        }));
      },
    },
  ],
});
await build({
  entryPoints: ['src/preload.ts'],
  outfile: path.join(output, 'build/preload.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
execFileSync(
  process.execPath,
  [
    // Transforming the renderer exceeds the 2 GiB default heap on macOS CI.
    '--max-old-space-size=4096',
    'node_modules/vite/bin/vite.js',
    'build',
    '--config',
    'vite.renderer.config.ts',
    ...(desktop ? ['--mode', 'collaboration-desktop'] : []),
    '--emptyOutDir',
    '--outDir',
    path.resolve(output, 'renderer/main_window'),
  ],
  { stdio: 'inherit' },
);
