import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  getBuiltinShellProfile,
  type BuiltinShellProfile,
  type ShellProfileId
} from './shell-profiles';

const execFileAsync = promisify(execFile);

export type ShellResolveErrorCode =
  | 'UNKNOWN_SHELL_PROFILE'
  | 'SHELL_NOT_FOUND'
  | 'INVALID_CWD';

export class ShellResolveError extends Error {
  constructor(
    readonly code: ShellResolveErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ShellResolveError';
  }
}

export interface ResolvedShellLaunch {
  profile: BuiltinShellProfile;
  executablePath: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface ShellProfileAvailability {
  id: ShellProfileId;
  name: string;
  available: boolean;
  detail?: string;
}

export interface ResolveShellOptions {
  profileId: string;
  cwd?: string;
  defaultCwd: string;
  pathLookup?: (executable: string) => Promise<string | undefined>;
  probeWslUbuntu?: () => Promise<void>;
}

export async function listShellProfileAvailability(
  options: {
    pathLookup?: (executable: string) => Promise<string | undefined>;
    probeWslUbuntu?: () => Promise<void>;
  } = {}
): Promise<ShellProfileAvailability[]> {
  const results: ShellProfileAvailability[] = [];
  for (const profile of [
    'powershell-7',
    'windows-powershell',
    'cmd',
    'wsl-ubuntu'
  ] as const) {
    try {
      await resolveShellLaunch({
        profileId: profile,
        defaultCwd: process.cwd(),
        pathLookup: options.pathLookup,
        probeWslUbuntu: options.probeWslUbuntu
      });
      const builtin = getBuiltinShellProfile(profile);
      results.push({
        id: profile,
        name: builtin?.name ?? profile,
        available: true
      });
    } catch (cause) {
      const builtin = getBuiltinShellProfile(profile);
      results.push({
        id: profile,
        name: builtin?.name ?? profile,
        available: false,
        detail:
          cause instanceof Error ? cause.message : String(cause)
      });
    }
  }
  return results;
}

export async function resolveShellLaunch(
  options: ResolveShellOptions
): Promise<ResolvedShellLaunch> {
  const profile = getBuiltinShellProfile(options.profileId);
  if (profile === undefined) {
    throw new ShellResolveError(
      'UNKNOWN_SHELL_PROFILE',
      `Unknown shell profile: ${options.profileId}`
    );
  }

  const cwd = await resolveWorkingDirectory(
    options.cwd,
    options.defaultCwd
  );
  const pathLookup = options.pathLookup ?? lookupExecutableOnPath;
  const executablePath = await pathLookup(profile.executable);
  if (executablePath === undefined) {
    throw new ShellResolveError(
      'SHELL_NOT_FOUND',
      `Shell executable not found for profile "${profile.id}": ${profile.executable}`
    );
  }

  if (profile.id === 'wsl-ubuntu') {
    const probe = options.probeWslUbuntu ?? probeUbuntuDistribution;
    try {
      await probe();
    } catch (cause) {
      throw new ShellResolveError(
        'SHELL_NOT_FOUND',
        `WSL Ubuntu distribution is not available for profile "wsl-ubuntu": ${describeError(cause)}`,
        { cause }
      );
    }
  }

  return {
    profile,
    executablePath,
    args: [...profile.args],
    cwd,
    env: profile.environment
  };
}

async function resolveWorkingDirectory(
  requestedCwd: string | undefined,
  defaultCwd: string
): Promise<string> {
  const candidate = requestedCwd ?? defaultCwd;
  try {
    const info = await stat(candidate);
    if (!info.isDirectory()) {
      throw new ShellResolveError(
        'INVALID_CWD',
        `Working directory is not a directory: ${candidate}`
      );
    }
    return path.resolve(candidate);
  } catch (cause) {
    if (cause instanceof ShellResolveError) {
      throw cause;
    }
    throw new ShellResolveError(
      'INVALID_CWD',
      `Working directory is missing or inaccessible: ${candidate}`,
      { cause }
    );
  }
}

export async function lookupExecutableOnPath(
  executable: string
): Promise<string | undefined> {
  if (path.isAbsolute(executable)) {
    try {
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      try {
        await access(executable, constants.F_OK);
        return executable;
      } catch {
        return undefined;
      }
    }
  }

  try {
    const { stdout } = await execFileAsync('where.exe', [executable], {
      windowsHide: true,
      maxBuffer: 1024 * 1024
    });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return first;
  } catch {
    return undefined;
  }
}

export async function probeUbuntuDistribution(): Promise<void> {
  await execFileAsync(
    'wsl.exe',
    ['-d', 'Ubuntu', '--', '/bin/true'],
    {
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 1024 * 1024
    }
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
