import { describe, expect, test, vi } from 'vitest';

import { SessionPaneRegistry } from '../src-renderer/composables/session-pane-registry';

describe('SessionPaneRegistry', () => {
  test('output is routed by explicit Session correlation before the start response', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const pane = registry.ensure(sessionId);
    const write = vi.spyOn(pane.terminal, 'write');
    registry.markStarting(sessionId);

    registry.writeOutput(sessionId, runId, 'early output');

    expect(write).toHaveBeenCalledExactlyOnceWith('early output');
    registry.disposeAll();
  });

  test('an event for an unknown Session fails instead of creating a ghost pane', () => {
    const registry = new SessionPaneRegistry();

    expect(() =>
      registry.writeOutput(
        crypto.randomUUID(),
        crypto.randomUUID(),
        'orphan output'
      )
    ).toThrowError(/Unknown Session pane/);
  });

  test('an early exit cannot be overwritten by the later start response', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    registry.markStarting(sessionId);

    registry.handleExit(sessionId, runId, 7);
    const becameRunning = registry.markRunning(sessionId, {
      runId,
      pid: 42
    });

    expect(becameRunning).toBe(false);
    expect(registry.snapshot(sessionId)).toEqual({
      status: 'exited',
      run: null,
      error: null,
      exitCode: 7
    });
    registry.disposeAll();
  });

  test('a Main-owned Run is hydrated after Renderer reload', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = {
      runId: crypto.randomUUID(),
      pid: 42
    };

    registry.hydrateActive(sessionId, run, 'running');

    expect(registry.snapshot(sessionId)).toEqual({
      status: 'running',
      run,
      error: null,
      exitCode: null
    });
    registry.disposeAll();
  });

  test('an operation failure preserves a live Run and makes stop retryable', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = {
      runId: crypto.randomUUID(),
      pid: 42
    };
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);
    registry.markStopping(sessionId);

    registry.reportOperationFailure(sessionId, {
      code: 'PROCESS_EXIT_TIMEOUT',
      message: 'PTY did not exit'
    });

    expect(registry.snapshot(sessionId)).toEqual({
      status: 'running',
      run,
      error: {
        code: 'PROCESS_EXIT_TIMEOUT',
        message: 'PTY did not exit'
      },
      exitCode: null
    });
    registry.disposeAll();
  });

  test('an unrelated operation error does not rewrite an in-flight start', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    registry.markStarting(sessionId);

    registry.reportOperationFailure(sessionId, {
      code: 'INTERNAL_ERROR',
      message: 'Stop the Session before closing it'
    });

    expect(registry.snapshot(sessionId)).toMatchObject({
      status: 'starting',
      run: null,
      error: {
        message: 'Stop the Session before closing it'
      }
    });
    registry.disposeAll();
  });

  test('a start failure terminalizes the renderer start state', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    registry.markStarting(sessionId);

    registry.reportStartFailure(sessionId, {
      code: 'PTY_SPAWN_FAILED',
      message: 'pwsh.exe failed'
    });

    expect(registry.snapshot(sessionId)).toMatchObject({
      status: 'failed',
      run: null,
      error: {
        code: 'PTY_SPAWN_FAILED'
      }
    });
    registry.disposeAll();
  });

  test('resetting an active pane fails instead of silently doing nothing', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    registry.markStarting(sessionId);

    expect(() => registry.resetIdle(sessionId)).toThrowError(
      /Cannot reset/
    );
    registry.disposeAll();
  });

  test('stop confirmation preserves an exit code already delivered by the event', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = {
      runId: crypto.randomUUID(),
      pid: 42
    };
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);
    registry.markStopping(sessionId);
    registry.handleExit(sessionId, run.runId, 12);

    registry.confirmStopped(sessionId, run.runId);

    expect(registry.snapshot(sessionId)).toMatchObject({
      status: 'exited',
      run: null,
      exitCode: 12
    });
    registry.disposeAll();
  });

  test('a late exit event enriches an already-confirmed stop', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = {
      runId: crypto.randomUUID(),
      pid: 42
    };
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);
    registry.markStopping(sessionId);

    registry.confirmStopped(sessionId, run.runId);
    registry.handleExit(sessionId, run.runId, 13);

    expect(registry.snapshot(sessionId)).toMatchObject({
      status: 'exited',
      run: null,
      exitCode: 13
    });
    registry.disposeAll();
  });
});
