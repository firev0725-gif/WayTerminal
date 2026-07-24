import { describe, expect, test } from 'vitest';

import {
  terminalEmptyResultSchema,
  terminalListShellProfilesResultSchema,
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

  test('start accepts a built-in shell profile id and defaults to PowerShell 7', () => {
    const withProfile = terminalStartRequestSchema.safeParse({
      cols: 80,
      rows: 24,
      shellProfileId: 'cmd'
    });
    const withDefault = terminalStartRequestSchema.safeParse({
      cols: 80,
      rows: 24
    });

    expect(withProfile.success).toBe(true);
    if (withProfile.success) {
      expect(withProfile.data.shellProfileId).toBe('cmd');
    }
    expect(withDefault.success).toBe(true);
    if (withDefault.success) {
      expect(withDefault.data.shellProfileId).toBe('powershell-7');
    }
  });

  test('start parses unknown shell profile ids so domain can return UNKNOWN_SHELL_PROFILE', () => {
    const result = terminalStartRequestSchema.safeParse({
      cols: 80,
      rows: 24,
      shellProfileId: 'fish'
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.shellProfileId).toBe('fish');
    }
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
        code: 'SHELL_NOT_FOUND',
        message: 'pwsh.exe was not found on PATH'
      }
    };

    expect(terminalStartResultSchema.safeParse(failure).success).toBe(true);
    expect(terminalEmptyResultSchema.safeParse(failure).success).toBe(true);
    expect(
      terminalStartResultSchema.safeParse({
        ok: false,
        error: {
          code: 'UNKNOWN_SHELL_PROFILE',
          message: 'Unknown shell profile: fish'
        }
      }).success
    ).toBe(true);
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
});
