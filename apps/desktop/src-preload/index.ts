import { contextBridge, ipcRenderer } from 'electron';

import { createAgentStatusApi } from './agent-status-api';
import { createGitWorkbenchApi } from './git-workbench-api';
import { createInteractionApi } from './interaction-api';
import { createPromptApi } from './prompt-api';
import {
  createLayoutApi,
  createSessionApi,
  createWorkspaceApi
} from './session-api';
import {
  createTerminalApi,
  type IpcRendererBoundary
} from './terminal-api';
import { createUiApi } from './ui-api';
import { createWorkspaceFilesApi } from './workspace-files-api';

const ipcRendererBoundary: IpcRendererBoundary = {
  invoke: async (channel, payload) =>
    await ipcRenderer.invoke(channel, payload),
  on: (channel, listener) => {
    ipcRenderer.on(channel, listener);
  },
  removeListener: (channel, listener) => {
    ipcRenderer.removeListener(channel, listener);
  }
};

contextBridge.exposeInMainWorld(
  'wayterminal',
  Object.freeze({
    terminal: Object.freeze(createTerminalApi(ipcRendererBoundary)),
    agentStatus: Object.freeze(
      createAgentStatusApi(ipcRendererBoundary)
    ),
    interaction: Object.freeze(
      createInteractionApi(ipcRendererBoundary)
    ),
    prompt: Object.freeze(createPromptApi(ipcRendererBoundary)),
    workspace: Object.freeze(createWorkspaceApi(ipcRendererBoundary)),
    session: Object.freeze(createSessionApi(ipcRendererBoundary)),
    layout: Object.freeze(createLayoutApi(ipcRendererBoundary)),
    files: Object.freeze(
      createWorkspaceFilesApi(ipcRendererBoundary)
    ),
    git: Object.freeze(
      createGitWorkbenchApi(ipcRendererBoundary)
    ),
    ui: Object.freeze(createUiApi(ipcRendererBoundary))
  })
);
