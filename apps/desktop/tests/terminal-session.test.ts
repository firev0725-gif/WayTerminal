import { describe, expect, test } from 'vitest';

import { useTerminalSession } from '../src-renderer/composables/use-terminal-session';
import type {
  TerminalApi,
  TerminalCommandError
} from '../src-shared/terminal-contract';

describe('renderer terminal session', () => {
  test('an IPC command failure becomes visible renderer error state', async () => {
    const failure: TerminalCommandError = {
      code: 'PTY_SPAWN_FAILED',
      message: 'pwsh.exe could not be started'
    };
    const session = useTerminalSession(
      createTerminalApi({
        start: async () => ({
          ok: false,
          error: failure
        })
      })
    );

    await session.start(80, 24);

    expect({
      status: session.status.value,
      error: session.error.value
    }).toEqual({
      status: 'failed',
      error: failure
    });
    session.dispose();
  });

  test('fail records a diagnostic without clearing it via a hidden start path', () => {
    const session = useTerminalSession(createTerminalApi({}));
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
