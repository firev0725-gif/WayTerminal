import { describe, expect, test, vi } from 'vitest';

import { ShutdownCoordinator } from '../src-main/lifecycle/shutdown-coordinator';

describe('ShutdownCoordinator', () => {
  test('loss of the last window escalates a pending cancelled dialog to cleanup', async () => {
    const confirmation = deferred<boolean>();
    let activeRunCount = 1;
    const shutdownAll = vi.fn(async () => {
      activeRunCount = 0;
    });
    const quit = vi.fn();
    const coordinator = new ShutdownCoordinator({
      getActiveRunCount: () => activeRunCount,
      confirm: async () => await confirmation.promise,
      shutdownAll,
      quit,
      reportFailure: vi.fn()
    });

    const closeRequest = coordinator.request('window-close');
    const noWindowRequest = coordinator.request(
      'window-all-closed',
      true
    );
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
    const coordinator = new ShutdownCoordinator({
      getActiveRunCount: () => 1,
      confirm: async () => true,
      shutdownAll: async () => {
        throw failure;
      },
      quit,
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
