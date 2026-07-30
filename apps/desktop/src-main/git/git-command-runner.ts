import { execFile } from 'node:child_process';

import {
  consoleStructuredLogSink,
  type StructuredLogSink
} from '../observability/structured-logger';
import type { GitWorkbenchErrorCode } from '../../src-shared/git-workbench-contract';

/**
 * Read-only queries are quick; `git commit` runs the user's own hooks, which
 * can legitimately take much longer, so the caller sets its own budget.
 */
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1_024 * 1_024;

/**
 * Prepended to every invocation.
 *
 * `core.quotepath=false` keeps non-ASCII paths as raw UTF-8 instead of octal
 * escapes. `--no-optional-locks` stops read-only queries from taking
 * `index.lock` — an Agent is running inside this very Workspace, so competing
 * for the index would make status fail for no reason.
 *
 * Passed as `-c` overrides rather than written anywhere: WayTerminal must never
 * modify the user's Git configuration.
 */
const FIXED_GIT_ARGS: readonly string[] = [
  '-c',
  'core.quotepath=false',
  '--no-optional-locks',
  // `--` stops option parsing but does not disable Git's `:(glob)` pathspec
  // magic. Renderer paths are exact file identities, so enforce literal
  // interpretation once at the process boundary.
  '--literal-pathspecs'
];

export interface GitCommandRequest {
  /** Absolute, already canonicalised working directory. */
  cwd: string;
  args: readonly string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
  /**
   * Allows Git's documented `diff --no-index` "differences found" exit 1.
   * The runner also verifies the complete argument shape, so another command
   * cannot opt itself into non-zero success by setting this flag.
   */
  acceptNoIndexDifferences?: true;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
}

export class GitCommandError extends Error {
  constructor(
    readonly code: GitWorkbenchErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'GitCommandError';
  }
}

export interface GitCommandRunner {
  run(request: GitCommandRequest): Promise<GitCommandResult>;
}

interface ExecFileFailure {
  code?: number | string;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
}

interface RawExecResult {
  stdout: Buffer;
  stderr: Buffer;
  error: (Error & ExecFileFailure) | null;
}

export type GitExecFile = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeout: number;
    maxBuffer: number;
    windowsHide: boolean;
  }
) => Promise<RawExecResult>;

interface GitCommandRunnerOptions {
  gitPath?: string;
  execFileImpl?: GitExecFile;
  logSink?: StructuredLogSink;
}

/**
 * The only place in WayTerminal that executes git.
 *
 * Always `execFile` with an argument array — never a shell string, so a path or
 * branch name can never be reinterpreted as shell syntax. Never a PTY either: a
 * Git query is not a Run, so it must not enter Run ownership, the live-Run
 * count, or the shutdown gate, and no state may be inferred from terminal text.
 *
 * Any non-zero exit is a typed failure unless the caller requests the
 * no-index policy and the complete argument shape matches one of the two
 * approved invocations. `git diff --no-index` reports "differences found" as
 * 1, while commands such as `git commit` still fail on every non-zero code.
 */
