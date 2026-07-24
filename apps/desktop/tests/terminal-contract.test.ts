import { describe, expect, test } from 'vitest';

import {
  terminalEmptyResultSchema,
  terminalResizeRequestSchema,
  terminalStartResultSchema,
  terminalStartRequestSchema,
  terminalStopRequestSchema,
  terminalWriteRequestSchema
} from '../src-shared/terminal-contract';

describe('terminal IPC contract', () => {
  test('the renderer cannot choose an arbitrary executable', () => {
    const result = terminalStartRequestSchema.safeParse({
      cols: 80,
      rows: 24,
      executable: 'cmd.exe'
    });

    expect(result.success).toBe(false);
  });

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

  test('stop accepts only a run identifier', () => {
    expect(
      terminalStopRequestSchema.safeParse({
        runId: crypto.randomUUID()
      }).success
    ).toBe(true);
    expect(
      terminalStopRequestSchema.safeParse({
        runId: crypto.randomUUID(),
        force: true
      }).success
    ).toBe(false);
  });

  test('command responses require either a typed success or failure', () => {
    const failure = {
      ok: false,
      error: {
        code: 'UNKNOWN_RUN',
        message: 'The PTY no longer exists'
      }
    };

    expect(terminalStartResultSchema.safeParse(failure).success).toBe(true);
    expect(terminalEmptyResultSchema.safeParse(failure).success).toBe(true);
    expect(
      terminalEmptyResultSchema.safeParse({
        ok: false,
        error: {
          message: 'missing error code'
        }
      }).success
    ).toBe(false);
  });
});
