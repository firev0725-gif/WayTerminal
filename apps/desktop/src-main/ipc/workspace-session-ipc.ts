import { z, ZodError, type ZodType } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import type { PersistenceGateway } from '../persistence/persistence-gateway';
import { PersistenceError } from '../persistence/persistence-gateway';
import { DatabaseError } from '../persistence/database';
import type { SessionRuntime } from '../runtime/session-runtime';
import { SessionRuntimeError } from '../runtime/session-runtime';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import {
  layoutAssignPaneRequestSchema,
  layoutChannels,
  layoutClosePaneRequestSchema,
  layoutRendererInvariantRequestSchema,
  layoutSetActiveRequestSchema,
  layoutSetRatioRequestSchema,
  layoutSplitCreateRequestSchema,
  layoutSplitRequestSchema,
  type LayoutMutationResult,
  type LayoutRendererInvariantResult,
  type LayoutSplitCreateResult
} from '../../src-shared/layout-contract';
import {
  sessionChannels,
  sessionCloseRequestSchema,
  sessionCreateRequestSchema,
  sessionStartRequestSchema,
  sessionStopRequestSchema,
  sessionUpdateShellProfileRequestSchema,
  workspaceChannels,
  type SessionCloseResult,
  type SessionCreateResult,
  type SessionStartResult,
  type SessionStopResult,
  type SessionUpdateShellProfileResult,
  type WorkspaceBootstrapResult
} from '../../src-shared/persistence-contract';

const emptyObjectSchema = z.object({}).strict();

export interface TerminalInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: TerminalInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface IpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterWorkspaceSessionIpcOptions {
  ipcMain: IpcMainBoundary;
  persistence: PersistenceGateway;
  sessionRuntime: SessionRuntime;
  logSink?: StructuredLogSink;
}

