import path from 'node:path';

/**
 * Build the uniqueness key for a Workspace Root.
 *
 * Absolute path, OS-normalized separators, root-aware trailing-separator
 * removal, and case-insensitive comparison (Windows-first).
 * The user-facing stored path remains separate and is not rewritten.
 */
export function normalizeRootPathKey(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed.length === 0) {
    throw new Error('Workspace root path must not be empty');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`Workspace root path must be absolute: ${trimmed}`);
  }

  const resolved = path.resolve(trimmed);
  // Windows keys compare case-insensitively; keep separators as path.normalize.
  let key = path.normalize(resolved);

  // Root-aware: keep drive roots like `C:\` and UNC roots; strip other trails.
  const isDriveRoot = /^[A-Za-z]:[\\/]?$/.test(key);
  const isUncRoot = /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$/.test(key);
  if (!isDriveRoot && !isUncRoot) {
    // path.normalize already strips most trailing separators on Windows.
    key = key.replace(/[\\/]+$/u, '');
  } else if (isDriveRoot) {
    // Canonical drive root: `C:\`
    const letter = key.charAt(0).toUpperCase();
    key = `${letter}:\\`;
  }

  return key.toUpperCase();
}
