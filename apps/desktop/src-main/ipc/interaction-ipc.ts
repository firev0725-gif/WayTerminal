import { ZodError } from 'zod';

import {
  SessionInteractionModelError,
  type SessionInteractionModel
} from '../interaction/session-interaction-model';
import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import {
  interactionChannels,
  interactionErrorCodes,
  interactionMarkReadRequestSchema,
  type InteractionErrorCode,
  type InteractionMarkReadResult
} from '../../src-shared/interaction-contract';

export interface InteractionInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: InteractionInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface InteractionIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterInteractionIpcOptions {
  ipcMain: InteractionIpcMainBoundary;
  interactionModel: SessionInteractionModel;
  logSink?: StructuredLogSink;
}

export function registerInteractionIpcHandlers({
  ipcMain,
  interactionModel,
  logSink = consoleStructuredLogSink
}: RegisterInteractionIpcOptions): () => void {
  ipcMain.handle(
    interactionChannels.markRead,
    (event, payload): InteractionMarkReadResult => {
      const startedAt = performance.now();
      try {
        const request =
          interactionMarkReadRequestSchema.parse(payload);
        const update = interactionModel.observe({
          type: 'mark-read',
          senderId: event.sender.id,
          sessionId: request.sessionId
        });
        if (
          update !== null &&
          !event.sender.isDestroyed()
        ) {
          event.sender.send(interactionChannels.changed, update);
        }
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'interaction-ipc',
          event: 'interaction.mark_read.succeeded',
          runId: update?.latestRun?.id,
          durationMs: performance.now() - startedAt,
          context: {
            channel: interactionChannels.markRead,
            senderId: event.sender.id,
            sessionId: request.sessionId,
            changed: update !== null
          },
          error: undefined
        });
        return {
          ok: true,
          value: update
        };
      } catch (cause) {
        const error = toInteractionIpcError(cause);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'interaction-ipc',
          event: 'ipc.request.failed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: interactionChannels.markRead,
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
    ipcMain.removeHandler(interactionChannels.markRead);
  };
}

class InteractionIpcError extends Error {
  constructor(
    readonly code: InteractionErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'InteractionIpcError';
  }
}

function toInteractionIpcError(
  cause: unknown
): InteractionIpcError {
  if (cause instanceof InteractionIpcError) {
    return cause;
  }
  if (cause instanceof ZodError) {
    return new InteractionIpcError(
      'INVALID_REQUEST',
      `Invalid ${interactionChannels.markRead} payload: ${cause.message}`,
      { cause }
    );
  }
  if (
    cause instanceof SessionInteractionModelError &&
    isInteractionErrorCode(cause.code)
  ) {
    return new InteractionIpcError(cause.code, cause.message, {
      cause
    });
  }
  return new InteractionIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${interactionChannels.markRead} failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function isInteractionErrorCode(
  value: string
): value is InteractionErrorCode {
  return interactionErrorCodes.some((code) => code === value);
}
