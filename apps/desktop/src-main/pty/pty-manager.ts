import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { spawn } from 'node-pty';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';

const execFileAsync = promisify(execFile);
const PROCESS_EXIT_TIMEOUT_MS = 5_000;
const PROCESS_TREE_INSPECTION_TIMEOUT_MS = 5_000;
const DEFAULT_TERMINAL_ENVIRONMENT = {
  TERM: 'xterm-256color',
  COLORTERM: 'truecolor',
  TERM_PROGRAM: 'WayTerminal',
  // Grok's Windows fullscreen renderer owns an in-memory conversation view
  // but does not advertise mouse tracking through ConPTY. Its official
  // scrollback-native mode lets xterm own history and inherits the terminal
  // palette, which keeps both wheel input and light/dark themes coherent.
  // This is process-local; WayTerminal never writes the user's Grok config.
  GROK_SCREEN_MODE: 'minimal'
} as const;
const WINDOWS_PROCESS_TREE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$rootProcessId = [int]$env:WAYTERMINAL_PROCESS_TREE_ROOT_PID
$processRows = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
$pending = [System.Collections.Generic.Queue[int]]::new()
$known = [System.Collections.Generic.HashSet[int]]::new()
$pending.Enqueue($rootProcessId)
while ($pending.Count -gt 0) {
  $currentProcessId = $pending.Dequeue()
  if ($known.Add($currentProcessId)) {
    foreach ($processRow in $processRows) {
      if ([int]$processRow.ParentProcessId -eq $currentProcessId) {
        $pending.Enqueue([int]$processRow.ProcessId)
      }
    }
  }
}
[Console]::Out.Write((@($known) | Sort-Object | ConvertTo-Json -Compress))
`;

export interface StartPtyRequest {
  /** Optional stable id so persistence Run rows share the PTY id. */
  id?: string;
  executable: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env?: Record<string, string>;
}

export interface PtyRun {
  id: string;
  pid: number;
  unsubscribeData(): void;
  unsubscribeExit(): void;
}

export interface PtyExitEvent {
  runId: string;
  exitCode: number;
  signal: number | undefined;
}

export interface PtyShutdownRequest {
  reason: string;
  gracefulDeadlineMs: number;
}

export interface PtyRunShutdownReport {
  runId: string;
  rootPid: number;
  outcome: 'graceful' | 'forced';
  exitCode: number | null;
  signal: number | null;
  survivingPids: number[];
}

export interface PtyShutdownReport {
  reason: string;
  gracefulDeadlineMs: number;
  runs: PtyRunShutdownReport[];
}

export interface PtyProcessBoundary {
  readonly pid: number;
  onData(
    listener: (data: string) => void
  ): { dispose(): void };
  onExit(
    listener: (event: {
      exitCode: number;
      signal?: number;
    }) => void
  ): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface ProcessTreeAdapter {
  capture(rootPid: number): Promise<number[]>;
  forceTerminate(rootPid: number): Promise<void>;
  findAlive(pids: readonly number[]): Promise<number[]>;
}

export interface ShutdownDeadline {
  create(durationMs: number): {
    elapsed: Promise<void>;
    cancel(): void;
  };
}

export interface PtyManagerDependencies {
  spawnPty(request: StartPtyRequest): PtyProcessBoundary;
  processTrees: ProcessTreeAdapter;
  deadline: ShutdownDeadline;
}

export type PtyManagerErrorCode =
  | 'INVALID_DIMENSIONS'
  | 'PROCESS_TREE_KILL_FAILED'
  | 'PROCESS_EXIT_TIMEOUT'
  | 'PTY_RESIZE_FAILED'
  | 'PTY_SPAWN_FAILED'
  | 'PTY_WRITE_FAILED'
  | 'UNKNOWN_RUN';

export interface ProcessTreeFailure {
  runId: string;
  rootPid: number;
  survivingPids: number[];
}

export type PtyShutdownStage =
  | 'initial-capture'
  | 'grace-verification'
  | 'force-recapture'
  | 'force-terminate'
  | 'exit-wait'
  | 'final-verification'
  | 'retry-recapture'
  | 'retry-force-terminate'
  | 'retry-verification';

export interface PtyShutdownStageFailure {
  runId: string;
  rootPid: number;
  stage: PtyShutdownStage;
}

interface PtyManagerErrorOptions extends ErrorOptions {
  processTreeFailures?: readonly ProcessTreeFailure[];
  shutdownStageFailures?: readonly PtyShutdownStageFailure[];
}

export class PtyManagerError extends Error {
  readonly processTreeFailures: ProcessTreeFailure[];
  readonly shutdownStageFailures: PtyShutdownStageFailure[];

  constructor(
    readonly code: PtyManagerErrorCode,
    message: string,
    options: PtyManagerErrorOptions = {}
  ) {
    super(message, options);
    this.name = 'PtyManagerError';
    this.processTreeFailures =
      options.processTreeFailures?.map((failure) => ({
        ...failure,
        survivingPids: [...failure.survivingPids]
      })) ?? [];
    this.shutdownStageFailures =
      options.shutdownStageFailures?.map((failure) => ({
        ...failure
      })) ?? [];
  }
}

export type DataListener = (chunk: string) => void;
export type ExitListener = (event: PtyExitEvent) => void;

export interface StartPtyListeners {
  onData?: DataListener;
  onExit?: ExitListener;
}

interface ActivePty {
  process: PtyProcessBoundary;
  dataListeners: Set<DataListener>;
  exitListeners: Set<ExitListener>;
  exitPromise: Promise<void>;
  resolveExit: () => void;
  startedAt: number;
  exited: boolean;
  exitEvent: PtyExitEvent | undefined;
}

interface PendingProcessTreeCleanup {
  runId: string;
  rootPid: number;
  knownPids: number[];
  survivingPids: number[];
  activePty: ActivePty;
}

export class PtyManager {
  readonly #activePtys = new Map<string, ActivePty>();
  readonly #pendingProcessTrees = new Map<
    string,
    PendingProcessTreeCleanup
  >();
  readonly #spawnPty: PtyManagerDependencies['spawnPty'];
  readonly #processTrees: ProcessTreeAdapter;
  readonly #deadline: ShutdownDeadline;

  constructor(
    private readonly logSink: StructuredLogSink = consoleStructuredLogSink,
    dependencies: Partial<PtyManagerDependencies> = {}
  ) {
    this.#spawnPty = dependencies.spawnPty ?? spawnPty;
    this.#processTrees =
      dependencies.processTrees ?? systemProcessTrees;
    this.#deadline = dependencies.deadline ?? systemDeadline;
  }

  get activeRunCount(): number {
    return this.#activePtys.size;
  }

  /** Main-owned live PTY ids for full three-way Run reconciliation. */
  listActiveRunIds(): string[] {
    return [...this.#activePtys.keys()];
  }

  hasActiveRun(runId: string): boolean {
    return this.#activePtys.has(runId);
  }

  start(
    request: StartPtyRequest,
    listeners: StartPtyListeners = {}
  ): PtyRun {
    const id = request.id ?? randomUUID();
    const startedAt = performance.now();
    try {
      validateDimensions(request.cols, request.rows);
    } catch (cause) {
      this.#logFailure(
        'pty.start.failed',
        id,
        startedAt,
        {
          executable: request.executable,
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows
        },
        cause
      );
      throw cause;
    }

    const dataListeners = new Set<DataListener>(
      listeners.onData === undefined ? [] : [listeners.onData]
    );
    const exitListeners = new Set<ExitListener>(
      listeners.onExit === undefined ? [] : [listeners.onExit]
    );
    let resolveExit: () => void = () => undefined;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    let process: PtyProcessBoundary;
    try {
      process = this.#spawnPty(request);
    } catch (cause) {
      const error = new PtyManagerError(
        'PTY_SPAWN_FAILED',
        `Failed to start PTY executable ${request.executable} in ${request.cwd}: ${describeError(cause)}`,
        { cause }
      );
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'pty-manager',
        event: 'pty.start.failed',
        runId: id,
        durationMs: performance.now() - startedAt,
        context: {
          executable: request.executable,
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows
        },
        error: serializeError(error)
      });
      throw error;
    }

    const activePty: ActivePty = {
      process,
      dataListeners,
      exitListeners,
      exitPromise,
      resolveExit,
      startedAt,
      exited: false,
      exitEvent: undefined
    };

    this.#activePtys.set(id, activePty);
    process.onData((chunk) => {
      for (const listener of dataListeners) {
        try {
          listener(chunk);
        } catch (cause) {
          this.#logFailure(
            'pty.listener.failed',
            id,
            performance.now(),
            { listenerType: 'data' },
            cause
          );
        }
      }
    });

    process.onExit(({ exitCode, signal }) => {
      if (activePty.exited) {
        return;
      }
      activePty.exited = true;
      const event: PtyExitEvent = {
        runId: id,
        exitCode,
        signal
      };
      activePty.exitEvent = event;
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.exit.observed',
        runId: id,
        durationMs: performance.now() - activePty.startedAt,
        context: {
          pid: activePty.process.pid,
          exitCode,
          signal: signal ?? null
        },
        error: undefined
      });
      for (const listener of exitListeners) {
        try {
          listener(event);
        } catch (cause) {
          this.#logFailure(
            'pty.listener.failed',
            id,
            performance.now(),
            { listenerType: 'exit' },
            cause
          );
        }
      }
      this.#activePtys.delete(id);
      dataListeners.clear();
      exitListeners.clear();
      resolveExit();
    });

    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'pty-manager',
      event: 'pty.start.succeeded',
      runId: id,
      durationMs: performance.now() - startedAt,
      context: {
        executable: request.executable,
        cwd: request.cwd,
        cols: request.cols,
        rows: request.rows,
        term:
          request.env?.TERM ??
          DEFAULT_TERMINAL_ENVIRONMENT.TERM,
        colorTerm:
          request.env?.COLORTERM ??
          DEFAULT_TERMINAL_ENVIRONMENT.COLORTERM,
        termProgram:
          request.env?.TERM_PROGRAM ??
          DEFAULT_TERMINAL_ENVIRONMENT.TERM_PROGRAM,
        grokScreenMode:
          request.env?.GROK_SCREEN_MODE ??
          DEFAULT_TERMINAL_ENVIRONMENT.GROK_SCREEN_MODE,
        pid: process.pid
      },
      error: undefined
    });

    return {
      id,
      pid: process.pid,
      unsubscribeData: () => {
        if (listeners.onData !== undefined) {
          dataListeners.delete(listeners.onData);
        }
      },
      unsubscribeExit: () => {
        if (listeners.onExit !== undefined) {
          exitListeners.delete(listeners.onExit);
        }
      }
    };
  }

  write(runId: string, data: string): void {
    const startedAt = performance.now();
    try {
      this.#getActivePty(runId).process.write(data);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.write.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          byteLength: Buffer.byteLength(data, 'utf8')
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PTY_WRITE_FAILED',
              `Failed to write to PTY run ${runId}: ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.write.failed',
        runId,
        startedAt,
        {
          byteLength: Buffer.byteLength(data, 'utf8')
        },
        error
      );
      throw error;
    }
  }

  resize(runId: string, cols: number, rows: number): void {
    const startedAt = performance.now();
    try {
      validateDimensions(cols, rows);
      this.#getActivePty(runId).process.resize(cols, rows);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.resize.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          cols,
          rows
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PTY_RESIZE_FAILED',
              `Failed to resize PTY run ${runId} to ${cols}x${rows}: ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.resize.failed',
        runId,
        startedAt,
        {
          cols,
          rows
        },
        error
      );
      throw error;
    }
  }

  onData(runId: string, listener: DataListener): () => void {
    const { dataListeners } = this.#getActivePty(runId);
    dataListeners.add(listener);

    return () => {
      dataListeners.delete(listener);
    };
  }

  onExit(runId: string, listener: ExitListener): () => void {
    const { exitListeners } = this.#getActivePty(runId);
    exitListeners.add(listener);

    return () => {
      exitListeners.delete(listener);
    };
  }

  async shutdownAll(
    request: PtyShutdownRequest
  ): Promise<PtyShutdownReport> {
    const retriedRuns =
      this.#pendingProcessTrees.size === 0
        ? []
        : await this.#retryPendingProcessTreeCleanup(request);
    const runs = [...this.#activePtys.entries()].map(
      ([runId, activePty]) => ({
        runId,
        rootPid: activePty.process.pid,
        activePty
      })
    );
    if (runs.length === 0) {
      return {
        ...request,
        runs: retriedRuns
      };
    }

    const knownPidsByRunId = new Map<string, number[]>();
    await Promise.all(
      runs.map(async ({ runId, rootPid }) => {
        knownPidsByRunId.set(runId, [
          ...new Set([
            rootPid,
            ...(await this.#runShutdownStage(
              request,
              runId,
              rootPid,
              'initial-capture',
              async () =>
                await this.#processTrees.capture(rootPid)
            ))
          ])
        ]);
      })
    );

    const deadline = this.#deadline.create(
      request.gracefulDeadlineMs
    );
    try {
      for (const { runId, rootPid, activePty } of runs) {
        try {
          activePty.process.write('\u0003');
          this.logSink.write({
            timestamp: new Date().toISOString(),
            level: 'info',
            component: 'pty-manager',
            event: 'pty.shutdown.graceful_interrupt.sent',
            runId,
            durationMs: undefined,
            context: {
              reason: request.reason,
              rootPid,
              gracefulDeadlineMs: request.gracefulDeadlineMs
            },
            error: undefined
          });
        } catch (cause) {
          this.logSink.write({
            timestamp: new Date().toISOString(),
            level: 'error',
            component: 'pty-manager',
            event: 'pty.shutdown.graceful_interrupt.failed',
            runId,
            durationMs: undefined,
            context: {
              reason: request.reason,
              rootPid,
              gracefulDeadlineMs: request.gracefulDeadlineMs
            },
            error: serializeError(cause)
          });
        }
      }
      await Promise.race([
        Promise.all(runs.map(({ activePty }) => activePty.exitPromise)),
        deadline.elapsed
      ]);
    } finally {
      deadline.cancel();
    }

    const aliveAfterGraceByRunId = new Map<string, number[]>();
    let forcedRuns: typeof runs;
    const forcedRunIds = new Set<string>();
    const survivingPidsByRunId = new Map<string, number[]>();
    try {
      await Promise.all(
        runs.map(async ({ runId, rootPid }) => {
          const knownPids = knownPidsByRunId.get(runId);
          if (knownPids === undefined) {
            throw new PtyManagerError(
              'PROCESS_TREE_KILL_FAILED',
              `Run ${runId} has no process-tree snapshot`
            );
          }
          aliveAfterGraceByRunId.set(
            runId,
            await this.#runShutdownStage(
              request,
              runId,
              rootPid,
              'grace-verification',
              async () =>
                await this.#processTrees.findAlive(knownPids)
            )
          );
        })
      );
      forcedRuns = runs.filter(
        ({ runId }) =>
          (aliveAfterGraceByRunId.get(runId)?.length ?? 0) !==
          0
      );
      for (const { runId } of forcedRuns) {
        forcedRunIds.add(runId);
      }

      if (forcedRuns.length !== 0) {
        await Promise.all(
          forcedRuns.map(async ({ runId, rootPid }) => {
            const alivePids =
              aliveAfterGraceByRunId.get(runId) ?? [];
            const forceTargets = alivePids.includes(rootPid)
              ? [rootPid]
              : alivePids;
            const recaptured = await this.#runShutdownStage(
              request,
              runId,
              rootPid,
              'force-recapture',
              async () =>
                (
                  await Promise.all(
                    forceTargets.map(async (pid) =>
                      await this.#processTrees.capture(pid)
                    )
                  )
                ).flat()
            );
            const knownPids = [
              ...new Set([
                ...(knownPidsByRunId.get(runId) ?? [rootPid]),
                ...alivePids,
                ...recaptured
              ])
            ];
            knownPidsByRunId.set(runId, knownPids);
            this.logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'pty-manager',
              event: 'pty.shutdown.force_tree.started',
              runId,
              durationMs: undefined,
              context: {
                reason: request.reason,
                rootPid,
                targetPids: forceTargets.join(','),
                knownPids: knownPids.join(',')
              },
              error: undefined
            });
            await this.#runShutdownStage(
              request,
              runId,
              rootPid,
              'force-terminate',
              async () => {
                await Promise.all(
                  forceTargets.map(async (pid) =>
                    await this.#processTrees.forceTerminate(pid)
                  )
                );
              }
            );
          })
        );
      }

      const rootsAwaitingExit = runs.filter(
        ({ activePty }) => !activePty.exited
      );
      if (rootsAwaitingExit.length !== 0) {
        await Promise.all(
          rootsAwaitingExit.map(
            async ({ runId, rootPid, activePty }) =>
              await this.#runShutdownStage(
                request,
                runId,
                rootPid,
                'exit-wait',
                async () =>
                  await withTimeout(
                    activePty.exitPromise,
                    PROCESS_EXIT_TIMEOUT_MS,
                    () =>
                      new PtyManagerError(
                        'PROCESS_EXIT_TIMEOUT',
                        `PTY Run ${runId} did not report exit within ${PROCESS_EXIT_TIMEOUT_MS}ms after batch shutdown`
                      )
                  )
              )
          )
        );
      }

      await Promise.all(
        forcedRuns.map(async ({ runId, rootPid }) => {
          const knownPids = knownPidsByRunId.get(runId);
          if (knownPids === undefined) {
            throw new PtyManagerError(
              'PROCESS_TREE_KILL_FAILED',
              `Run ${runId} has no captured process tree after forced shutdown`
            );
          }
          survivingPidsByRunId.set(
            runId,
            await this.#runShutdownStage(
              request,
              runId,
              rootPid,
              'final-verification',
              async () =>
                await this.#processTrees.findAlive(knownPids)
            )
          );
        })
      );
    } catch (cause) {
      await this.#retainFailedShutdownTrees(
        request,
        runs,
        knownPidsByRunId
      );
      throw cause;
    }

    const processTreeFailures = forcedRuns.flatMap(
      ({ runId, rootPid }) => {
        const survivingPids =
          survivingPidsByRunId.get(runId) ?? [];
        return survivingPids.length === 0
          ? []
          : [
              {
                runId,
                rootPid,
                survivingPids
              }
            ];
      }
    );
    if (processTreeFailures.length !== 0) {
      for (const failure of processTreeFailures) {
        const run = forcedRuns.find(
          ({ runId }) => runId === failure.runId
        );
        const knownPids = knownPidsByRunId.get(failure.runId);
        if (run === undefined || knownPids === undefined) {
          throw new PtyManagerError(
            'PROCESS_TREE_KILL_FAILED',
            `Cannot retain process-tree cleanup state for Run ${failure.runId}`
          );
        }
        this.#pendingProcessTrees.set(failure.runId, {
          runId: failure.runId,
          rootPid: failure.rootPid,
          knownPids,
          survivingPids: failure.survivingPids,
          activePty: run.activePty
        });
      }
      throw new PtyManagerError(
        'PROCESS_TREE_KILL_FAILED',
        `Process tree shutdown left surviving PIDs: ${processTreeFailures.flatMap(({ survivingPids }) => survivingPids).join(', ')}`,
        { processTreeFailures }
      );
    }

    return {
      ...request,
      runs: [
        ...retriedRuns,
        ...runs.map(({ runId, rootPid, activePty }) => ({
          runId,
          rootPid,
          outcome: forcedRunIds.has(runId)
            ? ('forced' as const)
            : ('graceful' as const),
          exitCode: activePty.exitEvent?.exitCode ?? null,
          signal: activePty.exitEvent?.signal ?? null,
          survivingPids:
            survivingPidsByRunId.get(runId) ?? []
        }))
      ]
    };
  }

  async #retryPendingProcessTreeCleanup(
    request: PtyShutdownRequest
  ): Promise<PtyRunShutdownReport[]> {
    const pending = [...this.#pendingProcessTrees.values()];
    if (pending.length === 0) {
      return [];
    }

    await Promise.all(
      pending.map(async (cleanup) => {
        const recaptured = await this.#runShutdownStage(
          request,
          cleanup.runId,
          cleanup.rootPid,
          'retry-recapture',
          async () =>
            (
              await Promise.all(
                cleanup.survivingPids.map(async (pid) =>
                  await this.#processTrees.capture(pid)
                )
              )
            ).flat()
        );
        cleanup.knownPids = [
          ...new Set([
            ...cleanup.knownPids,
            ...cleanup.survivingPids,
            ...recaptured
          ])
        ];
        this.logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'pty-manager',
          event: 'pty.shutdown.force_tree.retry_started',
          runId: cleanup.runId,
          durationMs: undefined,
          context: {
            reason: request.reason,
            rootPid: cleanup.rootPid,
            targetPids: cleanup.survivingPids.join(','),
            knownPids: cleanup.knownPids.join(',')
          },
          error: undefined
        });
        await this.#runShutdownStage(
          request,
          cleanup.runId,
          cleanup.rootPid,
          'retry-force-terminate',
          async () => {
            await Promise.all(
              cleanup.survivingPids.map(async (pid) =>
                await this.#processTrees.forceTerminate(pid)
              )
            );
          }
        );
        cleanup.survivingPids = await this.#runShutdownStage(
          request,
          cleanup.runId,
          cleanup.rootPid,
          'retry-verification',
          async () =>
            await this.#processTrees.findAlive(
              cleanup.knownPids
            )
        );
      })
    );

    const failures = pending.flatMap((cleanup) =>
      cleanup.survivingPids.length === 0
        ? []
        : [
            {
              runId: cleanup.runId,
              rootPid: cleanup.rootPid,
              survivingPids: cleanup.survivingPids
            }
          ]
    );
    if (failures.length !== 0) {
      throw new PtyManagerError(
        'PROCESS_TREE_KILL_FAILED',
        `Process tree retry left surviving PIDs: ${failures.flatMap(({ survivingPids }) => survivingPids).join(', ')}`,
        { processTreeFailures: failures }
      );
    }

    for (const cleanup of pending) {
      this.#pendingProcessTrees.delete(cleanup.runId);
    }
    return pending.map((cleanup) => ({
      runId: cleanup.runId,
      rootPid: cleanup.rootPid,
      outcome: 'forced',
      exitCode: cleanup.activePty.exitEvent?.exitCode ?? null,
      signal: cleanup.activePty.exitEvent?.signal ?? null,
      survivingPids: []
    }));
  }

  async stop(runId: string, reason: string): Promise<void> {
    const startedAt = performance.now();
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'pty-manager',
      event: 'pty.stop.started',
      runId,
      durationMs: 0,
      context: {
        reason
      },
      error: undefined
    });
    try {
      await this.#stop(runId, reason);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.stop.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          reason
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PROCESS_TREE_KILL_FAILED',
              `Failed to stop PTY run ${runId} (${reason}): ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.stop.failed',
        runId,
        startedAt,
        {
          reason
        },
        error
      );
      throw error;
    }
  }

  #getActivePty(runId: string): ActivePty {
    const activePty = this.#activePtys.get(runId);
    if (activePty === undefined) {
      throw new PtyManagerError(
        'UNKNOWN_RUN',
        `Unknown or inactive PTY run: ${runId}`
      );
    }

    return activePty;
  }

  async #stop(runId: string, reason: string): Promise<void> {
    const activePty = this.#getActivePty(runId);

    if (globalThis.process.platform === 'win32') {
      try {
        await execFileAsync(
          'taskkill.exe',
          ['/PID', String(activePty.process.pid), '/T', '/F'],
          { windowsHide: true }
        );
      } catch (error) {
        if (isProcessAlive(activePty.process.pid)) {
          throw new PtyManagerError(
            'PROCESS_TREE_KILL_FAILED',
            `Failed to terminate PTY process tree for run ${runId} (${reason}): ${describeError(error)}`
          );
        }
      }
    } else {
      activePty.process.kill();
    }

    await withTimeout(
      activePty.exitPromise,
      PROCESS_EXIT_TIMEOUT_MS,
      () =>
        new PtyManagerError(
          'PROCESS_EXIT_TIMEOUT',
          `PTY run ${runId} did not exit within ${PROCESS_EXIT_TIMEOUT_MS}ms after ${reason}`
        )
    );
  }

  async #runShutdownStage<T>(
    request: PtyShutdownRequest,
    runId: string,
    rootPid: number,
    stage: PtyShutdownStage,
    operation: () => Promise<T>
  ): Promise<T> {
    const startedAt = performance.now();
    try {
      return await operation();
    } catch (cause) {
      const prior =
        cause instanceof PtyManagerError
          ? cause.shutdownStageFailures
          : [];
      const error = new PtyManagerError(
        cause instanceof PtyManagerError
          ? cause.code
          : 'PROCESS_TREE_KILL_FAILED',
        `PTY shutdown stage ${stage} failed for Run ${runId} / root PID ${rootPid}: ${describeError(cause)}`,
        {
          cause,
          processTreeFailures:
            cause instanceof PtyManagerError
              ? cause.processTreeFailures
              : [],
          shutdownStageFailures: [
            ...prior,
            { runId, rootPid, stage }
          ]
        }
      );
      this.#logFailure(
        'pty.shutdown.stage.failed',
        runId,
        startedAt,
        {
          reason: request.reason,
          rootPid,
          stage
        },
        error
      );
      throw error;
    }
  }

  async #retainFailedShutdownTrees(
    request: PtyShutdownRequest,
    forcedRuns: ReadonlyArray<{
      runId: string;
      rootPid: number;
      activePty: ActivePty;
    }>,
    knownPidsByRunId: ReadonlyMap<string, number[]>
  ): Promise<void> {
    await Promise.all(
      forcedRuns.map(async ({ runId, rootPid, activePty }) => {
        const knownPids = [
          ...new Set(
            knownPidsByRunId.get(runId) ?? [rootPid]
          )
        ];
        let survivingPids: number[];
        try {
          survivingPids =
            await this.#processTrees.findAlive(knownPids);
        } catch (cause) {
          survivingPids = knownPids;
          this.#logFailure(
            'pty.shutdown.retry_state_verification.failed',
            runId,
            performance.now(),
            {
              reason: request.reason,
              rootPid,
              stage: 'retry-state-verification'
            },
            cause
          );
        }
        if (
          !activePty.exited &&
          !survivingPids.includes(rootPid)
        ) {
          survivingPids.push(rootPid);
        }
        if (survivingPids.length === 0) {
          return;
        }
        this.#pendingProcessTrees.set(runId, {
          runId,
          rootPid,
          knownPids,
          survivingPids: [...new Set(survivingPids)],
          activePty
        });
        this.logSink.write({
          timestamp: new Date().toISOString(),
          level: 'warn',
          component: 'pty-manager',
          event: 'pty.shutdown.retry_state.retained',
          runId,
          durationMs: undefined,
          context: {
            reason: request.reason,
            rootPid,
            knownPids: knownPids.join(','),
            survivingPids: survivingPids.join(',')
          },
          error: undefined
        });
      })
    );
  }

  #logFailure(
    event: string,
    runId: string,
    startedAt: number,
    context: Record<string, string | number | boolean | null>,
    error: unknown
  ): void {
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'pty-manager',
      event,
      runId,
      durationMs: performance.now() - startedAt,
      context,
      error: serializeError(error)
    });
  }
}

