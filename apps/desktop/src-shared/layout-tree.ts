import { z } from 'zod';

/** Inclusive bounds for split ratios. Outside this range is rejected. */
export const MIN_SPLIT_RATIO = 0.05;
export const MAX_SPLIT_RATIO = 0.95;
export const DEFAULT_SPLIT_RATIO = 0.5;

export type SplitDirection = 'horizontal' | 'vertical';

export type LayoutNode =
  | {
      type: 'pane';
      sessionId: string;
    }
  | {
      type: 'split';
      direction: SplitDirection;
      ratio: number;
      first: LayoutNode;
      second: LayoutNode;
    };

export interface WorkspaceLayout {
  root: LayoutNode;
  activeSessionId: string;
}

export class LayoutTreeError extends Error {
  constructor(
    readonly code:
      | 'INVALID_LAYOUT'
      | 'UNKNOWN_PANE'
      | 'DUPLICATE_SESSION'
      | 'SESSION_NOT_IN_LAYOUT'
      | 'SESSION_ALREADY_IN_LAYOUT'
      | 'LAST_PANE'
      | 'INVALID_RATIO'
      | 'UNKNOWN_SESSION',
    message: string
  ) {
    super(message);
    this.name = 'LayoutTreeError';
  }
}

const layoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('pane'),
        sessionId: z.uuid()
      })
      .strict(),
    z
      .object({
        type: z.literal('split'),
        direction: z.enum(['horizontal', 'vertical']),
        ratio: z.number().finite(),
        first: layoutNodeSchema,
        second: layoutNodeSchema
      })
      .strict()
  ])
);

export const workspaceLayoutSchema = z
  .object({
    root: layoutNodeSchema,
    activeSessionId: z.uuid()
  })
  .strict();

export function createDefaultLayout(sessionId: string): WorkspaceLayout {
  assertUuid(sessionId, 'sessionId');
  return {
    root: { type: 'pane', sessionId },
    activeSessionId: sessionId
  };
}

/**
 * Structural + domain validation.
 * When `knownSessionIds` is provided, every leaf must reference a known Session
 * and must not introduce unknown IDs. Layout never stores Run IDs.
 */
export function assertValidLayout(
  layout: WorkspaceLayout,
  knownSessionIds?: ReadonlySet<string>
): void {
  let parsed: WorkspaceLayout;
  try {
    parsed = workspaceLayoutSchema.parse(layout);
  } catch (cause) {
    throw new LayoutTreeError(
      'INVALID_LAYOUT',
      `Layout failed schema validation: ${describeCause(cause)}`
    );
  }

  const seen = new Set<string>();
  walkPanes(parsed.root, (sessionId) => {
    if (seen.has(sessionId)) {
      throw new LayoutTreeError(
        'DUPLICATE_SESSION',
        `Session ${sessionId} appears more than once in the layout tree`
      );
    }
    seen.add(sessionId);
    if (knownSessionIds !== undefined && !knownSessionIds.has(sessionId)) {
      throw new LayoutTreeError(
        'UNKNOWN_SESSION',
        `Layout references unknown Session ${sessionId}`
      );
    }
  });

  assertRatioInTree(parsed.root);

  if (!seen.has(parsed.activeSessionId)) {
    throw new LayoutTreeError(
      'SESSION_NOT_IN_LAYOUT',
      `Active Session ${parsed.activeSessionId} is not present in the layout tree`
    );
  }
}

export function collectLayoutSessionIds(root: LayoutNode): string[] {
  const ids: string[] = [];
  walkPanes(root, (sessionId) => {
    ids.push(sessionId);
  });
  return ids;
}

export function layoutContainsSession(
  root: LayoutNode,
  sessionId: string
): boolean {
  return collectLayoutSessionIds(root).includes(sessionId);
}

