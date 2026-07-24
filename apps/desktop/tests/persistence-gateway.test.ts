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
