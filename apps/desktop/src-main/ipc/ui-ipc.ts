import { ZodError } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import { titleBarOverlays } from '../window/create-main-window';
import {
  uiApplyThemeRequestSchema,
  uiChannels,
  type UiApplyThemeResult,
  type UiErrorCode
} from '../../src-shared/ui-contract';

export interface UiInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: UiInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface UiIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

export interface UiWindowTarget {
  isDestroyed(): boolean;
  setTitleBarOverlay(options: {
    color?: string;
    symbolColor?: string;
    height?: number;
  }): void;
}

interface RegisterUiIpcOptions {
  ipcMain: UiIpcMainBoundary;
  getWindow(): UiWindowTarget | null;
  logSink?: StructuredLogSink;
}

/**
 * Renderer owns theme resolution and persistence; Main only mirrors the
 * native title bar overlay so Windows caption buttons match the theme.
 */
export function registerUiIpcHandlers({
  ipcMain,
  getWindow,
  logSink = consoleStructuredLogSink
}: RegisterUiIpcOptions): () => void {
  ipcMain.handle(
    uiChannels.applyTheme,
    async (event, payload): Promise<UiApplyThemeResult> => {
      const startedAt = performance.now();
      try {
        const request = uiApplyThemeRequestSchema.parse(payload);
        const window = getWindow();
        if (window === null || window.isDestroyed()) {
          throw new UiIpcError(
            'WINDOW_UNAVAILABLE',
            'Main window is unavailable for title bar theme application'
          );
        }
        window.setTitleBarOverlay(titleBarOverlays[request.theme]);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'ui-ipc',
          event: 'ui.theme.applied',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: uiChannels.applyTheme,
            theme: request.theme,
            senderId: event.sender.id
          },
          error: undefined
        });
        return { ok: true };
      } catch (cause) {
        const error = toUiIpcError(cause);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'ui-ipc',
          event: 'ipc.request.failed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: uiChannels.applyTheme,
            senderId: event.sender.id
          },
          error: serializeError(error)
        });
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message
          }
        };
      }
    }
  );

  return () => {
    ipcMain.removeHandler(uiChannels.applyTheme);
  };
}

class UiIpcError extends Error {
  constructor(
    readonly code: UiErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'UiIpcError';
  }
}

function toUiIpcError(cause: unknown): UiIpcError {
  if (cause instanceof UiIpcError) {
    return cause;
  }
  if (cause instanceof ZodError) {
    return new UiIpcError(
      'INVALID_REQUEST',
      `Invalid ${uiChannels.applyTheme} payload: ${cause.message}`,
      { cause }
    );
  }
  return new UiIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${uiChannels.applyTheme} failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}
