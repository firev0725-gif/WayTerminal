import { onScopeDispose, ref, type Ref } from 'vue';

import type {
  AppTheme,
  UiApi,
  UiErrorCode
} from '../../src-shared/ui-contract';

export type { AppTheme };

export const THEME_STORAGE_KEY = 'wayterminal.theme';

/**
 * Themes this build ships to the user.
 *
 * Both ship. The pearl-white glass shell is the design this branch selected and
 * remains the default for a fresh profile, but the shell is a user preference,
 * not a product constraint, so the toggle is reachable and the OS preference is
 * honoured until the user makes an explicit choice.
 *
 * `theme-withdrawal-validation.md` withdrew the light shell on 2026-07-28
 * because Agent TUIs that hardcode dark palettes rendered unreadable greys on
 * it. The pane legibility floor in `session-pane-registry.ts` fixes that failure
 * mode at the emulator, measured 4.58:1 against Codex's hardcoded band, so the
 * reason for restricting the availability list no longer holds. Session
 * terminal palettes stay independently pinnable either way: an Agent that paints
 * a hardcoded dark frame can still be given a dark pane under a light shell
 * without WayTerminal rewriting ANSI output.
 */
export const AVAILABLE_THEMES: readonly AppTheme[] = ['light', 'dark'];

/** Human labels for the palette pickers, kept next to the availability list. */
export const themeLabels: Record<AppTheme, string> = {
  dark: 'Dark',
  light: 'Light'
};

/**
 * Clamps a resolved preference onto a theme this build actually ships, so a
 * stored choice or OS preference for a withdrawn theme resolves visibly
 * instead of painting a shell no palette backs.
 */
export function clampToAvailableTheme(
  theme: AppTheme,
  available: readonly AppTheme[] = AVAILABLE_THEMES
): AppTheme {
  if (available.includes(theme)) {
    return theme;
  }
  const fallback = available[0];
  if (fallback === undefined) {
    throw new Error('No application theme is available');
  }
  return fallback;
}

export function readStoredThemeChoice(stored: string | null): AppTheme | null {
  return stored === 'light' || stored === 'dark' ? stored : null;
}

/**
 * Explicit stored choice wins; otherwise follow the operating system.
 * Kept pure so the resolution contract is unit-testable.
 */
export function resolveTheme(
  stored: string | null,
  prefersDark: boolean
): AppTheme {
  const explicit = readStoredThemeChoice(stored);
  if (explicit !== null) {
    return explicit;
  }
  return prefersDark ? 'dark' : 'light';
}

function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * Applies the resolved theme to the document before first paint. Called once
 * from the renderer entry so the shell never flashes the wrong theme; the
 * App-level controller re-applies the same value to xterm and Main.
 */
export function initializeDocumentTheme(): AppTheme {
  const theme = clampToAvailableTheme(
    resolveTheme(
      localStorage.getItem(THEME_STORAGE_KEY),
      systemPrefersDark()
    )
  );
  document.documentElement.dataset['theme'] = theme;
  return theme;
}

export interface AppThemeController {
  readonly theme: Ref<AppTheme>;
  readonly isApplying: Ref<boolean>;
  readonly failure: Readonly<Ref<AppThemeFailure | null>>;
  /** False while the build ships a single theme, so the UI hides the toggle. */
  readonly canToggleTheme: boolean;
  toggleTheme(): Promise<void>;
  retryTheme(): Promise<void>;
  dismissFailure(): void;
}

export interface AppThemeOptions {
  /** Overrides the product-level availability list; tests exercise both. */
  availableThemes?: readonly AppTheme[];
}

export interface AppThemeFailure {
  code:
    | UiErrorCode
    | 'IPC_UNAVAILABLE'
    | 'RENDERER_APPLY_FAILED'
    | 'STORAGE_UNAVAILABLE';
  message: string;
  phase: 'initial-sync' | 'system-change' | 'toggle';
  requestedTheme: AppTheme;
}

interface ThemeApplication {
  next: AppTheme;
  phase: AppThemeFailure['phase'];
  persistChoice: boolean;
}

/**
 * Single theme owner for the Renderer: document attribute, xterm palettes,
 * localStorage persistence, native title bar overlay via Main, and OS theme
 * tracking while the user has not made an explicit choice.
 */
