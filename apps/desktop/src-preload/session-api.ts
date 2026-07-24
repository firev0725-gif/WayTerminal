import {
  sessionChannels,
  sessionCloseRequestSchema,
  sessionCloseResultSchema,
  sessionCreateRequestSchema,
  sessionCreateResultSchema,
  sessionStartRequestSchema,
  sessionStartResultSchema,
  sessionStopRequestSchema,
  sessionStopResultSchema,
  sessionUpdateShellProfileRequestSchema,
  sessionUpdateShellProfileResultSchema,
  workspaceBootstrapResultSchema,
  workspaceChannels,
  type SessionApi,
  type WorkspaceApi
} from '../src-shared/persistence-contract';

import type { IpcRendererBoundary } from './terminal-api';

export function createWorkspaceApi(
  ipcRenderer: IpcRendererBoundary
): WorkspaceApi {
  return {
    async bootstrap() {
      const response = await ipcRenderer.invoke(
        workspaceChannels.bootstrap,
        {}
      );
      return workspaceBootstrapResultSchema.parse(response);
    }
  };
}

export function createSessionApi(
  ipcRenderer: IpcRendererBoundary
): SessionApi {
  return {
    async create(request) {
      const payload = sessionCreateRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.create,
        payload
      );
      return sessionCreateResultSchema.parse(response);
    },

    async start(request) {
      const payload = sessionStartRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.start,
        payload
      );
      return sessionStartResultSchema.parse(response);
    },

    async stop(request) {
      const payload = sessionStopRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.stop,
        payload
      );
      return sessionStopResultSchema.parse(response);
    },

    async close(request) {
      const payload = sessionCloseRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.close,
        payload
      );
      return sessionCloseResultSchema.parse(response);
    },

    async updateShellProfile(request) {
      const payload = sessionUpdateShellProfileRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        sessionChannels.updateShellProfile,
        payload
      );
      return sessionUpdateShellProfileResultSchema.parse(response);
    }
  };
}
