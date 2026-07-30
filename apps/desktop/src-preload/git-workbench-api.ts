import type { IpcRendererBoundary } from './terminal-api';
import {
  gitCommitRequestSchema,
  gitCommitResultSchema,
  gitDiffRequestSchema,
  gitDiffResultSchema,
  gitRepositoriesRequestSchema,
  gitRepositoriesResultSchema,
  gitStageRequestSchema,
  gitStageResultSchema,
  gitStatusRequestSchema,
  gitStatusResultSchema,
  gitUnstageRequestSchema,
  gitWorkbenchChannels,
  type GitWorkbenchApi
} from '../src-shared/git-workbench-contract';

export function createGitWorkbenchApi(
  ipcRenderer: IpcRendererBoundary
): GitWorkbenchApi {
  return {
    async repositories(request) {
      const payload = gitRepositoriesRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.repositories,
        payload
      );
      return gitRepositoriesResultSchema.parse(response);
    },
    async status(request) {
      const payload = gitStatusRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.status,
        payload
      );
      return gitStatusResultSchema.parse(response);
    },
    async diff(request) {
      const payload = gitDiffRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.diff,
        payload
      );
      return gitDiffResultSchema.parse(response);
    },
    async stage(request) {
      const payload = gitStageRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.stage,
        payload
      );
      return gitStageResultSchema.parse(response);
    },
    async unstage(request) {
      const payload = gitUnstageRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.unstage,
        payload
      );
      return gitStageResultSchema.parse(response);
    },
    async commit(request) {
      const payload = gitCommitRequestSchema.parse(request);
      const response = await ipcRenderer.invoke(
        gitWorkbenchChannels.commit,
        payload
      );
      return gitCommitResultSchema.parse(response);
    }
  };
}
