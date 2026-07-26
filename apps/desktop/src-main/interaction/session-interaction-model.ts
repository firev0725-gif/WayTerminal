import type { PersistenceGateway } from '../persistence/persistence-gateway';
import {
  consoleStructuredLogSink,
  type StructuredLogSink
} from '../observability/structured-logger';
import type {
  InteractionSnapshot,
  SessionInteractionState
} from '../../src-shared/interaction-contract';
import type { RunStatus } from '../../src-shared/persistence-contract';

const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  'starting',
  'running',
  'stopping'
]);

type InteractionPersistenceBoundary = Pick<
  PersistenceGateway,
  'listAllSessionSummaries' | 'readCatalogSnapshot'
>;

export interface RendererIdentity {
  id: number;
}

export interface VerifiedRunLiveness {
  isActiveRun(input: {
    runId: string;
    sessionId: string;
  }): boolean;
}

export type InteractionEvent =
  | {
      type: 'run-transition';
      sessionId: string;
      runId: string;
    }
  | {
      type: 'pty-output';
      sessionId: string;
      runId: string;
    }
  | {
      type: 'window-readability';
      visible: boolean;
      focused: boolean;
    }
  | {
      type: 'pane-selection-committed';
      senderId: number;
      workspaceId: string;
      sessionId: string;
    }
  | {
      type: 'mark-read';
      senderId: number;
      sessionId: string;
    }
  | {
      type: 'prompt-target-check';
      senderId: number;
      sessionId: string;
      runId: string;
    };

export class SessionInteractionModelError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SessionInteractionModelError';
  }
}

export class SessionInteractionModel {
  readonly #states = new Map<string, SessionInteractionState>();
  #rendererId: number | null = null;
  #windowVisible = false;
  #windowFocused = false;
  #committedPane:
    | {
        senderId: number;
        workspaceId: string;
        sessionId: string;
      }
    | null = null;
  #readConfirmedSessionId: string | null = null;

  constructor(
    private readonly persistence: InteractionPersistenceBoundary,
    private readonly runLiveness: VerifiedRunLiveness,
    private readonly logSink: StructuredLogSink =
      consoleStructuredLogSink
  ) {}

  connectRenderer(sender: RendererIdentity): InteractionSnapshot {
    const summaries = this.persistence.listAllSessionSummaries();
    const sessionIds = new Set(
      summaries.map(({ session }) => session.id)
    );
    for (const sessionId of this.#states.keys()) {
      if (!sessionIds.has(sessionId)) {
        this.#states.delete(sessionId);
      }
    }
    for (const summary of summaries) {
      const { session } = summary;
      const existing = this.#states.get(session.id);
      const next = this.#composeState(
        summary,
        existing?.revision ?? 0,
        existing?.unreadOutput ?? false
      );
      if (
        existing !== undefined &&
        !hasSameObservableState(existing, next)
      ) {
        next.revision = existing.revision + 1;
      }
      this.#states.set(session.id, next);
    }
    this.#rendererId = sender.id;
    this.#committedPane = null;
    this.#readConfirmedSessionId = null;
    return {
      sessions: summaries.map(({ session }) =>
        cloneState(this.#states.get(session.id)!)
      )
    };
  }

  disconnectRenderer(senderId: number): void {
    if (this.#rendererId !== senderId) {
      return;
    }
    this.#rendererId = null;
    this.#committedPane = null;
    this.#readConfirmedSessionId = null;
  }

  observe(
    event: InteractionEvent
  ): SessionInteractionState | null {
    if (event.type === 'window-readability') {
      this.#windowVisible = event.visible;
      this.#windowFocused = event.focused;
      if (!event.visible || !event.focused) {
        this.#readConfirmedSessionId = null;
      }
      return null;
    }
    if (event.type === 'pane-selection-committed') {
      this.#assertConnectedSender(event.senderId);
      const existing = this.#states.get(event.sessionId);
      const state =
        existing ?? this.#discoverSession(event.sessionId);
      if (
        state === undefined ||
        state.workspaceId !== event.workspaceId
      ) {
        throw new SessionInteractionModelError(
          'SESSION_NOT_ACTIVE',
          `Session ${event.sessionId} is not part of Workspace ${event.workspaceId}`
        );
      }
      const catalog = this.persistence.readCatalogSnapshot();
      if (
        catalog.activeWorkspace?.workspace.id !==
          event.workspaceId ||
        catalog.activeWorkspace.layout?.activeSessionId !==
          event.sessionId
      ) {
        throw new SessionInteractionModelError(
          'SESSION_NOT_ACTIVE',
          `Session ${event.sessionId} is not the persisted Active Pane`
        );
      }
      this.#committedPane = {
        senderId: event.senderId,
        workspaceId: event.workspaceId,
        sessionId: event.sessionId
      };
      this.#readConfirmedSessionId = null;
      return existing === undefined ? cloneState(state) : null;
    }
    if (event.type === 'mark-read') {
      return this.#markRead(event);
    }
    if (event.type === 'prompt-target-check') {
      this.#assertPromptTarget(event);
      return null;
    }

