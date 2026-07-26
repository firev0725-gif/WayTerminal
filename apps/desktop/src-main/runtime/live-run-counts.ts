import type { LiveRunHydrationDto } from '../../src-shared/persistence-contract';

export function countActiveRunsByWorkspace(
  liveRuns: readonly LiveRunHydrationDto[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const live of liveRuns) {
    counts.set(
      live.workspaceId,
      (counts.get(live.workspaceId) ?? 0) + 1
    );
  }
  return counts;
}
