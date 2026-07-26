import {
  afterEach,
  describe,
  expect,
  test,
  vi
} from 'vitest';

import { PromptCoordinator } from '../src-main/prompt/prompt-coordinator';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('PromptCoordinator', () => {
  test('persists and deletes isolated per-Session drafts', () => {
    const persistence = createPersistence();
    const active = persistence.bootstrap().activeWorkspace!;
    const firstSessionId = active.sessions[0]!.session.id;
    const second = persistence.createSession({
      workspaceId: active.workspace.id,
      title: 'Second',
      cwd: active.workspace.cwd,
      shellProfileId: 'powershell-7'
    });
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {}
      },
      now: () => '2026-07-26T01:02:03.000Z'
    });

    expect(
      coordinator.saveDraft({
        sessionId: firstSessionId,
        content: 'first draft'
      })
    ).toMatchObject({
      sessionId: firstSessionId,
      draft: {
        content: 'first draft',
        updatedAt: '2026-07-26T01:02:03.000Z'
      },
      history: []
    });
    expect(coordinator.load(second.id)).toMatchObject({
      sessionId: second.id,
      draft: {
        content: '',
        updatedAt: null
      },
      history: []
    });

    coordinator.saveDraft({
      sessionId: firstSessionId,
      content: ''
    });

    expect(coordinator.load(firstSessionId).draft).toEqual({
      content: '',
      updatedAt: null
    });
    expect(
      persistence.database
        .prepare(
          'SELECT COUNT(*) AS count FROM prompt_drafts'
        )
        .get()
    ).toEqual({ count: 0 });
  });

  test('delivers one normalized terminal write and records the exact Prompt', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_242);
    const assertWritableTarget = vi.fn();
    const write = vi.fn();
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: { assertWritableTarget },
      terminalWriter: { write },
      now: () => '2026-07-26T02:03:04.000Z'
    });
    const content = 'first\r\nsecond\n第三';
    coordinator.saveDraft({ sessionId, content });
    const submissionId = crypto.randomUUID();

    const result = coordinator.send({
      senderId: 42,
      submissionId,
      sessionId,
      runId: run.id,
      content
    });

    expect(assertWritableTarget).toHaveBeenCalledExactlyOnceWith({
      senderId: 42,
      sessionId,
      runId: run.id
    });
    expect(write).toHaveBeenCalledExactlyOnceWith({
      runId: run.id,
      data: 'first\rsecond\r第三\r'
    });
    expect(result).toMatchObject({
      delivery: 'delivered',
      snapshot: {
        sessionId,
        draft: {
          content: '',
          updatedAt: null
        },
        history: [
          {
            submissionId,
            sessionId,
            runId: run.id,
            content,
            createdAt: '2026-07-26T02:03:04.000Z'
          }
        ]
      }
    });
  });

  test('returns recorded delivery without writing twice for the same submission', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_243);
    const assertWritableTarget = vi.fn();
    const write = vi.fn();
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: { assertWritableTarget },
      terminalWriter: { write }
    });
    const submission = {
      senderId: 43,
      submissionId: crypto.randomUUID(),
      sessionId,
      runId: run.id,
      content: 'only once'
    };

    const first = coordinator.send(submission);
    const repeated = coordinator.send(submission);

    expect(repeated).toEqual(first);
    expect(assertWritableTarget).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('reports unknown delivery without recording history or clearing the draft', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_244);
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {
          throw new Error('write acknowledgement unavailable');
        }
      }
    });
    coordinator.saveDraft({
      sessionId,
      content: 'retain me'
    });

    expect(() =>
      coordinator.send({
        senderId: 44,
        submissionId: crypto.randomUUID(),
        sessionId,
        runId: run.id,
        content: 'retain me'
      })
    ).toThrow(
      expect.objectContaining({
        code: 'PROMPT_DELIVERY_UNKNOWN',
        delivery: 'unknown'
      })
    );
    expect(coordinator.load(sessionId)).toMatchObject({
      draft: { content: 'retain me' },
      history: []
    });
  });

  test('reports delivered when history persistence fails after the terminal write', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_245);
    const write = vi.fn();
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: { write }
    });
    coordinator.saveDraft({
      sessionId,
      content: 'already sent'
    });
    persistence.database.exec(`
      CREATE TRIGGER reject_prompt_history
      BEFORE INSERT ON prompt_history
      BEGIN
        SELECT RAISE(FAIL, 'forced history failure');
      END;
    `);

    expect(() =>
      coordinator.send({
        senderId: 45,
        submissionId: crypto.randomUUID(),
        sessionId,
        runId: run.id,
        content: 'already sent'
      })
    ).toThrow(
      expect.objectContaining({
        code: 'PROMPT_DELIVERED_PERSISTENCE_FAILED',
        delivery: 'delivered'
      })
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(coordinator.load(sessionId)).toMatchObject({
      draft: { content: 'already sent' },
      history: []
    });
  });

  test('logs correlated submission phases without Prompt content', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_248);
    const logs: StructuredLogEntry[] = [];
    const content = 'secret multiline\nprompt';
    const submissionId = crypto.randomUUID();
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {}
      },
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    coordinator.send({
      senderId: 46,
      submissionId,
      sessionId,
      runId: run.id,
      content
    });

    expect(
      logs
        .filter(
          ({ event }) => event === 'prompt.submission.phase'
        )
        .map(({ context }) => context.phase)
    ).toEqual([
      'started',
      'target-verified',
      'terminal-write',
      'persistence'
    ]);
    expect(logs).toContainEqual(
      expect.objectContaining({
        runId: run.id,
        context: expect.objectContaining({
          submissionId,
          sessionId,
          byteLength: Buffer.byteLength(content, 'utf8'),
          lineCount: 2
        })
      })
    );
    expect(JSON.stringify(logs)).not.toContain(content);
  });

  test('Session close cascades its draft and delivered Prompt history', () => {
    const persistence = createPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_249);
    const coordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget() {}
      },
      terminalWriter: {
        write() {}
      }
    });
    coordinator.saveDraft({
      sessionId,
      content: 'draft before delivery'
    });
    coordinator.send({
      senderId: 47,
      submissionId: crypto.randomUUID(),
      sessionId,
      runId: run.id,
      content: 'delivered history'
    });
    coordinator.saveDraft({
      sessionId,
      content: 'draft after delivery'
    });
    persistence.markRunTerminal(run.id, {
      status: 'exited',
      exitCode: 0,
      signal: null,
      stopReason: 'test'
    });

    persistence.closeSession(sessionId);

    expect(
      persistence.database
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM prompt_drafts) AS drafts,
             (SELECT COUNT(*) FROM prompt_history) AS history`
        )
        .get()
    ).toEqual({ drafts: 0, history: 0 });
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
