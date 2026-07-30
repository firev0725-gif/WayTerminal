import { describe, expect, test, vi } from 'vitest';

import { SessionPaneRegistry } from '../src-renderer/composables/session-pane-registry';

/**
 * The re-parenting cases below drive `openIfNeeded` with hand-rolled element
 * fakes under the node environment, which has no DOM globals. Mounting a pane
 * applies its palette, and the palette sync narrows xterm's scroll gutter with
 * `instanceof HTMLElement` — legitimate renderer code that needs the
 * constructor to merely exist before it can evaluate. The fakes hold no
 * viewport, so the narrowing correctly resolves to false and the gutter sync
 * no-ops here; the real gutter colour is asserted in the Electron matrix.
 */
if (!('HTMLElement' in globalThis)) {
  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    value: class {}
  });
}

describe('SessionPaneRegistry', () => {
  test('openIfNeeded re-parents an already-open terminal onto a new host', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const pane = registry.ensure(sessionId);

    const element = {
      parentElement: null as { appendChild: (n: unknown) => unknown } | null,
      // xterm's element always exposes the query; the viewport child only
      // exists once the real renderer has built it.
      querySelector: () => null
    };
    const makeHost = () => {
      const host = {
        children: [] as unknown[],
        appendChild(node: unknown) {
          const currentParent = (node as { parentElement: typeof host | null })
            .parentElement;
          if (currentParent !== null && currentParent !== host) {
            currentParent.children = currentParent.children.filter(
              (child) => child !== node
            );
          }
          if (!host.children.includes(node)) {
            host.children.push(node);
          }
          (node as { parentElement: unknown }).parentElement = host;
          return node;
        },
        contains(node: unknown) {
          return host.children.includes(node);
        }
      };
      return host;
    };
    const firstHost = makeHost();
    const secondHost = makeHost();

    Object.defineProperty(pane.terminal, 'element', {
      configurable: true,
      get: () => element
    });
    vi.spyOn(pane.terminal, 'open').mockImplementation((host) => {
      host.appendChild(element as unknown as Node);
    });

    registry.openIfNeeded(sessionId, firstHost as unknown as HTMLElement);
    expect(element.parentElement).toBe(firstHost);

    registry.openIfNeeded(sessionId, secondHost as unknown as HTMLElement);
    expect(element.parentElement).toBe(secondHost);
    expect(firstHost.contains(element)).toBe(false);
    expect(secondHost.contains(element)).toBe(true);
    registry.disposeAll();
  });

  test('openIfNeeded evicts the previous Session terminal when a host is reused', () => {
    const registry = new SessionPaneRegistry();
    const firstSessionId = crypto.randomUUID();
    const secondSessionId = crypto.randomUUID();
    const firstPane = registry.ensure(firstSessionId);
    const secondPane = registry.ensure(secondSessionId);
    const host = {
      children: [] as unknown[],
      appendChild(node: unknown) {
        const currentParent = (
          node as { parentElement: typeof host | null }
        ).parentElement;
        if (currentParent !== null && currentParent !== host) {
          currentParent.removeChild(node);
        }
        if (!host.children.includes(node)) {
          host.children.push(node);
        }
        (node as { parentElement: unknown }).parentElement = host;
        return node;
      },
      removeChild(node: unknown) {
        host.children = host.children.filter((child) => child !== node);
        (node as { parentElement: unknown }).parentElement = null;
        return node;
      }
    };
    const firstElement = {
      parentElement: null as typeof host | null,
      querySelector: () => null
    };
    const secondElement = {
      parentElement: null as typeof host | null,
      querySelector: () => null
    };

    Object.defineProperty(firstPane.terminal, 'element', {
      configurable: true,
      get: () => firstElement
    });
    Object.defineProperty(secondPane.terminal, 'element', {
      configurable: true,
      get: () => secondElement
    });
    vi.spyOn(firstPane.terminal, 'open').mockImplementation((target) => {
      target.appendChild(firstElement as unknown as Node);
    });
    vi.spyOn(secondPane.terminal, 'open').mockImplementation((target) => {
      target.appendChild(secondElement as unknown as Node);
    });

    registry.openIfNeeded(
      firstSessionId,
      host as unknown as HTMLElement
    );
    registry.openIfNeeded(
      secondSessionId,
      host as unknown as HTMLElement
    );

    expect(host.children).toEqual([secondElement]);
    expect(firstElement.parentElement).toBeNull();
    expect(secondElement.parentElement).toBe(host);
    registry.disposeAll();
  });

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

/**
 * `lastDimensions` is the geometry Main was told about for the current Run.
 * Advancing it without delivering a resize silently desynchronises the xterm
 * grid from the PTY: every later fit dedupes against a size Main never saw, so
 * a differentially repainting TUI keeps drawing to the stale row count.
 */
describe('SessionPaneRegistry delivered-geometry record', () => {
  function mountPane(registry: SessionPaneRegistry, sessionId: string) {
    const pane = registry.ensure(sessionId);
    pane.opened = true;
    vi.spyOn(pane.fitAddon, 'fit').mockImplementation(() => {
      // The real FitAddon resizes the grid; the test drives cols/rows directly.
    });
    return pane;
  }

  function setGrid(
    pane: ReturnType<SessionPaneRegistry['ensure']>,
    cols: number,
    rows: number
  ): void {
    Object.defineProperty(pane.terminal, 'cols', {
      configurable: true,
      get: () => cols
    });
    Object.defineProperty(pane.terminal, 'rows', {
      configurable: true,
      get: () => rows
    });
  }

  test('reports the resize that has to reach Main and records it once', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = { runId: crypto.randomUUID(), pid: 7 };
    const pane = mountPane(registry, sessionId);
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);

    setGrid(pane, 120, 40);
    expect(registry.fitForDelivery(sessionId)).toEqual({
      runId: run.runId,
      cols: 120,
      rows: 40
    });
    // Same geometry: Main already has it.
    expect(registry.fitForDelivery(sessionId)).toBeNull();

    setGrid(pane, 120, 32);
    expect(registry.fitForDelivery(sessionId)).toEqual({
      runId: run.runId,
      cols: 120,
      rows: 32
    });
    registry.disposeAll();
  });

  test('a fit without a Run never leaves geometry recorded as delivered', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = { runId: crypto.randomUUID(), pid: 7 };
    const pane = mountPane(registry, sessionId);

    // Fitting while idle resizes the grid but has no PTY to inform.
    setGrid(pane, 120, 40);
    expect(registry.fitForDelivery(sessionId)).toBeNull();
    expect(pane.lastDimensions).toBe('');

    // The Run goes live at that same geometry. Main still has to be told.
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);
    expect(registry.fitForDelivery(sessionId)).toEqual({
      runId: run.runId,
      cols: 120,
      rows: 40
    });
    registry.disposeAll();
  });

  test('a fit while starting does not mask the reconciliation after markRunning', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = { runId: crypto.randomUUID(), pid: 7 };
    const pane = mountPane(registry, sessionId);

    // Start captured 120x40 and spawned the PTY with it.
    setGrid(pane, 120, 40);
    registry.markStarting(sessionId);
    pane.lastDimensions = '120x40';

    // The host is refitted while `session.start` is still in flight.
    setGrid(pane, 120, 30);
    expect(registry.fitForDelivery(sessionId)).toBeNull();

    registry.markRunning(sessionId, run);
    expect(registry.fitForDelivery(sessionId)).toEqual({
      runId: run.runId,
      cols: 120,
      rows: 30
    });
    registry.disposeAll();
  });

  test('forgetDeliveredDimensions re-arms delivery after a failed resize', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const run = { runId: crypto.randomUUID(), pid: 7 };
    const pane = mountPane(registry, sessionId);
    registry.markStarting(sessionId);
    registry.markRunning(sessionId, run);

    setGrid(pane, 120, 40);
    expect(registry.fitForDelivery(sessionId)).not.toBeNull();
    expect(registry.fitForDelivery(sessionId)).toBeNull();

    registry.forgetDeliveredDimensions(sessionId);
    expect(registry.fitForDelivery(sessionId)).toEqual({
      runId: run.runId,
      cols: 120,
      rows: 40
    });
    registry.disposeAll();
  });

  test('an unfocused pane paints no cursor', () => {
    const registry = new SessionPaneRegistry();
    const pane = registry.ensure(crypto.randomUUID());

    // ConPTY parks a visible cursor at the cell it wrote last during an
    // application repaint; xterm's default `outline` would paint that park as a
    // hollow block in a pane the user is not typing into.
    expect(pane.terminal.options.cursorInactiveStyle).toBe('none');
    registry.disposeAll();
  });

  test('dispose releases the pane cursor-settling controller', () => {
    const registry = new SessionPaneRegistry();
    const sessionId = crypto.randomUUID();
    const pane = registry.ensure(sessionId);
    const dispose = vi.spyOn(pane.cursorSettling, 'dispose');

    registry.dispose(sessionId);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(registry.get(sessionId)).toBeUndefined();
  });
});
