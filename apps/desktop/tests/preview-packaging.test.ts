import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import rootPackage from '../../../package.json';
import desktopPackage from '../package.json';

const builderConfiguration = readFileSync(
  new URL('../electron-builder.yml', import.meta.url),
  'utf8'
);
const nativePreflight = readFileSync(
  new URL(
    '../scripts/verify-native-prebuilds.mjs',
    import.meta.url
  ),
  'utf8'
);

describe('Preview packaging contract', () => {
  test('keeps root and desktop Preview versions aligned', () => {
    expect(rootPackage.version).toBe('0.1.0-preview.1');
    expect(desktopPackage.version).toBe(rootPackage.version);
    expect(desktopPackage.productName).toBe('WayTerminal');
  });

  test('builds only the declared Windows x64 NSIS target', () => {
    expect(builderConfiguration).toContain(
      'appId: com.wayterminal.desktop'
    );
    expect(builderConfiguration).toMatch(
      /target:\s*\n\s+- target: nsis\s*\n\s+arch:\s*\n\s+- x64/u
    );
    expect(builderConfiguration).toContain(
      'artifactName: WayTerminal-${version}-${arch}-setup.${ext}'
    );
  });

  test('isolates native prebuilds from ASAR without local binary fallback', () => {
    expect(builderConfiguration).toContain('npmRebuild: false');
    expect(builderConfiguration).toContain(
      'node_modules/better-sqlite3/**/*'
    );
    expect(builderConfiguration).toContain(
      'node_modules/node-pty/**/*'
    );
    expect(
      desktopPackage.scripts['package:win']
    ).toContain('verify:native-prebuilds');
    expect(nativePreflight).toContain(
      "'prebuilds',\n    'win32-x64.node'"
    );
    expect(nativePreflight).toContain(
      "'prebuilds',\n    'win32-x64',"
    );
    expect(nativePreflight).not.toContain('build/Release');
  });

  test('keeps user data on uninstall and includes a product icon', () => {
    expect(builderConfiguration).toContain(
      'deleteAppDataOnUninstall: false'
    );
    expect(
      readFileSync(
        new URL('../build/icon.svg', import.meta.url),
        'utf8'
      )
    ).toContain('Phosphor TerminalWindow');
  });
});
