import { describe, expect, test, vi } from 'vitest';

import { terminateFailedStartup } from '../src-main/lifecycle/fatal-startup';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

describe('terminateFailedStartup', () => {
  test('runs startup cleanup before crossing the explicit termination boundary', () => {
    const sequence: string[] = [];

    terminateFailedStartup({
      cleanup: () => {
        sequence.push('cleanup');
      },
      terminate: () => {
        sequence.push('terminate');
      }
    });

    expect(sequence).toEqual(['cleanup', 'terminate']);
  });

  test('logs cleanup failure and still terminates the failed startup', () => {
    const failure = new Error('database close failed');
    const logs: StructuredLogEntry[] = [];
    const terminate = vi.fn();

    terminateFailedStartup({
      cleanup: () => {
        throw failure;
      },
      terminate,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    expect(terminate).toHaveBeenCalledOnce();
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'app.startup.cleanup.failed',
        context: {
          phase: 'persistence-close'
        },
        error: expect.objectContaining({
          message: failure.message
        })
      })
    );
  });
});
