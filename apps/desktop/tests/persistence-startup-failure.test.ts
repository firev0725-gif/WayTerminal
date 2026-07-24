import { describe, expect, test, vi } from 'vitest';

import {
  reportPersistenceStartupFailure,
  type StartupErrorDialogBoundary
} from '../src-main/lifecycle/persistence-startup-failure';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { DatabaseError } from '../src-main/persistence/database';

describe('persistence startup failure reporting', () => {
  test('blocks on an explicit error dialog after recording the full failure', () => {
    const logs: StructuredLogEntry[] = [];
    const showMessageBoxSync = vi.fn(() => 0);
    const errorDialog: StartupErrorDialogBoundary = {
      showMessageBoxSync
    };
    const cause = new DatabaseError(
      'MIGRATION_FAILED',
      'Database schema version 999 is newer than supported version 1'
    );

    reportPersistenceStartupFailure(cause, errorDialog, {
      write(entry) {
        logs.push(entry);
      }
    });

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.persistence.startup.failed',
      context: {
        code: 'MIGRATION_FAILED'
      },
      error: {
        name: 'DatabaseError',
        message:
          'Database schema version 999 is newer than supported version 1',
        stack: expect.any(String)
      }
    });
    expect(showMessageBoxSync).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'error',
        message: 'WayTerminal could not initialize persistence',
        detail: expect.stringContaining(
          'The database file was not wiped or rebuilt.'
        ),
        buttons: ['Exit']
      })
    );
  });
});