export function createAppTheme(
  ui: UiApi,
  applyTerminalTheme: (theme: AppTheme) => void,
  options?: AppThemeOptions
): AppThemeController {
  const available = options?.availableThemes ?? AVAILABLE_THEMES;
  const canToggleTheme = available.length > 1;
  /**
   * Main paints its native chrome with this theme before the Renderer ever
   * synchronizes, so an unsynchronized boot theme has to roll back to it.
   */
  const baselineTheme = clampToAvailableTheme('light', available);
  const theme = ref<AppTheme>(
    clampToAvailableTheme(
      resolveTheme(
        localStorage.getItem(THEME_STORAGE_KEY),
        systemPrefersDark()
      ),
      available
    )
  );
  const isApplying = ref(false);
  const failure = ref<AppThemeFailure | null>(null);
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let pendingApplications = 0;
  let applicationQueue = Promise.resolve();
  let failedApplication: ThemeApplication | null = null;

  const commitRendererTheme = (next: AppTheme): void => {
    theme.value = next;
    document.documentElement.dataset['theme'] = next;
    applyTerminalTheme(next);
  };

  const surfaceFailure = (
    phase: AppThemeFailure['phase'],
    requestedTheme: AppTheme,
    code: AppThemeFailure['code'],
    message: string,
    retry: ThemeApplication,
    cause?: unknown
  ): void => {
    const error =
      cause instanceof Error
        ? cause
        : new Error(message, cause === undefined ? undefined : { cause });
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'renderer-theme',
        event: 'ui.theme.synchronization_failed',
        context: {
          phase,
          requestedTheme,
          code
        },
        error: {
          name: error.name,
          message: error.message,
          stack: error.stack
        }
      })
    );
    failure.value = { code, message, phase, requestedTheme };
    failedApplication = retry;
  };

  const synchronize = (
    next: AppTheme,
    phase: AppThemeFailure['phase'],
    options: {
      commitAfterNative: boolean;
      persistChoice: boolean;
      rollbackToBaseline: boolean;
    }
  ): Promise<void> => {
    const retry: ThemeApplication = {
      next,
      phase,
      persistChoice: options.persistChoice
    };
    pendingApplications += 1;
    isApplying.value = true;
    const operation = applicationQueue.then(async () => {
      try {
        const result = await ui.applyTheme({ theme: next });
        if (!result.ok) {
          if (options.rollbackToBaseline && next !== baselineTheme) {
            commitRendererTheme(baselineTheme);
          }
          surfaceFailure(
            phase,
            next,
            result.error.code,
            result.error.message,
            retry
          );
          return;
        }
        if (options.commitAfterNative) {
          try {
            commitRendererTheme(next);
          } catch (cause) {
            surfaceFailure(
              phase,
              next,
              'RENDERER_APPLY_FAILED',
              `Main applied theme ${next}, but the Renderer could not commit it`,
              retry,
              cause
            );
            return;
          }
        }
        if (options.persistChoice) {
          try {
            localStorage.setItem(THEME_STORAGE_KEY, next);
          } catch (cause) {
            surfaceFailure(
              phase,
              next,
              'STORAGE_UNAVAILABLE',
              `Theme ${next} was applied but its explicit choice could not be persisted`,
              retry,
              cause
            );
            return;
          }
        }
        failure.value = null;
        failedApplication = null;
      } catch (cause) {
        if (options.rollbackToBaseline && next !== baselineTheme) {
          commitRendererTheme(baselineTheme);
        }
        surfaceFailure(
          phase,
          next,
          'IPC_UNAVAILABLE',
          `Failed to reach Main while applying theme ${next}`,
          retry,
          cause
        );
      }
    });
    applicationQueue = operation.finally(() => {
      pendingApplications -= 1;
      isApplying.value = pendingApplications > 0;
    });
    return applicationQueue;
  };

  const onMediaChange = (event: MediaQueryListEvent): void => {
    // A single-theme build has nothing for the OS preference to select.
    if (!canToggleTheme) {
      return;
    }
    if (
      readStoredThemeChoice(localStorage.getItem(THEME_STORAGE_KEY)) === null
    ) {
      void synchronize(
        event.matches ? 'dark' : 'light',
        'system-change',
        {
          commitAfterNative: true,
          persistChoice: false,
          rollbackToBaseline: false
        }
      );
    }
  };
  media.addEventListener('change', onMediaChange);
  onScopeDispose(() => {
    media.removeEventListener('change', onMediaChange);
  });

  // Sync xterm and the native overlay with the already-painted boot theme.
  applyTerminalTheme(theme.value);
  void synchronize(theme.value, 'initial-sync', {
    commitAfterNative: false,
    persistChoice: false,
    rollbackToBaseline: true
  });

  return {
    theme,
    isApplying,
    failure,
    canToggleTheme,
    toggleTheme: async () => {
      if (!canToggleTheme) {
        return;
      }
      const next: AppTheme = theme.value === 'dark' ? 'light' : 'dark';
      await synchronize(clampToAvailableTheme(next, available), 'toggle', {
        commitAfterNative: true,
        persistChoice: true,
        rollbackToBaseline: false
      });
    },
    retryTheme: async () => {
      const retry = failedApplication;
      if (retry === null) {
        return;
      }
      await synchronize(retry.next, retry.phase, {
        commitAfterNative: true,
        persistChoice: retry.persistChoice,
        rollbackToBaseline: false
      });
    },
    dismissFailure: () => {
      failure.value = null;
      failedApplication = null;
    }
  };
}
