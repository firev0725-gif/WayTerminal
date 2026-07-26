import { describe, expect, test, vi } from 'vitest';

import { createPromptApi } from '../src-preload/prompt-api';
import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import { promptChannels } from '../src-shared/prompt-contract';

describe('preload Prompt API', () => {
  test('validates load, saveDraft, and send across the sandbox boundary', async () => {
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const submissionId = crypto.randomUUID();
    const snapshot = {
      sessionId,
      draft: {
        content: '',
        updatedAt: null
      },
      history: []
    };
    const responses = [
      { ok: true as const, value: snapshot },
      { ok: true as const, value: snapshot },
      {
        ok: true as const,
        value: {
          delivery: 'delivered' as const,
          snapshot
        }
      }
    ];
    const invoke = vi.fn(async () => responses.shift());
    const api = createPromptApi(createIpcRenderer(invoke));

    await expect(api.load({ sessionId })).resolves.toEqual({
      ok: true,
      value: snapshot
    });
    await expect(
      api.saveDraft({ sessionId, content: 'draft' })
    ).resolves.toEqual({ ok: true, value: snapshot });
    await expect(
      api.send({
        submissionId,
        sessionId,
        runId,
        content: 'send me'
      })
    ).resolves.toEqual({
      ok: true,
      value: {
        delivery: 'delivered',
        snapshot
      }
    });
    expect(invoke.mock.calls).toEqual([
      [promptChannels.load, { sessionId }],
      [promptChannels.saveDraft, { sessionId, content: 'draft' }],
      [
        promptChannels.send,
        {
          submissionId,
          sessionId,
          runId,
          content: 'send me'
        }
      ]
    ]);
  });
});

function createIpcRenderer(
  invoke: IpcRendererBoundary['invoke']
): IpcRendererBoundary {
  return {
    invoke,
    on: () => undefined,
    removeListener: () => undefined
  };
}
