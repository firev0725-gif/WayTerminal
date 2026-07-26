import { ZodError, type ZodType } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import {
  PersistenceError
} from '../persistence/persistence-gateway';
import {
  PromptCoordinatorError,
  type PromptCoordinator
} from '../prompt/prompt-coordinator';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import {
  promptChannels,
  promptErrorCodes,
  promptLoadRequestSchema,
  promptSubmissionSchema,
  savePromptDraftSchema,
  type PromptComposerResult,
  type PromptErrorCode,
  type PromptSendResult
} from '../../src-shared/prompt-contract';

export interface PromptInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: PromptInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface PromptIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterPromptIpcOptions {
  ipcMain: PromptIpcMainBoundary;
  coordinator: PromptCoordinator;
  logSink?: StructuredLogSink;
}

export function registerPromptIpcHandlers({
  ipcMain,
  coordinator,
  logSink = consoleStructuredLogSink
}: RegisterPromptIpcOptions): () => void {
  ipcMain.handle(
    promptChannels.load,
    (event, payload): PromptComposerResult =>
      handlePromptRequest(
        promptChannels.load,
        event,
        payload,
        promptLoadRequestSchema,
        logSink,
        ({ sessionId }) => coordinator.load(sessionId),
        () => ({})
      )
  );

  ipcMain.handle(
    promptChannels.saveDraft,
    (event, payload): PromptComposerResult =>
      handlePromptRequest(
        promptChannels.saveDraft,
        event,
        payload,
        savePromptDraftSchema,
        logSink,
        (request) => coordinator.saveDraft(request),
        (request) => ({
          byteLength: Buffer.byteLength(
            request.content,
            'utf8'
          ),
          lineCount: countLines(request.content)
        })
      )
  );

  ipcMain.handle(
    promptChannels.send,
    (event, payload): PromptSendResult =>
      handlePromptSend(
        event,
        payload,
        coordinator,
        logSink
      )
  );

  return () => {
    ipcMain.removeHandler(promptChannels.load);
    ipcMain.removeHandler(promptChannels.saveDraft);
    ipcMain.removeHandler(promptChannels.send);
  };
}

function handlePromptSend(
  event: PromptInvokeEvent,
  payload: unknown,
  coordinator: PromptCoordinator,
  logSink: StructuredLogSink
): PromptSendResult {
  const startedAt = performance.now();
  try {
    const request = promptSubmissionSchema.parse(payload);
    const value = coordinator.send({
      ...request,
      senderId: event.sender.id
    });
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'prompt-ipc',
      event: 'prompt.send.succeeded',
      runId: request.runId,
      durationMs: performance.now() - startedAt,
      context: {
        channel: promptChannels.send,
        senderId: event.sender.id,
        submissionId: request.submissionId,
        sessionId: request.sessionId,
        byteLength: Buffer.byteLength(
          request.content,
          'utf8'
        ),
        lineCount: countLines(request.content),
        delivery: value.delivery
      },
      error: undefined
    });
    return { ok: true, value };
  } catch (cause) {
    const error = toPromptIpcError(
      promptChannels.send,
      cause
    );
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'prompt-ipc',
      event: 'ipc.request.failed',
      runId: readStringField(payload, 'runId') ?? undefined,
      durationMs: performance.now() - startedAt,
      context: {
        channel: promptChannels.send,
        senderId: event.sender.id,
        submissionId: readStringField(
          payload,
          'submissionId'
        ),
        sessionId: readStringField(payload, 'sessionId'),
        delivery: error.delivery
      },
      error: serializeError(error)
    });
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        delivery: error.delivery
      }
    };
  }
}

function handlePromptRequest<TRequest>(
  channel: string,
  event: PromptInvokeEvent,
  payload: unknown,
  schema: ZodType<TRequest>,
  logSink: StructuredLogSink,
  operation: (
    request: TRequest
  ) => Extract<PromptComposerResult, { ok: true }>['value'],
  context: (request: TRequest) => Record<string, unknown>
): PromptComposerResult {
  const startedAt = performance.now();
  try {
    const request = schema.parse(payload);
    const value = operation(request);
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'prompt-ipc',
      event: `${channel}.succeeded`,
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {
        channel,
        senderId: event.sender.id,
        sessionId: readStringField(payload, 'sessionId'),
        ...context(request)
      },
      error: undefined
    });
    return { ok: true, value };
  } catch (cause) {
    const error = toPromptIpcError(channel, cause);
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'prompt-ipc',
      event: 'ipc.request.failed',
      runId: readStringField(payload, 'runId') ?? undefined,
      durationMs: performance.now() - startedAt,
      context: {
        channel,
        senderId: event.sender.id,
        sessionId: readStringField(payload, 'sessionId'),
        submissionId: readStringField(
          payload,
          'submissionId'
        )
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

class PromptIpcError extends Error {
  constructor(
    readonly code: PromptErrorCode,
    message: string,
    readonly delivery:
      | 'not-delivered'
      | 'unknown'
      | 'delivered' = 'not-delivered',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'PromptIpcError';
  }
}

function toPromptIpcError(
  channel: string,
  cause: unknown
): PromptIpcError {
  if (
    cause instanceof PromptCoordinatorError &&
    isPromptErrorCode(cause.code)
  ) {
    return new PromptIpcError(
      cause.code,
      cause.message,
      cause.delivery,
      { cause }
    );
  }
  if (
    cause instanceof PersistenceError &&
    isPromptErrorCode(cause.code)
  ) {
    return new PromptIpcError(
      cause.code,
      cause.message,
      'not-delivered',
      { cause }
    );
  }
  if (cause instanceof ZodError) {
    return new PromptIpcError(
      'INVALID_REQUEST',
      `Invalid ${channel} payload: ${cause.message}`,
      'not-delivered',
      { cause }
    );
  }
  return new PromptIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${channel} failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    'not-delivered',
    { cause }
  );
}

function isPromptErrorCode(
  value: string
): value is PromptErrorCode {
  return promptErrorCodes.some((code) => code === value);
}

function readStringField(
  payload: unknown,
  field: string
): string | null {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !(field in payload)
  ) {
    return null;
  }
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : null;
}

function countLines(content: string): number {
  return content.length === 0
    ? 0
    : content.split(/\r\n|\r|\n/).length;
}
