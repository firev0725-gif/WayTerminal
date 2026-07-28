import { effectScope } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  AVAILABLE_THEMES,
  clampToAvailableTheme,
  createAppTheme,
  readStoredThemeChoice,
  resolveTheme,
  THEME_STORAGE_KEY
} from '../src-renderer/composables/app-theme';
import type {
  AppTheme,
  UiApi,
  UiApplyThemeResult
} from '../src-shared/ui-contract';

describe('resolveTheme', () => {
  test('prefers the explicit stored choice over the OS preference', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  test('follows the OS preference while no choice is stored', () => {
    expect(resolveTheme(null, true)).toBe('dark');
    expect(resolveTheme(null, false)).toBe('light');
  });

  test('ignores unrecognized stored values', () => {
    expect(resolveTheme('solarized', true)).toBe('dark');
    expect(resolveTheme('solarized', false)).toBe('light');
    expect(readStoredThemeChoice('solarized')).toBeNull();
  });
});

/**
 * The light shell is withdrawn while agent TUIs hardcode dark palettes and
 * ignore the OSC 10/11 background reply. These lock the withdrawal down so it
 * cannot be half-applied — a reachable toggle or an OS preference that still
 * paints light would put the illegible combination back in front of the user.
 */
describe('shipped theme availability', () => {
  test('ships the dark shell only', () => {
    expect(AVAILABLE_THEMES).toEqual(['dark']);
  });

  test('clamps a withdrawn theme onto one this build ships', () => {
    expect(clampToAvailableTheme('light')).toBe('dark');
    expect(clampToAvailableTheme('dark')).toBe('dark');
    expect(clampToAvailableTheme('light', ['light', 'dark'])).toBe('light');
  });

  test('refuses to resolve a theme when nothing is available', () => {
    expect(() => clampToAvailableTheme('dark', [])).toThrow(
      'No application theme is available'
    );
  });
});

describe('app theme controller with the light shell withdrawn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('boots dark despite a stored light choice and a light OS preference', async () => {
    const harness = createHarness({
      storedTheme: 'light',
      prefersDark: false,
      responses: [{ ok: true }],
      availableThemes: AVAILABLE_THEMES
    });
    await flushThemeQueue();

    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.appliedTerminalThemes).toEqual(['dark']);
    expect(harness.requestedThemes).toEqual(['dark']);
    expect(harness.controller.failure.value).toBeNull();
  });

  test('reports no toggle and stays dark when one is attempted anyway', async () => {
    const harness = createHarness({
      storedTheme: 'dark',
      prefersDark: true,
      responses: [{ ok: true }],
      availableThemes: AVAILABLE_THEMES
    });
    await flushThemeQueue();

    expect(harness.controller.canToggleTheme).toBe(false);

    await harness.controller.toggleTheme();

    expect(harness.controller.theme.value).toBe('dark');
    // A second applyTheme would have thrown: the harness has one response.
    expect(harness.requestedThemes).toEqual(['dark']);
  });

  test('ignores an OS switch to the light preference', async () => {
    const harness = createHarness({
      storedTheme: null,
      prefersDark: true,
      responses: [{ ok: true }],
      availableThemes: AVAILABLE_THEMES
    });
    await flushThemeQueue();

    harness.media.dispatch(false);
    await flushThemeQueue();

    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.requestedThemes).toEqual(['dark']);
  });

  test('rolls an unsynchronized boot theme back to the dark baseline', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = createHarness({
      storedTheme: 'dark',
      prefersDark: false,
      responses: [
        {
          ok: false,
          error: {
            code: 'WINDOW_UNAVAILABLE',
            message: 'window unavailable'
          }
        }
      ],
      availableThemes: AVAILABLE_THEMES
    });
    await flushThemeQueue();

    // Main boots the dark chrome, so there is no light baseline to fall to.
    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.appliedTerminalThemes).toEqual(['dark']);
    expect(harness.controller.failure.value).not.toBeNull();
  });
});

