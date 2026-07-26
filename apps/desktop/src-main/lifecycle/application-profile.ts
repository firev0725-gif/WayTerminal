import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const WAYTERMINAL_APP_ID = 'com.wayterminal.desktop';
export const PACKAGED_PROFILE_DIRECTORY = 'WayTerminal';
export const DEVELOPMENT_PROFILE_DIRECTORY = 'WayTerminal Dev';

export type ApplicationRuntime = 'packaged' | 'development';
export type ApplicationDataProfile =
  | 'preview'
  | 'development'
  | 'explicit';

export interface ApplicationProfile {
  runtime: ApplicationRuntime;
  dataProfile: ApplicationDataProfile;
  userDataPath: string;
  sessionDataPath: string;
  logsPath: string;
  databasePath: string;
}

interface ElectronApplicationBoundary {
  readonly isPackaged: boolean;
  readonly commandLine: {
    hasSwitch(switchName: string): boolean;
  };
  getPath(name: 'appData' | 'userData'): string;
  setPath(
    name: 'userData' | 'sessionData',
    directoryPath: string
  ): void;
  setAppLogsPath(directoryPath: string): void;
}

export interface ResolveApplicationProfileOptions {
  isPackaged: boolean;
  appDataPath: string;
  explicitUserDataPath?: string;
}

/**
 * Selects a durable data profile before Electron becomes ready.
 *
 * Packaged Preview builds and source development never share a database.
 * An explicit --user-data-dir remains authoritative for disposable
 * acceptance runs and other deliberately isolated launches.
 */
export function resolveApplicationProfile(
  options: ResolveApplicationProfileOptions
): ApplicationProfile {
  assertAbsolutePath('Electron appData', options.appDataPath);

  const runtime: ApplicationRuntime = options.isPackaged
    ? 'packaged'
    : 'development';
  const explicitUserDataPath = options.explicitUserDataPath;
  const dataProfile: ApplicationDataProfile =
    explicitUserDataPath === undefined
      ? options.isPackaged
        ? 'preview'
        : 'development'
      : 'explicit';
  const userDataPath =
    explicitUserDataPath === undefined
      ? path.join(
          options.appDataPath,
          options.isPackaged
            ? PACKAGED_PROFILE_DIRECTORY
            : DEVELOPMENT_PROFILE_DIRECTORY
        )
      : explicitUserDataPath;

  assertAbsolutePath('Electron userData', userDataPath);
  const normalizedUserDataPath = path.resolve(userDataPath);

  return {
    runtime,
    dataProfile,
    userDataPath: normalizedUserDataPath,
    sessionDataPath: path.join(
      normalizedUserDataPath,
      'chromium'
    ),
    logsPath: path.join(normalizedUserDataPath, 'logs'),
    databasePath: path.join(
      normalizedUserDataPath,
      'wayterminal.sqlite'
    )
  };
}

export function configureApplicationProfile(
  electronApp: ElectronApplicationBoundary
): ApplicationProfile {
  const hasExplicitUserData = electronApp.commandLine.hasSwitch(
    'user-data-dir'
  );
  const profile = resolveApplicationProfile({
    isPackaged: electronApp.isPackaged,
    appDataPath: electronApp.getPath('appData'),
    explicitUserDataPath: hasExplicitUserData
      ? electronApp.getPath('userData')
      : undefined
  });

  for (const directoryPath of [
    profile.userDataPath,
    profile.sessionDataPath,
    profile.logsPath
  ]) {
    mkdirSync(directoryPath, { recursive: true });
  }

  electronApp.setPath('userData', profile.userDataPath);
  electronApp.setPath('sessionData', profile.sessionDataPath);
  electronApp.setAppLogsPath(profile.logsPath);

  return profile;
}

function assertAbsolutePath(label: string, value: string): void {
  if (!path.isAbsolute(value)) {
    throw new Error(`${label} path must be absolute: ${value}`);
  }
}
