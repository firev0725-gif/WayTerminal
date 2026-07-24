/// <reference types="vite/client" />

import type {
  SessionApi,
  WorkspaceApi
} from '../src-shared/persistence-contract';
import type { TerminalApi } from '../src-shared/terminal-contract';

declare global {
  interface Window {
    readonly wayterminal: {
      readonly terminal: TerminalApi;
      readonly workspace: WorkspaceApi;
      readonly session: SessionApi;
    };
  }
}

export {};
