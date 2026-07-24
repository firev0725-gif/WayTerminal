import { describe, expect, test } from 'vitest';

import {
  terminalEmptyResultSchema,
  terminalDataEventSchema,
  terminalExitEventSchema,
  terminalListShellProfilesResultSchema,
  terminalResizeRequestSchema,
  terminalWriteRequestSchema
} from '../src-shared/terminal-contract';

describe('terminal IPC contract', () => {
  test('resize rejects dimensions outside the supported terminal range', () => {
    const result = terminalResizeRequestSchema.safeParse({
      runId: crypto.randomUUID(),
      cols: 0,
      rows: 24
    });

    expect(result.success).toBe(false);
  });

  test('write rejects empty input and unknown fields', () => {
    const result = terminalWriteRequestSchema.safeParse({
      runId: crypto.randomUUID(),
      data: '',
      executable: 'cmd.exe'
    });

    expect(result.success).toBe(false);
  });

  test('command responses require either a typed success or failure', () => {
    const failure = {
      ok: false,
      error: {
        code: 'SHELL_NOT_FOUND',
        message: 'pwsh.exe was not found on PATH'
      }
    };

    expect(terminalEmptyResultSchema.safeParse(failure).success).toBe(true);
    expect(
      terminalListShellProfilesResultSchema.safeParse({
        ok: true,
        value: {
          profiles: [
            {
              id: 'powershell-7',
              name: 'PowerShell 7',
              available: true
            }
          ]
        }
      }).success
    ).toBe(true);
    expect(
      terminalEmptyResultSchema.safeParse({
        ok: false,
        error: {
          message: 'missing error code'
        }
      }).success
    ).toBe(false);
  });

  test('terminal events require both Session and Run correlation', () => {
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();

    expect(
      terminalDataEventSchema.safeParse({
        sessionId,
        runId,
        data: 'ready'
      }).success
    ).toBe(true);
    expect(
      terminalExitEventSchema.safeParse({
        sessionId,
        runId,
        exitCode: 0
      }).success
    ).toBe(true);
    expect(
      terminalDataEventSchema.safeParse({
        runId,
        data: 'uncorrelated'
      }).success
    ).toBe(false);
  });
});
