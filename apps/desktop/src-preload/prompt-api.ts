import {
  promptChannels,
  promptComposerResultSchema,
  promptLoadRequestSchema,
  promptSendResultSchema,
  promptSubmissionSchema,
  savePromptDraftSchema,
  type PromptApi
} from '../src-shared/prompt-contract';

import type { IpcRendererBoundary } from './terminal-api';

export function createPromptApi(
  ipcRenderer: IpcRendererBoundary
): PromptApi {
  return {
    async load(request) {
      const payload = promptLoadRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        promptChannels.load,
        payload
      );
      return promptComposerResultSchema.parse(response);
    },

    async saveDraft(request) {
      const payload = savePromptDraftSchema.parse(request);
      const response = await ipcRenderer.invoke(
        promptChannels.saveDraft,
        payload
      );
      return promptComposerResultSchema.parse(response);
    },

    async send(request) {
      const payload = promptSubmissionSchema.parse(request);
      const response = await ipcRenderer.invoke(
        promptChannels.send,
        payload
      );
      return promptSendResultSchema.parse(response);
    }
  };
}
