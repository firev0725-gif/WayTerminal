import { afterEach, describe, expect, test, vi } from 'vitest';

import { createPtyEnvironment } from '../src-main/pty/pty-manager';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('PTY terminal environment', () => {
  test('declares WayTerminal xterm capabilities on Windows instead of inheriting stale values', () => {
    vi.stubEnv('TERM', 'dumb');
    vi.stubEnv('COLORTERM', '');
    vi.stubEnv('TERM_PROGRAM', 'unrelated-parent');

    expect(createPtyEnvironment()).toMatchObject({
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'WayTerminal',
    });
  });

  /**
   * WayTerminal declares emulator capabilities and stops there. Preselecting a
   * renderer mode for a specific agent is that agent's own decision, and a
   * process-local default silently overrides what the user configured for it.
   */
  test('sets no agent-specific renderer mode of its own', () => {
    vi.stubEnv('GROK_SCREEN_MODE', '');

    expect(createPtyEnvironment()['GROK_SCREEN_MODE']).toBe('');
  });

  test('passes an inherited agent renderer mode through untouched', () => {
    vi.stubEnv('GROK_SCREEN_MODE', 'fullscreen');

    expect(createPtyEnvironment()['GROK_SCREEN_MODE']).toBe('fullscreen');
  });

  test('keeps explicit per-Run environment overrides authoritative', () => {
    vi.stubEnv('GROK_SCREEN_MODE', 'fullscreen');

    expect(
      createPtyEnvironment({
        TERM: 'custom-terminal',
        COLORTERM: '24bit',
        TERM_PROGRAM: 'custom-program',
        GROK_SCREEN_MODE: 'minimal',
      }),
    ).toMatchObject({
      TERM: 'custom-terminal',
      COLORTERM: '24bit',
      TERM_PROGRAM: 'custom-program',
      GROK_SCREEN_MODE: 'minimal',
    });
  });
});
