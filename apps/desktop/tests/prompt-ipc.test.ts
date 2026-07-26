import { afterEach, describe, expect, test } from 'vitest';

import {
  registerPromptIpcHandlers,
  type PromptIpcMainBoundary,
  type PromptInvokeEvent
} from '../src-main/ipc/prompt-ipc';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import { PromptCoordinator } from '../src-main/prompt/prompt-coordinator';
import {
  promptChannels,
  promptComposerResultSchema,
  promptSendResultSchema
} from '../src-shared/prompt-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('Prompt IPC', () => {
  test('loads and saves drafts without logging Prompt content', async () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {}
      }
    });
    const ipcMain = new FakeIpcMain();
    const logs: StructuredLogEntry[] = [];
    registerPromptIpcHandlers({
      ipcMain,
      coordinator,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });
    const content = 'private prompt content';

    const saved = promptComposerResultSchema.parse(
      await ipcMain.invoke(
        promptChannels.saveDraft,
        new FakeWebContents(91),
        { sessionId, content }
      )
    );
    const loaded = promptComposerResultSchema.parse(
      await ipcMain.invoke(
        promptChannels.load,
        new FakeWebContents(91),
        { sessionId }
      )
    );

    expect(saved).toMatchObject({
      ok: true,
      value: {
        sessionId,
        draft: { content }
      }
    });
    expect(loaded).toEqual(saved);
    expect(JSON.stringify(logs)).not.toContain(content);
  });

  test('preserves unknown terminal delivery on prompt:send', async () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_247);
    const content = 'do not retry me';
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {
          throw new Error('uncertain write');
        }
      }
    });
    const ipcMain = new FakeIpcMain();
    const logs: StructuredLogEntry[] = [];
    registerPromptIpcHandlers({
      ipcMain,
      coordinator,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    const result = promptSendResultSchema.parse(
      await ipcMain.invoke(
        promptChannels.send,
        new FakeWebContents(92),
        {
          submissionId: crypto.randomUUID(),
          sessionId,
          runId: run.id,
          content
        }
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'PROMPT_DELIVERY_UNKNOWN',
        delivery: 'unknown'
      }
    });
    expect(JSON.stringify(logs)).not.toContain(content);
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
  event: PromptInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements PromptIpcMainBoundary {
  readonly #handlers = new Map<string, InvokeHandler>();

  handle(channel: string, listener: InvokeHandler): void {
    this.#handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel);
  }

  async invoke(
    channel: string,
    sender: FakeWebContents,
    payload: unknown
  ): Promise<unknown> {
    const handler = this.#handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`Missing handler: ${channel}`);
    }
    return await handler({ sender }, payload);
  }
}

class FakeWebContents {
  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(): void {}
}