export function createGitCommandRunner(
  options: GitCommandRunnerOptions = {}
): GitCommandRunner {
  const gitPath = options.gitPath ?? 'git';
  const exec = options.execFileImpl ?? nodeExecFile;
  const logSink = options.logSink ?? consoleStructuredLogSink;

  return {
    async run(request) {
      const startedAt = performance.now();
      const timeout = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const maxBuffer =
        request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

      const result = await exec(
        gitPath,
        [...FIXED_GIT_ARGS, ...request.args],
        {
          cwd: request.cwd,
          env: gitEnvironment(),
          timeout,
          maxBuffer,
          windowsHide: true
        }
      );

      const stderr = result.stderr.toString('utf8');
      const acceptedDataExitCode =
        result.error !== null &&
        result.error.code === 1 &&
        result.error.killed !== true &&
        typeof result.error.signal !== 'string' &&
        request.acceptNoIndexDifferences === true &&
        isApprovedNoIndexDiff(request.args);
      if (result.error !== null && !acceptedDataExitCode) {
        const error = mapExecFailure(
          result.error,
          stderr,
          timeout,
          maxBuffer
        );
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'git-workbench',
          event: 'git.command.failed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            subcommand: request.args[0] ?? 'unknown',
            argumentCount: request.args.length,
            exitCode:
              typeof result.error.code === 'number'
                ? result.error.code
                : null,
            code: error.code
          },
          error: {
            name: error.name,
            message: `Git command failed with ${error.code}`,
            stack: undefined,
            cause: undefined
          }
        });
        throw error;
      }
      const exitCode =
        result.error !== null &&
        typeof result.error.code === 'number'
          ? result.error.code
          : 0;
      logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'git-workbench',
        event: 'git.command.succeeded',
        runId: undefined,
        durationMs: performance.now() - startedAt,
        context: {
          subcommand: request.args[0] ?? 'unknown',
          argumentCount: request.args.length,
          exitCode
        },
        error: undefined
      });
      return { stdout: result.stdout.toString('utf8'), stderr };
    }
  };
}

function isApprovedNoIndexDiff(args: readonly string[]): boolean {
  if (
    args.length !== 7 ||
    args[0] !== 'diff' ||
    args[1] !== '--no-index' ||
    args[4] !== '--' ||
    args[5] !== '/dev/null' ||
    args[6]?.length === 0
  ) {
    return false;
  }
  return (
    (args[2] === '--numstat' && args[3] === '-z') ||
    (args[2] === '--unified=3' && args[3] === '--no-color')
  );
}

/**
 * `GIT_OPTIONAL_LOCKS=0` backs up the `--no-optional-locks` flag for git
 * versions that only honour the variable. `GIT_TERMINAL_PROMPT=0` turns a
 * credential prompt into a visible failure instead of a hung child process with
 * no terminal attached to answer it.
 *
 * The locale is deliberately left alone: everything parsed here is
 * locale-independent machine output (`--porcelain=v2`, `--numstat`), so forcing
 * `LC_ALL=C` would only rewrite the git error text the user reads.
 */
function gitEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0'
  };
}

function mapExecFailure(
  error: Error & ExecFileFailure,
  stderr: string,
  timeoutMs: number,
  maxBuffer: number
): GitCommandError {
  if (error.code === 'ENOENT') {
    return new GitCommandError(
      'GIT_NOT_FOUND',
      'git was not found on PATH',
      { cause: error }
    );
  }
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return new GitCommandError(
      'OUTPUT_TOO_LARGE',
      `git produced more than ${maxBuffer} bytes of output`,
      { cause: error }
    );
  }
  // A timed-out child is killed by signal; a plain non-zero exit reports a
  // numeric `code` with no signal. Test for a signal string rather than
  // `!== null`, because an absent field would otherwise read as a kill.
  if (error.killed === true || typeof error.signal === 'string') {
    return new GitCommandError(
      'GIT_TIMEOUT',
      `git did not finish within ${timeoutMs}ms`,
      { cause: error }
    );
  }
  return new GitCommandError(
    'GIT_COMMAND_FAILED',
    describeFailure(error, stderr),
    { cause: error }
  );
}

function describeFailure(
  error: Error & ExecFileFailure,
  stderr: string
): string {
  const trimmed = stderr.trim();
  const exitCode =
    typeof error.code === 'number' ? error.code : 'unknown';
  return trimmed.length > 0
    ? `git exited with ${exitCode}: ${trimmed}`
    : `git exited with ${exitCode}: ${error.message}`;
}

const nodeExecFile: GitExecFile = (file, args, options) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { ...options, encoding: 'buffer' },
      (error, stdout, stderr) => {
        resolve({
          stdout,
          stderr,
          error: error as (Error & ExecFileFailure) | null
        });
      }
    );
  });
