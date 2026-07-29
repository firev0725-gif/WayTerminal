import { join } from 'node:path';

import { BrowserWindow } from 'electron';

import type { AppTheme } from '../../src-shared/ui-contract';

/** Native caption overlay colors mirror --chrome/--text-soft per theme. */
export const titleBarOverlays: Record<
  AppTheme,
  { color: string; symbolColor: string; height: number }
> = {
  light: { color: '#f7f8f9', symbolColor: '#252a2d', height: 54 },
  dark: { color: '#232323', symbolColor: '#b7b7b7', height: 54 }
};

/**
 * The theme Main paints before the Renderer reports its own. It must match the
 * Renderer's boot theme or the window flashes the other shell; the Renderer
 * rolls an unsynchronized boot theme back to this same baseline.
 */
export const BOOT_THEME: AppTheme = 'light';

/** Mirrors --canvas for the matching boot theme. */
const bootBackgrounds: Record<AppTheme, string> = {
  light: '#f5f6f7',
  dark: '#1a1a1a'
};

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: bootBackgrounds[BOOT_THEME],
    title: 'WayTerminal',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlays[BOOT_THEME],
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (rendererUrl !== undefined) {
    void window.loadURL(rendererUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return window;
}
