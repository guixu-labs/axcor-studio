import { execFileSync } from 'node:child_process';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { VitePlugin } from '@electron-forge/plugin-vite';

const bundle = process.platform === 'darwin' && process.arch === 'arm64';
const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    extraResource: ['LICENSE', ...(bundle ? ['.runtime/services.tar.gz', '.runtime/services.sha256'] : [])],
    osxSign: {
      identity: '-',
      identityValidation: false,
      preAutoEntitlements: false,
      // Ad-hoc identities have no Team ID for hardened runtime library validation.
      optionsForFile: () => ({ hardenedRuntime: false }),
    },
  },
  hooks: {
    prePackage: async (_, platform, arch) => {
      if (bundle || (platform === 'darwin' && arch === 'arm64')) {
        if (!bundle || platform !== process.platform || arch !== process.arch) {
          throw new Error('Build bundled services on the target macOS arm64 host');
        }
        execFileSync('bash', ['scripts/bundle-runtime.sh'], { stdio: 'inherit' });
      }
    },
  },
  rebuildConfig: {},
  makers: [
    { name: '@electron-forge/maker-squirrel', config: { setupExe: 'axcor-studio-setup.exe' } },
    { name: '@electron-forge/maker-zip', platforms: ['darwin', 'linux', 'win32'], config: {} },
    { name: '@electron-forge/maker-deb', config: {} },
    { name: '@electron-forge/maker-rpm', config: {} },
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main.ts', config: 'vite.main.config.ts' },
        { entry: 'src/preload.ts', config: 'vite.preload.config.ts' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.ts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
