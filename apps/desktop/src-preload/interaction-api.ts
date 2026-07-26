import {
  interactionChannels,
  interactionFailureEventSchema,
  interactionMarkReadRequestSchema,
  interactionMarkReadResultSchema,
  sessionInteractionStateSchema,
  type InteractionApi
} from '../src-shared/interaction-contract';

import type {
  IpcRendererBoundary,
  IpcRendererListener
} from './terminal-api';

export function createInteractionApi(
  ipcRenderer: IpcRendererBoundary
): InteractionApi {
  return {
    async markRead(request) {
      const payload =
        interactionMarkReadRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        interactionChannels.markRead,
        payload
      );
      return interactionMarkReadResultSchema.parse(response);
    },

    onChanged(listener) {
      const ipcListener: IpcRendererListener = (
        _event,
        payload
      ) => {
        listener(sessionInteractionStateSchema.parse(payload));
      };
      ipcRenderer.on(interactionChannels.changed, ipcListener);
      return () => {
        ipcRenderer.removeListener(
          interactionChannels.changed,
          ipcListener
        );
      };
    },

    onFailure(listener) {
      const ipcListener: IpcRendererListener = (
        _event,
        payload
      ) => {
        listener(interactionFailureEventSchema.parse(payload));
      };
      ipcRenderer.on(interactionChannels.failure, ipcListener);
      return () => {
        ipcRenderer.removeListener(
          interactionChannels.failure,
          ipcListener
        );
      };
    }
  };
}
