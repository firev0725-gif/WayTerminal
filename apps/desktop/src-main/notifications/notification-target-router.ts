import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import {
  PersistenceError,
  type PersistenceGateway
} from '../persistence/persistence-gateway';
import type { WebContentsBoundary } from '../runtime/run-ownership';
import type { LiveRunHydrationDto } from '../../src-shared/persistence-contract';
import { layoutContainsSession } from '../../src-shared/layout-tree';

interface NotificationSessionRuntimeBoundary {
  reconcileAndAttachAll(
    sender: WebContentsBoundary
  ): LiveRunHydrationDto[];
}

interface MainNotificationTargetRouterOptions {
  persistence: PersistenceGateway;
  sessionRuntime: NotificationSessionRuntimeBoundary;
  getRenderer(): WebContentsBoundary | null;
  focusWindow(): void;
  reloadRenderer(): void;
  logSink?: StructuredLogSink;
}

export class MainNotificationTargetRouter {
  readonly #persistence: PersistenceGateway;
  readonly #sessionRuntime: NotificationSessionRuntimeBoundary;
  readonly #getRenderer: () => WebContentsBoundary | null;
  readonly #focusWindow: () => void;
  readonly #reloadRenderer: () => void;
  readonly #logSink: StructuredLogSink;

  constructor(options: MainNotificationTargetRouterOptions) {
    this.#persistence = options.persistence;
    this.#sessionRuntime = options.sessionRuntime;
    this.#getRenderer = options.getRenderer;
    this.#focusWindow = options.focusWindow;
    this.#reloadRenderer = options.reloadRenderer;
    this.#logSink =
      options.logSink ?? consoleStructuredLogSink;
  }

  route(target: {
    workspaceId: string;
    sessionId: string;
  }): void {
    const startedAt = performance.now();
    try {
      const session = this.#persistence.getSession(
        target.sessionId
      );
      if (session.workspaceId !== target.workspaceId) {
        throw new PersistenceError(
          'WORKSPACE_SCOPE_MISMATCH',
          `Session ${target.sessionId} belongs to Workspace ${session.workspaceId}, not ${target.workspaceId}`
        );
      }
      const renderer = this.#getRenderer();
      if (renderer === null || renderer.isDestroyed()) {
        throw new PersistenceError(
          'INTERNAL_ERROR',
          'Cannot route notification without a live Renderer'
        );
      }

      this.#persistence.assertWorkspaceOpenable(
        target.workspaceId
      );
      const liveRuns =
        this.#sessionRuntime.reconcileAndAttachAll(renderer);
      const opened = this.#persistence.openWorkspace(
        target.workspaceId,
        countActiveRunsByWorkspace(liveRuns)
      );
      const layout = opened.activeWorkspace?.layout;
      if (layout === null || layout === undefined) {
        throw new PersistenceError(
          'INVALID_LAYOUT',
          `Workspace ${target.workspaceId} has no layout for notification target ${target.sessionId}`
        );
      }

      const committed = layoutContainsSession(
        layout.root,
        target.sessionId
      )
        ? this.#persistence.setActiveLayoutSession(
            target.sessionId
          )
        : this.#persistence.assignLayoutPane({
            targetSessionId: layout.activeSessionId,
            sessionId: target.sessionId
          });
      if (committed.activeSessionId !== target.sessionId) {
        throw new PersistenceError(
          'INVALID_LAYOUT',
          `Notification route committed Session ${committed.activeSessionId}, not ${target.sessionId}`
        );
      }

      this.#focusWindow();
      this.#reloadRenderer();
      this.#logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'notification-target-router',
        event: 'notification.target.routed',
        runId: undefined,
        durationMs: performance.now() - startedAt,
        context: {
          workspaceId: target.workspaceId,
          sessionId: target.sessionId,
          senderId: renderer.id,
          liveRunCount: liveRuns.length
        },
        error: undefined
      });
    } catch (cause) {
      this.#logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'notification-target-router',
        event: 'notification.target.route_failed',
        runId: undefined,
        durationMs: performance.now() - startedAt,
        context: {
          workspaceId: target.workspaceId,
          sessionId: target.sessionId
        },
        error: serializeError(
          cause instanceof Error
            ? cause
            : new Error(String(cause))
        )
      });
      throw cause;
    }
  }
}

function countActiveRunsByWorkspace(
  liveRuns: readonly LiveRunHydrationDto[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const live of liveRuns) {
    counts.set(
      live.workspaceId,
      (counts.get(live.workspaceId) ?? 0) + 1
    );
  }
  return counts;
}
