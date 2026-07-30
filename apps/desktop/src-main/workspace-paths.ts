import { realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * Contract-agnostic reasons a Workspace-relative path may be refused. Each
 * consumer maps these onto its own typed error codes, so the containment rules
 * live in one place while `workspace-files` and `git-workbench` keep
 * independent wire contracts.
 */
export type WorkspacePathRejection =
  | 'invalid-path'
  | 'outside-container'
  | 'container-unavailable'
  | 'not-found'
  | 'access-denied'
  | 'internal';

export class WorkspacePathError extends Error {
  constructor(
    readonly rejection: WorkspacePathRejection,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'WorkspacePathError';
  }
}

/**
 * Splits a Workspace-relative path into canonical segments.
 *
 * Rejects absolute paths, empty segments, `.` and `..` outright rather than
 * normalising them: a path that needs normalising to stay inside the container
 * is a path the caller should not have sent.
 */
export function parseRelativeSegments(
  relativePath: string
): string[] {
  if (relativePath.length === 0) {
    return [];
  }
  if (relativePath.includes('\0')) {
    throw new WorkspacePathError(
      'invalid-path',
      'Workspace-relative paths cannot contain null bytes'
    );
  }
  if (
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    path.posix.isAbsolute(relativePath)
  ) {
    throw new WorkspacePathError(
      'outside-container',
      `Absolute paths are not allowed: ${relativePath}`
    );
  }
  const segments = relativePath.split(/[\\/]/u);
  if (
    segments.some(
      (segment) =>
        segment.length === 0 || segment === '.' || segment === '..'
    )
  ) {
    throw new WorkspacePathError(
      'outside-container',
      `Workspace path must use canonical relative segments: ${relativePath}`
    );
  }
  return segments;
}

/**
 * Resolves a relative path against a container directory and proves the result
 * stays inside it, following symbolic links.
 *
 * Both the container and the target are canonicalised, and containment is
 * checked lexically *and* against the canonical target, so a path that is
 * literally under the container but reaches outside through a symlink or NTFS
 * junction fails. Use this for paths that must exist on disk.
 */
export async function resolveContainedPath(
  containerPath: string,
  relativePath: string
): Promise<{ canonicalContainer: string; absolutePath: string }> {
  const segments = parseRelativeSegments(relativePath);
  let canonicalContainer: string;
  try {
    canonicalContainer = await realpath(containerPath);
  } catch (cause) {
    throw new WorkspacePathError(
      'container-unavailable',
      `Directory is unavailable: ${containerPath}`,
      { cause }
    );
  }

  const lexicalTarget = path.resolve(canonicalContainer, ...segments);
  assertContained(canonicalContainer, lexicalTarget, relativePath);

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(lexicalTarget);
  } catch (cause) {
    throw mapFileSystemRejection(
      cause,
      `Path is unavailable: ${displayPath(relativePath)}`
    );
  }
  assertContained(canonicalContainer, canonicalTarget, relativePath);
  return { canonicalContainer, absolutePath: canonicalTarget };
}

/**
 * Lexical-only containment for paths that need not exist.
 *
 * Deliberately does not touch the filesystem: a staged deletion has to be
 * addressable, and `realpath` on a deleted file would fail. Safe because
 * `parseRelativeSegments` already rejects `..` and absolute paths, so the
 * joined result cannot leave the container lexically — and a pathspec is
 * resolved by git against the repository itself, never by following a symlink.
 */
export function resolveLexicalPath(
  canonicalContainer: string,
  relativePath: string
): string {
  const segments = parseRelativeSegments(relativePath);
  const target = path.resolve(canonicalContainer, ...segments);
  assertContained(canonicalContainer, target, relativePath);
  return target;
}

export function assertContained(
  canonicalContainer: string,
  target: string,
  relativePath: string
): void {
  const relative = path.relative(canonicalContainer, target);
  if (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  ) {
    return;
  }
  throw new WorkspacePathError(
    'outside-container',
    `Path resolves outside its container: ${displayPath(relativePath)}`
  );
}

export function mapFileSystemRejection(
  cause: unknown,
  message: string
): WorkspacePathError {
  const code =
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string'
      ? cause.code
      : null;
  if (code === 'ENOENT') {
    return new WorkspacePathError(
      'not-found',
      `${message}: path not found`,
      { cause }
    );
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new WorkspacePathError(
      'access-denied',
      `${message}: access denied`,
      { cause }
    );
  }
  return new WorkspacePathError(
    'internal',
    `${message}: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

export function displayPath(relativePath: string): string {
  return relativePath.length === 0 ? '.' : relativePath;
}
