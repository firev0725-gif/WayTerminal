import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  DEFAULT_TERMINAL_APPEARANCE,
  sessionUpdateTerminalAppearanceRequestSchema,
  sessionUpdateTerminalAppearanceResultSchema,
  terminalAppearanceSchema
} from '../src-shared/persistence-contract';
import { resolvePanePalette } from '../src-renderer/composables/session-pane-registry';

/**
 * Codex v0.145.0 queries OSC 10/11 and then paints a hardcoded dark palette
 * regardless of the reply, so nothing WayTerminal reports can make it adapt.
 * The Session-level pin is the only lever; these contracts keep it honest.
 * See docs/implementation/terminal-tui-scroll-validation.md for the capture.
 */
describe('Session terminal appearance', () => {
  test('follow-app tracks the app theme and explicit values override it', () => {
    const both = ['light', 'dark'] as const;
    expect(resolvePanePalette('light', 'follow-app', both)).toBe('light');
    expect(resolvePanePalette('dark', 'follow-app', both)).toBe('dark');
    expect(resolvePanePalette('light', 'dark', both)).toBe('dark');
    expect(resolvePanePalette('dark', 'light', both)).toBe('light');
  });

  test('clamps a pin this build no longer ships onto an available palette', () => {
    // The persisted contract still accepts `light`, so a Session pinned by an
    // earlier build must keep rendering rather than paint an unshipped shell.
    expect(resolvePanePalette('dark', 'light')).toBe('dark');
    expect(resolvePanePalette('dark', 'follow-app')).toBe('dark');
    expect(resolvePanePalette('dark', 'dark')).toBe('dark');
  });

  test('defaults to follow-app so existing Sessions keep prior behaviour', () => {
    expect(DEFAULT_TERMINAL_APPEARANCE).toBe('follow-app');
    expect(terminalAppearanceSchema.options).toEqual([
      'follow-app',
      'dark',
      'light'
    ]);
  });

  test('rejects a palette the pane registry cannot render', () => {
    expect(
      sessionUpdateTerminalAppearanceRequestSchema.safeParse({
        sessionId: '11111111-1111-4111-8111-111111111111',
        terminalAppearance: 'solarized'
      }).success
    ).toBe(false);
  });

  test('never reports ACTIVE_RUN_EXISTS: repainting a pane cannot need a stop', () => {
    const failure = sessionUpdateTerminalAppearanceResultSchema.safeParse({
      ok: false,
      error: { code: 'ACTIVE_RUN_EXISTS', message: 'nope' }
    });

    expect(failure.success).toBe(false);
    expect(
      sessionUpdateTerminalAppearanceResultSchema.safeParse({
        ok: false,
        error: { code: 'UNKNOWN_SESSION', message: 'gone' }
      }).success
    ).toBe(true);
  });
});

describe('terminal history affordance', () => {
  const source = readFileSync(
    new URL('../src-renderer/App.vue', import.meta.url),
    'utf8'
  );

  test('does not advertise Shift+wheel history unconditionally', () => {
    // A fullscreen TUI that repaints a fixed viewport leaves xterm with zero
    // scrollback, so the old static hint promised a gesture that did nothing.
    expect(source).not.toContain('Shift+wheel history');
    expect(source).toContain('terminalHistoryHint');
  });

  test('falls back to the app-owned-history wording without scrollback', () => {
    expect(source).toContain("'app owns history'");
    expect(source).toContain('paneRegistry.hasHostScrollback');
  });
});
