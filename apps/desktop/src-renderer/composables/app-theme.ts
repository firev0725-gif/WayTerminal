import { onBeforeUnmount, ref, type Ref } from 'vue';

import type { AppTheme, UiApi } from '../../src-shared/ui-contract';

export type { AppTheme };

export const THEME_STORAGE_KEY = 'wayterminal.theme';

/**
 * Explicit stored choice wins; otherwise follow the operating system.
 * Kept pure so the resolution contract is unit-testable.
 */
export function resolveTheme(
  stored: string | null,
  prefersDark: boolean
): AppTheme {
  if (stored === 'light' || stored === 'dark') {
    return stored;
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
  const theme = resolveTheme(
    localStorage.getItem(THEME_STORAGE_KEY),
    systemPrefersDark()
  );
  document.documentElement.dataset['theme'] = theme;
  return theme;
}

export interface AppThemeController {
  readonly theme: Ref<AppTheme>;
  toggleTheme(): void;
}

/**
 * Single theme owner for the Renderer: document attribute, xterm palettes,
 * localStorage persistence, native title bar overlay via Main, and OS theme
 * tracking while the user has not made an explicit choice.
 */
export function createAppTheme(
  ui: UiApi,
  applyTerminalTheme: (theme: AppTheme) => void
): AppThemeController {
  const theme = ref<AppTheme>(
    resolveTheme(localStorage.getItem(THEME_STORAGE_KEY), systemPrefersDark())
  );
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  const apply = (next: AppTheme): void => {
    theme.value = next;
    document.documentElement.dataset['theme'] = next;
    applyTerminalTheme(next);
    void ui
      .applyTheme({ theme: next })
      .then((result) => {
        if (!result.ok) {
          console.error(
            `[ui-theme] native title bar rejected ${next}: ${result.error.code} ${result.error.message}`
          );
        }
      })
      .catch((cause: unknown) => {
        console.error(
          `[ui-theme] failed to reach Main for ${next}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
        );
      });
  };

  const onMediaChange = (event: MediaQueryListEvent): void => {
    if (localStorage.getItem(THEME_STORAGE_KEY) === null) {
      apply(event.matches ? 'dark' : 'light');
    }
  };
  media.addEventListener('change', onMediaChange);
  onBeforeUnmount(() => {
    media.removeEventListener('change', onMediaChange);
  });

  // Sync xterm and the native overlay with the already-painted boot theme.
  apply(theme.value);

  return {
    theme,
    toggleTheme: () => {
      const next: AppTheme = theme.value === 'dark' ? 'light' : 'dark';
      localStorage.setItem(THEME_STORAGE_KEY, next);
      apply(next);
    }
  };
}
