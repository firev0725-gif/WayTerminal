import { ZodError } from 'zod';

import type { AgentStatusModel } from '../agent-status/agent-status-model';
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
import {
  agentStatusChannels,
  agentStatusSnapshotListSchema,
  agentStatusSnapshotRequestSchema,
  agentStatusSnapshotSchema,
  type AgentStatusErrorCode,
  type AgentStatusSnapshotRequest,
  type AgentStatusSnapshotResult
} from '../../src-shared/adapter-contract';

export interface AgentStatusInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: AgentStatusInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface AgentStatusIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterAgentStatusIpcOptions {
  ipcMain: AgentStatusIpcMainBoundary;
  persistence: Pick<PersistenceGateway, 'getWorkspace'>;
  model: Pick<AgentStatusModel, 'list' | 'onChanged'>;
  logSink?: StructuredLogSink;
}

interface AgentStatusSubscriber {
  readonly sender: WebContentsBoundary;
  readonly workspaceId: string;
}

export function registerAgentStatusIpcHandlers({
  ipcMain,
  persistence,
  model,
  logSink = consoleStructuredLogSink
}: RegisterAgentStatusIpcOptions): () => void {
  const subscribers = new Map<number, AgentStatusSubscriber>();
  const unsubscribeModel = model.onChanged(({ workspaceId, snapshot }) => {
    const payload = agentStatusSnapshotSchema.parse(snapshot);
    for (const [senderId, subscriber] of subscribers) {
      const { sender } = subscriber;
      // Destruction cleanup precedes routing. Otherwise a Renderer scoped
      // to a quiet Workspace could stay retained forever merely because
      // every later update belonged elsewhere.
      if (sender.isDestroyed()) {
        subscribers.delete(senderId);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'warn',
          component: 'agent-status-ipc',
          event: 'agent.status.push.skipped',
          runId: payload.runId ?? undefined,
          durationMs: undefined,
          context: {
            channel: agentStatusChannels.updated,
            senderId,
            sessionId: payload.sessionId,
            workspaceId,
            subscriberWorkspaceId: subscriber.workspaceId,
            reason: 'renderer-destroyed'
          },
          error: undefined
        });
        continue;
      }
      if (subscriber.workspaceId !== workspaceId) {
        continue;
      }
      try {
        sender.send(agentStatusChannels.updated, payload);
      } catch (cause) {
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'agent-status-ipc',
          event: 'agent.status.push.failed',
          runId: payload.runId ?? undefined,
          durationMs: undefined,
          context: {
            channel: agentStatusChannels.updated,
            senderId,
            sessionId: payload.sessionId,
            workspaceId,
            subscriberWorkspaceId: subscriber.workspaceId
          },
          error: serializeError(cause)
        });
      }
    }
  });

  ipcMain.handle(
    agentStatusChannels.snapshot,
    (event, payload): AgentStatusSnapshotResult => {
      const startedAt = performance.now();
      try {
        const request = parseSnapshotRequest(payload);
        persistence.getWorkspace(request.workspaceId);
        const value = agentStatusSnapshotListSchema.parse({
          snapshots: [...model.list(request.workspaceId)]
        });
        subscribers.set(event.sender.id, {
          sender: event.sender,
          workspaceId: request.workspaceId
        });
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'agent-status-ipc',
          event: 'agent.status.snapshot.succeeded',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: agentStatusChannels.snapshot,
            senderId: event.sender.id,
            workspaceId: request.workspaceId,
            snapshotCount: value.snapshots.length
          },
          error: undefined
        });
        return {
          ok: true,
          value
        };
      } catch (cause) {
        const error = toAgentStatusIpcError(cause);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'agent-status-ipc',
          event: 'ipc.request.failed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: agentStatusChannels.snapshot,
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
    unsubscribeModel();
    subscribers.clear();
    ipcMain.removeHandler(agentStatusChannels.snapshot);
  };
}

class AgentStatusIpcError extends Error {
  constructor(
    readonly code: AgentStatusErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'AgentStatusIpcError';
  }
}

function toAgentStatusIpcError(
  cause: unknown
): AgentStatusIpcError {
  if (cause instanceof AgentStatusIpcError) {
    return cause;
  }
  if (
    cause instanceof PersistenceError &&
    cause.code === 'UNKNOWN_WORKSPACE'
  ) {
    return new AgentStatusIpcError(
      'UNKNOWN_WORKSPACE',
      cause.message,
      { cause }
    );
  }
  return new AgentStatusIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${agentStatusChannels.snapshot} failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function parseSnapshotRequest(
  payload: unknown
): AgentStatusSnapshotRequest {
  try {
    return agentStatusSnapshotRequestSchema.parse(payload);
  } catch (cause) {
    if (cause instanceof ZodError) {
      throw new AgentStatusIpcError(
        'INVALID_REQUEST',
        `Invalid ${agentStatusChannels.snapshot} payload: ${cause.message}`,
        { cause }
      );
    }
    throw cause;
  }
}
