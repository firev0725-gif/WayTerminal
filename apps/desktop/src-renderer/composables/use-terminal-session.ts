import { ref, type Ref } from 'vue';

import type {
  ShellProfileId,
  TerminalApi,
  TerminalCommandError,
  TerminalRun
} from '../../src-shared/terminal-contract';
import { DEFAULT_SHELL_PROFILE_ID } from '../../src-shared/shell-profiles';

export type TerminalSessionStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed';

export interface TerminalStartOptions {
  shellProfileId?: ShellProfileId | string;
  cwd?: string;
}

export interface TerminalSession {
  status: Ref<TerminalSessionStatus>;
  run: Ref<TerminalRun | null>;
  error: Ref<TerminalCommandError | null>;
  exitCode: Ref<number | null>;
  start(
    cols: number,
    rows: number,
    options?: TerminalStartOptions
  ): Promise<void>;
  write(data: string): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  stop(): Promise<void>;
  fail(failure: TerminalCommandError): void;
  clearError(): void;
  dispose(): void;
}

export function useTerminalSession(
  api: TerminalApi,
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

  async function start(
    cols: number,
    rows: number,
    options: TerminalStartOptions = {}
  ): Promise<void> {
    assertStatus(['idle', 'exited', 'failed'], 'start');
    status.value = 'starting';
    error.value = null;
    exitCode.value = null;

    try {
      const result = await api.start({
        cols,
        rows,
        shellProfileId: options.shellProfileId ?? DEFAULT_SHELL_PROFILE_ID,
        cwd: options.cwd
      });
      if (!result.ok) {
        recordFailure(result.error);
        return;
      }

      if (exitedRunIds.delete(result.value.runId)) {
        run.value = null;
        status.value = 'exited';
        return;
      }
      run.value = result.value;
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

  async function stop(): Promise<void> {
    const activeRun = requireActiveRun('stop');
    status.value = 'stopping';
    try {
      const result = await api.stop({
        runId: activeRun.runId
      });
      if (!result.ok) {
        recordFailure(result.error);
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
    start,
    write,
    resize,
    stop,
    fail,
    clearError,
    dispose
  };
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
