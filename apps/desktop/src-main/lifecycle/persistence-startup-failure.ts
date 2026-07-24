import type { MessageBoxSyncOptions } from 'electron';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import { DatabaseError } from '../persistence/database';
import { PersistenceError } from '../persistence/persistence-gateway';

export interface StartupErrorDialogBoundary {
  showMessageBoxSync(options: MessageBoxSyncOptions): number;
}

export function reportPersistenceStartupFailure(
  cause: unknown,
  errorDialog: StartupErrorDialogBoundary,
  logSink: StructuredLogSink = consoleStructuredLogSink
): void {
  const error =
    cause instanceof DatabaseError || cause instanceof PersistenceError
      ? cause
      : new Error(
          `Failed to initialize persistence: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
        );
  logSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'app-lifecycle',
    event: 'app.persistence.startup.failed',
    runId: undefined,
    durationMs: undefined,
    context: {
      code:
        cause instanceof DatabaseError || cause instanceof PersistenceError
          ? cause.code
          : 'DATABASE_OPEN_FAILED'
    },
    error: serializeError(error)
  });
  errorDialog.showMessageBoxSync({
    type: 'error',
    title: 'WayTerminal could not initialize persistence',
    message: 'WayTerminal could not initialize persistence',
    detail: `${error.message}\n\nThe application will exit. The database file was not wiped or rebuilt.`,
    buttons: ['Exit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
}
