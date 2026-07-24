/** Re-export shared catalog so Main modules share one definition with the contract. */
export {
  builtinShellProfiles,
  DEFAULT_SHELL_PROFILE_ID,
  getBuiltinShellProfile,
  isShellProfileId,
  shellProfileIds,
  type BuiltinShellProfile,
  type ShellProfileId
} from '../../src-shared/shell-profiles';