    const summary = this.persistence
      .listAllSessionSummaries()
      .find(({ session }) => session.id === event.sessionId);
    if (summary === undefined) {
      throw new SessionInteractionModelError(
        'UNKNOWN_SESSION',
        `Unknown Session ${event.sessionId}`
      );
    }
    if (summary.latestRun?.id !== event.runId) {
      throw new SessionInteractionModelError(
        'STALE_RUN',
        `Run ${event.runId} is not the latest Run for Session ${event.sessionId}`
      );
    }

    const current = this.#states.get(event.sessionId);
    if (event.type === 'pty-output') {
      const verified = this.#composeState(
        summary,
        current?.revision ?? 0,
        current?.unreadOutput ?? false
      );
      if (!verified.hasActiveRun) {
        throw new SessionInteractionModelError(
          'STALE_RUN',
          `Run ${event.runId} is not a verified active Run for Session ${event.sessionId}`
        );
      }
      const state = current ?? verified;
      if (this.#isReadable(event.sessionId)) {
        return null;
      }
      if (state.unreadOutput) {
        return null;
      }
      const next = {
        ...state,
        revision:
          current === undefined ? 0 : current.revision + 1,
        unreadOutput: true
      };
      this.#states.set(event.sessionId, next);
      this.#logUnreadChange(
        'session.interaction.unread.set',
        next,
        event.runId,
        'output-not-readable'
      );
      return cloneState(next);
    }

    const next = this.#composeState(
      summary,
      current?.revision ?? 0,
      current?.unreadOutput ?? false
    );
    if (
      current !== undefined &&
      hasSameObservableState(current, next)
    ) {
      return null;
    }
    next.revision =
      current === undefined ? 0 : current.revision + 1;
    this.#states.set(event.sessionId, next);
    return cloneState(next);
  }

  #markRead(event: {
    senderId: number;
    sessionId: string;
  }): SessionInteractionState | null {
    this.#assertConnectedSender(event.senderId);
    const state = this.#states.get(event.sessionId);
    if (state === undefined) {
      throw new SessionInteractionModelError(
        'UNKNOWN_SESSION',
        `Unknown Session ${event.sessionId}`
      );
    }
    const committedPane = this.#committedPane;
    if (
      !this.#windowVisible ||
      !this.#windowFocused ||
      committedPane === null ||
      committedPane.senderId !== event.senderId ||
      committedPane.sessionId !== event.sessionId ||
      committedPane.workspaceId !== state.workspaceId
    ) {
      throw new SessionInteractionModelError(
        'SESSION_NOT_READABLE',
        `Session ${event.sessionId} is not readable by Renderer ${event.senderId}`
      );
    }
    const catalog = this.persistence.readCatalogSnapshot();
    if (
      catalog.activeWorkspace?.workspace.id !==
        state.workspaceId ||
      catalog.activeWorkspace.layout?.activeSessionId !==
        event.sessionId
    ) {
      throw new SessionInteractionModelError(
        'SESSION_NOT_ACTIVE',
        `Session ${event.sessionId} is not the persisted Active Pane`
      );
    }

    this.#readConfirmedSessionId = event.sessionId;
    if (!state.unreadOutput) {
      return null;
    }
    const next = {
      ...state,
      revision: state.revision + 1,
      unreadOutput: false
    };
    this.#states.set(event.sessionId, next);
    this.#logUnreadChange(
      'session.interaction.unread.cleared',
      next,
      next.latestRun?.id,
      'renderer-mark-read'
    );
    return cloneState(next);
  }

  #assertPromptTarget(event: {
    senderId: number;
    sessionId: string;
    runId: string;
  }): void {
    this.#assertConnectedSender(event.senderId);
    const state = this.#states.get(event.sessionId);
    if (state === undefined) {
      throw new SessionInteractionModelError(
        'UNKNOWN_SESSION',
        `Unknown Session ${event.sessionId}`
      );
    }
    if (!this.#isReadable(event.sessionId)) {
      throw new SessionInteractionModelError(
        'SESSION_NOT_READABLE',
        `Session ${event.sessionId} is not readable by Renderer ${event.senderId}`
      );
    }
    const catalog = this.persistence.readCatalogSnapshot();
    if (
      catalog.activeWorkspace?.workspace.id !==
        state.workspaceId ||
      catalog.activeWorkspace.layout?.activeSessionId !==
        event.sessionId
    ) {
      throw new SessionInteractionModelError(
        'SESSION_NOT_ACTIVE',
        `Session ${event.sessionId} is not the persisted Active Pane`
      );
    }
    const summary = this.persistence
      .listAllSessionSummaries()
      .find(({ session }) => session.id === event.sessionId);
    if (
      summary?.latestRun?.id !== event.runId ||
      summary.latestRun.status !== 'running'
    ) {
      throw new SessionInteractionModelError(
        'STALE_RUN',
        `Run ${event.runId} is not the running Run for Session ${event.sessionId}`
      );
    }
    if (
      !this.runLiveness.isActiveRun({
        runId: event.runId,
        sessionId: event.sessionId
      })
    ) {
      throw new SessionInteractionModelError(
        'STALE_RUN',
        `Run ${event.runId} is not a verified active Run for Session ${event.sessionId}`
      );
    }
  }

  #assertConnectedSender(senderId: number): void {
    if (this.#rendererId !== senderId) {
      throw new SessionInteractionModelError(
        'SESSION_NOT_READABLE',
        `Renderer ${senderId} is not the connected Renderer`
      );
    }
  }

  #discoverSession(
    sessionId: string
  ): SessionInteractionState | undefined {
    const summary = this.persistence
      .listAllSessionSummaries()
      .find(({ session }) => session.id === sessionId);
    if (summary === undefined) {
      return undefined;
    }
    const state = this.#composeState(summary, 0, false);
    this.#states.set(sessionId, state);
    return state;
  }

  #isReadable(sessionId: string): boolean {
    return (
      this.#rendererId !== null &&
      this.#windowVisible &&
      this.#windowFocused &&
      this.#committedPane?.senderId === this.#rendererId &&
      this.#committedPane.sessionId === sessionId &&
      this.#readConfirmedSessionId === sessionId
    );
  }

  #logUnreadChange(
    event: string,
    state: SessionInteractionState,
    runId: string | undefined,
    reason: string
  ): void {
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-interaction',
      event,
      runId,
      durationMs: undefined,
      context: {
        workspaceId: state.workspaceId,
        sessionId: state.sessionId,
        revision: state.revision,
        reason
      },
      error: undefined
    });
  }

  #composeState(
    summary: ReturnType<
      InteractionPersistenceBoundary['listAllSessionSummaries']
    >[number],
    revision: number,
    unreadOutput: boolean
  ): SessionInteractionState {
    const { session, latestRun } = summary;
    return {
      sessionId: session.id,
      workspaceId: session.workspaceId,
      revision,
      latestRun,
      hasActiveRun:
        latestRun !== null &&
        ACTIVE_RUN_STATUSES.has(latestRun.status) &&
        this.runLiveness.isActiveRun({
          runId: latestRun.id,
          sessionId: session.id
        }),
      unreadOutput
    };
  }
}

function cloneState(
  state: SessionInteractionState
): SessionInteractionState {
  return {
    ...state,
    latestRun:
      state.latestRun === null
        ? null
        : { ...state.latestRun }
  };
}

function hasSameObservableState(
  left: SessionInteractionState,
  right: SessionInteractionState
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.workspaceId === right.workspaceId &&
    left.hasActiveRun === right.hasActiveRun &&
    left.unreadOutput === right.unreadOutput &&
    JSON.stringify(left.latestRun) ===
      JSON.stringify(right.latestRun)
  );
}
