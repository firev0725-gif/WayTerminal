import { describe, expect, test, vi } from 'vitest';

import { createAgentStatusApi } from '../src-preload/agent-status-api';
import type { IpcRendererListener } from '../src-preload/terminal-api';
import {
  agentStatusChannels,
  type AgentStatusSnapshot
} from '../src-shared/adapter-contract';

describe('preload AgentStatus API', () => {
  test('validates snapshot requests, results, and revisioned pushes at the sandbox boundary', async () => {
    const workspaceId = crypto.randomUUID();
    const update = agentStatusSnapshot();
    const response = {
      ok: true as const,
      value: {
        snapshots: [update]
      }
    };
    const listeners = new Map<string, IpcRendererListener>();
    const removed: IpcRendererListener[] = [];
    const invoke = vi.fn(async () => response);
    const api = createAgentStatusApi({
      invoke,
      on(channel, listener) {
        listeners.set(channel, listener);
      },
      removeListener(_channel, listener) {
        removed.push(listener);
      }
    });
    const onUpdated = vi.fn();
    const unsubscribe = api.onUpdated(onUpdated);

    await expect(api.snapshot({ workspaceId })).resolves.toEqual(response);
    listeners.get(agentStatusChannels.updated)?.({}, update);
    unsubscribe();

    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      agentStatusChannels.snapshot,
      { workspaceId }
    );
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(update);
    expect(removed).toEqual([
      listeners.get(agentStatusChannels.updated)
    ]);
  });

  test('rejects an invalid push before it reaches the Renderer listener', () => {
    const listeners = new Map<string, IpcRendererListener>();
    const api = createAgentStatusApi({
      invoke: async () => {
        throw new Error('snapshot invoke is not used in this test');
      },
      on(channel, listener) {
        listeners.set(channel, listener);
      },
      removeListener: () => undefined
    });
    const onUpdated = vi.fn();
    api.onUpdated(onUpdated);

    expect(() => {
      listeners.get(agentStatusChannels.updated)?.(
        {},
        {
          ...agentStatusSnapshot(),
          revision: -1
        }
      );
    }).toThrow();
    expect(onUpdated).not.toHaveBeenCalled();
  });
});

function agentStatusSnapshot(): AgentStatusSnapshot {
  return {
    sessionId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    agentKind: 'codex',
    activity: 'working',
    attention: 'approval_required',
    integrationHealth: 'healthy',
    capabilities: {
      activity: true,
      attention: {
        approval: true,
        input: false
      }
    },
    source: {
      adapterVersion: '0.145.0',
      contractVersion: 1
    },
    lastEvent: {
      eventId: 'event-3',
      kind: 'attention',
      occurredAt: '2026-07-29T00:00:03.000Z'
    },
    degradation: null,
    revision: 3
  };
}
