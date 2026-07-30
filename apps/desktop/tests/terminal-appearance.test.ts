import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  DEFAULT_TERMINAL_APPEARANCE,
  sessionUpdateTerminalAppearanceRequestSchema,
  sessionUpdateTerminalAppearanceResultSchema,
  terminalAppearanceSchema
} from '../src-shared/persistence-contract';
import {
  resolvePanePalette,
  TERMINAL_MINIMUM_CONTRAST_RATIO,
  TERMINAL_PALETTES
} from '../src-renderer/composables/session-pane-registry';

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

  test('keeps both concrete pane palettes available beside the light shell', () => {
    expect(resolvePanePalette('light', 'dark')).toBe('dark');
    expect(resolvePanePalette('light', 'light')).toBe('light');
    expect(resolvePanePalette('dark', 'light')).toBe('light');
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

/**
 * The palette pin cannot rescue a pair the Agent only half-specifies. Codex
 * v0.146.0 paints its composer band `48;2;41;41;41` and emits typed glyphs with
 * no foreground SGR, so those glyphs inherit the pane default and vanish on the
 * light palette. xterm's own per-cell contrast floor is the emulator-side fix;
 * these tests hold the floor in place and record why it is needed.
 */
describe('pane legibility floor', () => {
  /** WCAG relative luminance for an `#rrggbb` string. */
  function relativeLuminance(hex: string): number {
    const channels = [1, 3, 5].map((offset) => {
      const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.039_28
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return (
      0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
    );
  }

  function contrastRatio(a: string, b: string): number {
    const first = relativeLuminance(a);
    const second = relativeLuminance(b);
    const lighter = Math.max(first, second);
    const darker = Math.min(first, second);
    return (lighter + 0.05) / (darker + 0.05);
  }

  /** Measured on Codex v0.146.0; see the glass-shell handoff for the capture. */
  const AGENT_HARDCODED_BAND = '#292929';

  test('holds the pane contrast floor at WCAG AA or better', () => {
    expect(TERMINAL_MINIMUM_CONTRAST_RATIO).toBeGreaterThanOrEqual(4.5);
  });

  test('every pane is constructed with the floor applied', () => {
    const source = readFileSync(
      new URL(
        '../src-renderer/composables/session-pane-registry.ts',
        import.meta.url
      ),
      'utf8'
    );
    expect(source).toContain(
      'minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO'
    );
  });

  test('records the defect the floor exists to correct', () => {
    // The light pane default is all but identical to the band the Agent paints,
    // which is why input disappears rather than merely reading poorly.
    const lightForeground = TERMINAL_PALETTES.light.foreground;
    expect(lightForeground).toBeDefined();
    expect(
      contrastRatio(lightForeground as string, AGENT_HARDCODED_BAND)
    ).toBeLessThan(1.1);

    // The dark pane never had the defect: the pin stays a legitimate mitigation
    // rather than something the floor makes redundant.
    const darkForeground = TERMINAL_PALETTES.dark.foreground;
    expect(
      contrastRatio(darkForeground as string, AGENT_HARDCODED_BAND)
    ).toBeGreaterThanOrEqual(TERMINAL_MINIMUM_CONTRAST_RATIO);
  });

  test('leaves ordinary pane text far above the floor, so the floor is inert there', () => {
    for (const palette of ['light', 'dark'] as const) {
      const { foreground, background } = TERMINAL_PALETTES[palette];
      expect(
        contrastRatio(foreground as string, background as string)
      ).toBeGreaterThan(TERMINAL_MINIMUM_CONTRAST_RATIO);
    }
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
