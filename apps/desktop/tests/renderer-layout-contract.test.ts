import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

describe('renderer terminal layout contract', () => {
  test('keeps the no-workspace state inside the terminal surface', () => {
    const source = readFileSync(
      new URL('../src-renderer/App.vue', import.meta.url),
      'utf8'
    );
    const template = source.slice(
      source.indexOf('<template>'),
      source.lastIndexOf('</template>')
    );

    expect(findParentClasses(template, 'workspace-empty')).toContain(
      'terminal-surface'
    );
  });

  test('routes both New Workspace actions through the root picker', () => {
    const source = readAppSource();
    const template = readAppTemplate();
    const buttons = findAllButtonAttributes(template, 'New Workspace');

    expect(buttons).toHaveLength(2);
    expect(buttons).toEqual([
      expect.stringContaining('@click="beginCreateWorkspace"'),
      expect.stringContaining('@click="beginCreateWorkspace"')
    ]);
    expect(readFunction(source, 'beginCreateWorkspace')).toContain(
      'window.wayterminal.workspace.selectRoot()'
    );
    expect(readFunction(source, 'beginCreateWorkspace')).toContain(
      'createWorkspaceRoot.value = picked.value.path'
    );
    expect(readFunction(source, 'beginCreateWorkspace')).toContain(
      'createWorkspaceName.value = picked.value.suggestedName'
    );
  });

  test('flushes layout state for both Workspace open and create', () => {
    const source = readAppSource();

    expect(
      readFunction(source, 'openWorkspace')
    ).toContain('flushPendingLayoutBeforeWorkspaceChange');
    expect(
      readFunction(source, 'confirmCreateWorkspace')
    ).toContain('flushPendingLayoutBeforeWorkspaceChange');
    expect(source).not.toContain('void ratioPersistence.flush()');
  });

  test('tracks catalog Run counts from bootstrap, start, stop, and exit', () => {
    const source = readAppSource();

    expect(readFunction(source, 'applyCatalogSnapshot')).toContain(
      'resetLiveRunTracking'
    );
    expect(readFunction(source, 'startTerminal')).toContain(
      'registerLiveRun'
    );
    expect(readFunction(source, 'stopTerminal')).toContain(
      'releaseLiveRun'
    );
    expect(source.slice(source.indexOf('unsubscribeExit ='))).toContain(
      'releaseLiveRun'
    );
  });

  test('auto-starts only Sessions created by explicit New session or Split actions', () => {
    const source = readAppSource();
    const createSession = readFunction(source, 'createSessionTab');
    const splitSession = readFunction(source, 'splitActivePane');

    expect(
      createSession.match(/await startTerminal\(created\.id\);/g)
    ).toHaveLength(2);
    expect(splitSession).toContain(
      'await startTerminal(result.value.session.id);'
    );
    expect(readFunction(source, 'applyCatalogSnapshot')).not.toContain(
      'startTerminal'
    );
  });

  test('disables Session creation, split, and Run start when prerequisites are unavailable', () => {
    const template = readAppTemplate();

    const newSessionButtons = findAllButtonAttributes(
      template,
      'New session'
    );
    expect(newSessionButtons).toHaveLength(2);
    for (const attributes of newSessionButtons) {
      expect(attributes).toContain('rootUnavailable');
      expect(attributes).toContain('shellProfilesReady');
    }
    for (const label of ['Split H', 'Split V']) {
      const attributes = findButtonAttributes(template, label);
      expect(attributes).toContain('rootUnavailable');
      expect(attributes).toContain('shellProfilesReady');
    }
    const startAttributes = findButtonAttributes(template, "'Start'");
    expect(startAttributes).toContain('rootUnavailable');
    expect(startAttributes).toContain('shellProfilesReady');
  });
});

function readAppSource(): string {
  return readFileSync(
    new URL('../src-renderer/App.vue', import.meta.url),
    'utf8'
  );
}

function readAppTemplate(): string {
  const source = readAppSource();
  return source.slice(
    source.indexOf('<template>'),
    source.lastIndexOf('</template>')
  );
}

function readFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) {
    throw new Error(`Could not find function ${name}`);
  }
  const next = source.indexOf('\nasync function ', start + 1);
  const nextSync = source.indexOf('\nfunction ', start + 1);
  const candidates = [next, nextSync].filter((value) => value !== -1);
  const end =
    candidates.length === 0 ? source.length : Math.min(...candidates);
  return source.slice(start, end);
}

function findButtonAttributes(source: string, text: string): string {
  return findAllButtonAttributes(source, text)[0]!;
}

function findAllButtonAttributes(
  source: string,
  text: string
): string[] {
  const attributes: string[] = [];
  for (const match of source.matchAll(
    /<button\b([^>]*)>([\s\S]*?)<\/button>/g
  )) {
    if (match[2]?.includes(text)) {
      attributes.push(match[1] ?? '');
    }
  }
  if (attributes.length === 0) {
    throw new Error(`Could not find button containing "${text}"`);
  }
  return attributes;
}

function findParentClasses(source: string, targetClass: string): string[] {
  const stack: string[][] = [];
  const voidElements = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr'
  ]);

  for (const match of source.matchAll(/<\/?([A-Za-z][\w.-]*)([^>]*)>/g)) {
    const markup = match[0]!;
    const tag = match[1]!;
    const attributes = match[2] ?? '';
    if (markup.startsWith('</')) {
      stack.pop();
      continue;
    }

    const classValue = attributes.match(/\bclass\s*=\s*"([^"]*)"/)?.[1];
    const classes = classValue?.split(/\s+/).filter(Boolean) ?? [];
    if (classes.includes(targetClass)) {
      return stack.at(-1) ?? [];
    }

    if (
      !markup.endsWith('/>') &&
      !voidElements.has(tag.toLocaleLowerCase())
    ) {
      stack.push(classes);
    }
  }

  throw new Error(`Could not find element with class "${targetClass}"`);
}
