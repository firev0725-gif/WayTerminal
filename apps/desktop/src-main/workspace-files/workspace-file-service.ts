import { readdir, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import {
  WorkspacePathError,
  displayPath,
  mapFileSystemRejection,
  resolveContainedPath,
  type WorkspacePathRejection
} from '../workspace-paths';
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
        `Workspace path is not a directory: ${displayPath(request.relativePath)}`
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
        `Cannot read Workspace directory ${displayPath(request.relativePath)}`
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
  try {
    const { absolutePath } = await resolveContainedPath(
      workspaceRoot,
      relativePath
    );
    return { absolutePath };
  } catch (cause) {
    throw toServiceError(cause);
  }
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
      `Cannot inspect Workspace path ${displayPath(relativePath)}`
    );
  }
}

/**
 * The containment rules live in `workspace-paths` so this service and the Git
 * workbench share one audited implementation; only the mapping onto this
 * contract's error codes belongs here.
 */
function toServiceError(cause: unknown): WorkspaceFileServiceError {
  if (cause instanceof WorkspacePathError) {
    return new WorkspaceFileServiceError(
      rejectionToCode(cause.rejection),
      cause.message,
      { cause }
    );
  }
  return new WorkspaceFileServiceError(
    'INTERNAL_ERROR',
    `Unhandled Workspace path failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function rejectionToCode(
  rejection: WorkspacePathRejection
): WorkspaceFilesErrorCode {
  switch (rejection) {
    case 'invalid-path':
      return 'INVALID_REQUEST';
    case 'outside-container':
      return 'PATH_OUTSIDE_WORKSPACE';
    case 'container-unavailable':
      return 'WORKSPACE_ROOT_UNAVAILABLE';
    case 'not-found':
      return 'PATH_NOT_FOUND';
    case 'access-denied':
      return 'ACCESS_DENIED';
    case 'internal':
      return 'INTERNAL_ERROR';
  }
}

function mapFileSystemError(
  cause: unknown,
  message: string
): WorkspaceFileServiceError {
  return toServiceError(mapFileSystemRejection(cause, message));
}

function joinRelativePath(parent: string, name: string): string {
  return parent.length === 0 ? name : `${parent}/${name}`;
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