const systemDeadline: ShutdownDeadline = {
  create(durationMs) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, durationMs);
    });
    return {
      elapsed,
      cancel() {
        if (timeout !== undefined) {
          clearTimeout(timeout);
          timeout = undefined;
        }
      }
    };
  }
};

const systemProcessTrees: ProcessTreeAdapter = {
  async capture(rootPid) {
    if (globalThis.process.platform !== 'win32') {
      return [rootPid];
    }
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          WINDOWS_PROCESS_TREE_SCRIPT
        ],
        {
          windowsHide: true,
          timeout: PROCESS_TREE_INSPECTION_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
          encoding: 'utf8',
          env: {
            ...globalThis.process.env,
            WAYTERMINAL_PROCESS_TREE_ROOT_PID: String(rootPid)
          }
        }
      );
      return parseProcessTreePids(stdout, rootPid);
    } catch (cause) {
      throw new PtyManagerError(
        'PROCESS_TREE_KILL_FAILED',
        `Failed to inspect process tree rooted at PID ${rootPid}: ${describeError(cause)}`,
        { cause }
      );
    }
  },
  async forceTerminate(rootPid) {
    if (globalThis.process.platform === 'win32') {
      try {
        await execFileAsync(
          'taskkill.exe',
          ['/PID', String(rootPid), '/T', '/F'],
          { windowsHide: true }
        );
      } catch (cause) {
        if (isProcessAlive(rootPid)) {
          throw new PtyManagerError(
            'PROCESS_TREE_KILL_FAILED',
            `Failed to terminate process tree rooted at PID ${rootPid}: ${describeError(cause)}`,
            { cause }
          );
        }
      }
      return;
    }
    globalThis.process.kill(rootPid);
  },
  async findAlive(pids) {
    return pids.filter((pid) => isProcessAlive(pid));
  }
};

