import { afterEach, describe, expect, test } from 'vitest';

import {
  registerInteractionIpcHandlers,
  type InteractionIpcMainBoundary,
  type InteractionInvokeEvent
} from '../src-main/ipc/interaction-ipc';
import { SessionInteractionModel } from '../src-main/interaction/session-interaction-model';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import {
  interactionChannels,
  interactionMarkReadResultSchema
} from '../src-shared/interaction-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('interaction IPC handlers', () => {
  test('markRead validates the exact Renderer and broadcasts the returned state', async () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    const model = new SessionInteractionModel(
      persistence,
      {
        isActiveRun: ({ runId }) => runId === run.id
      },
      { write: () => undefined }
    );
    const sender = new FakeWebContents(91);
    model.connectRenderer(sender);
    model.observe({
      type: 'pty-output',
      sessionId: session.id,
      runId: run.id
    });
    model.observe({
      type: 'window-readability',
      visible: true,
      focused: true
    });
    model.observe({
      type: 'pane-selection-committed',
      senderId: sender.id,
      workspaceId: session.workspaceId,
      sessionId: session.id
    });
    const ipcMain = new FakeIpcMain();
    registerInteractionIpcHandlers({
      ipcMain,
      interactionModel: model,
      logSink: { write: () => undefined }
    });

    const result = interactionMarkReadResultSchema.parse(
      await ipcMain.invoke(sender, { sessionId: session.id })
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        sessionId: session.id,
        revision: 2,
        unreadOutput: false
      }
    });
    expect(sender.messages).toEqual([
      {
        channel: interactionChannels.changed,
        payload: result.ok ? result.value : null
      }
    ]);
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
  event: InteractionInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements InteractionIpcMainBoundary {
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
    const handler = this.#handlers.get(interactionChannels.markRead);
    if (handler === undefined) {
      throw new Error('Missing interaction:markRead handler');
    }
    return await handler({ sender }, payload);
  }
}

class FakeWebContents {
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