describe('app theme controller', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('commits an explicit toggle only after Main accepts it', async () => {
    const harness = createHarness({
      storedTheme: 'light',
      prefersDark: false,
      responses: [{ ok: true }, { ok: true }]
    });
    await flushThemeQueue();

    await harness.controller.toggleTheme();

    expect(harness.appliedTerminalThemes).toEqual(['light', 'dark']);
    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(harness.requestedThemes).toEqual(['light', 'dark']);
    expect(harness.controller.failure.value).toBeNull();
  });

  test('keeps the prior theme on rejection and retries the theme transaction', async () => {
    const harness = createHarness({
      storedTheme: 'light',
      prefersDark: false,
      responses: [
        { ok: true },
        {
          ok: false,
          error: {
            code: 'WINDOW_UNAVAILABLE',
            message: 'window unavailable'
          }
        },
        { ok: true }
      ]
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await flushThemeQueue();

    await harness.controller.toggleTheme();

    expect(harness.controller.theme.value).toBe('light');
    expect(harness.appliedTerminalThemes).toEqual(['light']);
    expect(harness.storage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(harness.controller.failure.value).toEqual({
      code: 'WINDOW_UNAVAILABLE',
      message: 'window unavailable',
      phase: 'toggle',
      requestedTheme: 'dark'
    });

    await harness.controller.retryTheme();

    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.appliedTerminalThemes).toEqual(['light', 'dark']);
    expect(harness.storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(harness.requestedThemes).toEqual(['light', 'dark', 'dark']);
    expect(harness.controller.failure.value).toBeNull();
  });

  test('treats an invalid stored value as no explicit choice for OS changes', async () => {
    const harness = createHarness({
      storedTheme: 'solarized',
      prefersDark: false,
      responses: [{ ok: true }, { ok: true }]
    });
    await flushThemeQueue();

    harness.media.dispatch(true);
    await flushThemeQueue();

    expect(harness.controller.theme.value).toBe('dark');
    expect(harness.requestedThemes).toEqual(['light', 'dark']);
  });

  test('rolls an unsynchronized dark boot theme back to Main light baseline', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = createHarness({
      storedTheme: 'dark',
      prefersDark: false,
      responses: [
        {
          ok: false,
          error: {
            code: 'WINDOW_UNAVAILABLE',
            message: 'window unavailable'
          }
        }
      ]
    });
    await flushThemeQueue();

    expect(harness.controller.theme.value).toBe('light');
    expect(harness.appliedTerminalThemes).toEqual(['dark', 'light']);
    expect(harness.storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(harness.controller.failure.value).not.toBeNull();

    harness.controller.dismissFailure();
    expect(harness.controller.failure.value).toBeNull();
  });
});

function createHarness(options: {
  storedTheme: string | null;
  prefersDark: boolean;
  responses: UiApplyThemeResult[];
  availableThemes?: readonly AppTheme[];
}): {
  controller: ReturnType<typeof createAppTheme>;
  storage: MemoryStorage;
  media: FakeMediaQueryList;
  requestedThemes: AppTheme[];
  appliedTerminalThemes: AppTheme[];
} {
  const storage = new MemoryStorage();
  if (options.storedTheme !== null) {
    storage.setItem(THEME_STORAGE_KEY, options.storedTheme);
  }
  const media = new FakeMediaQueryList(options.prefersDark);
  const requestedThemes: AppTheme[] = [];
  const responses = [...options.responses];
  const ui: UiApi = {
    async applyTheme({ theme }) {
      requestedThemes.push(theme);
      const response = responses.shift();
      if (response === undefined) {
        throw new Error(`No fake response for theme ${theme}`);
      }
      return response;
    }
  };
  const appliedTerminalThemes: AppTheme[] = [];

  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', {
    documentElement: {
      dataset: {}
    }
  });
  vi.stubGlobal('window', {
    matchMedia: () => media
  });

  const scope = effectScope();
  const controller = scope.run(() =>
    createAppTheme(ui, (theme) => appliedTerminalThemes.push(theme), {
      // These cases exercise the theme engine itself, which still implements
      // both themes; the shipped availability list is asserted separately.
      availableThemes: options.availableThemes ?? ['light', 'dark']
    })
  );
  if (controller === undefined) {
    throw new Error('Theme controller was not created');
  }

  return {
    controller,
    storage,
    media,
    requestedThemes,
    appliedTerminalThemes
  };
}

async function flushThemeQueue(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

class MemoryStorage {
  readonly #values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.#values.set(key, value);
  }
}

class FakeMediaQueryList {
  readonly #listeners = new Set<(event: MediaQueryListEvent) => void>();

  constructor(public matches: boolean) {}

  addEventListener(
    _type: 'change',
    listener: (event: MediaQueryListEvent) => void
  ): void {
    this.#listeners.add(listener);
  }

  removeEventListener(
    _type: 'change',
    listener: (event: MediaQueryListEvent) => void
  ): void {
    this.#listeners.delete(listener);
  }

  dispatch(matches: boolean): void {
    this.matches = matches;
    for (const listener of this.#listeners) {
      listener({ matches } as MediaQueryListEvent);
    }
  }
}
