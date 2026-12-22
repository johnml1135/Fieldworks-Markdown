import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@vscode/test-cli';

const userDataDir = mkdtempSync(join(tmpdir(), 'fwmd-vscode-user-'));
const extensionsDir = mkdtempSync(join(tmpdir(), 'fwmd-vscode-ext-'));

export default defineConfig({
  files: 'dist/test/*.test.cjs',
  version: 'stable',
  workspaceFolder: './test/workspace',
  launchArgs: [
    '--disable-extensions',
    '--enable-proposed-api',
    `--user-data-dir=${userDataDir}`,
    `--extensions-dir=${extensionsDir}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    // The undo smoke test sends real key presses through this.
    '--remote-debugging-port=9333',
    ...(process.env.WAYLAND_DISPLAY && !process.env.DISPLAY
      ? ['--ozone-platform=wayland', '--enable-features=UseOzonePlatform']
      : []),
  ],
  mocha: {
    ui: 'tdd',
    timeout: 30_000,
  },
});
