import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';

interface FailedStartupTerminationOptions {
  cleanup(): void;
  terminate(): void;
  logSink?: StructuredLogSink;
}

/**
 * A startup failure happens before SessionRuntime and the normal shutdown
 * coordinator exist as a valid cleanup boundary. Clean up the partially
 * created resource, report any cleanup failure, then terminate explicitly.
 */
export function terminateFailedStartup(
  options: FailedStartupTerminationOptions
): void {
  const logSink =
    options.logSink ?? consoleStructuredLogSink;
  try {
    options.cleanup();
  } catch (cause) {
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.startup.cleanup.failed',
      runId: undefined,
      durationMs: undefined,
      context: {
        phase: 'persistence-close'
      },
      error: serializeError(
        cause instanceof Error
          ? cause
          : new Error(String(cause))
      )
    });
  } finally {
    options.terminate();
  }
}
