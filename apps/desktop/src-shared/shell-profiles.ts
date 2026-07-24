export const shellProfileIds = [
  'powershell-7',
  'windows-powershell',
  'cmd',
  'wsl-ubuntu'
] as const;

export type ShellProfileId = (typeof shellProfileIds)[number];

export const DEFAULT_SHELL_PROFILE_ID: ShellProfileId = 'powershell-7';

export interface BuiltinShellProfile {
  id: ShellProfileId;
  name: string;
  executable: string;
  args: string[];
  environment?: Record<string, string>;
}

/** Single catalog for contract validation, Main resolution, and UI labels. */
export const builtinShellProfiles: readonly BuiltinShellProfile[] = [
  {
    id: 'powershell-7',
    name: 'PowerShell 7',
    executable: 'pwsh.exe',
    args: ['-NoLogo']
  },
  {
    id: 'windows-powershell',
    name: 'Windows PowerShell',
    executable: 'powershell.exe',
    args: ['-NoLogo']
  },
  {
    id: 'cmd',
    name: 'Command Prompt',
    executable: 'cmd.exe',
    args: []
  },
  {
    id: 'wsl-ubuntu',
    name: 'WSL Ubuntu',
    executable: 'wsl.exe',
    args: ['-d', 'Ubuntu']
  }
] as const;

export function getBuiltinShellProfile(
  profileId: string
): BuiltinShellProfile | undefined {
  return builtinShellProfiles.find((profile) => profile.id === profileId);
}

export function isShellProfileId(value: string): value is ShellProfileId {
  return (shellProfileIds as readonly string[]).includes(value);
}
