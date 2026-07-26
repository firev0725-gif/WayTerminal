import { afterEach, describe, expect, test, vi } from 'vitest';
import path from 'node:path';

import { MainNotificationTargetRouter } from '../src-main/notifications/notification-target-router';
import {
  NotificationService,
  type StructuredAgentNotificationIntent
} from '../src-main/notifications/notification-service';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('MainNotificationTargetRouter', () => {
  test('commits and reveals the exact owning Workspace and Session', () => {
    const persistence = createPersistence();
    const active = persistence.bootstrap().activeWorkspace!;
    const target = persistence.createSession({
      workspaceId: active.workspace.id,
      title: 'Notification target',
      cwd: active.workspace.cwd,
      shellProfileId: 'powershell-7'
    });
    const sender = {
      id: 101,
      isDestroyed: () => false,
      send: vi.fn()
    };
    const reconcileAndAttachAll = vi.fn(() => []);
    const focusWindow = vi.fn();
    const reloadRenderer = vi.fn();
    const router = new MainNotificationTargetRouter({
      persistence,
      sessionRuntime: { reconcileAndAttachAll },
      getRenderer: () => sender,
      focusWindow,
      reloadRenderer
    });

    router.route({
      workspaceId: active.workspace.id,
      sessionId: target.id
    });

    expect(reconcileAndAttachAll).toHaveBeenCalledExactlyOnceWith(
      sender
    );
    expect(
      persistence.bootstrap().activeWorkspace!.layout
        ?.activeSessionId
    ).toBe(target.id);
    expect(focusWindow).toHaveBeenCalledOnce();
    expect(reloadRenderer).toHaveBeenCalledOnce();
  });

  test('rejects a cross-Workspace target before changing navigation', () => {
    const persistence = createPersistence();
    const active = persistence.bootstrap().activeWorkspace!;
    const target = active.sessions[0]!.session;
    const focusWindow = vi.fn();
    const router = new MainNotificationTargetRouter({
      persistence,
      sessionRuntime: {
        reconcileAndAttachAll: () => []
      },
      getRenderer: () => ({
        id: 102,
        isDestroyed: () => false,
        send: vi.fn()
      }),
      focusWindow,
      reloadRenderer: vi.fn()
    });

    expect(() =>
      router.route({
        workspaceId: crypto.randomUUID(),
        sessionId: target.id
      })
    ).toThrow(
      expect.objectContaining({
        code: 'WORKSPACE_SCOPE_MISMATCH'
      })
    );
    expect(focusWindow).not.toHaveBeenCalled();
  });

  test('a notification click routes through the real router to another exact Workspace and Session', () => {
    const persistence = createPersistence();
    const originalWorkspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const targetCatalog = persistence.createWorkspace({
      name: 'Notification Workspace',
      rootPath: path.join(process.cwd(), 'apps')
    });
    const targetWorkspace =
      targetCatalog.activeWorkspace!.workspace;
    const targetSession =
      targetCatalog.activeWorkspace!.sessions[0]!.session;
    persistence.openWorkspace(originalWorkspaceId);
    let click: (() => void) | undefined;
    const sender = {
      id: 103,
      isDestroyed: () => false,
      send: vi.fn()
    };
    const focusWindow = vi.fn();
    const reloadRenderer = vi.fn();
    const router = new MainNotificationTargetRouter({
      persistence,
      sessionRuntime: {
        reconcileAndAttachAll: () => []
      },
      getRenderer: () => sender,
      focusWindow,
      reloadRenderer
    });
    const service = new NotificationService({
      sourceValidator: {
        isTrusted: () => true
      },
      adapter: {
        show(input) {
          click = input.onClick;
        }
      },
      targetRouter: router
    });
    const intent: StructuredAgentNotificationIntent = {
      source: {
        type: 'structured-agent-event',
        adapterId: 'grok',
        eventId: 'cross-workspace-event'
      },
      kind: 'attention-required',
      workspaceId: targetWorkspace.id,
      sessionId: targetSession.id,
      title: 'Target ready',
      body: 'Open exact target.'
    };

    service.publish(intent);
    click?.();

    const active = persistence.bootstrap().activeWorkspace!;
    expect(active.workspace.id).toBe(
      targetWorkspace.id
    );
    expect(active.layout?.activeSessionId).toBe(
      targetSession.id
    );
    expect(focusWindow).toHaveBeenCalledOnce();
    expect(reloadRenderer).toHaveBeenCalledOnce();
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
