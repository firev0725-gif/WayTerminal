import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { resolveShellLaunch } from '../src-main/shell/resolve-shell';
import type { ShellResolveError } from '../src-main/shell/resolve-shell';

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
        pathLookup: async () => undefined
      })
    ).rejects.toMatchObject({
      code: 'SHELL_NOT_FOUND',
      message: expect.stringContaining('pwsh.exe')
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
      pathLookup: async (executable) =>
        executable === 'cmd.exe' ? 'C:\\Windows\\System32\\cmd.exe' : undefined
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
