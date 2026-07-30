import {
  readdir,
  realpath,
  stat
} from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import type { WorkspaceDto } from '../../src-shared/persistence-contract';
import type {
  WorkspaceFileEntry,
  WorkspaceFilesErrorCode,
  WorkspaceFilesListRequest,
  WorkspaceFilesOpenRequest
} from '../../src-shared/workspace-files-contract';

export interface WorkspaceReader {
  getWorkspace(workspaceId: string): WorkspaceDto;
}

export interface WorkspaceFileOpener {
  openPath(absolutePath: string): Promise<string>;
}

export interface WorkspaceDirectoryListing {
  workspaceId: string;
  directory: string;
  entries: WorkspaceFileEntry[];
}

interface WorkspaceFileServiceOptions {
  workspaceReader: WorkspaceReader;
  opener: WorkspaceFileOpener;
}

export class WorkspaceFileService {
  readonly #workspaceReader: WorkspaceReader;
  readonly #opener: WorkspaceFileOpener;

  constructor(options: WorkspaceFileServiceOptions) {
    this.#workspaceReader = options.workspaceReader;
    this.#opener = options.opener;
  }

  async listDirectory(
    request: WorkspaceFilesListRequest
  ): Promise<WorkspaceDirectoryListing> {
    const workspace = this.#workspaceReader.getWorkspace(
      request.workspaceId
    );
    const target = await resolveWorkspaceTarget(
      workspace.cwd,
      request.relativePath
    );
    const targetStats = await statTarget(
      target.absolutePath,
      request.relativePath
    );
    if (!targetStats.isDirectory()) {
      throw new WorkspaceFileServiceError(
        'PATH_NOT_DIRECTORY',
        `Workspace path is not a directory: ${displayRelativePath(request.relativePath)}`
      );
    }

    let directoryEntries: Dirent<string>[];
    try {
      directoryEntries = await readdir(target.absolutePath, {
        withFileTypes: true
      });
    } catch (cause) {
      throw mapFileSystemError(
        cause,
        `Cannot read Workspace directory ${displayRelativePath(request.relativePath)}`
      );
    }

    const entries = await Promise.all(
      directoryEntries.map(async (entry): Promise<WorkspaceFileEntry> => {
        const relativePath = joinRelativePath(
          request.relativePath,
          entry.name
        );
        let kind: WorkspaceFileEntry['kind'];
        if (entry.isDirectory()) {
          kind = 'directory';
        } else if (entry.isFile()) {
          kind = 'file';
        } else if (entry.isSymbolicLink()) {
          const linkedStats = await statTarget(
            path.join(target.absolutePath, entry.name),
            relativePath
          );
          if (linkedStats.isDirectory()) {
            kind = 'directory';
          } else if (linkedStats.isFile()) {
            kind = 'file';
          } else {
            throw unsupportedEntry(relativePath);
          }
        } else {
          throw unsupportedEntry(relativePath);
        }
        return {
          name: entry.name,
          relativePath,
          kind,
          isSymbolicLink: entry.isSymbolicLink()
        };
      })
    );

