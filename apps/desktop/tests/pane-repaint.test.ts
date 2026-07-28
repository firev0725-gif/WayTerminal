import { describe, expect, test, vi } from 'vitest';

import {
  PaneRepaintController,
  PANE_REPAINT_RESTORE_DELAY_MS,
  planPaneRepaint
} from '../src-renderer/composables/pane-repaint';

const GEOMETRY = { runId: 'run-1', cols: 120, rows: 30 };

function createHarness() {
  const resize = vi.fn(async (): Promise<boolean> => true);
  const recoverGeometry = vi.fn();
  const scheduled: Array<() => void> = [];
  const controller = new PaneRepaintController({
    resize,
    recoverGeometry,
    scheduleRestore: (restore, delayMs) => {
      expect(delayMs).toBe(PANE_REPAINT_RESTORE_DELAY_MS);
      scheduled.push(restore);
    }
  });
  return {
    controller,
    resize,
    recoverGeometry,
    flushRestore: () => {
      const pending = scheduled.splice(0);
      for (const restore of pending) {
        restore();
      }
    }
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('planPaneRepaint', () => {
  test('bounces one row down and back to the exact delivered geometry', () => {
    expect(planPaneRepaint(GEOMETRY)).toEqual({
      reduced: { cols: 120, rows: 29 },
      restored: { cols: 120, rows: 30 }
    });
  });

  test('refuses a pane too short to spare a row', () => {
    expect(planPaneRepaint({ ...GEOMETRY, rows: 2 })).toBeNull();
    expect(planPaneRepaint({ ...GEOMETRY, rows: 1 })).toBeNull();
  });
});

describe('PaneRepaintController', () => {
  test('delivers the reduced size first and restores after the delay', async () => {
    const { controller, resize, recoverGeometry, flushRestore } =
      createHarness();

    expect(controller.repaint('s1', GEOMETRY)).toBe('started');
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenNthCalledWith(1, 's1', 'run-1', 120, 29);
    expect(controller.isRepainting('s1')).toBe(true);

    flushRestore();
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(2);
    expect(resize).toHaveBeenNthCalledWith(2, 's1', 'run-1', 120, 30);
    expect(controller.isRepainting('s1')).toBe(false);
    expect(recoverGeometry).not.toHaveBeenCalled();
  });

  test('ignores a second repaint while one is in flight', async () => {
    const { controller, resize } = createHarness();

    expect(controller.repaint('s1', GEOMETRY)).toBe('started');
    expect(controller.repaint('s1', GEOMETRY)).toBe('in-flight');
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(1);
  });

  test('does nothing for a pane that cannot spare a row', async () => {
    const { controller, resize } = createHarness();

    expect(controller.repaint('s1', { ...GEOMETRY, rows: 2 })).toBe(
      'not-repaintable'
    );
    await flushMicrotasks();
    expect(resize).not.toHaveBeenCalled();
    expect(controller.isRepainting('s1')).toBe(false);
  });

  test('re-arms geometry delivery when the reduced leg fails', async () => {
    const { controller, resize, recoverGeometry, flushRestore } =
      createHarness();
    resize.mockResolvedValueOnce(false);

    expect(controller.repaint('s1', GEOMETRY)).toBe('started');
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(recoverGeometry).toHaveBeenCalledWith('s1');
    expect(controller.isRepainting('s1')).toBe(false);

    // No restore leg may be scheduled after a failed reduction.
    flushRestore();
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(1);
  });

  test('re-arms geometry delivery when the restore leg fails', async () => {
    const { controller, resize, recoverGeometry, flushRestore } =
      createHarness();
    resize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    expect(controller.repaint('s1', GEOMETRY)).toBe('started');
    await flushMicrotasks();
    flushRestore();
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(2);
    expect(recoverGeometry).toHaveBeenCalledWith('s1');
    expect(controller.isRepainting('s1')).toBe(false);
  });

  test('tracks Sessions independently', async () => {
    const { controller, resize } = createHarness();

    expect(controller.repaint('s1', GEOMETRY)).toBe('started');
    expect(controller.repaint('s2', GEOMETRY)).toBe('started');
    await flushMicrotasks();
    expect(resize).toHaveBeenCalledTimes(2);
    expect(controller.isRepainting('s1')).toBe(true);
    expect(controller.isRepainting('s2')).toBe(true);
  });
});
