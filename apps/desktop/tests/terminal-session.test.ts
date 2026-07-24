import { describe, expect, test } from 'vitest';

import { useTerminalSession } from '../src-renderer/composables/use-terminal-session';
import type { SessionApi } from '../src-shared/persistence-contract';
import type {
  TerminalApi,
  TerminalCommandError
} from '../src-shared/terminal-contract';

describe('renderer terminal session', () => {
  test('a session start failure becomes visible renderer error state', async () => {
    const failure = {
      code: 'PTY_SPAWN_FAILED' as const,
      message: 'pwsh.exe could not be started'
    };
    const session = useTerminalSession(
      createTerminalApi({}),
      createSessionApi({
        start: async () => ({
          ok: false,
          error: failure
        })
      })
    );

    await session.startForSession(crypto.randomUUID(), 80, 24);

    expect({
      status: session.status.value,
      error: session.error.value
    }).toEqual({
      status: 'failed',
      error: failure
    });
    session.dispose();
  });

  test('fail records a diagnostic without requiring a start path', () => {
    const session = useTerminalSession(
      createTerminalApi({}),
      createSessionApi({})
    );
    const failure: TerminalCommandError = {
      code: 'INTERNAL_ERROR',
      message: 'Failed to list shell profiles: boom'
    };

    session.fail(failure);

    expect({
      status: session.status.value,
      error: session.error.value
    }).toEqual({
      status: 'failed',
      error: failure
    });
    session.dispose();
  });

  test('resetToIdle clears exited pane state so a new Session can show Start', async () => {
    const session = useTerminalSession(
      createTerminalApi({}),
      createSessionApi({
        start: async () => ({
          ok: true,
          value: {
            runId: crypto.randomUUID(),
            pid: 7,
            sessionId: crypto.randomUUID()
          }
        }),
        stop: async () => ({ ok: true })
      })
    );
    const sessionId = crypto.randomUUID();
    await session.startForSession(sessionId, 80, 24);
    await session.stopForSession(sessionId);
    expect(session.status.value).toBe('exited');

    session.resetToIdle();

    expect({
      status: session.status.value,
      run: session.run.value,
      exitCode: session.exitCode.value,
      error: session.error.value
    }).toEqual({
      status: 'idle',
      run: null,
      exitCode: null,
      error: null
    });
    session.dispose();
  });
});

function createTerminalApi(
  overrides: Partial<TerminalApi>
): TerminalApi {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected terminal API command');
  };

  return {
    start: unexpected,
    write: unexpected,
    resize: unexpected,
    stop: unexpected,
    listShellProfiles: unexpected,
    onData: () => () => undefined,
    onExit: () => () => undefined,
    ...overrides
  };
}

function createSessionApi(overrides: Partial<SessionApi>): SessionApi {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected session API command');
  };

  return {
    create: unexpected,
    start: unexpected,
    stop: unexpected,
    close: unexpected,
    updateShellProfile: unexpected,
    ...overrides
  };
}
