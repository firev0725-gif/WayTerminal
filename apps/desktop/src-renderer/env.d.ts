/// <reference types="vite/client" />

import type { TerminalApi } from '../src-shared/terminal-contract';

declare global {
  interface Window {
    readonly wayterminal: {
      readonly terminal: TerminalApi;
    };
  }
}

export {};
