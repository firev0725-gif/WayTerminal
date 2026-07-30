import type { IpcRendererBoundary } from './terminal-api';
import {
  workspaceFilesChannels,
  workspaceFilesListRequestSchema,
  workspaceFilesListResultSchema,
  workspaceFilesOpenRequestSchema,
  workspaceFilesOpenResultSchema,
  type WorkspaceFilesApi
} from '../src-shared/workspace-files-contract';

export function createWorkspaceFilesApi(
  ipcRenderer: IpcRendererBoundary
): WorkspaceFilesApi {
  return {
    async listDirectory(request) {
      const payload =
        workspaceFilesListRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        workspaceFilesChannels.listDirectory,
        payload
      );
      return workspaceFilesListResultSchema.parse(response);
    },
    async openFile(request) {
      const payload =
        workspaceFilesOpenRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        workspaceFilesChannels.openFile,
        payload
      );
      return workspaceFilesOpenResultSchema.parse(response);
    }
  };
}
