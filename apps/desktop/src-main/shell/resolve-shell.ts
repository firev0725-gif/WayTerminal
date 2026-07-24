import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import {
  builtinShellProfiles,
  getBuiltinShellProfile,
  type BuiltinShellProfile,
  type ShellProfileId
} from './shell-profiles';

const execFileAsync = promisify(execFile);

export type ShellResolveErrorCode =
  | 'UNKNOWN_SHELL_PROFILE'
  | 'SHELL_NOT_FOUND'
  | 'SHELL_LOOKUP_FAILED'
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

export type ShellPathLookup = (executable: string) => Promise<string>;

export interface ResolveShellOptions {
  profileId: string;
  cwd?: string;
  defaultCwd: string;
  pathLookup?: ShellPathLookup;
  probeWslUbuntu?: () => Promise<void>;
}

export async function listShellProfileAvailability(
  options: {
    pathLookup?: ShellPathLookup;
    probeWslUbuntu?: () => Promise<void>;
    logSink?: StructuredLogSink;
    defaultCwd?: string;
  } = {}
): Promise<ShellProfileAvailability[]> {
  const results: ShellProfileAvailability[] = [];
  const defaultCwd = options.defaultCwd ?? process.cwd();
  const logSink = options.logSink;

  for (const profile of builtinShellProfiles) {
    try {
      await resolveShellLaunch({
        profileId: profile.id,
        defaultCwd,
        pathLookup: options.pathLookup,
        probeWslUbuntu: options.probeWslUbuntu
      });
      results.push({
        id: profile.id,
        name: profile.name,
        available: true
      });
    } catch (cause) {
      if (!isExpectedAvailabilityMiss(cause)) {
        logSink?.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'shell-resolve',
          event: 'shell.profile.probe.failed',
          runId: undefined,
          durationMs: undefined,
          context: {
            shellProfileId: profile.id,
            executable: profile.executable
          },
          error: serializeError(cause)
        });
        throw cause;
      }

      const detail =
        cause instanceof Error ? cause.message : String(cause);
      logSink?.write({
        timestamp: new Date().toISOString(),
        level: 'warn',
        component: 'shell-resolve',
        event: 'shell.profile.unavailable',
        runId: undefined,
        durationMs: undefined,
        context: {
          shellProfileId: profile.id,
          executable: profile.executable,
          code:
            cause instanceof ShellResolveError ? cause.code : 'UNKNOWN',
          detail
        },
        error: serializeError(cause)
      });
      results.push({
        id: profile.id,
        name: profile.name,
        available: false,
        detail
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

/**
 * Resolves an executable on PATH. Throws with a preserved cause:
 * - SHELL_NOT_FOUND when the binary is simply absent
 * - SHELL_LOOKUP_FAILED when where.exe/access itself fails
 */
export async function lookupExecutableOnPath(
  executable: string
): Promise<string> {
  if (path.isAbsolute(executable)) {
    try {
      await access(executable, constants.F_OK);
      return executable;
    } catch (cause) {
      if (isNotFoundFsError(cause)) {
        throw new ShellResolveError(
          'SHELL_NOT_FOUND',
          `Shell executable not found: ${executable}`,
          { cause }
        );
      }
      throw new ShellResolveError(
        'SHELL_LOOKUP_FAILED',
        `Failed to access shell executable ${executable}: ${describeError(cause)}`,
        { cause }
      );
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
    if (first === undefined) {
      throw new ShellResolveError(
        'SHELL_NOT_FOUND',
        `Shell executable not found on PATH: ${executable}`
      );
    }
    return first;
  } catch (cause) {
    if (cause instanceof ShellResolveError) {
      throw cause;
    }
    if (isWhereNotFoundExit(cause)) {
      throw new ShellResolveError(
        'SHELL_NOT_FOUND',
        `Shell executable not found on PATH: ${executable}`,
        { cause }
      );
    }
    throw new ShellResolveError(
      'SHELL_LOOKUP_FAILED',
      `Failed to resolve executable ${executable} via where.exe: ${describeError(cause)}`,
      { cause }
    );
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

function isExpectedAvailabilityMiss(cause: unknown): boolean {
  return (
    cause instanceof ShellResolveError &&
    (cause.code === 'SHELL_NOT_FOUND' ||
      cause.code === 'UNKNOWN_SHELL_PROFILE')
  );
}

function isWhereNotFoundExit(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code: unknown }).code === 1
  );
}

function isNotFoundFsError(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code: unknown }).code === 'ENOENT'
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
