import { describe, expect, test, vi } from 'vitest';

import {
  NotificationService,
  type StructuredAgentNotificationIntent
} from '../src-main/notifications/notification-service';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

describe('NotificationService', () => {
  test('accepts trusted structured events once and routes clicks to the exact target', () => {
    const workspaceId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const intent: StructuredAgentNotificationIntent = {
      source: {
        type: 'structured-agent-event',
        adapterId: 'grok',
        eventId: 'event-42'
      },
      kind: 'attention-required',
      workspaceId,
      sessionId,
      title: 'Grok needs input',
      body: 'Open the exact Session to continue.'
    };
    let click: (() => void) | undefined;
    const show = vi.fn((input: { onClick(): void }) => {
      click = input.onClick;
    });
    const route = vi.fn();
    const service = new NotificationService({
      sourceValidator: {
        isTrusted(candidate) {
          return candidate.source.adapterId === 'grok';
        }
      },
      adapter: { show },
      targetRouter: { route }
    });

    expect(service.publish(intent)).toEqual({
      status: 'shown',
      sourceEventId: 'event-42'
    });
    expect(service.publish(intent)).toEqual({
      status: 'suppressed',
      sourceEventId: 'event-42',
      reason: 'duplicate'
    });
    click?.();

    expect(show).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      sessionId
    });
  });

  test('suppresses an untrusted source before reaching the OS adapter', () => {
    const show = vi.fn();
    const service = new NotificationService({
      sourceValidator: {
        isTrusted() {
          return false;
        }
      },
      adapter: { show },
      targetRouter: { route: vi.fn() }
    });
    const intent: StructuredAgentNotificationIntent = {
      source: {
        type: 'structured-agent-event',
        adapterId: 'unknown',
        eventId: 'forged-event'
      },
      kind: 'turn-finished',
      workspaceId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      title: 'Forged',
      body: 'Must not show'
    };

    expect(service.publish(intent)).toEqual({
      status: 'suppressed',
      sourceEventId: 'forged-event',
      reason: 'untrusted-source'
    });
    expect(show).not.toHaveBeenCalled();
  });

  test.each([
    {
      expectedEvent: 'notification.validation_failed',
      failure: new Error('validator unavailable'),
      sourceValidator: {
        isTrusted(): boolean {
          throw new Error('validator unavailable');
        }
      },
      adapter: { show: vi.fn() }
    },
    {
      expectedEvent: 'notification.show_failed',
      failure: new Error('OS notification unavailable'),
      sourceValidator: {
        isTrusted(): boolean {
          return true;
        }
      },
      adapter: {
        show(): void {
          throw new Error('OS notification unavailable');
        }
      }
    }
  ])(
    'logs structured target context when $expectedEvent escapes',
    ({ expectedEvent, failure, sourceValidator, adapter }) => {
      const logs: StructuredLogEntry[] = [];
      const intent: StructuredAgentNotificationIntent = {
        source: {
          type: 'structured-agent-event',
          adapterId: 'grok',
          eventId: 'event-failure'
        },
        kind: 'attention-required',
        workspaceId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        title: 'Needs attention',
        body: 'Open the target.'
      };
      const service = new NotificationService({
        sourceValidator,
        adapter,
        targetRouter: { route: vi.fn() },
        logSink: {
          write(entry) {
            logs.push(entry);
          }
        }
      });

      expect(() => service.publish(intent)).toThrow(
        failure.message
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'error',
          event: expectedEvent,
          context: expect.objectContaining({
            adapterId: 'grok',
            sourceEventId: 'event-failure',
            workspaceId: intent.workspaceId,
            sessionId: intent.sessionId
          })
        })
      );
    }
  );
});