    entries.sort(compareEntries);
    return {
      workspaceId: request.workspaceId,
      directory: request.relativePath,
      entries
    };
  }

  async openFile(
    request: WorkspaceFilesOpenRequest
  ): Promise<void> {
    const workspace = this.#workspaceReader.getWorkspace(
      request.workspaceId
    );
    const target = await resolveWorkspaceTarget(
      workspace.cwd,
      request.relativePath
    );
    const targetStats = await statTarget(
      target.absolutePath,
      request.relativePath
    );
    if (!targetStats.isFile()) {
      throw new WorkspaceFileServiceError(
        'PATH_NOT_FILE',
        `Workspace path is not a file: ${request.relativePath}`
      );
    }

    let detail: string;
    try {
      detail = await this.#opener.openPath(target.absolutePath);
    } catch (cause) {
      throw new WorkspaceFileServiceError(
        'OPEN_FAILED',
        `Default application could not open ${request.relativePath}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        { cause }
      );
    }
    if (detail.length > 0) {
      throw new WorkspaceFileServiceError(
        'OPEN_FAILED',
        `Default application could not open ${request.relativePath}: ${detail}`
      );
    }
  }
}

export class WorkspaceFileServiceError extends Error {
  constructor(
    readonly code: WorkspaceFilesErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'WorkspaceFileServiceError';
  }
}

interface ResolvedWorkspaceTarget {
  absolutePath: string;
}

async function resolveWorkspaceTarget(
  workspaceRoot: string,
  relativePath: string
): Promise<ResolvedWorkspaceTarget> {
  const segments = parseRelativePath(relativePath);
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(workspaceRoot);
  } catch (cause) {
    throw new WorkspaceFileServiceError(
      'WORKSPACE_ROOT_UNAVAILABLE',
      `Workspace Root is unavailable: ${workspaceRoot}`,
      { cause }
    );
  }

  const lexicalTarget = path.resolve(canonicalRoot, ...segments);
  assertContained(canonicalRoot, lexicalTarget, relativePath);

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(lexicalTarget);
  } catch (cause) {
    throw mapFileSystemError(
      cause,
      `Workspace path is unavailable: ${displayRelativePath(relativePath)}`
    );
  }
  assertContained(canonicalRoot, canonicalTarget, relativePath);
  return { absolutePath: canonicalTarget };
}

function parseRelativePath(relativePath: string): string[] {
  if (relativePath.length === 0) {
    return [];
  }
  if (
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    path.posix.isAbsolute(relativePath)
  ) {
    throw new WorkspaceFileServiceError(
      'PATH_OUTSIDE_WORKSPACE',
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
    throw new WorkspaceFileServiceError(
      'PATH_OUTSIDE_WORKSPACE',
      `Workspace path must use canonical relative segments: ${relativePath}`
    );
  }
  return segments;
}

function assertContained(
  canonicalRoot: string,
  target: string,
  relativePath: string
): void {
  const relative = path.relative(canonicalRoot, target);
  if (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  ) {
    return;
  }
  throw new WorkspaceFileServiceError(
    'PATH_OUTSIDE_WORKSPACE',
    `Workspace path resolves outside its Root: ${displayRelativePath(relativePath)}`
  );
}

async function statTarget(
  absolutePath: string,
  relativePath: string
): Promise<Awaited<ReturnType<typeof stat>>> {
  try {
    return await stat(absolutePath);
  } catch (cause) {
    throw mapFileSystemError(
      cause,
      `Cannot inspect Workspace path ${displayRelativePath(relativePath)}`
    );
  }
}

function mapFileSystemError(
  cause: unknown,
  message: string
): WorkspaceFileServiceError {
  const code =
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string'
      ? cause.code
      : null;
  if (code === 'ENOENT') {
    return new WorkspaceFileServiceError(
      'PATH_NOT_FOUND',
      `${message}: path not found`,
      { cause }
    );
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new WorkspaceFileServiceError(
      'ACCESS_DENIED',
      `${message}: access denied`,
      { cause }
    );
  }
  return new WorkspaceFileServiceError(
    'INTERNAL_ERROR',
    `${message}: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function joinRelativePath(parent: string, name: string): string {
  return parent.length === 0 ? name : `${parent}/${name}`;
}

function displayRelativePath(relativePath: string): string {
  return relativePath.length === 0 ? '.' : relativePath;
}

function unsupportedEntry(
  relativePath: string
): WorkspaceFileServiceError {
  return new WorkspaceFileServiceError(
    'UNSUPPORTED_ENTRY_TYPE',
    `Workspace entry is neither a regular file nor directory: ${relativePath}`
  );
}

function compareEntries(
  left: WorkspaceFileEntry,
  right: WorkspaceFileEntry
): number {
  if (left.kind !== right.kind) {
    return left.kind === 'directory' ? -1 : 1;
  }
  const insensitive = left.name.localeCompare(right.name, undefined, {
    sensitivity: 'base'
  });
  return insensitive === 0
    ? left.name.localeCompare(right.name)
    : insensitive;
}
