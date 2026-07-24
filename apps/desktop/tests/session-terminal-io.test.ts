import { describe, expect, test } from 'vitest';

import { SessionPaneRegistry } from '../src-renderer/composables/session-pane-registry';
import { SessionTerminalIo } from '../src-renderer/composables/session-terminal-io';

describe('SessionTerminalIo', () => {
  test('a typed write failure stays visible without discarding the live Run', async () => {
    const registry = createRunningRegistry();
    const sessionId = registry.sessionId;
    const run = registry.run;
    const io = new SessionTerminalIo(
      {
        write: async () => ({
          ok: false,
          error: {
            code: 'PTY_WRITE_FAILED',
            message: 'write failed'
          }
        }),
        resize: unexpected
      },
      registry.registry,
      () => undefined
    );

    await expect(
      io.write(sessionId, run.runId, 'Get-Location\r', 'Terminal input')
    ).resolves.toBe(false);
    expect(registry.registry.snapshot(sessionId)).toMatchObject({
      status: 'running',
      run,
      error: {
        code: 'PTY_WRITE_FAILED',
        message: 'write failed'
      }
    });
    registry.registry.disposeAll();
  });

  test('a rejected resize transport becomes a visible diagnostic', async () => {
    const registry = createRunningRegistry();
    let stateChanges = 0;
    const io = new SessionTerminalIo(
      {
        write: unexpected,
        resize: async () => {
          throw new Error('IPC disconnected');
        }
      },
      registry.registry,
      () => {
        stateChanges += 1;
      }
    );

    await expect(
      io.resize(
        registry.sessionId,
        registry.run.runId,
        100,
        32
      )
    ).resolves.toBe(false);
    expect(registry.registry.snapshot(registry.sessionId)).toMatchObject({
      status: 'running',
      run: registry.run,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('IPC disconnected')
      }
    });
    expect(stateChanges).toBe(1);
    registry.registry.disposeAll();
  });
});

const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected terminal API command');
};

function createRunningRegistry(): {
  registry: SessionPaneRegistry;
  sessionId: string;
  run: { runId: string; pid: number };
} {
  const registry = new SessionPaneRegistry();
  const sessionId = crypto.randomUUID();
  const run = {
    runId: crypto.randomUUID(),
    pid: 42
  };
  registry.markStarting(sessionId);
  registry.markRunning(sessionId, run);
  return { registry, sessionId, run };
}
