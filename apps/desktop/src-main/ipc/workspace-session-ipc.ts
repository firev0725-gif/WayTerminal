import path from 'node:path';

import { z, ZodError, type ZodType } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import type { SessionInteractionModel } from '../interaction/session-interaction-model';
import type {
  CatalogSnapshot,
  PersistenceGateway
} from '../persistence/persistence-gateway';
import { PersistenceError } from '../persistence/persistence-gateway';
import { DatabaseError } from '../persistence/database';
import type { SessionRuntime } from '../runtime/session-runtime';
import { SessionRuntimeError } from '../runtime/session-runtime';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import { countActiveRunsByWorkspace } from '../runtime/live-run-counts';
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
  interactionChannels,
  type InteractionWorkspaceCatalogResult,
  type InteractionWorkspaceCatalogSnapshot
} from '../../src-shared/interaction-contract';
import {
  sessionChannels,
  sessionCloseRequestSchema,
  sessionCreateRequestSchema,
  sessionStartRequestSchema,
  sessionStopRequestSchema,
  sessionUpdateShellProfileRequestSchema,
  sessionUpdateTerminalAppearanceRequestSchema,
  workspaceChannels,
  workspaceCreateRequestSchema,
  workspaceOpenRequestSchema,
  workspaceRenameRequestSchema,
  type LiveRunHydrationDto,
  type SessionCloseResult,
  type SessionCreateResult,
  type SessionStartResult,
  type SessionStopResult,
  type SessionSummaryDto,
  type SessionUpdateShellProfileResult,
  type SessionUpdateTerminalAppearanceResult,
  type WorkspaceCatalogSnapshot,
  type WorkspaceSelectRootResult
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

export interface DirectoryPicker {
  pickDirectory(): Promise<string | null>;
}

interface RegisterWorkspaceSessionIpcOptions {
  ipcMain: IpcMainBoundary;
  persistence: PersistenceGateway;
  sessionRuntime: SessionRuntime;
  interactionModel: SessionInteractionModel;
  directoryPicker?: DirectoryPicker;
  logSink?: StructuredLogSink;
}

export function registerWorkspaceSessionIpcHandlers({
  ipcMain,
  persistence,
  sessionRuntime,
  interactionModel,
  directoryPicker,
  logSink = consoleStructuredLogSink
}: RegisterWorkspaceSessionIpcOptions): () => void {
  const channels = [
    workspaceChannels.bootstrap,
    workspaceChannels.create,
    workspaceChannels.rename,
    workspaceChannels.open,
    workspaceChannels.selectRoot,
    sessionChannels.create,
    sessionChannels.start,
    sessionChannels.stop,
    sessionChannels.close,
    sessionChannels.updateShellProfile,
    sessionChannels.updateTerminalAppearance,
    layoutChannels.split,
    layoutChannels.splitCreate,
    layoutChannels.closePane,
    layoutChannels.setActive,
    layoutChannels.setRatio,
    layoutChannels.assignPane,
    layoutChannels.reportRendererInvariant
  ];

  /**
   * Reconcile live Runs first (mutates Renderer ownership only), then read the
   * persistence catalog. Does not change Active Workspace.
   */
  const materializeCatalog = (
    sender: WebContentsBoundary,
    operation: string
  ): InteractionWorkspaceCatalogSnapshot => {
    const liveRuns = sessionRuntime.reconcileAndAttachAll(sender);
    return attachInteraction(
      composeCatalogSnapshot(
        persistence,
        liveRuns,
        logSink,
        operation
      ),
      sender,
      interactionModel
    );
  };

  ipcMain.handle(
    workspaceChannels.bootstrap,
    async (
      event,
      payload
    ): Promise<InteractionWorkspaceCatalogResult> =>
      await handleRequest(
        workspaceChannels.bootstrap,
        event,
        payload,
        emptyObjectSchema,
        logSink,
        () => ({
          ok: true as const,
          value: materializeCatalog(
            event.sender,
            'workspace.bootstrap'
          )
        })
      )
  );

  ipcMain.handle(
    workspaceChannels.create,
    async (
      event,
      payload
    ): Promise<InteractionWorkspaceCatalogResult> =>
      await handleRequest(
        workspaceChannels.create,
        event,
        payload,
        workspaceCreateRequestSchema,
        logSink,
        (request) => {
          const startedAt = performance.now();
          logSink.write({
            timestamp: new Date().toISOString(),
            level: 'info',
            component: 'workspace-session-ipc',
            event: 'workspace.create.started',
            runId: undefined,
            durationMs: undefined,
            context: {
              channel: workspaceChannels.create,
              name: request.name,
              rootPath: request.rootPath
            },
            error: undefined
          });
          try {
            const liveRuns = sessionRuntime.reconcileAndAttachAll(
              event.sender
            );
            const activeRunCounts =
              countActiveRunsByWorkspace(liveRuns);
            const created = persistence.createWorkspace(
              request,
              activeRunCounts
            );
            const catalog = attachInteraction(
              overlayLiveRuns(
                created,
                liveRuns,
                logSink,
                'workspace.create'
              ),
              event.sender,
              interactionModel
            );
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'workspace-session-ipc',
              event: 'workspace.create.succeeded',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.create,
                workspaceId:
                  created.activeWorkspace?.workspace.id ?? null,
                name: request.name,
                rootPath: request.rootPath
              },
              error: undefined
            });
            return { ok: true as const, value: catalog };
          } catch (cause) {
            logRootUnavailableFailure(cause, logSink, {
              operation: 'workspace.create',
              channel: workspaceChannels.create,
              workspaceId: null,
              sessionId: null,
              rootPath: request.rootPath
            });
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'error',
              component: 'workspace-session-ipc',
              event: 'workspace.create.failed',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.create,
                name: request.name,
                rootPath: request.rootPath
              },
              error: serializeError(
                cause instanceof Error ? cause : new Error(String(cause))
              )
            });
            throw cause;
          }
        }
      )
  );

  ipcMain.handle(
    workspaceChannels.rename,
    async (
      event,
      payload
    ): Promise<InteractionWorkspaceCatalogResult> =>
      await handleRequest(
        workspaceChannels.rename,
        event,
        payload,
        workspaceRenameRequestSchema,
        logSink,
        (request) => {
          const startedAt = performance.now();
          logSink.write({
            timestamp: new Date().toISOString(),
            level: 'info',
            component: 'workspace-session-ipc',
            event: 'workspace.rename.started',
            runId: undefined,
            durationMs: undefined,
            context: {
              channel: workspaceChannels.rename,
              workspaceId: request.workspaceId,
              name: request.name
            },
            error: undefined
          });
          try {
            const liveRuns = sessionRuntime.reconcileAndAttachAll(
              event.sender
            );
            const renamed = persistence.renameWorkspace(
              request,
              countActiveRunsByWorkspace(liveRuns)
            );
            const catalog = attachInteraction(
              overlayLiveRuns(
                renamed,
                liveRuns,
                logSink,
                'workspace.rename'
              ),
              event.sender,
              interactionModel
            );
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'workspace-session-ipc',
              event: 'workspace.rename.succeeded',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.rename,
                workspaceId: request.workspaceId,
                name: request.name
              },
              error: undefined
            });
            return { ok: true as const, value: catalog };
          } catch (cause) {
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'error',
              component: 'workspace-session-ipc',
              event: 'workspace.rename.failed',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.rename,
                workspaceId: request.workspaceId,
                name: request.name
              },
              error: serializeError(
                cause instanceof Error ? cause : new Error(String(cause))
              )
            });
            throw cause;
          }
        }
      )
  );

  ipcMain.handle(
    workspaceChannels.open,
    async (
      event,
      payload
    ): Promise<InteractionWorkspaceCatalogResult> =>
      await handleRequest(
        workspaceChannels.open,
        event,
        payload,
        workspaceOpenRequestSchema,
        logSink,
        (request) => {
          const startedAt = performance.now();
          logSink.write({
            timestamp: new Date().toISOString(),
            level: 'info',
            component: 'workspace-session-ipc',
            event: 'workspace.open.started',
            runId: undefined,
            durationMs: undefined,
            context: {
              channel: workspaceChannels.open,
              workspaceId: request.workspaceId
            },
            error: undefined
          });
          try {
            // 1) Validate target without mutating Active Workspace.
            persistence.assertWorkspaceOpenable(request.workspaceId);
            // 2) Reconcile every Main-owned live Run across all Workspaces.
            const liveRuns = sessionRuntime.reconcileAndAttachAll(
              event.sender
            );
            // 3) Persist Active Workspace and materialize the authoritative
            // snapshot in one transaction after reconciliation succeeds.
            const opened = persistence.openWorkspace(
              request.workspaceId,
              countActiveRunsByWorkspace(liveRuns)
            );
            const catalog = attachInteraction(
              overlayLiveRuns(
                opened,
                liveRuns,
                logSink,
                'workspace.open'
              ),
              event.sender,
              interactionModel
            );
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'workspace-session-ipc',
              event: 'workspace.open.succeeded',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.open,
                workspaceId: request.workspaceId,
                liveRunCount: liveRuns.length
              },
              error: undefined
            });
            return { ok: true as const, value: catalog };
          } catch (cause) {
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'error',
              component: 'workspace-session-ipc',
              event: 'workspace.open.failed',
              runId: undefined,
              durationMs: performance.now() - startedAt,
              context: {
                channel: workspaceChannels.open,
                workspaceId: request.workspaceId
              },
              error: serializeError(
                cause instanceof Error ? cause : new Error(String(cause))
              )
            });
            throw cause;
          }
        }
      )
  );

  ipcMain.handle(
    workspaceChannels.selectRoot,
    async (event, payload): Promise<WorkspaceSelectRootResult> =>
      await handleRequest(
        workspaceChannels.selectRoot,
        event,
        payload,
        emptyObjectSchema,
        logSink,
        async () => {
          if (directoryPicker === undefined) {
            throw new WorkspaceSessionIpcError(
              'INTERNAL_ERROR',
              'Directory picker is not available in this environment'
            );
          }
          const selected = await directoryPicker.pickDirectory();
          if (selected === null) {
            return {
              ok: true as const,
              value: { cancelled: true as const }
            };
          }
          const suggestedName =
            path.basename(selected).trim() || 'Workspace';
          return {
            ok: true as const,
            value: {
              cancelled: false as const,
              path: selected,
              suggestedName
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
          const workspace = persistence.getWorkspace(request.workspaceId);
          try {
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
          } catch (cause) {
            logRootUnavailableFailure(cause, logSink, {
              operation: 'session.create',
              channel: sessionChannels.create,
              workspaceId: workspace.id,
              sessionId: null,
              rootPath: workspace.cwd
            });
            throw cause;
          }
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
            sender: event.sender,
            // The contract makes the hint the observation selector: absent
            // means unobserved, which is every Run in WP6 production.
            agent: request.agent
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
        async (request) => {
          const startedAt = performance.now();
          let workspaceId: string | null = null;
          let runId: string | null = null;
          try {
            const session = persistence.getSession(request.sessionId);
            workspaceId = session.workspaceId;
            const active = persistence.findActiveRun(request.sessionId);
            runId = active?.id ?? null;
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'workspace-session-ipc',
              event: 'session.close.started',
              runId: runId ?? undefined,
              durationMs: undefined,
              context: {
                workspaceId,
                sessionId: request.sessionId,
                activeRunStatus: active?.status ?? null
              },
              error: undefined
            });

            const stoppedRunId =
              await sessionRuntime.stopSessionForClose(request.sessionId);
            runId = stoppedRunId ?? runId;
            const layout = persistence.closeSession(request.sessionId);
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'info',
              component: 'workspace-session-ipc',
              event: 'session.close.succeeded',
              runId: runId ?? undefined,
              durationMs: performance.now() - startedAt,
              context: {
                workspaceId,
                sessionId: request.sessionId,
                stoppedActiveRun: stoppedRunId !== null,
                remainingLayout: layout === null ? 'empty' : 'present'
              },
              error: undefined
            });
            return { ok: true as const, value: { layout } };
          } catch (cause) {
            logSink.write({
              timestamp: new Date().toISOString(),
              level: 'error',
              component: 'workspace-session-ipc',
              event: 'session.close.failed',
              runId: runId ?? undefined,
              durationMs: performance.now() - startedAt,
              context: {
                workspaceId,
                sessionId: request.sessionId
              },
              error: serializeError(cause)
            });
            throw cause;
          }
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
    sessionChannels.updateTerminalAppearance,
    async (event, payload): Promise<SessionUpdateTerminalAppearanceResult> =>
      await handleRequest(
        sessionChannels.updateTerminalAppearance,
        event,
        payload,
        sessionUpdateTerminalAppearanceRequestSchema,
        logSink,
        (request) => {
          const session = persistence.updateSessionTerminalAppearance(
            request.sessionId,
            request.terminalAppearance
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
          const target = persistence.getSession(request.targetSessionId);
          const workspace = persistence.getWorkspace(target.workspaceId);
          try {
            const created = persistence.createSessionAndSplit({
              title: request.title,
              cwd: request.cwd,
              shellProfileId: request.shellProfileId,
              targetSessionId: request.targetSessionId,
              direction: request.direction,
              placeNew: request.placeNew,
              ratio: request.ratio
            });
            return { ok: true as const, value: created };
          } catch (cause) {
            logRootUnavailableFailure(cause, logSink, {
              operation: 'layout.splitCreate',
              channel: layoutChannels.splitCreate,
              workspaceId: workspace.id,
              sessionId: target.id,
              rootPath: workspace.cwd
            });
            throw cause;
          }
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
          const session = persistence.getSession(
            layout.activeSessionId
          );
          const update = interactionModel.observe({
            type: 'pane-selection-committed',
            senderId: event.sender.id,
            workspaceId: session.workspaceId,
            sessionId: layout.activeSessionId
          });
          if (
            update !== null &&
            !event.sender.isDestroyed()
          ) {
            event.sender.send(
              interactionChannels.changed,
              update
            );
          }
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
            request.workspaceId,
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

function composeCatalogSnapshot(
  persistence: PersistenceGateway,
  liveRuns: LiveRunHydrationDto[],
  logSink: StructuredLogSink,
  operation: string
): WorkspaceCatalogSnapshot {
  return overlayLiveRuns(
    persistence.readCatalogSnapshot(
      countActiveRunsByWorkspace(liveRuns)
    ),
    liveRuns,
    logSink,
    operation
  );
}

function attachInteraction(
  snapshot: WorkspaceCatalogSnapshot,
  sender: WebContentsBoundary,
  interactionModel: SessionInteractionModel
): InteractionWorkspaceCatalogSnapshot {
  return {
    ...snapshot,
    interaction: interactionModel.connectRenderer(sender)
  };
}

function overlayLiveRuns(
  snapshot: CatalogSnapshot,
  liveRuns: LiveRunHydrationDto[],
  logSink: StructuredLogSink,
  operation: string
): WorkspaceCatalogSnapshot {
  const liveBySession = new Map(
    liveRuns.map((item) => [item.sessionId, item] as const)
  );
  const activeWorkspace =
    snapshot.activeWorkspace === null
      ? null
      : {
          ...snapshot.activeWorkspace,
          sessions: snapshot.activeWorkspace.sessions.map((summary) =>
            overlayLiveSession(summary, liveBySession)
          )
        };

  const catalog = {
    workspaces: snapshot.workspaces,
    activeWorkspace,
    liveRuns,
    interruptedRunCount: snapshot.interruptedRunCount
  };
  logUnavailableCatalogRoots(catalog, logSink, operation);
  return catalog;
}

function logUnavailableCatalogRoots(
  snapshot: WorkspaceCatalogSnapshot,
  logSink: StructuredLogSink,
  operation: string
): void {
  for (const summary of snapshot.workspaces) {
    if (summary.rootHealth.state !== 'unavailable') {
      continue;
    }
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'warn',
      component: 'workspace-session-ipc',
      event: 'workspace.root.unavailable',
      runId: undefined,
      durationMs: undefined,
      context: {
        operation,
        workspaceId: summary.workspace.id,
        sessionId: null,
        channel:
          operation === 'workspace.bootstrap'
            ? workspaceChannels.bootstrap
            : operation,
        rootPath: summary.workspace.cwd,
        detail: summary.rootHealth.detail
      },
      error: undefined
    });
  }
}

function logRootUnavailableFailure(
  cause: unknown,
  logSink: StructuredLogSink,
  context: {
    operation: string;
    channel: string;
    workspaceId: string | null;
    sessionId: string | null;
    rootPath: string | null;
  }
): void {
  if (
    !(cause instanceof PersistenceError) ||
    cause.code !== 'INVALID_WORKSPACE_ROOT'
  ) {
    return;
  }
  logSink.write({
    timestamp: new Date().toISOString(),
    level: 'warn',
    component: 'workspace-session-ipc',
    event: 'workspace.root.unavailable',
    runId: undefined,
    durationMs: undefined,
    context,
    error: serializeError(cause)
  });
}

function overlayLiveSession(
  summary: SessionSummaryDto,
  liveBySession: ReadonlyMap<string, LiveRunHydrationDto>
): SessionSummaryDto {
  const live = liveBySession.get(summary.session.id);
  if (live === undefined) {
    return summary;
  }
  return {
    ...summary,
    latestRun: live.run,
    hasActiveRun: true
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
