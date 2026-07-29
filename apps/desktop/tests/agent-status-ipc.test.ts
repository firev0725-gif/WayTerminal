import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { AgentStatusModel } from '../src-main/agent-status/agent-status-model';
import {
  registerAgentStatusIpcHandlers,
  type AgentStatusIpcMainBoundary,
  type AgentStatusInvokeEvent
} from '../src-main/ipc/agent-status-ipc';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import type { WebContentsBoundary } from '../src-main/runtime/run-ownership';
import {
  agentStatusChannels,
  agentStatusSnapshotResultSchema,
  agentStatusSnapshotSchema,
  type AgentStatusSnapshot
} from '../src-shared/adapter-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('AgentStatus IPC handlers', () => {
  test('returns only the requested Workspace snapshot list', async () => {
    const persistence = createPersistence();
    const firstWorkspaceId = persistence.listWorkspaces()[0]!.id;
    const secondCatalog = persistence.createWorkspace({
      name: 'Desktop',
      rootPath: path.join(process.cwd(), 'apps', 'desktop')
    });
    const secondWorkspaceId =
      secondCatalog.activeWorkspace!.workspace.id;
    const summaries = persistence.listAllSessionSummaries();
    const firstSession = summaries.find(
      ({ session }) => session.workspaceId === firstWorkspaceId
    )!.session;
    const secondSession = summaries.find(
      ({ session }) => session.workspaceId === secondWorkspaceId
    )!.session;
    const model = new AgentStatusModel({
      write: () => undefined
    });
    model.runStarted({
      sessionId: firstSession.id,
      workspaceId: firstWorkspaceId,
      runId: crypto.randomUUID()
    });
    model.runStarted({
      sessionId: secondSession.id,
      workspaceId: secondWorkspaceId,
      runId: crypto.randomUUID()
    });
    const ipcMain = new FakeIpcMain();
    registerAgentStatusIpcHandlers({
      ipcMain,
      persistence,
      model,
      logSink: { write: () => undefined }
    });

    const result = agentStatusSnapshotResultSchema.parse(
      await ipcMain.invoke(new FakeWebContents(71), {
        workspaceId: firstWorkspaceId
      })
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        snapshots: [
          {
            sessionId: firstSession.id,
            revision: 0
          }
        ]
      }
    });
  });

  test('pushes revisioned updates to a Renderer after snapshot hydration', async () => {
    const persistence = createPersistence();
    const workspace = persistence.listWorkspaces()[0]!;
    const session = persistence
      .listAllSessionSummaries()
      .find(
        ({ session: candidate }) =>
          candidate.workspaceId === workspace.id
      )!.session;
    const model = new AgentStatusModel({
      write: () => undefined
    });
    const ipcMain = new FakeIpcMain();
    const unregister = registerAgentStatusIpcHandlers({
      ipcMain,
      persistence,
      model,
      logSink: { write: () => undefined }
    });
    const sender = new FakeWebContents(72);
    await ipcMain.invoke(sender, { workspaceId: workspace.id });

    model.runStarted({
      sessionId: session.id,
      workspaceId: workspace.id,
      runId: crypto.randomUUID()
    });

    expect(sender.messages).toHaveLength(1);
    expect(sender.messages[0]!.channel).toBe(
      agentStatusChannels.updated
    );
    expect(
      agentStatusSnapshotSchema.parse(sender.messages[0]!.payload)
    ).toMatchObject({
      sessionId: session.id,
      revision: 0
    });

    unregister();
    model.runStarted({
      sessionId: session.id,
      workspaceId: workspace.id,
      runId: crypto.randomUUID()
    });
    expect(sender.messages).toHaveLength(1);
  });

  test('distinguishes an invalid Renderer request from an invalid Main snapshot', async () => {
    const persistence = createPersistence();
    const workspace = persistence.listWorkspaces()[0]!;
    const invalidRequestIpc = new FakeIpcMain();
    const model = new AgentStatusModel({
      write: () => undefined
    });
    registerAgentStatusIpcHandlers({
      ipcMain: invalidRequestIpc,
      persistence,
      model,
      logSink: { write: () => undefined }
    });

    await expect(
      invalidRequestIpc.invoke(new FakeWebContents(73), {})
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_REQUEST'
      }
    });
    await expect(
      invalidRequestIpc.invoke(new FakeWebContents(73), {
        workspaceId: crypto.randomUUID()
      })
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'UNKNOWN_WORKSPACE'
      }
    });

    const invalidSnapshotIpc = new FakeIpcMain();
    registerAgentStatusIpcHandlers({
      ipcMain: invalidSnapshotIpc,
      persistence,
      model: {
        list: () => [{} as AgentStatusSnapshot],
        onChanged: () => () => undefined
      },
      logSink: { write: () => undefined }
    });

    await expect(
      invalidSnapshotIpc.invoke(new FakeWebContents(74), {
        workspaceId: workspace.id
      })
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR'
      }
    });
  });
});

function createPersistence(): PersistenceGateway {
  const persistence = new PersistenceGateway({
    memory: true,
    defaultWorkspaceCwd: process.cwd()
  });
  gateways.push(persistence);
  persistence.initialize();
  persistence.createWorkspace({
    name: 'WayTerminal',
    rootPath: process.cwd()
  });
  return persistence;
}

type InvokeHandler = (
  event: AgentStatusInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements AgentStatusIpcMainBoundary {
  readonly #handlers = new Map<string, InvokeHandler>();

  handle(channel: string, listener: InvokeHandler): void {
    this.#handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel);
  }

  async invoke(
    sender: FakeWebContents,
    payload: unknown
  ): Promise<unknown> {
    const handler = this.#handlers.get(agentStatusChannels.snapshot);
    if (handler === undefined) {
      throw new Error('Missing agentStatus:snapshot handler');
    }
    return await handler({ sender }, payload);
  }
}

class FakeWebContents implements WebContentsBoundary {
  readonly messages: Array<{
    channel: string;
    payload: unknown;
  }> = [];

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(channel: string, payload: unknown): void {
    this.messages.push({ channel, payload });
  }
}
