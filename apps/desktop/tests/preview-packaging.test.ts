import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
  type SpawnSyncReturns
} from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
const electronValidation = readFileSync(
  new URL(
    '../scripts/validate-wp45-electron.mjs',
    import.meta.url
  ),
  'utf8'
);
const installerValidation = readFileSync(
  new URL(
    '../scripts/validate-preview-installer.mjs',
    import.meta.url
  ),
  'utf8'
);
const artifactWaitScript = fileURLToPath(
  new URL(
    '../scripts/wait-for-preview-artifacts.mjs',
    import.meta.url
  )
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

  test('fails validation when Electron or Session cleanup is incomplete', () => {
    expect(electronValidation).not.toContain(
      'catch(() => undefined)'
    );
    expect(electronValidation).toContain(
      'await cleanupValidation();'
    );
    expect(electronValidation.indexOf('await cleanupValidation();')).toBeLessThan(
      electronValidation.indexOf("report.status = 'passed'")
    );
    expect(electronValidation).toContain(
      'required forced process-tree cleanup'
    );
    expect(electronValidation).toContain(
      'gracefulExit.code !== 0'
    );
    expect(electronValidation).toContain(
      'gracefulExit.signal !== null'
    );
    expect(electronValidation).toContain(
      'verifyPackagedProcessTreeReleased();'
    );
    expect(electronValidation).toContain(
      "'wait-for-preview-artifacts.mjs'"
    );
  });

  test('derives the installer artifact path from the package version', () => {
    expect(installerValidation).toContain(
      '`WayTerminal-${desktopPackage.version}-x64-setup.exe`'
    );
    expect(installerValidation).not.toContain(
      'WayTerminal-0.1.0-preview.1-x64-setup.exe'
    );
  });

  test.runIf(process.platform === 'win32')(
    'fails before packaging a locked artifact and succeeds after release',
    async () => {
      const directory = mkdtempSync(
        path.join(os.tmpdir(), 'wayterminal-artifact-lock-')
      );
      const artifactPath = path.join(directory, 'WayTerminal.exe');
      writeFileSync(artifactPath, 'preview-artifact', 'utf8');
      try {
        const locker = await startFileLocker(artifactPath);
        try {
          const locked = runArtifactWait(artifactPath, 150);
          expect(locked.status).toBe(1);
          const diagnostic = JSON.parse(locked.stderr.trim());
          expect(diagnostic).toMatchObject({
            level: 'error',
            component: 'preview-packaging',
            event: 'preview.artifact.locked',
            context: {
              artifactPath,
              timeoutMs: 150,
              code: 'PREVIEW_ARTIFACT_LOCKED',
              pids: []
            },
            error: {
              name: 'PreviewArtifactLockedError'
            }
          });
        } finally {
          locker.stdin.end();
          await waitForChildExit(locker);
        }

        const released = runArtifactWait(artifactPath, 500);
        expect(released.status).toBe(0);
        expect(released.stdout).toContain(
          '"event":"preview.artifact.replaceable"'
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }

    }
  );
});

function runArtifactWait(
  artifactPath: string,
  timeoutMs: number
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [artifactWaitScript], {
    encoding: 'utf8',
    env: {
      ...process.env,
      WAYTERMINAL_PREVIEW_ARTIFACT_PATH: artifactPath,
      WAYTERMINAL_PREVIEW_ARTIFACT_WAIT_MS: String(timeoutMs)
    },
    timeout: 10_000,
    windowsHide: true
  });
}

async function startFileLocker(
  artifactPath: string
): Promise<ChildProcessWithoutNullStreams> {
  const command = [
    '$stream = [System.IO.File]::Open(',
    '  $env:WAYTERMINAL_LOCK_TARGET,',
    '  [System.IO.FileMode]::Open,',
    '  [System.IO.FileAccess]::Read,',
    '  [System.IO.FileShare]::Read',
    ')',
    "[Console]::Out.WriteLine('LOCKED')",
    '[Console]::Out.Flush()',
    '[Console]::In.ReadLine() | Out-Null',
    '$stream.Dispose()'
  ].join('\n');
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    {
      env: {
        ...process.env,
        WAYTERMINAL_LOCK_TARGET: artifactPath
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  );
  await new Promise<void>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.includes('LOCKED')) {
        resolve();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      reject(
        new Error(
          `Artifact locker exited before acquiring the file (code=${code}, stderr=${stderr})`
        )
      );
    });
    child.once('error', reject);
  });
  return child;
}

async function waitForChildExit(
  child: ChildProcessWithoutNullStreams
): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve());
    child.once('error', reject);
  });
}
