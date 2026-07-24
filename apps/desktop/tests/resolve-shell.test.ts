import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  listShellProfileAvailability,
  lookupExecutableOnPath,
  resolveShellLaunch,
  ShellResolveError
} from '../src-main/shell/resolve-shell';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

describe('resolveShellLaunch', () => {
  test('rejects unknown shell profiles without fallback', async () => {
    await expect(
      resolveShellLaunch({
        profileId: 'zsh',
        defaultCwd: process.cwd()
      })
    ).rejects.toMatchObject({
      name: 'ShellResolveError',
      code: 'UNKNOWN_SHELL_PROFILE'
    } satisfies Partial<ShellResolveError>);
  });

  test('rejects missing executables with SHELL_NOT_FOUND', async () => {
    await expect(
      resolveShellLaunch({
        profileId: 'powershell-7',
        defaultCwd: process.cwd(),
        pathLookup: async () => {
          throw new ShellResolveError(
            'SHELL_NOT_FOUND',
            'Shell executable not found on PATH: pwsh.exe'
          );
        }
      })
    ).rejects.toMatchObject({
      code: 'SHELL_NOT_FOUND',
      message: expect.stringContaining('pwsh.exe')
    });
  });

  test('propagates SHELL_LOOKUP_FAILED with the original cause', async () => {
    const root = new Error('where.exe access denied');
    await expect(
      resolveShellLaunch({
        profileId: 'powershell-7',
        defaultCwd: process.cwd(),
        pathLookup: async () => {
          throw new ShellResolveError(
            'SHELL_LOOKUP_FAILED',
            'Failed to resolve executable pwsh.exe via where.exe: where.exe access denied',
            { cause: root }
          );
        }
      })
    ).rejects.toMatchObject({
      code: 'SHELL_LOOKUP_FAILED',
      message: expect.stringContaining('where.exe access denied'),
      cause: root
    });
  });

  test('rejects invalid working directories', async () => {
    await expect(
      resolveShellLaunch({
        profileId: 'cmd',
        cwd: 'C:\\wayterminal-missing-cwd-path',
        defaultCwd: process.cwd(),
        pathLookup: async () => 'C:\\Windows\\System32\\cmd.exe'
      })
    ).rejects.toMatchObject({
      code: 'INVALID_CWD'
    });
  });

  test('resolves a known profile to an executable path and args', async () => {
    const launch = await resolveShellLaunch({
      profileId: 'cmd',
      defaultCwd: process.cwd(),
      pathLookup: async (executable) => {
        if (executable !== 'cmd.exe') {
          throw new ShellResolveError(
            'SHELL_NOT_FOUND',
            `Shell executable not found on PATH: ${executable}`
          );
        }
        return 'C:\\Windows\\System32\\cmd.exe';
      }
    });

    expect(launch).toMatchObject({
      executablePath: 'C:\\Windows\\System32\\cmd.exe',
      args: [],
      cwd: path.resolve(process.cwd()),
      profile: {
        id: 'cmd',
        name: 'Command Prompt'
      }
    });
  });

  test('probes WSL Ubuntu and fails without silent distro fallback', async () => {
    await expect(
      resolveShellLaunch({
        profileId: 'wsl-ubuntu',
        defaultCwd: process.cwd(),
        pathLookup: async () => 'C:\\Windows\\System32\\wsl.exe',
        probeWslUbuntu: async () => {
          throw new Error('Ubuntu is not installed');
        }
      })
    ).rejects.toMatchObject({
      code: 'SHELL_NOT_FOUND',
      message: expect.stringContaining('Ubuntu')
    });
  });
});

describe('listShellProfileAvailability', () => {
  test('marks expected misses unavailable with detail and structured warn logs', async () => {
    const logs: StructuredLogEntry[] = [];
    const profiles = await listShellProfileAvailability({
      defaultCwd: process.cwd(),
      pathLookup: async (executable) => {
        throw new ShellResolveError(
          'SHELL_NOT_FOUND',
          `Shell executable not found on PATH: ${executable}`
        );
      },
      logSink: {
        write: (entry) => {
          logs.push(entry);
        }
      }
    });

    expect(profiles.every((profile) => profile.available === false)).toBe(
      true
    );
    expect(profiles[0]?.detail).toContain('pwsh.exe');
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'warn',
          component: 'shell-resolve',
          event: 'shell.profile.unavailable',
          context: expect.objectContaining({
            shellProfileId: 'powershell-7',
            code: 'SHELL_NOT_FOUND'
          })
        })
      ])
    );
  });

  test('rethrows unexpected lookup failures instead of masking them as unavailable', async () => {
    const logs: StructuredLogEntry[] = [];
    await expect(
      listShellProfileAvailability({
        defaultCwd: process.cwd(),
        pathLookup: async () => {
          throw new ShellResolveError(
            'SHELL_LOOKUP_FAILED',
            'Failed to resolve executable pwsh.exe via where.exe: EACCES',
            { cause: new Error('EACCES') }
          );
        },
        logSink: {
          write: (entry) => {
            logs.push(entry);
          }
        }
      })
    ).rejects.toMatchObject({
      code: 'SHELL_LOOKUP_FAILED'
    });
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          event: 'shell.profile.probe.failed'
        })
      ])
    );
  });
});

describe('lookupExecutableOnPath', () => {
  test('reports absolute missing paths as SHELL_NOT_FOUND with cause', async () => {
    await expect(
      lookupExecutableOnPath(
        'C:\\wayterminal-definitely-missing-shell.exe'
      )
    ).rejects.toMatchObject({
      code: 'SHELL_NOT_FOUND',
      message: expect.stringContaining(
        'wayterminal-definitely-missing-shell.exe'
      )
    });
  });
});
