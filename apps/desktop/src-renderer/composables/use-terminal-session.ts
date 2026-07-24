import { ref, type Ref } from 'vue';

import type { SessionApi } from '../../src-shared/persistence-contract';
import type {
  TerminalApi,
  TerminalCommandError,
  TerminalRun
} from '../../src-shared/terminal-contract';

export type TerminalSessionStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed';

export interface TerminalSession {
  status: Ref<TerminalSessionStatus>;
  run: Ref<TerminalRun | null>;
  error: Ref<TerminalCommandError | null>;
  exitCode: Ref<number | null>;
  startForSession(
    sessionId: string,
    cols: number,
    rows: number
  ): Promise<void>;
  write(data: string): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  stopForSession(sessionId: string): Promise<void>;
  /** Return the pane to idle without touching persistence (session switch / new tab). */
  resetToIdle(): void;
  fail(failure: TerminalCommandError): void;
  clearError(): void;
  dispose(): void;
}

export function useTerminalSession(
  api: TerminalApi,
  sessionApi: SessionApi,
  onOutput: (data: string) => void = () => undefined
): TerminalSession {
  const status = ref<TerminalSessionStatus>('idle');
  const run = ref<TerminalRun | null>(null);
  const error = ref<TerminalCommandError | null>(null);
  const exitCode = ref<number | null>(null);
  const exitedRunIds = new Set<string>();
  let disposed = false;

  const unsubscribeData = api.onData((event) => {
    if (
      disposed ||
      (run.value !== null && event.runId !== run.value.runId) ||
      (run.value === null && status.value !== 'starting')
    ) {
      return;
    }
    onOutput(event.data);
  });
  const unsubscribeExit = api.onExit((event) => {
    exitedRunIds.add(event.runId);
    if (
      disposed ||
      (run.value !== null && event.runId !== run.value.runId)
    ) {
      return;
    }
    run.value = null;
    exitCode.value = event.exitCode;
    status.value = 'exited';
  });

  async function startForSession(
    sessionId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    assertStatus(['idle', 'exited', 'failed'], 'start');
    status.value = 'starting';
    error.value = null;
    exitCode.value = null;

    try {
      const result = await sessionApi.start({
        sessionId,
        cols,
        rows
      });
      if (!result.ok) {
        recordFailure({
          code: mapSessionErrorCode(result.error.code),
          message: result.error.message
        });
        return;
      }

      if (exitedRunIds.delete(result.value.runId)) {
        run.value = null;
        status.value = 'exited';
        return;
      }
      run.value = {
        runId: result.value.runId,
        pid: result.value.pid
      };
      status.value = 'running';
    } catch (cause) {
      recordFailure(toRendererError('start', cause));
    }
  }

  async function write(data: string): Promise<void> {
    const activeRun = requireActiveRun('write');
    try {
      const result = await api.write({
        runId: activeRun.runId,
        data
      });
      if (!result.ok) {
        recordFailure(result.error);
      }
    } catch (cause) {
      recordFailure(toRendererError('write', cause));
    }
  }

  async function resize(cols: number, rows: number): Promise<void> {
    const activeRun = requireActiveRun('resize');
    try {
      const result = await api.resize({
        runId: activeRun.runId,
        cols,
        rows
      });
      if (!result.ok) {
        recordFailure(result.error);
      }
    } catch (cause) {
      recordFailure(toRendererError('resize', cause));
    }
  }

  async function stopForSession(sessionId: string): Promise<void> {
    if (status.value !== 'running' && status.value !== 'starting') {
      throw new Error(
        `Cannot stop terminal while status is ${status.value}`
      );
    }
    status.value = 'stopping';
    try {
      const result = await sessionApi.stop({ sessionId });
      if (!result.ok) {
        recordFailure({
          code: mapSessionErrorCode(result.error.code),
          message: result.error.message
        });
        return;
      }
      run.value = null;
      status.value = 'exited';
    } catch (cause) {
      recordFailure(toRendererError('stop', cause));
    }
  }

  function fail(failure: TerminalCommandError): void {
    recordFailure(failure);
  }

  function resetToIdle(): void {
    if (
      status.value === 'running' ||
      status.value === 'starting' ||
      status.value === 'stopping'
    ) {
      throw new Error(
        `Cannot reset terminal to idle while status is ${status.value}`
      );
    }
    run.value = null;
    error.value = null;
    exitCode.value = null;
    status.value = 'idle';
  }

  function clearError(): void {
    error.value = null;
    if (status.value === 'failed') {
      status.value = 'idle';
    }
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    unsubscribeData();
    unsubscribeExit();
  }

  function requireActiveRun(operation: string): TerminalRun {
    if (run.value === null || status.value !== 'running') {
      throw new Error(
        `Cannot ${operation} terminal while status is ${status.value}`
      );
    }
    return run.value;
  }

  function assertStatus(
    allowed: TerminalSessionStatus[],
    operation: string
  ): void {
    if (!allowed.includes(status.value)) {
      throw new Error(
        `Cannot ${operation} terminal while status is ${status.value}`
      );
    }
  }

  function recordFailure(failure: TerminalCommandError): void {
    error.value = failure;
    status.value = 'failed';
  }

  return {
    status,
    run,
    error,
    exitCode,
    startForSession,
    write,
    resize,
    stopForSession,
    resetToIdle,
    fail,
    clearError,
    dispose
  };
}

function mapSessionErrorCode(
  code: string
): TerminalCommandError['code'] {
  const allowed: TerminalCommandError['code'][] = [
    'INVALID_REQUEST',
    'INVALID_DIMENSIONS',
    'INVALID_CWD',
    'UNKNOWN_SHELL_PROFILE',
    'SHELL_NOT_FOUND',
    'SHELL_LOOKUP_FAILED',
    'PROCESS_TREE_KILL_FAILED',
    'PROCESS_EXIT_TIMEOUT',
    'PTY_RESIZE_FAILED',
    'PTY_SPAWN_FAILED',
    'PTY_WRITE_FAILED',
    'UNKNOWN_RUN',
    'INTERNAL_ERROR'
  ];
  if ((allowed as string[]).includes(code)) {
    return code as TerminalCommandError['code'];
  }
  return 'INTERNAL_ERROR';
}

function toRendererError(
  operation: string,
  cause: unknown
): TerminalCommandError {
  return {
    code: 'INTERNAL_ERROR',
    message: `Terminal ${operation} transport failed: ${describeError(cause)}`
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
