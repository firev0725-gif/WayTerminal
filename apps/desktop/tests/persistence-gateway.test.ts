import { afterEach, describe, expect, test } from 'vitest';

import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('PersistenceGateway', () => {
  test('bootstrap creates a default workspace and idle session without live runs', () => {
    const gateway = createGateway();
    const snapshot = gateway.bootstrap();

    expect(snapshot.workspace.cwd).toBeTruthy();
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]?.hasActiveRun).toBe(false);
    expect(snapshot.sessions[0]?.latestRun).toBeNull();
    expect(snapshot.interruptedRunCount).toBe(0);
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

  test('unclean runs are interrupted on bootstrap without inventing exit codes', () => {
    const gateway = createGateway();
    const sessionId = gateway.bootstrap().sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunRunning(run.id, 42);

    const interrupted = gateway.interruptUncleanRuns();
    const stored = gateway.requireRun(run.id);

    expect(interrupted).toBe(1);
    expect(stored).toMatchObject({
      status: 'interrupted',
      stopReason: 'unclean-shutdown',
      exitCode: null,
      processId: 42
    });
  });

  test('second bootstrap still reports hasActiveRun false after interrupt', () => {
    const gateway = createGateway();
    const sessionId = gateway.bootstrap().sessions[0]!.session.id;
    const run = gateway.beginRun(sessionId);
    gateway.markRunRunning(run.id, 99);

    const snapshot = gateway.bootstrap();
    expect(snapshot.interruptedRunCount).toBe(1);
    expect(snapshot.sessions[0]?.hasActiveRun).toBe(false);
    expect(snapshot.sessions[0]?.latestRun?.status).toBe('interrupted');
    expect(snapshot.sessions[0]?.latestRun?.id).toBe(run.id);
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
  gateways.push(gateway);
  return gateway;
}
