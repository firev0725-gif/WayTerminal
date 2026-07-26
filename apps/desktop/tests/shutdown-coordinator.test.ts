import { describe, expect, test, vi } from 'vitest';

import { ApplicationShutdownCoordinator } from '../src-main/lifecycle/shutdown-coordinator';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

describe('ApplicationShutdownCoordinator', () => {
  test('a cancelled close records each coordinator phase without starting shutdown', async () => {
    const logs: StructuredLogEntry[] = [];
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => 2,
      confirm: async () => false,
      closeRunStartGate: vi.fn(),
      shutdownAll: vi.fn(),
      teardown: vi.fn(),
      terminate: vi.fn(),
      reportFailure: vi.fn(),
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('cancelled');

    expect(logs.map(({ event }) => event)).toEqual([
      'app.shutdown.requested',
      'app.shutdown.confirmation.started',
      'app.shutdown.confirmation.cancelled'
    ]);
    expect(logs).not.toContainEqual(
      expect.objectContaining({
        event: 'app.shutdown.run_start_gate.closed'
      })
    );
  });

  test('with no active Run, teardown completes before quit', async () => {
    const sequence: string[] = [];
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => 0,
      confirm: async () => false,
      closeRunStartGate: () => undefined,
      shutdownAll: async () => undefined,
      teardown: async () => {
        sequence.push('teardown');
      },
      terminate: () => {
        sequence.push('quit');
      },
      reportFailure: vi.fn()
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('completed');

    expect(sequence).toEqual(['teardown', 'quit']);
  });

  test('loss of the last window escalates a pending cancelled dialog to cleanup', async () => {
    const confirmation = deferred<boolean>();
    let activeRunCount = 1;
    const shutdownAll = vi.fn(async () => {
      activeRunCount = 0;
    });
    const quit = vi.fn();
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => activeRunCount,
      confirm: async () => await confirmation.promise,
      closeRunStartGate: () => undefined,
      shutdownAll,
      teardown: async () => undefined,
      terminate: quit,
      reportFailure: vi.fn()
    });

    const closeRequest = coordinator.request('window-close');
    const noWindowRequest = coordinator.request('window-all-closed');
    confirmation.resolve(false);

    await expect(closeRequest).resolves.toBe('completed');
    await expect(noWindowRequest).resolves.toBe('completed');
    expect(shutdownAll).toHaveBeenCalledExactlyOnceWith(
      'window-close'
    );
    expect(quit).toHaveBeenCalledOnce();
  });

  test('cleanup failure aborts quit and is reported', async () => {
    const failure = new Error('process 42 is still alive');
    const quit = vi.fn();
    const reportFailure = vi.fn();
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => 1,
      confirm: async () => true,
      closeRunStartGate: () => undefined,
      shutdownAll: async () => {
        throw failure;
      },
      teardown: async () => undefined,
      terminate: quit,
      reportFailure
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('failed');

    expect(quit).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
      'window-close',
      failure
    );
  });

  test('teardown failure enters blocked state and an explicit retry can complete', async () => {
    const failure = new Error('database close failed');
    let teardownShouldFail = true;
    const quit = vi.fn();
    const reportFailure = vi.fn();
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => 0,
      confirm: async () => false,
      closeRunStartGate: () => undefined,
      shutdownAll: async () => undefined,
      teardown: async () => {
        if (teardownShouldFail) {
          throw failure;
        }
      },
      terminate: quit,
      reportFailure
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('failed');
    expect(coordinator.state).toBe('blocked');
    expect(quit).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
      'window-close',
      failure
    );

    teardownShouldFail = false;
    await expect(
      coordinator.request('retry')
    ).resolves.toBe('completed');
    expect(coordinator.state).toBe('complete');
    expect(quit).toHaveBeenCalledOnce();
  });

  test('a repeated close retries the blocked shutdown phase after the root PTY exited', async () => {
    const survivingChild = new Error('child PID 8101 survived');
    let activeRunCount = 1;
    let shutdownAttempts = 0;
    const confirm = vi.fn(async () => true);
    const shutdownAll = vi.fn(async () => {
      shutdownAttempts += 1;
      activeRunCount = 0;
      if (shutdownAttempts === 1) {
        throw survivingChild;
      }
    });
    const teardown = vi.fn(async () => undefined);
    const quit = vi.fn();
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => activeRunCount,
      confirm,
      closeRunStartGate: () => undefined,
      shutdownAll,
      teardown,
      terminate: quit,
      reportFailure: vi.fn()
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('failed');
    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('completed');

    expect(confirm).toHaveBeenCalledOnce();
    expect(shutdownAll).toHaveBeenCalledTimes(2);
    expect(shutdownAll).toHaveBeenNthCalledWith(
      1,
      'window-close'
    );
    expect(shutdownAll).toHaveBeenNthCalledWith(
      2,
      'window-close'
    );
    expect(teardown).toHaveBeenCalledOnce();
    expect(quit).toHaveBeenCalledOnce();
  });

  test('confirmation closes the Run-start gate before active Run shutdown', async () => {
    const sequence: string[] = [];
    let activeRunCount = 1;
    const coordinator = new ApplicationShutdownCoordinator({
      getActiveRunCount: () => activeRunCount,
      confirm: async () => {
        sequence.push('confirm');
        return true;
      },
      closeRunStartGate: () => {
        sequence.push('gate');
      },
      shutdownAll: async () => {
        sequence.push('shutdown');
        activeRunCount = 0;
      },
      teardown: async () => {
        sequence.push('teardown');
      },
      terminate: () => {
        sequence.push('quit');
      },
      reportFailure: vi.fn()
    });

    await expect(
      coordinator.request('window-close')
    ).resolves.toBe('completed');

    expect(sequence).toEqual([
      'confirm',
      'gate',
      'shutdown',
      'teardown',
      'quit'
    ]);
  });
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });

  return {
    promise,
    resolve: resolvePromise
  };
}
