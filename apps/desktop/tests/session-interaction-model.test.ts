import { afterEach, describe, expect, test } from 'vitest';

import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import { SessionInteractionModel } from '../src-main/interaction/session-interaction-model';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('SessionInteractionModel', () => {
  test('connectRenderer returns an authoritative initial state for every persisted Session', () => {
    const persistence = createPersistence();
    const summary = persistence.listAllSessionSummaries()[0]!;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: () => false
    });

    const snapshot = model.connectRenderer({ id: 71 });

    expect(snapshot).toEqual({
      sessions: [
        {
          sessionId: summary.session.id,
          workspaceId: summary.session.workspaceId,
          revision: 0,
          latestRun: null,
          hasActiveRun: false,
          unreadOutput: false
        }
      ]
    });
  });

  test('a persisted Run transition emits one revisioned full-state update', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    let activeRunId: string | null = null;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => runId === activeRunId
    });
    model.connectRenderer({ id: 72 });
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    activeRunId = run.id;

    const update = model.observe({
      type: 'run-transition',
      sessionId: session.id,
      runId: run.id
    });

    expect(update).toEqual({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      revision: 1,
      latestRun: persistence.getRun(run.id),
      hasActiveRun: true,
      unreadOutput: false
    });
    expect(
      model.observe({
        type: 'run-transition',
        sessionId: session.id,
        runId: run.id
      })
    ).toBeNull();
  });

  test('output in a non-readable Session sets unread once without writing SQLite', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => runId === run.id
    });
    model.connectRenderer({ id: 73 });
    const changesBefore = readTotalChanges(persistence);

    const update = model.observe({
      type: 'pty-output',
      sessionId: session.id,
      runId: run.id
    });

    expect(update).toMatchObject({
      sessionId: session.id,
      revision: 1,
      unreadOutput: true
    });
    expect(
      model.observe({
        type: 'pty-output',
        sessionId: session.id,
        runId: run.id
      })
    ).toBeNull();
    expect(readTotalChanges(persistence)).toBe(changesBefore);
  });

  test('markRead clears unread only after the exact Pane is readable', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => runId === run.id
    });
    model.connectRenderer({ id: 74 });
    model.observe({
      type: 'pty-output',
      sessionId: session.id,
      runId: run.id
    });
    expect(
      model.observe({
        type: 'window-readability',
        visible: true,
        focused: true
      })
    ).toBeNull();
    expect(
      model.observe({
        type: 'pane-selection-committed',
        senderId: 74,
        workspaceId: session.workspaceId,
        sessionId: session.id
      })
    ).toBeNull();

    const read = model.observe({
      type: 'mark-read',
      senderId: 74,
      sessionId: session.id
    });

    expect(read).toMatchObject({
      sessionId: session.id,
      revision: 2,
      unreadOutput: false
    });
    expect(
      model.observe({
        type: 'pty-output',
        sessionId: session.id,
        runId: run.id
      })
    ).toBeNull();
  });

  test('Renderer detach makes output unread and reconnect preserves the revisioned state', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => runId === run.id
    });
    model.connectRenderer({ id: 75 });
    model.observe({
      type: 'window-readability',
      visible: true,
      focused: true
    });
    model.observe({
      type: 'pane-selection-committed',
      senderId: 75,
      workspaceId: session.workspaceId,
      sessionId: session.id
    });
    expect(
      model.observe({
        type: 'mark-read',
        senderId: 75,
        sessionId: session.id
      })
    ).toBeNull();

    model.disconnectRenderer(75);
    expect(
      model.observe({
        type: 'pty-output',
        sessionId: session.id,
        runId: run.id
      })
    ).toMatchObject({
      revision: 1,
      unreadOutput: true
    });

    const reconnected = model.connectRenderer({ id: 76 });
    expect(reconnected.sessions[0]).toMatchObject({
      sessionId: session.id,
      revision: 1,
      unreadOutput: true
    });
    expect(() =>
      model.observe({
        type: 'mark-read',
        senderId: 76,
        sessionId: session.id
      })
    ).toThrow(
      expect.objectContaining({
        code: 'SESSION_NOT_READABLE'
      })
    );
  });

  test('late output is rejected when persistence and ownership no longer verify the Run', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    let active = true;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => active && runId === run.id
    });
    model.connectRenderer({ id: 77 });
    persistence.markRunTerminal(run.id, {
      status: 'exited',
      exitCode: 0,
      stopReason: 'process-exit'
    });
    active = false;

    expect(() =>
      model.observe({
        type: 'pty-output',
        sessionId: session.id,
        runId: run.id
      })
    ).toThrow(
      expect.objectContaining({
        code: 'STALE_RUN'
      })
    );
  });

  test('reconnect advances revision when authoritative Run facts changed while detached', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    let active = true;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => active && runId === run.id
    });
    model.connectRenderer({ id: 78 });
    model.disconnectRenderer(78);
    persistence.markRunTerminal(run.id, {
      status: 'exited',
      exitCode: 7,
      stopReason: 'process-exit'
    });
    active = false;

    const snapshot = model.connectRenderer({ id: 79 });

    expect(snapshot.sessions[0]).toMatchObject({
      sessionId: session.id,
      revision: 1,
      latestRun: {
        id: run.id,
        status: 'exited',
        exitCode: 7
      },
      hasActiveRun: false
    });
  });

  test('a committed Pane fact is rejected when it disagrees with the persisted Active Pane', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: () => false
    });
    model.connectRenderer({ id: 80 });
    const created = persistence.createSessionAndSplit({
      title: 'Second',
      shellProfileId: 'powershell-7',
      targetSessionId: session.id,
      direction: 'horizontal'
    });
    expect(created.layout.activeSessionId).toBe(created.session.id);

    expect(() =>
      model.observe({
        type: 'pane-selection-committed',
        senderId: 80,
        workspaceId: session.workspaceId,
        sessionId: session.id,
      })
    ).toThrow(
      expect.objectContaining({
        code: 'SESSION_NOT_ACTIVE'
      })
    );
  });

  test('a newly committed Session is discovered without reconnecting the Renderer', () => {
    const persistence = createPersistence();
    const first =
      persistence.listAllSessionSummaries()[0]!.session;
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: () => false
    });
    model.connectRenderer({ id: 81 });
    const created = persistence.createSessionAndSplit({
      title: 'Second',
      shellProfileId: 'powershell-7',
      targetSessionId: first.id,
      direction: 'vertical'
    });

    expect(
      model.observe({
        type: 'pane-selection-committed',
        senderId: 81,
        workspaceId: created.session.workspaceId,
        sessionId: created.session.id
      })
    ).toMatchObject({
      sessionId: created.session.id,
      workspaceId: created.session.workspaceId,
      revision: 0,
      latestRun: null,
      hasActiveRun: false,
      unreadOutput: false
    });
    const snapshot = model.connectRenderer({ id: 81 });
    expect(snapshot.sessions).toContainEqual(
      expect.objectContaining({
        sessionId: created.session.id,
        workspaceId: created.session.workspaceId,
        revision: 0,
        latestRun: null,
        unreadOutput: false
      })
    );
  });

  test('Prompt target checks require the readable Pane and exact running Run', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_246);
    const model = new SessionInteractionModel(persistence, {
      isActiveRun: ({ runId }) => runId === run.id
    });
    model.connectRenderer({ id: 83 });
    model.observe({
      type: 'window-readability',
      visible: true,
      focused: true
    });
    model.observe({
      type: 'pane-selection-committed',
      senderId: 83,
      workspaceId: session.workspaceId,
      sessionId: session.id
    });
    model.observe({
      type: 'mark-read',
      senderId: 83,
      sessionId: session.id
    });

    expect(
      model.observe({
        type: 'prompt-target-check',
        senderId: 83,
        sessionId: session.id,
        runId: run.id
      })
    ).toBeNull();

    model.observe({
      type: 'window-readability',
      visible: true,
      focused: false
    });
    expect(() =>
      model.observe({
        type: 'prompt-target-check',
        senderId: 83,
        sessionId: session.id,
        runId: run.id
      })
    ).toThrow(
      expect.objectContaining({
        code: 'SESSION_NOT_READABLE'
      })
    );

    model.observe({
      type: 'window-readability',
      visible: true,
      focused: true
    });
    expect(() =>
      model.observe({
        type: 'prompt-target-check',
        senderId: 83,
        sessionId: session.id,
        runId: run.id
      })
    ).toThrow(
      expect.objectContaining({
        code: 'SESSION_NOT_READABLE'
      })
    );
  });

  test('unread changes log correlation and reason without terminal content', () => {
    const persistence = createPersistence();
    const session =
      persistence.listAllSessionSummaries()[0]!.session;
    const run = persistence.beginRun(session.id);
    persistence.markRunRunning(run.id, 4_242);
    const logs: StructuredLogEntry[] = [];
    const model = new SessionInteractionModel(
      persistence,
      {
        isActiveRun: ({ runId }) => runId === run.id
      },
      {
        write(entry) {
          logs.push(entry);
        }
      }
    );
    model.connectRenderer({ id: 82 });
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
      senderId: 82,
      workspaceId: session.workspaceId,
      sessionId: session.id
    });
    model.observe({
      type: 'mark-read',
      senderId: 82,
      sessionId: session.id
    });

    expect(logs).toEqual([
      expect.objectContaining({
        event: 'session.interaction.unread.set',
        runId: run.id,
        context: expect.objectContaining({
          workspaceId: session.workspaceId,
          sessionId: session.id,
          reason: 'output-not-readable'
        })
      }),
      expect.objectContaining({
        event: 'session.interaction.unread.cleared',
        runId: run.id,
        context: expect.objectContaining({
          workspaceId: session.workspaceId,
          sessionId: session.id,
          reason: 'renderer-mark-read'
        })
      })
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

function readTotalChanges(
  persistence: PersistenceGateway
): number {
  const row = persistence.database
    .prepare('SELECT total_changes() AS count')
    .get() as { count: number };
  return row.count;
}
