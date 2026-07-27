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
    vi.stubEnv('GROK_SCREEN_MODE', 'fullscreen');

    expect(createPtyEnvironment()).toMatchObject({
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'WayTerminal',
      GROK_SCREEN_MODE: 'minimal',
    });
  });

  test('keeps explicit per-Run environment overrides authoritative', () => {
    expect(
      createPtyEnvironment({
        TERM: 'custom-terminal',
        COLORTERM: '24bit',
        TERM_PROGRAM: 'custom-program',
        GROK_SCREEN_MODE: 'fullscreen',
      }),
    ).toMatchObject({
      TERM: 'custom-terminal',
      COLORTERM: '24bit',
      TERM_PROGRAM: 'custom-program',
      GROK_SCREEN_MODE: 'fullscreen',
    });
  });
});
