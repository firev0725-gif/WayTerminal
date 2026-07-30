import { stat } from 'node:fs/promises';
import path from 'node:path';

import { GitCommandError } from './git-command-runner';
import type { GitCommandRunner } from './git-command-runner';

/**
 * Directories never worth probing. Dot-directories are skipped separately: a
 * Workspace Root's `.git`, `.vscode` or `.venv` are not sibling repositories.
 */
const SKIPPED_DIRECTORY_NAMES = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'target'
]);

export interface DiscoveredRepository {
  /** Workspace-Root-relative; the empty string means the Root itself. */
  repoPath: string;
  name: string;
  /** Canonical absolute path of the working-tree root. */
  absolutePath: string;
}

export interface RepositoryDiscovery {
  repositories: DiscoveredRepository[];
  /**
   * True when the Workspace Root is inside a repository whose working-tree root
   * lies above it. That is a different situation from "no repositories here"
   * and must be reported as such — the user needs to know their Root is nested,
   * not that Git is missing.
   */
  rootInsideExternalRepository: boolean;
}

interface DiscoveryOptions {
  canonicalRoot: string;
  /** Display name for the Root when the Root itself is a repository. */
  workspaceName: string;
  runner: GitCommandRunner;
  readDirectory: (
    directory: string
  ) => Promise<readonly DirectoryEntry[]>;
}

export interface DirectoryEntry {
  name: string;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/**
 * Finds the Workspace Repositories at or directly below a Workspace Root.
 *
 * A Workspace may hold several independently managed repositories side by side
 * (the confirmed real layout is a frontend, a backend and an app under one
 * Root), so the Root itself is usually not a working tree.
 *
 * Each candidate is confirmed in two steps, and the second is not optional:
 * `.git` must exist, and `git rev-parse --show-toplevel` run inside the
 * candidate must resolve to the candidate itself. `rev-parse` alone searches
 * upwards, so on its own it would happily report an ancestor repository outside
 * the Workspace. The `.git` probe alone would be fooled by a stray file.
 *
 * Because every repository found this way is at or below the Root, all of its
 * tracked paths are inside the Root by construction — which is what makes
 * "what is displayed is what gets committed" hold without restricting the Root.
 */
export async function discoverWorkspaceRepositories(
  options: DiscoveryOptions
): Promise<RepositoryDiscovery> {
  const { canonicalRoot, workspaceName, runner, readDirectory } =
    options;
  const repositories: DiscoveredRepository[] = [];
  let rootInsideExternalRepository = false;

  // Probed with rev-parse directly rather than a `.git` pre-check, because the
  // same call is the only way to learn that the Root is nested inside an
  // external repository — a Root with no `.git` of its own still reports one.
  const rootToplevel = await repositoryToplevel(runner, canonicalRoot);
  if (rootToplevel !== null) {
    if (samePath(rootToplevel, canonicalRoot)) {
      repositories.push({
        repoPath: '',
        name: workspaceName,
        absolutePath: canonicalRoot
      });
    } else {
      rootInsideExternalRepository = true;
    }
  }

  for (const entry of await readDirectory(canonicalRoot)) {
    if (!isProbeCandidate(entry)) {
      continue;
    }
    const candidate = path.join(canonicalRoot, entry.name);
    // Cheap pre-filter: a Root with dozens of subdirectories must not spawn a
    // git process for every one of them.
    if (!(await hasGitEntry(candidate))) {
      continue;
    }
    const toplevel = await repositoryToplevel(runner, candidate);
    if (toplevel !== null && samePath(toplevel, candidate)) {
      repositories.push({
        repoPath: entry.name,
        name: entry.name,
        absolutePath: toplevel
      });
    }
  }

  repositories.sort((left, right) =>
    left.name.localeCompare(right.name, undefined, {
      sensitivity: 'base'
    })
  );
  return { repositories, rootInsideExternalRepository };
}

function isProbeCandidate(entry: DirectoryEntry): boolean {
  if (!entry.isDirectory || entry.isSymbolicLink) {
    // Symlinked directories are skipped on purpose: their canonical target can
    // sit outside the Workspace Root, and a repository reached that way would
    // break the containment guarantee the rest of this module relies on.
    return false;
  }
  return (
    !entry.name.startsWith('.') &&
    !SKIPPED_DIRECTORY_NAMES.has(entry.name)
  );
}

/**
 * Returns the canonical working-tree root reported from `cwd`, or null when
 * `cwd` is not inside any repository.
 *
 * A missing git binary or a timeout is re-thrown: turning either into "no
 * repositories" would present a broken environment as an empty one.
 */
async function repositoryToplevel(
  runner: GitCommandRunner,
  cwd: string
): Promise<string | null> {
  try {
    const { stdout } = await runner.run({
      cwd,
      args: ['rev-parse', '--show-toplevel']
    });
    const toplevel = stdout.trim();
    return toplevel.length === 0 ? null : toplevel;
  } catch (cause) {
    if (
      cause instanceof GitCommandError &&
      cause.code === 'GIT_COMMAND_FAILED'
    ) {
      return null;
    }
    throw cause;
  }
}

/** `.git` is a directory in a normal clone and a file in a worktree or submodule. */
async function hasGitEntry(directory: string): Promise<boolean> {
  try {
    const entry = await stat(path.join(directory, '.git'));
    return entry.isDirectory() || entry.isFile();
  } catch {
    return false;
  }
}

/**
 * Compares two absolute paths for identity. Both sides are already canonical —
 * `rev-parse` reports a resolved path and the Root arrives canonicalised — so
 * this only has to absorb the separator and drive-letter-case differences
 * Windows introduces: git prints `C:/Users/...` where Node's `realpath` returns
 * `C:\Users\...`, and a plain string compare would call those different.
 */
export function samePath(left: string, right: string): boolean {
  const normalise = (value: string): string => {
    const resolved = path.resolve(value);
    return process.platform === 'win32'
      ? resolved.toLowerCase()
      : resolved;
  };
  return normalise(left) === normalise(right);
}
