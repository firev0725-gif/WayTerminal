import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  configureApplicationProfile,
  DEVELOPMENT_PROFILE_DIRECTORY,
  PACKAGED_PROFILE_DIRECTORY,
  resolveApplicationProfile
} from '../src-main/lifecycle/application-profile';

describe('application profile', () => {
  test('isolates packaged Preview data from source development data', () => {
    const appDataPath = path.join(
      path.parse(process.cwd()).root,
      'Users',
      'Example',
      'AppData',
      'Roaming'
    );

    const packaged = resolveApplicationProfile({
      isPackaged: true,
      appDataPath
    });
    const development = resolveApplicationProfile({
      isPackaged: false,
      appDataPath
    });

    expect(packaged).toMatchObject({
      runtime: 'packaged',
      dataProfile: 'preview',
      userDataPath: path.join(
        appDataPath,
        PACKAGED_PROFILE_DIRECTORY
      )
    });
    expect(development).toMatchObject({
      runtime: 'development',
      dataProfile: 'development',
      userDataPath: path.join(
        appDataPath,
        DEVELOPMENT_PROFILE_DIRECTORY
      )
    });
    expect(packaged.userDataPath).not.toBe(
      development.userDataPath
    );
    expect(packaged.databasePath).toBe(
      path.join(packaged.userDataPath, 'wayterminal.sqlite')
    );
  });

  test('keeps an explicit user-data directory authoritative', () => {
    const appDataPath = path.join(
      path.parse(process.cwd()).root,
      'AppData'
    );
    const explicitUserDataPath = path.join(
      path.parse(process.cwd()).root,
      'Acceptance',
      'Profile'
    );

    expect(
      resolveApplicationProfile({
        isPackaged: true,
        appDataPath,
        explicitUserDataPath
      })
    ).toMatchObject({
      runtime: 'packaged',
      dataProfile: 'explicit',
      userDataPath: explicitUserDataPath
    });
  });

  test('creates and applies every Electron profile directory before ready', () => {
    const appDataPath = mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-profile-')
    );
    const setPath = vi.fn();
    const setAppLogsPath = vi.fn();

    try {
      const profile = configureApplicationProfile({
        isPackaged: false,
        commandLine: {
          hasSwitch: () => false
        },
        getPath(name) {
          return name === 'appData'
            ? appDataPath
            : path.join(appDataPath, 'unused-electron-default');
        },
        setPath,
        setAppLogsPath
      });

      expect(existsSync(profile.userDataPath)).toBe(true);
      expect(existsSync(profile.sessionDataPath)).toBe(true);
      expect(existsSync(profile.logsPath)).toBe(true);
      expect(setPath).toHaveBeenNthCalledWith(
        1,
        'userData',
        profile.userDataPath
      );
      expect(setPath).toHaveBeenNthCalledWith(
        2,
        'sessionData',
        profile.sessionDataPath
      );
      expect(setAppLogsPath).toHaveBeenCalledExactlyOnceWith(
        profile.logsPath
      );
    } finally {
      rmSync(appDataPath, { recursive: true, force: true });
    }
  });

  test('rejects relative Electron paths instead of falling back', () => {
    expect(() =>
      resolveApplicationProfile({
        isPackaged: false,
        appDataPath: 'relative-app-data'
      })
    ).toThrow('Electron appData path must be absolute');

    expect(() =>
      resolveApplicationProfile({
        isPackaged: true,
        appDataPath: path.parse(process.cwd()).root,
        explicitUserDataPath: 'relative-user-data'
      })
    ).toThrow('Electron userData path must be absolute');
  });
});