export function splitPane(
  layout: WorkspaceLayout,
  input: {
    targetSessionId: string;
    newSessionId: string;
    direction: SplitDirection;
    /** Placement of the new Session relative to the target. Default: second. */
    placeNew?: 'first' | 'second';
    ratio?: number;
  },
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout {
  assertValidLayout(layout, knownSessionIds);

  if (input.targetSessionId === input.newSessionId) {
    throw new LayoutTreeError(
      'DUPLICATE_SESSION',
      `Cannot split Session ${input.targetSessionId} with itself`
    );
  }
  if (layoutContainsSession(layout.root, input.newSessionId)) {
    throw new LayoutTreeError(
      'SESSION_ALREADY_IN_LAYOUT',
      `Session ${input.newSessionId} is already present in the layout tree`
    );
  }
  if (
    knownSessionIds !== undefined &&
    !knownSessionIds.has(input.newSessionId)
  ) {
    throw new LayoutTreeError(
      'UNKNOWN_SESSION',
      `Cannot split with unknown Session ${input.newSessionId}`
    );
  }

  const ratio = input.ratio ?? DEFAULT_SPLIT_RATIO;
  assertRatio(ratio);

  const placeNew = input.placeNew ?? 'second';
  let replaced = false;
  const nextRoot = mapNode(layout.root, (node) => {
    if (node.type !== 'pane' || node.sessionId !== input.targetSessionId) {
      return node;
    }
    replaced = true;
    const targetPane: LayoutNode = {
      type: 'pane',
      sessionId: input.targetSessionId
    };
    const newPane: LayoutNode = {
      type: 'pane',
      sessionId: input.newSessionId
    };
    return {
      type: 'split',
      direction: input.direction,
      ratio,
      first: placeNew === 'first' ? newPane : targetPane,
      second: placeNew === 'first' ? targetPane : newPane
    };
  });

  if (!replaced) {
    throw new LayoutTreeError(
      'UNKNOWN_PANE',
      `Cannot split: Session ${input.targetSessionId} is not a pane in the layout`
    );
  }

  const next: WorkspaceLayout = {
    root: nextRoot,
    activeSessionId: input.newSessionId
  };
  assertValidLayout(next, knownSessionIds);
  return next;
}

/**
 * Removes a pane and promotes its sibling. Fails if this is the only pane.
 * Does not delete the Session entity — only the layout reference.
 */
export function closePane(
  layout: WorkspaceLayout,
  sessionId: string,
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout {
  assertValidLayout(layout, knownSessionIds);

  if (layout.root.type === 'pane') {
    if (layout.root.sessionId !== sessionId) {
      throw new LayoutTreeError(
        'UNKNOWN_PANE',
        `Session ${sessionId} is not a pane in the layout`
      );
    }
    throw new LayoutTreeError(
      'LAST_PANE',
      `Cannot close the last pane (Session ${sessionId})`
    );
  }

  const removal = removePaneFromNode(layout.root, sessionId);
  if (!removal.found) {
    throw new LayoutTreeError(
      'UNKNOWN_PANE',
      `Session ${sessionId} is not a pane in the layout`
    );
  }

  const nextActive =
    layout.activeSessionId === sessionId
      ? pickFallbackActive(removal.node, sessionId)
      : layout.activeSessionId;

  const next: WorkspaceLayout = {
    root: removal.node,
    activeSessionId: nextActive
  };
  assertValidLayout(next, knownSessionIds);
  return next;
}

export function setActiveSession(
  layout: WorkspaceLayout,
  sessionId: string,
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout {
  assertValidLayout(layout, knownSessionIds);
  if (!layoutContainsSession(layout.root, sessionId)) {
    throw new LayoutTreeError(
      'SESSION_NOT_IN_LAYOUT',
      `Session ${sessionId} is not present in the layout tree`
    );
  }
  return {
    root: layout.root,
    activeSessionId: sessionId
  };
}

/**
 * Replaces the Session bound to an existing pane leaf.
 * The replacement must not already appear elsewhere in the tree.
 */
export function assignPaneSession(
  layout: WorkspaceLayout,
  input: {
    targetSessionId: string;
    sessionId: string;
  },
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout {
  assertValidLayout(layout, knownSessionIds);

  if (input.targetSessionId === input.sessionId) {
    return {
      root: layout.root,
      activeSessionId: input.sessionId
    };
  }
  if (
    knownSessionIds !== undefined &&
    !knownSessionIds.has(input.sessionId)
  ) {
    throw new LayoutTreeError(
      'UNKNOWN_SESSION',
      `Cannot assign unknown Session ${input.sessionId}`
    );
  }
  if (layoutContainsSession(layout.root, input.sessionId)) {
    throw new LayoutTreeError(
      'SESSION_ALREADY_IN_LAYOUT',
      `Session ${input.sessionId} is already present in the layout tree`
    );
  }

  let replaced = false;
  const nextRoot = mapNode(layout.root, (node) => {
    if (node.type !== 'pane' || node.sessionId !== input.targetSessionId) {
      return node;
    }
    replaced = true;
    return { type: 'pane', sessionId: input.sessionId };
  });

  if (!replaced) {
    throw new LayoutTreeError(
      'UNKNOWN_PANE',
      `Session ${input.targetSessionId} is not a pane in the layout`
    );
  }

  const next: WorkspaceLayout = {
    root: nextRoot,
    activeSessionId: input.sessionId
  };
  assertValidLayout(next, knownSessionIds);
  return next;
}

export type SplitPath = readonly ('first' | 'second')[];

/**
 * Sets the ratio on the split node reached by `path` from the root.
 * An empty path targets the root when it is a split.
 */
export function setSplitRatioAtPath(
  layout: WorkspaceLayout,
  path: SplitPath,
  ratio: number,
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout {
  assertValidLayout(layout, knownSessionIds);
  assertRatio(ratio);

  const nextRoot = updateSplitRatioAtPath(layout.root, path, ratio);
  const next: WorkspaceLayout = {
    root: nextRoot,
    activeSessionId: layout.activeSessionId
  };
  assertValidLayout(next, knownSessionIds);
  return next;
}

/**
 * When a Session is deleted, remove it from the layout if present.
 * If it was the last pane, returns null so the caller can clear storage.
 * Prefer an explicit sibling promotion; never invent a Session ID.
 */
export function removeSessionFromLayout(
  layout: WorkspaceLayout,
  sessionId: string,
  knownSessionIds?: ReadonlySet<string>
): WorkspaceLayout | null {
  assertValidLayout(layout, knownSessionIds);

  if (!layoutContainsSession(layout.root, sessionId)) {
    return layout;
  }

  if (layout.root.type === 'pane' && layout.root.sessionId === sessionId) {
    return null;
  }

  return closePane(layout, sessionId, knownSessionIds);
}

function walkPanes(
  node: LayoutNode,
  visit: (sessionId: string) => void
): void {
  if (node.type === 'pane') {
    visit(node.sessionId);
    return;
  }
  walkPanes(node.first, visit);
  walkPanes(node.second, visit);
}

function assertRatioInTree(node: LayoutNode): void {
  if (node.type === 'pane') {
    return;
  }
  assertRatio(node.ratio);
  assertRatioInTree(node.first);
  assertRatioInTree(node.second);
}

function assertRatio(ratio: number): void {
  if (
    !Number.isFinite(ratio) ||
    ratio < MIN_SPLIT_RATIO ||
    ratio > MAX_SPLIT_RATIO
  ) {
    throw new LayoutTreeError(
      'INVALID_RATIO',
      `Split ratio ${ratio} is outside [${MIN_SPLIT_RATIO}, ${MAX_SPLIT_RATIO}]`
    );
  }
}

function mapNode(
  node: LayoutNode,
  map: (node: LayoutNode) => LayoutNode
): LayoutNode {
  const mapped = map(node);
  if (mapped !== node) {
    return mapped;
  }
  if (node.type === 'pane') {
    return node;
  }
  const first = mapNode(node.first, map);
  const second = mapNode(node.second, map);
  if (first === node.first && second === node.second) {
    return node;
  }
  return {
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first,
    second
  };
}

function removePaneFromNode(
  node: LayoutNode,
  sessionId: string
): { found: boolean; node: LayoutNode } {
  if (node.type === 'pane') {
    return { found: false, node };
  }

  if (node.first.type === 'pane' && node.first.sessionId === sessionId) {
    return { found: true, node: node.second };
  }
  if (node.second.type === 'pane' && node.second.sessionId === sessionId) {
    return { found: true, node: node.first };
  }

  const firstRemoval = removePaneFromNode(node.first, sessionId);
  if (firstRemoval.found) {
    return {
      found: true,
      node: {
        type: 'split',
        direction: node.direction,
        ratio: node.ratio,
        first: firstRemoval.node,
        second: node.second
      }
    };
  }

  const secondRemoval = removePaneFromNode(node.second, sessionId);
  if (secondRemoval.found) {
    return {
      found: true,
      node: {
        type: 'split',
        direction: node.direction,
        ratio: node.ratio,
        first: node.first,
        second: secondRemoval.node
      }
    };
  }

  return { found: false, node };
}

function updateSplitRatioAtPath(
  node: LayoutNode,
  path: SplitPath,
  ratio: number
): LayoutNode {
  if (path.length === 0) {
    if (node.type !== 'split') {
      throw new LayoutTreeError(
        'INVALID_LAYOUT',
        'Ratio path targets a pane; expected a split'
      );
    }
    return {
      type: 'split',
      direction: node.direction,
      ratio,
      first: node.first,
      second: node.second
    };
  }

  if (node.type !== 'split') {
    throw new LayoutTreeError(
      'INVALID_LAYOUT',
      `Ratio path ${path.join('.')} walks through a pane`
    );
  }

  const [head, ...tail] = path;
  if (head === 'first') {
    return {
      type: 'split',
      direction: node.direction,
      ratio: node.ratio,
      first: updateSplitRatioAtPath(node.first, tail, ratio),
      second: node.second
    };
  }
  if (head === 'second') {
    return {
      type: 'split',
      direction: node.direction,
      ratio: node.ratio,
      first: node.first,
      second: updateSplitRatioAtPath(node.second, tail, ratio)
    };
  }
  throw new LayoutTreeError(
    'INVALID_LAYOUT',
    `Invalid ratio path segment: ${String(head)}`
  );
}

function pickFallbackActive(
  root: LayoutNode,
  closedSessionId: string
): string {
  const ids = collectLayoutSessionIds(root).filter(
    (id) => id !== closedSessionId
  );
  const fallback = ids[0];
  if (fallback === undefined) {
    throw new LayoutTreeError(
      'LAST_PANE',
      `No remaining pane after closing Session ${closedSessionId}`
    );
  }
  return fallback;
}

function assertUuid(value: string, field: string): void {
  const result = z.uuid().safeParse(value);
  if (!result.success) {
    throw new LayoutTreeError(
      'INVALID_LAYOUT',
      `${field} must be a UUID`
    );
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  return String(cause);
}
