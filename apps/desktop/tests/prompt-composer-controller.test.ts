import { describe, expect, test, vi } from 'vitest';

import { PromptComposerController } from '../src-renderer/composables/prompt-composer-controller';
import type {
  PromptApi,
  PromptComposerSnapshot
} from '../src-shared/prompt-contract';

describe('PromptComposerController', () => {
  test('flushes the current Session draft before loading the next Session', async () => {
    const firstSessionId = crypto.randomUUID();
    const secondSessionId = crypto.randomUUID();
    const calls: string[] = [];
    const snapshots = new Map<
      string,
      PromptComposerSnapshot
    >([
      [firstSessionId, snapshot(firstSessionId)],
      [secondSessionId, snapshot(secondSessionId)]
    ]);
    const api: PromptApi = {
      async load({ sessionId }) {
        calls.push(`load:${sessionId}`);
        return {
          ok: true,
          value: snapshots.get(sessionId)!
        };
      },
      async saveDraft(request) {
        calls.push(`save:${request.sessionId}:${request.content}`);
        const value = {
          ...snapshot(request.sessionId),
          draft: {
            content: request.content,
            updatedAt: '2026-07-26T03:04:05.000Z'
          }
        };
        snapshots.set(request.sessionId, value);
        return { ok: true, value };
      },
      send: vi.fn()
    };
    const controller = new PromptComposerController(api, {
      debounceMs: 10_000
    });
    await controller.activate(firstSessionId);
    controller.updateDraft('draft for first');

    await controller.activate(secondSessionId);

    expect(calls).toEqual([
      `load:${firstSessionId}`,
      `save:${firstSessionId}:draft for first`,
      `load:${secondSessionId}`
    ]);
    expect(controller.state.value).toMatchObject({
      sessionId: secondSessionId,
      draft: '',
      loading: false,
      saving: false
    });
  });

  test('sends one correlated submission and applies only the delivered snapshot', async () => {
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const submissionId = crypto.randomUUID();
    const sent = vi.fn(async (request) => ({
      ok: true as const,
      value: {
        delivery: 'delivered' as const,
        snapshot: {
          ...snapshot(request.sessionId),
          history: [
            {
              submissionId: request.submissionId,
              sessionId: request.sessionId,
              runId: request.runId,
              content: request.content,
              createdAt: '2026-07-26T04:05:06.000Z'
            }
          ]
        }
      }
    }));
    const api: PromptApi = {
      async load() {
        return { ok: true, value: snapshot(sessionId) };
      },
      async saveDraft({ content }) {
        return {
          ok: true,
          value: {
            ...snapshot(sessionId),
            draft: {
              content,
              updatedAt: '2026-07-26T04:05:05.000Z'
            }
          }
        };
      },
      send: sent
    };
    const controller = new PromptComposerController(api, {
      debounceMs: 10_000,
      createSubmissionId: () => submissionId
    });
    await controller.activate(sessionId);
    controller.updateDraft('ship this');

    const result = await controller.send(runId);

    expect(result).toMatchObject({
      ok: true,
      value: { delivery: 'delivered' }
    });
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      submissionId,
      sessionId,
      runId,
      content: 'ship this'
    });
    expect(controller.state.value).toMatchObject({
      sessionId,
      draft: '',
      sending: false,
      history: [
        {
          submissionId,
          runId,
          content: 'ship this'
        }
      ]
    });
  });

  test('retains the draft and surfaces a transport failure without retrying', async () => {
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const send = vi.fn(async () => {
      throw new Error('IPC transport closed');
    });
    const api: PromptApi = {
      async load() {
        return { ok: true, value: snapshot(sessionId) };
      },
      async saveDraft({ content }) {
        return {
          ok: true,
          value: {
            ...snapshot(sessionId),
            draft: {
              content,
              updatedAt: '2026-07-26T05:06:07.000Z'
            }
          }
        };
      },
      send
    };
    const controller = new PromptComposerController(api, {
      debounceMs: 10_000
    });
    await controller.activate(sessionId);
    controller.updateDraft('keep this');

    await expect(controller.send(runId)).resolves.toBeNull();

    expect(send).toHaveBeenCalledTimes(1);
    expect(controller.state.value).toMatchObject({
      sessionId,
      draft: 'keep this',
      sending: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('IPC transport closed')
      }
    });
  });

  test('blocks Session activation when the current draft transport save fails', async () => {
    const firstSessionId = crypto.randomUUID();
    const secondSessionId = crypto.randomUUID();
    const api: PromptApi = {
      async load({ sessionId }) {
        return { ok: true, value: snapshot(sessionId) };
      },
      async saveDraft() {
        throw new Error('draft transport closed');
      },
      send: vi.fn()
    };
    const controller = new PromptComposerController(api, {
      debounceMs: 10_000
    });
    await controller.activate(firstSessionId);
    controller.updateDraft('must survive');

    await expect(
      controller.activate(secondSessionId)
    ).resolves.toBe(false);

    expect(controller.state.value).toMatchObject({
      sessionId: firstSessionId,
      draft: 'must survive',
      saving: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('draft transport closed')
      }
    });
  });

  test('surfaces a draft load transport failure without rejecting activation', async () => {
    const sessionId = crypto.randomUUID();
    const api: PromptApi = {
      async load() {
        throw new Error('draft load transport closed');
      },
      saveDraft: vi.fn(),
      send: vi.fn()
    };
    const controller = new PromptComposerController(api);

    await expect(
      controller.activate(sessionId)
    ).resolves.toBe(false);

    expect(controller.state.value).toMatchObject({
      sessionId,
      loading: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining(
          'draft load transport closed'
        )
      }
    });
  });

  test('blocks repeat send after Main reports delivered persistence failure', async () => {
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const send = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: 'PROMPT_DELIVERED_PERSISTENCE_FAILED' as const,
        message: 'Delivered, but history failed',
        delivery: 'delivered' as const
      }
    }));
    const api: PromptApi = {
      async load() {
        return { ok: true, value: snapshot(sessionId) };
      },
      async saveDraft({ content }) {
        return {
          ok: true,
          value: {
            ...snapshot(sessionId),
            draft: {
              content,
              updatedAt: '2026-07-26T06:07:08.000Z'
            }
          }
        };
      },
      send
    };
    const controller = new PromptComposerController(api, {
      debounceMs: 10_000
    });
    await controller.activate(sessionId);
    controller.updateDraft('must not send twice');

    await controller.send(runId);
    const repeated = await controller.send(runId);

    expect(repeated).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(controller.state.value).toMatchObject({
      draft: 'must not send twice',
      sendBlocked: true,
      error: {
        code: 'PROMPT_DELIVERED_PERSISTENCE_FAILED'
      }
    });
  });
});

function snapshot(sessionId: string): PromptComposerSnapshot {
  return {
    sessionId,
    draft: {
      content: '',
      updatedAt: null
    },
    history: []
  };
}
