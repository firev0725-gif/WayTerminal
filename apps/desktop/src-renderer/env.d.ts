/// <reference types="vite/client" />

import type { AgentStatusApi } from '../src-shared/adapter-contract';
import type { GitWorkbenchApi } from '../src-shared/git-workbench-contract';
import type { LayoutApi } from '../src-shared/layout-contract';
import type {
  InteractionApi,
  InteractionWorkspaceApi
} from '../src-shared/interaction-contract';
import type {
  SessionApi
} from '../src-shared/persistence-contract';
import type { PromptApi } from '../src-shared/prompt-contract';
import type { TerminalApi } from '../src-shared/terminal-contract';
import type { UiApi } from '../src-shared/ui-contract';
import type { WorkspaceFilesApi } from '../src-shared/workspace-files-contract';

declare global {
  interface Window {
    readonly wayterminal: {
      readonly terminal: TerminalApi;
      readonly agentStatus: AgentStatusApi;
      readonly interaction: InteractionApi;
      readonly prompt: PromptApi;
      readonly workspace: InteractionWorkspaceApi;
      readonly session: SessionApi;
      readonly layout: LayoutApi;
      readonly files: WorkspaceFilesApi;
      readonly git: GitWorkbenchApi;
      readonly ui: UiApi;
    };
  }
}

export {};
