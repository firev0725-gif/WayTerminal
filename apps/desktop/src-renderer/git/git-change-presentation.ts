import type {
  ChangeEntry,
  ChangeKind
} from '../../src-shared/git-workbench-contract';

export interface GitChangePathPresentation {
  name: string;
  directory: string;
}

const CHANGE_KIND_MARKERS: Record<ChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
  untracked: 'U',
  conflicted: '!'
};

/**
 * A changed file is named before it is located. This keeps deeply nested Java
 * packages and monorepo paths useful inside a bounded rail instead of spending
 * the strongest line on a prefix the user already knows.
 */
export function presentGitChangePath(
  repositoryRelativePath: string
): GitChangePathPresentation {
  const separator = Math.max(
    repositoryRelativePath.lastIndexOf('/'),
    repositoryRelativePath.lastIndexOf('\\')
  );
  if (separator < 0) {
    return {
      name: repositoryRelativePath,
      directory: 'Workspace Root'
    };
  }
  return {
    name: repositoryRelativePath.slice(separator + 1),
    directory: repositoryRelativePath.slice(0, separator)
  };
}

export function gitChangeKindMarker(kind: ChangeKind): string {
  return CHANGE_KIND_MARKERS[kind];
}

export function gitChangeMatchesFilter(
  entry: ChangeEntry,
  query: string
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return (
    entry.path.toLowerCase().includes(needle) ||
    entry.originalPath?.toLowerCase().includes(needle) === true
  );
}
