import { describe, expect, test, vi } from 'vitest';

import { LayoutRatioPersistence } from '../src-renderer/composables/layout-ratio-persistence';
import type {
  LayoutMutationResult,
  LayoutSetRatioRequest
} from '../src-shared/layout-contract';
import type { WorkspaceLayout } from '../src-shared/layout-tree';

describe('LayoutRatioPersistence', () => {
  test('dispatches the newest flush without waiting for an older write', async () => {
    const base = createLayout(0.5);
    const writes: Array<{
      request: LayoutSetRatioRequest;
      deferred: Deferred<LayoutMutationResult>;
    }> = [];
    const confirm = vi.fn();
    const coordinator = new LayoutRatioPersistence({
      write(request) {
        const deferred = createDeferred<LayoutMutationResult>();
        writes.push({ request, deferred });
        return deferred.promise;
      },
      readConfirmedLayout: () => base,
      confirm,
      rollback: vi.fn(),
      reportFailure: vi.fn()
    });

    coordinator.stage({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      path: [],
      ratio: 0.6
    });
    const first = coordinator.flush();
    coordinator.stage({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      path: [],
      ratio: 0.7
    });
    const second = coordinator.flush();

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (first === null || second === null) {
      throw new Error('Expected both staged ratios to flush');
    }
    expect(writes.map((item) => item.request.ratio)).toEqual([0.6, 0.7]);

    writes[1]!.deferred.resolve({
      ok: true,
      value: createLayout(0.7)
    });
    writes[0]!.deferred.resolve({
      ok: true,
      value: createLayout(0.6)
    });
    await Promise.all([first, second]);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(createLayout(0.7));
  });

  test('flush with no staged write still waits for in-flight writes', async () => {
    const base = createLayout(0.5);
    const deferred = createDeferred<LayoutMutationResult>();
    const coordinator = new LayoutRatioPersistence({
      write: async () => deferred.promise,
      readConfirmedLayout: () => base,
      confirm: vi.fn(),
      rollback: vi.fn(),
      reportFailure: vi.fn()
    });

    coordinator.stage({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      path: [],
      ratio: 0.6
    });
    const first = coordinator.flush();
    expect(first).not.toBeNull();

    const second = coordinator.flush();
    expect(second).not.toBeNull();

    deferred.resolve({ ok: true, value: createLayout(0.6) });
    await second;
  });

  test('rolls back and rejects when a write fails', async () => {
    const base = createLayout(0.5);
    const rollback = vi.fn();
    const reportFailure = vi.fn();
    const coordinator = new LayoutRatioPersistence({
      write: async () => ({
        ok: false,
        error: {
          code: 'INVALID_RATIO',
          message: 'ratio rejected'
        }
      }),
      readConfirmedLayout: () => base,
      confirm: vi.fn(),
      rollback,
      reportFailure
    });

    coordinator.stage({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      path: [],
      ratio: 0.7
    });
    const flushed = coordinator.flush();
    expect(flushed).not.toBeNull();
    await expect(flushed).rejects.toThrow(/ratio rejected/);

    expect(rollback).toHaveBeenCalledWith(base);
    expect(reportFailure).toHaveBeenCalledWith({
      code: 'INVALID_RATIO',
      message: 'ratio rejected'
    });
  });

  test('invalidate suppresses late confirm after a Workspace switch', async () => {
    const base = createLayout(0.5);
    const deferred = createDeferred<LayoutMutationResult>();
    const confirm = vi.fn();
    const coordinator = new LayoutRatioPersistence({
      write: async () => deferred.promise,
      readConfirmedLayout: () => base,
      confirm,
      rollback: vi.fn(),
      reportFailure: vi.fn()
    });

    coordinator.stage({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      path: [],
      ratio: 0.6
    });
    const flushed = coordinator.flush();
    coordinator.invalidatePendingAuthoritativeUpdates();
    deferred.resolve({ ok: true, value: createLayout(0.6) });
    await flushed;

    expect(confirm).not.toHaveBeenCalled();
  });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createLayout(ratio: number): WorkspaceLayout {
  const firstSessionId = '11111111-1111-4111-8111-111111111111';
  const secondSessionId = '22222222-2222-4222-8222-222222222222';
  return {
    root: {
      type: 'split',
      direction: 'horizontal',
      ratio,
      first: {
        type: 'pane',
        sessionId: firstSessionId
      },
      second: {
        type: 'pane',
        sessionId: secondSessionId
      }
    },
    activeSessionId: firstSessionId
  };
}