function spawnPty(request: StartPtyRequest): PtyProcessBoundary {
  return spawn(request.executable, request.args, {
    name: 'xterm-256color',
    cwd: request.cwd,
    cols: request.cols,
    rows: request.rows,
    env: createPtyEnvironment(request.env)
  });
}

function parseProcessTreePids(
  output: string,
  rootPid: number
): number[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch (cause) {
    throw new PtyManagerError(
      'PROCESS_TREE_KILL_FAILED',
      `Process-tree inspection returned invalid JSON for root PID ${rootPid}`,
      { cause }
    );
  }
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const pids = values.map((value) => {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1
    ) {
      throw new PtyManagerError(
        'PROCESS_TREE_KILL_FAILED',
        `Process-tree inspection returned invalid PID ${JSON.stringify(value)} for root PID ${rootPid}`
      );
    }
    return value;
  });
  if (!pids.includes(rootPid)) {
    throw new PtyManagerError(
      'PROCESS_TREE_KILL_FAILED',
      `Process-tree inspection omitted root PID ${rootPid}`
    );
  }
  return [...new Set(pids)];
}

function validateDimensions(cols: number, rows: number): void {
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1
  ) {
    throw new PtyManagerError(
      'INVALID_DIMENSIONS',
      `Terminal dimensions must be positive integers; received cols=${cols}, rows=${rows}`
    );
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    globalThis.process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ESRCH'
    ) {
      return false;
    }

    throw error;
  }
}

/**
 * node-pty sets TERM from `name` on Unix, but its Windows backend only uses
 * `name` internally and passes the supplied environment through unchanged.
 * Declare the emulator capabilities and process-local TUI compatibility
 * defaults explicitly so every Windows Run sees the same contract. A caller
 * may still deliberately override any value.
 */
export function createPtyEnvironment(
  overrides?: Record<string, string>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(globalThis.process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  Object.assign(env, DEFAULT_TERMINAL_ENVIRONMENT);
  if (overrides !== undefined) {
    Object.assign(env, overrides);
  }
  return env;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  createError: () => Error
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(createError());
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}
