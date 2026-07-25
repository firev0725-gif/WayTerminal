import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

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
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(gateway);

    expect(() => gateway.bootstrap()).toThrowError(
      /must be initialized/
    );
  });

  test('renderer bootstrap is read-only after one-time startup initialization', () => {
    const gateway = createGateway();
    const startup = gateway.initialize();
    const sessionId = startup.sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunRunning(run.id, 99);

    const snapshot = gateway.bootstrap();

    expect(snapshot.interruptedRunCount).toBe(0);
    expect(snapshot.sessions[0]?.latestRun).toMatchObject({
      id: run.id,
      status: 'running',
      processId: 99
    });
  });

  test('initialization creates a default workspace and idle session without live runs', () => {
    const gateway = createGateway();
    const snapshot = gateway.bootstrap();

    expect(snapshot.workspace.cwd).toBeTruthy();
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]?.hasActiveRun).toBe(false);
    expect(snapshot.sessions[0]?.latestRun).toBeNull();
    expect(snapshot.interruptedRunCount).toBe(0);
  });

  test('default Workspace and Session initialization is atomic', () => {
    const gateway = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(gateway);
    gateway.database.exec(`
      CREATE TRIGGER fail_default_session
      BEFORE INSERT ON sessions
      BEGIN
        SELECT RAISE(ABORT, 'injected session insert failure');
      END;
    `);

    expect(() => gateway.initialize()).toThrowError(
      /injected session insert failure/
    );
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

  test('stopping a run does not delete the session', () => {
    const gateway = createGateway();
    const { sessions } = gateway.bootstrap();
    const sessionId = sessions[0]!.session.id;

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
    const sessionId = gateway.bootstrap().sessions[0]!.session.id;
    gateway.beginRun(sessionId);

    expect(() => gateway.beginRun(sessionId)).toThrowError(
      /already has an active run/
    );
  });

  test('run lifecycle rejects stale transitions instead of reporting success', () => {
    const gateway = createGateway();
    const sessionId = gateway.bootstrap().sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunTerminal(run.id, {
      status: 'failed',
      stopReason: 'start-failed'
    });

    expect(() =>
      gateway.markRunStopping(run.id, 'renderer-request')
    ).toThrowError(/Cannot transition run/);
  });

  test('startup initialization interrupts an unclean run after reopening the disk database', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-persistence-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const first = new PersistenceGateway({
      databasePath,
      defaultWorkspaceCwd: directory,
      defaultWorkspaceName: 'WayTerminal'
    });
    const sessionId = first.initialize().sessions[0]!.session.id;
    const run = first.beginRun(sessionId);
    first.markRunRunning(run.id, 42);
    first.close();

    const reopened = new PersistenceGateway({
      databasePath,
      defaultWorkspaceCwd: directory,
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(reopened);
    const snapshot = reopened.initialize();

    expect(snapshot.interruptedRunCount).toBe(1);
    expect(snapshot.sessions[0]?.latestRun).toMatchObject({
      id: run.id,
      status: 'interrupted',
      stopReason: 'unclean-shutdown',
      exitCode: null,
      processId: 42
    });
  });

  test('close removes a session and its run history after the run has stopped', () => {
    const gateway = createGateway();
    const workspace = gateway.bootstrap().workspace;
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
    const sessionId = gateway.bootstrap().sessions[0]!.session.id;
    gateway.beginRun(sessionId);

    expect(() => gateway.closeSession(sessionId)).toThrowError(
      /stop the run first/
    );
  });

  test('bootstrap includes a default single-pane layout bound to the first Session', () => {
    const gateway = createGateway();
    const snapshot = gateway.bootstrap();
    const sessionId = snapshot.sessions[0]!.session.id;

    expect(snapshot.layout).toEqual({
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    });
  });

  test('split and ratio changes persist across gateway re-read', () => {
    const gateway = createGateway();
    const workspace = gateway.bootstrap().workspace;
    const first = gateway.bootstrap().sessions[0]!.session.id;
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

    const resized = gateway.setLayoutSplitRatio([], 0.65);
    expect(resized.root).toMatchObject({
      type: 'split',
      ratio: 0.65
    });
    expect(gateway.getLayout(workspace.id)).toEqual(resized);
  });

  test('invalid layout JSON fails without silent repair', () => {
    const gateway = createGateway();
    const workspace = gateway.bootstrap().workspace;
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
    const workspace = gateway.bootstrap().workspace;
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
    const workspace = gateway.bootstrap().workspace;
    const first = gateway.bootstrap().sessions[0]!.session.id;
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
    const workspace = gateway.bootstrap().workspace;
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
    const workspace = gateway.bootstrap().workspace;
    const first = gateway.bootstrap().sessions[0]!.session.id;
    expect(gateway.closeSession(first)).toBeNull();

    expect(gateway.bootstrap().layout).toBeNull();
    expect(gateway.bootstrap().sessions).toHaveLength(0);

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
    const snapshot = gateway.bootstrap();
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
    const workspace = gateway.bootstrap().workspace;
    const first = gateway.bootstrap().sessions[0]!.session.id;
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
    const first = gateway.bootstrap().sessions[0]!.session.id;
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
      gateway.listSessionSummaries(gateway.bootstrap().workspace.id)
    ).toHaveLength(2);
  });
});

function createGateway(): PersistenceGateway {
  const gateway = new PersistenceGateway({
    memory: true,
    defaultWorkspaceCwd: process.cwd(),
    defaultWorkspaceName: 'WayTerminal'
  });
  gateway.initialize();
  gateways.push(gateway);
  return gateway;
}
