/// <reference types="vite/client" />

import type { LayoutApi } from '../src-shared/layout-contract';
import type {
  InteractionApi,
  InteractionWorkspaceApi
} from '../src-shared/interaction-contract';
import type {
  SessionApi
} from '../src-shared/persistence-contract';
import type { TerminalApi } from '../src-shared/terminal-contract';
import type { UiApi } from '../src-shared/ui-contract';

declare global {
  interface Window {
    readonly wayterminal: {
      readonly terminal: TerminalApi;
      readonly interaction: InteractionApi;
      readonly workspace: InteractionWorkspaceApi;
      readonly session: SessionApi;
      readonly layout: LayoutApi;
      readonly ui: UiApi;
    };
  }
}

export {};
