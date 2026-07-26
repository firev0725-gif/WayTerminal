import { join } from 'node:path';

import { BrowserWindow } from 'electron';

import type { AppTheme } from '../../src-shared/ui-contract';

/** Native caption overlay colors mirror --chrome/--text-soft per theme. */
export const titleBarOverlays: Record<
  AppTheme,
  { color: string; symbolColor: string; height: number }
> = {
  light: { color: '#efeee9', symbolColor: '#62655f', height: 42 },
  dark: { color: '#22241f', symbolColor: '#b6b9b0', height: 42 }
};

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#d9dde1',
    title: 'WayTerminal',
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlays.light,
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
