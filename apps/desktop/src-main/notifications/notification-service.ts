import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';

export type AgentNotificationKind =
  | 'attention-required'
  | 'turn-finished';

export interface StructuredAgentNotificationIntent {
  source: {
    type: 'structured-agent-event';
    adapterId: string;
    eventId: string;
  };
  kind: AgentNotificationKind;
  workspaceId: string;
  sessionId: string;
  title: string;
  body: string;
}

export interface StructuredNotificationSourceValidator {
  isTrusted(intent: StructuredAgentNotificationIntent): boolean;
}

export interface NotificationAdapter {
  show(input: {
    title: string;
    body: string;
    onClick(): void;
  }): void;
}

export interface NotificationTargetRouter {
  route(target: {
    workspaceId: string;
    sessionId: string;
  }): void;
}

export type NotificationResult =
  | {
      status: 'shown';
      sourceEventId: string;
    }
  | {
      status: 'suppressed';
      sourceEventId: string;
      reason: 'untrusted-source' | 'duplicate';
    };

interface NotificationServiceOptions {
  sourceValidator: StructuredNotificationSourceValidator;
  adapter: NotificationAdapter;
  targetRouter: NotificationTargetRouter;
  logSink?: StructuredLogSink;
}

export class NotificationService {
  readonly #seenSourceEventIds = new Set<string>();
  readonly #sourceValidator: StructuredNotificationSourceValidator;
  readonly #adapter: NotificationAdapter;
  readonly #targetRouter: NotificationTargetRouter;
  readonly #logSink: StructuredLogSink;

  constructor(options: NotificationServiceOptions) {
    this.#sourceValidator = options.sourceValidator;
    this.#adapter = options.adapter;
    this.#targetRouter = options.targetRouter;
    this.#logSink =
      options.logSink ?? consoleStructuredLogSink;
  }

  publish(
    intent: StructuredAgentNotificationIntent
  ): NotificationResult {
    const startedAt = performance.now();
    const sourceEventId = intent.source.eventId;
    let trusted: boolean;
    try {
      trusted = this.#sourceValidator.isTrusted(intent);
    } catch (cause) {
      this.#logDecision(
        'notification.validation_failed',
        intent,
        startedAt,
        {},
        cause
      );
      throw cause;
    }
    if (!trusted) {
      this.#logDecision(
        'notification.suppressed',
        intent,
        startedAt,
        { reason: 'untrusted-source' }
      );
      return {
        status: 'suppressed',
        sourceEventId,
        reason: 'untrusted-source'
      };
    }
    if (this.#seenSourceEventIds.has(sourceEventId)) {
      this.#logDecision(
        'notification.suppressed',
        intent,
        startedAt,
        { reason: 'duplicate' }
      );
      return {
        status: 'suppressed',
        sourceEventId,
        reason: 'duplicate'
      };
    }

    try {
      this.#adapter.show({
        title: intent.title,
        body: intent.body,
        onClick: () => {
          try {
            this.#targetRouter.route({
              workspaceId: intent.workspaceId,
              sessionId: intent.sessionId
            });
            this.#logDecision(
              'notification.clicked',
              intent,
              startedAt
            );
          } catch (cause) {
            this.#logDecision(
              'notification.click_failed',
              intent,
              startedAt,
              {},
              cause
            );
            throw cause;
          }
        }
      });
    } catch (cause) {
      this.#logDecision(
        'notification.show_failed',
        intent,
        startedAt,
        {},
        cause
      );
      throw cause;
    }
    this.#seenSourceEventIds.add(sourceEventId);
    this.#logDecision(
      'notification.shown',
      intent,
      startedAt
    );
    return {
      status: 'shown',
      sourceEventId
    };
  }

  #logDecision(
    event: string,
    intent: StructuredAgentNotificationIntent,
    startedAt: number,
    extraContext: Record<string, unknown> = {},
    cause?: unknown
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: cause === undefined ? 'info' : 'error',
      component: 'notification-service',
      event,
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {
        adapterId: intent.source.adapterId,
        sourceEventId: intent.source.eventId,
        kind: intent.kind,
        workspaceId: intent.workspaceId,
        sessionId: intent.sessionId,
        ...extraContext
      },
      error:
        cause === undefined
          ? undefined
          : serializeError(
              cause instanceof Error
                ? cause
                : new Error(String(cause))
            )
    });
  }
}