export function registerWorkspaceSessionIpcHandlers({
  ipcMain,
  persistence,
  sessionRuntime,
  logSink = consoleStructuredLogSink
}: RegisterWorkspaceSessionIpcOptions): () => void {
  const channels = [
    workspaceChannels.bootstrap,
    sessionChannels.create,
    sessionChannels.start,
    sessionChannels.stop,
    sessionChannels.close,
    sessionChannels.updateShellProfile,
    layoutChannels.split,
    layoutChannels.splitCreate,
    layoutChannels.closePane,
    layoutChannels.setActive,
    layoutChannels.setRatio,
    layoutChannels.assignPane,
    layoutChannels.reportRendererInvariant
  ];

  ipcMain.handle(
    workspaceChannels.bootstrap,
    async (event, payload): Promise<WorkspaceBootstrapResult> =>
      await handleRequest(
        workspaceChannels.bootstrap,
        event,
        payload ?? {},
        emptyObjectSchema,
        logSink,
        () => {
          const snapshot = persistence.bootstrap();
          const sessions = snapshot.sessions.map((summary) => {
            const liveRun = sessionRuntime.attachRenderer(
              summary.session.id,
              event.sender
            );
            if (liveRun === null) {
              return summary;
            }
            if (summary.latestRun?.id !== liveRun.id) {
              throw new SessionRuntimeError(
                'INTERNAL_ERROR',
                `Session ${summary.session.id} latest Run ${summary.latestRun?.id ?? 'is missing'}, but Main owns active Run ${liveRun.id}`
              );
            }
            return {
              ...summary,
              latestRun: liveRun,
              hasActiveRun: true
            };
          });
          return {
            ok: true as const,
            value: {
              ...snapshot,
              sessions
            }
          };
        }
      )
  );

  ipcMain.handle(
    sessionChannels.create,
    async (event, payload): Promise<SessionCreateResult> =>
      await handleRequest(
        sessionChannels.create,
        event,
        payload,
        sessionCreateRequestSchema,
        logSink,
        (request) => {
          const workspace = persistence.getPrimaryWorkspace();
          const session = persistence.createSession({
            workspaceId: workspace.id,
            title: request.title,
            cwd: request.cwd ?? workspace.cwd,
            shellProfileId: request.shellProfileId
          });
          const sessions = persistence.listSessionSummaries(workspace.id);
          const layout = persistence.resolveWorkspaceLayout(
            workspace.id,
            sessions.map((item) => item.session.id)
          );
          if (layout === null) {
            throw new PersistenceError(
              'INVALID_LAYOUT',
              `Session ${session.id} was created but workspace ${workspace.id} still has no layout`
            );
          }
          return {
            ok: true as const,
            value: { session, layout }
          };
        }
      )
  );

  ipcMain.handle(
    sessionChannels.start,
    async (event, payload): Promise<SessionStartResult> =>
      await handleRequest(
        sessionChannels.start,
        event,
        payload,
        sessionStartRequestSchema,
        logSink,
        async (request) => {
          const started = await sessionRuntime.startSession({
            sessionId: request.sessionId,
            cols: request.cols,
            rows: request.rows,
            sender: event.sender
          });
          return { ok: true as const, value: started };
        }
      )
  );

  ipcMain.handle(
    sessionChannels.stop,
    async (event, payload): Promise<SessionStopResult> =>
      await handleRequest(
        sessionChannels.stop,
        event,
        payload,
        sessionStopRequestSchema,
        logSink,
        async (request) => {
          await sessionRuntime.stopSession(request.sessionId);
          return { ok: true as const };
        }
      )
  );

  ipcMain.handle(
    sessionChannels.close,
    async (event, payload): Promise<SessionCloseResult> =>
      await handleRequest(
        sessionChannels.close,
        event,
        payload,
        sessionCloseRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.closeSession(request.sessionId);
          return { ok: true as const, value: { layout } };
        }
      )
  );

  ipcMain.handle(
    sessionChannels.updateShellProfile,
    async (event, payload): Promise<SessionUpdateShellProfileResult> =>
      await handleRequest(
        sessionChannels.updateShellProfile,
        event,
        payload,
        sessionUpdateShellProfileRequestSchema,
        logSink,
        (request) => {
          const session = persistence.updateSessionShellProfile(
            request.sessionId,
            request.shellProfileId
          );
          return { ok: true as const, value: session };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.split,
    async (event, payload): Promise<LayoutMutationResult> =>
      await handleRequest(
        layoutChannels.split,
        event,
        payload,
        layoutSplitRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.splitLayout(request);
          return { ok: true as const, value: layout };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.splitCreate,
    async (event, payload): Promise<LayoutSplitCreateResult> =>
      await handleRequest(
        layoutChannels.splitCreate,
        event,
        payload,
        layoutSplitCreateRequestSchema,
        logSink,
        (request) => {
          const workspace = persistence.getPrimaryWorkspace();
          const created = persistence.createSessionAndSplit({
            title: request.title,
            cwd: request.cwd ?? workspace.cwd,
            shellProfileId: request.shellProfileId,
            targetSessionId: request.targetSessionId,
            direction: request.direction,
            placeNew: request.placeNew,
            ratio: request.ratio
          });
          return { ok: true as const, value: created };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.closePane,
    async (event, payload): Promise<LayoutMutationResult> =>
      await handleRequest(
        layoutChannels.closePane,
        event,
        payload,
        layoutClosePaneRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.closeLayoutPane(request.sessionId);
          return { ok: true as const, value: layout };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.setActive,
    async (event, payload): Promise<LayoutMutationResult> =>
      await handleRequest(
        layoutChannels.setActive,
        event,
        payload,
        layoutSetActiveRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.setActiveLayoutSession(request.sessionId);
          return { ok: true as const, value: layout };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.setRatio,
    async (event, payload): Promise<LayoutMutationResult> =>
      await handleRequest(
        layoutChannels.setRatio,
        event,
        payload,
        layoutSetRatioRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.setLayoutSplitRatio(
            request.path,
            request.ratio
          );
          return { ok: true as const, value: layout };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.assignPane,
    async (event, payload): Promise<LayoutMutationResult> =>
      await handleRequest(
        layoutChannels.assignPane,
        event,
        payload,
        layoutAssignPaneRequestSchema,
        logSink,
        (request) => {
          const layout = persistence.assignLayoutPane(request);
          return { ok: true as const, value: layout };
        }
      )
  );

  ipcMain.handle(
    layoutChannels.reportRendererInvariant,
    async (
      event,
      payload
    ): Promise<LayoutRendererInvariantResult> =>
      await handleRequest(
        layoutChannels.reportRendererInvariant,
        event,
        payload,
        layoutRendererInvariantRequestSchema,
        logSink,
        (request) => {
          const error = new Error(request.message);
          error.name = 'RendererLayoutInvariantError';
          logSink.write({
            timestamp: new Date().toISOString(),
            level: 'error',
            component: 'renderer-layout',
            event: 'layout.renderer.invariant',
            runId: undefined,
            durationMs: undefined,
            context: {
              senderId: event.sender.id,
              code: request.code,
              path: request.path.join('/'),
              direction: request.direction,
              containerSize: request.containerSize
            },
            error: serializeError(error)
          });
          return { ok: true as const };
        }
      )
  );

  return () => {
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
    }
  };
}

async function handleRequest<TRequest, TResult>(
  channel: string,
  event: TerminalInvokeEvent,
  payload: unknown,
  schema: ZodType<TRequest>,
  logSink: StructuredLogSink,
  operation: (request: TRequest) => TResult | Promise<TResult>
): Promise<TResult> {
  const startedAt = performance.now();
  try {
    const request = schema.parse(payload);
    return await operation(request);
  } catch (cause) {
    const error = toIpcError(channel, cause);
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'workspace-session-ipc',
      event: 'ipc.request.failed',
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {
        channel,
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
    } as TResult;
  }
}

function toIpcError(
  channel: string,
  cause: unknown
): WorkspaceSessionIpcError {
  if (cause instanceof DatabaseError) {
    return new WorkspaceSessionIpcError(cause.code, cause.message, {
      cause
    });
  }
  if (cause instanceof PersistenceError) {
    return new WorkspaceSessionIpcError(cause.code, cause.message, {
      cause
    });
  }
  if (cause instanceof SessionRuntimeError) {
    return new WorkspaceSessionIpcError(cause.code, cause.message, {
      cause
    });
  }
  if (cause instanceof ZodError) {
    return new WorkspaceSessionIpcError(
      'INVALID_REQUEST',
      `Invalid ${channel} payload: ${cause.message}`,
      { cause }
    );
  }
  return new WorkspaceSessionIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${channel} failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

class WorkspaceSessionIpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'WorkspaceSessionIpcError';
  }
}
