import { describe, expect, test } from 'vitest';

import { resolveTheme } from '../src-renderer/composables/app-theme';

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
  });
});
