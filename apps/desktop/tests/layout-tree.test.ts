import { describe, expect, test } from 'vitest';

import {
  assertValidLayout,
  assignPaneSession,
  closePane,
  collectLayoutSessionIds,
  createDefaultLayout,
  LayoutTreeError,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  removeSessionFromLayout,
  setActiveSession,
  setSplitRatioAtPath,
  splitPane,
  workspaceLayoutSchema,
  type WorkspaceLayout
} from '../src-shared/layout-tree';

const sessionA = '11111111-1111-4111-8111-111111111111';
const sessionB = '22222222-2222-4222-8222-222222222222';
const sessionC = '33333333-3333-4333-8333-333333333333';
const sessionD = '44444444-4444-4444-8444-444444444444';

describe('layout tree', () => {
  test('createDefaultLayout is a single active pane', () => {
    const layout = createDefaultLayout(sessionA);

    expect(layout).toEqual({
      root: { type: 'pane', sessionId: sessionA },
      activeSessionId: sessionA
    });
    assertValidLayout(layout, new Set([sessionA]));
  });

  test('schema rejects run-like fields and unknown node types', () => {
    expect(
      workspaceLayoutSchema.safeParse({
        root: { type: 'pane', sessionId: sessionA, runId: sessionB },
        activeSessionId: sessionA
      }).success
    ).toBe(false);

    expect(
      workspaceLayoutSchema.safeParse({
        root: { type: 'tab', sessionId: sessionA },
        activeSessionId: sessionA
      }).success
    ).toBe(false);
  });

  test('assertValidLayout rejects duplicate sessions and unknown refs', () => {
    const duplicate: WorkspaceLayout = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'pane', sessionId: sessionA },
        second: { type: 'pane', sessionId: sessionA }
      },
      activeSessionId: sessionA
    };

    expect(() => assertValidLayout(duplicate)).toThrowError(LayoutTreeError);
    expect(() => assertValidLayout(duplicate)).toThrowError(/more than once/);

    const unknown: WorkspaceLayout = {
      root: { type: 'pane', sessionId: sessionA },
      activeSessionId: sessionA
    };
    expect(() =>
      assertValidLayout(unknown, new Set([sessionB]))
    ).toThrowError(/unknown Session/);
  });

  test('assertValidLayout rejects active session outside the tree', () => {
    const layout: WorkspaceLayout = {
      root: { type: 'pane', sessionId: sessionA },
      activeSessionId: sessionB
    };

    expect(() => assertValidLayout(layout)).toThrowError(
      /not present in the layout/
    );
  });

  test('assertValidLayout rejects impossible ratios', () => {
    const layout: WorkspaceLayout = {
      root: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.01,
        first: { type: 'pane', sessionId: sessionA },
        second: { type: 'pane', sessionId: sessionB }
      },
      activeSessionId: sessionA
    };

    expect(() => assertValidLayout(layout)).toThrowError(/ratio/);
  });

  test('splitPane builds a horizontal pair and activates the new session', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = splitPane(
      createDefaultLayout(sessionA),
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'horizontal'
      },
      known
    );

    expect(layout.activeSessionId).toBe(sessionB);
    expect(layout.root).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'pane', sessionId: sessionA },
      second: { type: 'pane', sessionId: sessionB }
    });
  });

  test('splitPane can build a four-pane tree via successive splits', () => {
    const known = new Set([sessionA, sessionB, sessionC, sessionD]);
    let layout = createDefaultLayout(sessionA);
    layout = splitPane(
      layout,
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'horizontal'
      },
      known
    );
    layout = splitPane(
      layout,
      {
        targetSessionId: sessionA,
        newSessionId: sessionC,
        direction: 'vertical'
      },
      known
    );
    layout = splitPane(
      layout,
      {
        targetSessionId: sessionB,
        newSessionId: sessionD,
        direction: 'vertical'
      },
      known
    );

    expect(new Set(collectLayoutSessionIds(layout.root))).toEqual(known);
    assertValidLayout(layout, known);
  });

  test('splitPane fails when the new session is already in the tree', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = splitPane(
      createDefaultLayout(sessionA),
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'vertical'
      },
      known
    );

    expect(() =>
      splitPane(
        layout,
        {
          targetSessionId: sessionA,
          newSessionId: sessionB,
          direction: 'horizontal'
        },
        known
      )
    ).toThrowError(/already present/);
  });

  test('closePane promotes the sibling and reassigns active when needed', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = splitPane(
      createDefaultLayout(sessionA),
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'horizontal'
      },
      known
    );

    const closed = closePane(layout, sessionB, known);
    expect(closed).toEqual({
      root: { type: 'pane', sessionId: sessionA },
      activeSessionId: sessionA
    });
  });

  test('closePane refuses to close the last pane', () => {
    expect(() =>
      closePane(createDefaultLayout(sessionA), sessionA, new Set([sessionA]))
    ).toThrowError(/last pane/);
  });

  test('setActiveSession only accepts panes in the tree', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = splitPane(
      createDefaultLayout(sessionA),
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'vertical'
      },
      known
    );

    expect(setActiveSession(layout, sessionA, known).activeSessionId).toBe(
      sessionA
    );
    expect(() =>
      setActiveSession(layout, sessionC, known)
    ).toThrowError(/not present/);
  });

  test('setSplitRatioAtPath updates the targeted split only', () => {
    const known = new Set([sessionA, sessionB, sessionC]);
    let layout = createDefaultLayout(sessionA);
    layout = splitPane(
      layout,
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'horizontal'
      },
      known
    );
    layout = splitPane(
      layout,
      {
        targetSessionId: sessionB,
        newSessionId: sessionC,
        direction: 'vertical',
        ratio: 0.4
      },
      known
    );

    const resizedRoot = setSplitRatioAtPath(layout, [], 0.7, known);
    expect(resizedRoot.root).toMatchObject({ type: 'split', ratio: 0.7 });
    if (resizedRoot.root.type !== 'split') {
      throw new Error('expected root split');
    }
    expect(resizedRoot.root.second).toMatchObject({
      type: 'split',
      ratio: 0.4
    });

    const resizedNested = setSplitRatioAtPath(
      layout,
      ['second'],
      0.8,
      known
    );
    expect(resizedNested.root).toMatchObject({ type: 'split', ratio: 0.5 });
    if (resizedNested.root.type !== 'split') {
      throw new Error('expected root split');
    }
    expect(resizedNested.root.second).toMatchObject({
      type: 'split',
      ratio: 0.8
    });
  });

  test('setSplitRatioAtPath rejects out-of-range ratios', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = splitPane(
      createDefaultLayout(sessionA),
      {
        targetSessionId: sessionA,
        newSessionId: sessionB,
        direction: 'horizontal'
      },
      known
    );

    expect(() =>
      setSplitRatioAtPath(layout, [], MIN_SPLIT_RATIO - 0.001, known)
    ).toThrowError(/ratio/);
    expect(() =>
      setSplitRatioAtPath(layout, [], MAX_SPLIT_RATIO + 0.001, known)
    ).toThrowError(/ratio/);
  });

  test('assignPaneSession replaces a leaf and activates the new Session', () => {
    const known = new Set([sessionA, sessionB]);
    const layout = assignPaneSession(
      createDefaultLayout(sessionA),
      { targetSessionId: sessionA, sessionId: sessionB },
      known
    );
    expect(layout).toEqual({
      root: { type: 'pane', sessionId: sessionB },
      activeSessionId: sessionB
    });
  });

  test('removeSessionFromLayout returns null when the last pane is removed', () => {
    expect(
      removeSessionFromLayout(
        createDefaultLayout(sessionA),
        sessionA,
        new Set([sessionA])
      )
    ).toBeNull();
  });

  test('removeSessionFromLayout is a no-op when the session is not laid out', () => {
    const layout = createDefaultLayout(sessionA);
    expect(
      removeSessionFromLayout(layout, sessionB, new Set([sessionA]))
    ).toEqual(layout);
  });
});
