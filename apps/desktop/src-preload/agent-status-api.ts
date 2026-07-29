import {
  agentStatusChannels,
  agentStatusSnapshotRequestSchema,
  agentStatusSnapshotResultSchema,
  agentStatusSnapshotSchema,
  type AgentStatusApi
} from '../src-shared/adapter-contract';

import type {
  IpcRendererBoundary,
  IpcRendererListener
} from './terminal-api';

export function createAgentStatusApi(
  ipcRenderer: IpcRendererBoundary
): AgentStatusApi {
  return {
    async snapshot(request) {
      const payload =
        agentStatusSnapshotRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        agentStatusChannels.snapshot,
        payload
      );
      return agentStatusSnapshotResultSchema.parse(response);
    },

    onUpdated(listener) {
      const ipcListener: IpcRendererListener = (
        _event,
        payload
      ) => {
        listener(agentStatusSnapshotSchema.parse(payload));
      };
      ipcRenderer.on(agentStatusChannels.updated, ipcListener);
      return () => {
        ipcRenderer.removeListener(
          agentStatusChannels.updated,
          ipcListener
        );
      };
    }
  };
}
