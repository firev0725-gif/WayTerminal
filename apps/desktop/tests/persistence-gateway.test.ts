import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';

const gateways: PersistenceGateway[] = [];
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('PersistenceGateway', () => {
  test('bootstrap fails before Main performs startup initialization', () => {
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);

    expect(() => gateway.bootstrap()).toThrowError(
      /must be initialized/
    );
  });

  test('initialize starts with an empty Session lifetime and creates nothing', () => {
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    const snapshot = gateway.initialize();

    expect(snapshot.workspaces).toHaveLength(0);
    expect(snapshot.activeWorkspace).toBeNull();
    expect(snapshot.interruptedRunCount).toBe(0);
    expect(snapshot.discardedSessionState).toEqual({
      sessions: 0,
      runs: 0,
      layouts: 0,
      promptDrafts: 0,
      promptHistoryEntries: 0
    });
  });

  test('Workspace create rejects a directory that exists but is not readable', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-root-denied-create-')
    );
    temporaryDirectories.push(root);
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    gateway.initialize();
    const access = vi
      .spyOn(fs, 'accessSync')
      .mockImplementation((candidate) => {
        if (path.resolve(String(candidate)) === path.resolve(root)) {
          throw Object.assign(new Error('Access denied'), {
            code: 'EACCES'
          });
        }
      });

    try {
      expect(() =>
        gateway.createWorkspace({
          name: 'Denied',
          rootPath: root
        })
      ).toThrow(
        expect.objectContaining({ code: 'INVALID_WORKSPACE_ROOT' })
      );
      expect(gateway.bootstrap().workspaces).toHaveLength(0);
    } finally {
      access.mockRestore();
    }
  });

  test('an unreadable persisted Workspace Root is reported unavailable', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-root-denied-health-')
    );
    temporaryDirectories.push(root);
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    gateway.initialize();
    gateway.createWorkspace({
      name: 'Denied later',
      rootPath: root
    });
    const workspaceId = requireActive(gateway).workspace.id;
    const access = vi
      .spyOn(fs, 'accessSync')
      .mockImplementation((candidate) => {
        if (path.resolve(String(candidate)) === path.resolve(root)) {
          throw Object.assign(new Error('Access denied'), {
            code: 'EACCES'
          });
        }
      });

    try {
      const snapshot = gateway.bootstrap();
      expect(snapshot.workspaces).toContainEqual(
        expect.objectContaining({
          workspace: expect.objectContaining({ id: workspaceId }),
          rootHealth: expect.objectContaining({
            state: 'unavailable',
            detail: expect.stringMatching(/access denied/i)
          })
        })
      );
      expect(() =>
        gateway.createSession({
          workspaceId,
          title: 'Blocked',
          cwd: root,
          shellProfileId: 'powershell-7'
        })
      ).toThrow(
        expect.objectContaining({ code: 'INVALID_WORKSPACE_ROOT' })
      );
    } finally {
      access.mockRestore();
    }
  });

  test('initialize fails fast when migration-owned app_state is missing', () => {
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    gateway.database.prepare('DELETE FROM app_state WHERE id = 1').run();

    expect(() => gateway.initialize()).toThrowError(/app_state/i);
    const rowCount = gateway.database
      .prepare('SELECT COUNT(*) AS count FROM app_state')
      .get() as { count: number };
    expect(rowCount.count).toBe(0);
  });

  test('catalog mutations refuse to repair a corrupt Active Workspace', () => {
    const gateway = createGateway();
    const active = requireActive(gateway);
    const secondRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-corrupt-active-')
    );
    temporaryDirectories.push(secondRoot);
    gateway.database
      .prepare('UPDATE app_state SET active_workspace_id = NULL WHERE id = 1')
      .run();

    expect(() =>
      gateway.createWorkspace({
        name: 'Must not repair',
        rootPath: secondRoot
      })
    ).toThrow(
      expect.objectContaining({ code: 'INVALID_ACTIVE_WORKSPACE' })
    );
    expect(() =>
      gateway.renameWorkspace({
        workspaceId: active.workspace.id,
        name: 'Must not rename'
      })
    ).toThrow(
      expect.objectContaining({ code: 'INVALID_ACTIVE_WORKSPACE' })
    );
    expect(() =>
      gateway.openWorkspace(active.workspace.id)
    ).toThrow(
      expect.objectContaining({ code: 'INVALID_ACTIVE_WORKSPACE' })
    );
    expect(gateway.listWorkspaces()).toEqual([active.workspace]);
    expect(gateway.getActiveWorkspaceId()).toBeNull();
  });

  test('renderer bootstrap is read-only after one-time startup initialization', () => {
    const gateway = createGateway();
    const sessionId = requireActive(gateway).sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunRunning(run.id, 99);

    const snapshot = gateway.bootstrap();
    const active = snapshot.activeWorkspace!;

    expect(snapshot.interruptedRunCount).toBe(0);
    expect(active.sessions[0]?.latestRun).toMatchObject({
      id: run.id,
      status: 'running',
      processId: 99
    });
  });

  test('createWorkspace creates an idle Session and layout without live runs', () => {
    const gateway = createGateway();
    const snapshot = gateway.bootstrap();
    const active = snapshot.activeWorkspace!;

    expect(active.workspace.cwd).toBeTruthy();
    expect(active.sessions).toHaveLength(1);
    expect(active.sessions[0]?.hasActiveRun).toBe(false);
    expect(active.sessions[0]?.latestRun).toBeNull();
    expect(snapshot.interruptedRunCount).toBe(0);
  });

  test('Workspace creation is atomic when the Session insert fails', () => {
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    gateway.initialize();
    gateway.database.exec(`
      CREATE TRIGGER fail_default_session
      BEFORE INSERT ON sessions
      BEGIN
        SELECT RAISE(ABORT, 'injected session insert failure');
      END;
    `);

    expect(() =>
      gateway.createWorkspace({
        name: 'WayTerminal',
        rootPath: process.cwd()
      })
    ).toThrowError(/injected session insert failure/);
    const workspaceCount = gateway.database
      .prepare('SELECT COUNT(*) AS count FROM workspaces')
      .get() as { count: number };
    const sessionCount = gateway.database
      .prepare('SELECT COUNT(*) AS count FROM sessions')
      .get() as { count: number };
    expect({
      workspaces: workspaceCount.count,
      sessions: sessionCount.count
    }).toEqual({
      workspaces: 0,
      sessions: 0
    });
  });

  test('duplicate normalized Workspace roots are rejected', () => {
    const gateway = createGateway();
    const root = process.cwd();

    expect(() =>
      gateway.createWorkspace({
        name: 'Duplicate',
        rootPath: root
      })
    ).toThrowError(/already exists|root path key/i);

    // Equivalent casing/trailing-separator forms also collide on Windows keys.
    const alt = root.endsWith(path.sep) ? root.slice(0, -1) : `${root}${path.sep}`;
    expect(() =>
      gateway.createWorkspace({
        name: 'Duplicate trailing',
        rootPath: alt
      })
    ).toThrowError(/already exists|root path key/i);
  });

  test('rename changes only the display name', () => {
    const gateway = createGateway();
    const before = requireActive(gateway);
    const root = before.workspace.cwd;
    const sessionId = before.sessions[0]!.session.id;

    const after = gateway.renameWorkspace({
      workspaceId: before.workspace.id,
      name: 'Renamed'
    });
    const active = after.activeWorkspace!;

    expect(active.workspace.name).toBe('Renamed');
    expect(active.workspace.cwd).toBe(root);
    expect(active.sessions[0]?.session.id).toBe(sessionId);
  });

  test('open switches Active Workspace without touching Sessions', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-ws-b-')
    );
    temporaryDirectories.push(directory);
    const gateway = createGateway();
    const first = requireActive(gateway).workspace.id;

    gateway.createWorkspace({
      name: 'Second',
      rootPath: directory
    });
    const second = requireActive(gateway).workspace.id;
    expect(second).not.toBe(first);

    gateway.openWorkspace(first);
    expect(requireActive(gateway).workspace.id).toBe(first);
  });

  test('stopping a run does not delete the session', () => {
    const gateway = createGateway();
    const sessionId = requireActive(gateway).sessions[0]!.session.id;

    const run = gateway.beginRun(sessionId);
    gateway.markRunRunning(run.id, 1234);
    gateway.markRunTerminal(run.id, {
      status: 'exited',
      exitCode: 0,
      stopReason: 'renderer-request'
    });

    expect(gateway.getSession(sessionId).id).toBe(sessionId);
    expect(gateway.findActiveRun(sessionId)).toBeNull();
    expect(gateway.getLatestRun(sessionId)?.status).toBe('exited');
  });

  test('a session may only have one active run at a time', () => {
    const gateway = createGateway();
    const sessionId = requireActive(gateway).sessions[0]!.session.id;
    gateway.beginRun(sessionId);

    expect(() => gateway.beginRun(sessionId)).toThrowError(
      /already has an active run/
    );
  });

  test('run lifecycle rejects stale transitions instead of reporting success', () => {
    const gateway = createGateway();
    const sessionId = requireActive(gateway).sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunTerminal(run.id, {
      status: 'failed',
      stopReason: 'start-failed'
    });

    expect(() =>
      gateway.markRunStopping(run.id, 'renderer-request')
    ).toThrowError(/Cannot transition run/);
  });

  test('startup atomically discards prior Session, Run, layout, and Prompt state', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-persistence-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const first = new PersistenceGateway({
      databasePath,
      defaultWorkspaceCwd: directory
    });
    first.initialize();
    first.createWorkspace({
      name: 'WayTerminal',
      rootPath: directory
    });
    const sessionId = first.bootstrap().activeWorkspace!.sessions[0]!.session
      .id;
    const run = first.beginRun(sessionId);
    first.markRunRunning(run.id, 42);
    first.recordPromptDelivery({
      submissionId: crypto.randomUUID(),
      sessionId,
      runId: run.id,
      content: 'delivered before restart',
      createdAt: new Date().toISOString()
    });
    first.savePromptDraft({
      sessionId,
      content: 'draft before restart',
      updatedAt: new Date().toISOString()
    });
    first.close();

    const reopened = new PersistenceGateway({
      databasePath,
      defaultWorkspaceCwd: directory
    });
    gateways.push(reopened);
    const snapshot = reopened.initialize();

    expect(snapshot.interruptedRunCount).toBe(1);
    expect(snapshot.discardedSessionState).toEqual({
      sessions: 1,
      runs: 1,
      layouts: 1,
      promptDrafts: 1,
      promptHistoryEntries: 1
    });
    expect(snapshot.activeWorkspace?.sessions).toEqual([]);
    expect(snapshot.activeWorkspace?.layout).toBeNull();
    expect(reopened.getRun(run.id)).toBeNull();
    expect(
      reopened.database
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM sessions) AS sessions,
             (SELECT COUNT(*) FROM terminal_runs) AS runs,
             (SELECT COUNT(*) FROM layouts) AS layouts,
             (SELECT COUNT(*) FROM prompt_drafts) AS drafts,
             (SELECT COUNT(*) FROM prompt_history) AS history`
        )
        .get()
    ).toEqual({ sessions: 0, runs: 0, layouts: 0, drafts: 0, history: 0 });
  });

  test('close removes a session and its run history after the run has stopped', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const session = gateway.createSession({
      workspaceId: workspace.id,
      title: 'Temp',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    const run = gateway.beginRun(session.id);
    gateway.markRunTerminal(run.id, {
      status: 'exited',
      exitCode: 0,
      stopReason: 'renderer-request'
    });

    gateway.closeSession(session.id);

    expect(() => gateway.getSession(session.id)).toThrowError(/Unknown session/);
    expect(gateway.getLatestRun(session.id)).toBeNull();
  });

  test('close fails while a run is still active', () => {
    const gateway = createGateway();
    const sessionId = requireActive(gateway).sessions[0]!.session.id;
    gateway.beginRun(sessionId);

    expect(() => gateway.closeSession(sessionId)).toThrowError(
      /stop the run first/
    );
  });

  test('bootstrap includes a default single-pane layout bound to the first Session', () => {
    const gateway = createGateway();
    const active = requireActive(gateway);
    const sessionId = active.sessions[0]!.session.id;

    expect(active.layout).toEqual({
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    });
  });

  test('split and ratio changes persist across gateway re-read', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const first = requireActive(gateway).sessions[0]!.session.id;
    const second = gateway.createSession({
      workspaceId: workspace.id,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    }).id;

    const split = gateway.splitLayout({
      targetSessionId: first,
      newSessionId: second,
      direction: 'vertical',
      ratio: 0.4
    });
    expect(split.root).toMatchObject({
      type: 'split',
      direction: 'vertical',
      ratio: 0.4
    });
    expect(split.activeSessionId).toBe(second);

    const resized = gateway.setLayoutSplitRatio(workspace.id, [], 0.65);
    expect(resized.root).toMatchObject({
      type: 'split',
      ratio: 0.65
    });
    expect(gateway.getLayout(workspace.id)).toEqual(resized);
  });

  test('invalid layout JSON fails without silent repair', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    gateway.database
      .prepare(
        `UPDATE layouts SET layout_json = ? WHERE workspace_id = ?`
      )
      .run('{"not":"a-layout"}', workspace.id);

    expect(() => gateway.getLayout(workspace.id)).toThrowError(
      /layout|Layout/
    );
  });

  test('layout referencing a missing Session fails visibly', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const ghost = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    gateway.database
      .prepare(
        `UPDATE layouts SET layout_json = ? WHERE workspace_id = ?`
      )
      .run(
        JSON.stringify({
          root: { type: 'pane', sessionId: ghost },
          activeSessionId: ghost
        }),
        workspace.id
      );

    expect(() => gateway.bootstrap()).toThrowError(/unknown Session|Layout/);
  });

  test('closing a laid-out Session removes it from the tree', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const first = requireActive(gateway).sessions[0]!.session.id;
    const second = gateway.createSession({
      workspaceId: workspace.id,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    }).id;
    gateway.splitLayout({
      targetSessionId: first,
      newSessionId: second,
      direction: 'horizontal'
    });

    gateway.closeSession(second);

    expect(gateway.getLayout(workspace.id)).toEqual({
      root: { type: 'pane', sessionId: first },
      activeSessionId: first
    });
  });

  test('missing layout with Sessions present fails instead of silent repair', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const beforeCount = gateway.listSessionSummaries(workspace.id).length;
    gateway.database
      .prepare('DELETE FROM layouts WHERE workspace_id = ?')
      .run(workspace.id);

    expect(() => gateway.bootstrap()).toThrowError(/no layout row/);
    expect(() =>
      gateway.createSession({
        workspaceId: workspace.id,
        title: 'Must not repair corruption',
        cwd: process.cwd(),
        shellProfileId: 'powershell-7'
      })
    ).toThrowError(/no layout row/);
    expect(gateway.listSessionSummaries(workspace.id)).toHaveLength(
      beforeCount
    );
  });

  test('closing every Session then creating one re-seeds a layout for Start', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const first = requireActive(gateway).sessions[0]!.session.id;
    expect(gateway.closeSession(first)).toBeNull();

    expect(requireActive(gateway).layout).toBeNull();
    expect(requireActive(gateway).sessions).toHaveLength(0);

    const recreated = gateway.createSession({
      workspaceId: workspace.id,
      title: 'Shell 1',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });

    expect(gateway.getLayout(workspace.id)).toEqual({
      root: { type: 'pane', sessionId: recreated.id },
      activeSessionId: recreated.id
    });
  });

  test('first Session creation rolls back when its layout cannot be written', () => {
    const gateway = createGateway();
    const snapshot = requireActive(gateway);
    const workspace = snapshot.workspace;
    gateway.closeSession(snapshot.sessions[0]!.session.id);
    gateway.database.exec(`
      CREATE TRIGGER block_layout_insert
      BEFORE INSERT ON layouts
      BEGIN
        SELECT RAISE(ABORT, 'layout write blocked');
      END;
    `);

    expect(() =>
      gateway.createSession({
        workspaceId: workspace.id,
        title: 'Atomic shell',
        cwd: process.cwd(),
        shellProfileId: 'powershell-7'
      })
    ).toThrowError(/layout write blocked/);

    expect(gateway.listSessionSummaries(workspace.id)).toHaveLength(0);
    const layoutCount = gateway.database
      .prepare('SELECT COUNT(*) AS count FROM layouts WHERE workspace_id = ?')
      .get(workspace.id) as { count: number };
    expect(layoutCount.count).toBe(0);
  });

  test('createSessionAndSplit is atomic when split validation fails', () => {
    const gateway = createGateway();
    const workspace = requireActive(gateway).workspace;
    const first = requireActive(gateway).sessions[0]!.session.id;
    const beforeCount = gateway.listSessionSummaries(workspace.id).length;

    expect(() =>
      gateway.createSessionAndSplit({
        title: 'Bad split',
        cwd: process.cwd(),
        shellProfileId: 'powershell-7',
        targetSessionId: first,
        direction: 'horizontal',
        ratio: 0.01
      })
    ).toThrowError(/ratio/);

    expect(gateway.listSessionSummaries(workspace.id)).toHaveLength(
      beforeCount
    );
    expect(gateway.getLayout(workspace.id).root.type).toBe('pane');
  });

  test('createSessionAndSplit creates the Session and layout together', () => {
    const gateway = createGateway();
    const first = requireActive(gateway).sessions[0]!.session.id;
    const created = gateway.createSessionAndSplit({
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7',
      targetSessionId: first,
      direction: 'vertical',
      ratio: 0.4
    });

    expect(created.layout.root).toMatchObject({
      type: 'split',
      direction: 'vertical',
      ratio: 0.4
    });
    expect(created.layout.activeSessionId).toBe(created.session.id);
    expect(
      gateway.listSessionSummaries(requireActive(gateway).workspace.id)
    ).toHaveLength(2);
  });

  test('createSessionAndSplit inherits the Workspace Root when cwd is omitted', () => {
    const gateway = createGateway();
    const active = requireActive(gateway);
    const first = active.sessions[0]!.session.id;
    const created = gateway.createSessionAndSplit({
      title: 'Inherited',
      shellProfileId: 'powershell-7',
      targetSessionId: first,
      direction: 'horizontal'
    });
    expect(created.session.cwd).toBe(active.workspace.cwd);
  });

  test('assertWorkspaceOpenable does not change Active Workspace', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-ws-openable-')
    );
    temporaryDirectories.push(directory);
    const gateway = createGateway();
    const firstId = requireActive(gateway).workspace.id;
    gateway.createWorkspace({
      name: 'Second',
      rootPath: directory
    });
    const secondId = requireActive(gateway).workspace.id;
    expect(secondId).not.toBe(firstId);

    gateway.assertWorkspaceOpenable(firstId);
    expect(gateway.getActiveWorkspaceId()).toBe(secondId);
  });

  test('cross-Workspace layout references fail without mutating either layout', () => {
    const secondRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-cross-scope-')
    );
    temporaryDirectories.push(secondRoot);
    const gateway = createGateway();
    const first = requireActive(gateway);
    const firstWorkspaceId = first.workspace.id;
    const firstSessionId = first.sessions[0]!.session.id;
    const firstLayout = first.layout;
    gateway.createWorkspace({
      name: 'Second',
      rootPath: secondRoot
    });
    const second = requireActive(gateway);
    const secondWorkspaceId = second.workspace.id;
    const secondSessionId = second.sessions[0]!.session.id;
    const secondLayout = second.layout;

    expect(() =>
      gateway.splitLayout({
        targetSessionId: firstSessionId,
        newSessionId: secondSessionId,
        direction: 'horizontal'
      })
    ).toThrow(
      expect.objectContaining({
        code: 'WORKSPACE_SCOPE_MISMATCH'
      })
    );
    expect(() =>
      gateway.assignLayoutPane({
        targetSessionId: firstSessionId,
        sessionId: secondSessionId
      })
    ).toThrow(
      expect.objectContaining({
        code: 'WORKSPACE_SCOPE_MISMATCH'
      })
    );
    expect(gateway.getLayout(firstWorkspaceId)).toEqual(firstLayout);
    expect(gateway.getLayout(secondWorkspaceId)).toEqual(secondLayout);
  });

  test('unavailable Workspace Root blocks Session create even with a valid cwd override', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-root-gone-')
    );
    temporaryDirectories.push(root);
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(gateway);
    gateway.initialize();
    gateway.createWorkspace({
      name: 'Doomed',
      rootPath: root
    });
    const workspaceId = requireActive(gateway).workspace.id;
    fs.rmSync(root, { recursive: true, force: true });

    expect(() =>
      gateway.createSession({
        workspaceId,
        title: 'Override cwd',
        cwd: process.cwd(),
        shellProfileId: 'powershell-7'
      })
    ).toThrowError(/missing or inaccessible|not a directory/i);
  });
});

function createGateway(): PersistenceGateway {
  const gateway = new PersistenceGateway({
    memory: true,
    defaultWorkspaceCwd: process.cwd()
  });
  gateway.initialize();
  gateway.createWorkspace({
    name: 'WayTerminal',
    rootPath: process.cwd()
  });
  gateways.push(gateway);
  return gateway;
}

function requireActive(gateway: PersistenceGateway) {
  const active = gateway.bootstrap().activeWorkspace;
  if (active === null) {
    throw new Error('Expected an active Workspace');
  }
  return active;
}
