<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  type Component
} from 'vue';
import {
  PhArrowClockwise,
  PhCaretDown,
  PhCaretRight,
  PhCircle,
  PhFile,
  PhFileCode,
  PhFileMd,
  PhFileTs,
  PhFileVue,
  PhFolder,
  PhFolderOpen,
  PhGitBranch,
  PhMagnifyingGlass,
  PhPlay,
  PhRobot,
  PhSidebar,
  PhSidebarSimple,
  PhSpinnerGap,
  PhStop,
  PhTerminalWindow,
  PhX
} from '@phosphor-icons/vue';
import '@xterm/xterm/css/xterm.css';

import { SessionPaneRegistry } from './composables/session-pane-registry';
import type {
  SessionDto,
  SessionSummaryDto,
  WorkspaceDto
} from '../src-shared/persistence-contract';
import {
  DEFAULT_SHELL_PROFILE_ID,
  type ShellProfileId
} from '../src-shared/shell-profiles';
import type {
  ShellProfileSummary,
  TerminalCommandError
} from '../src-shared/terminal-contract';

interface ProjectEntry {
  name: string;
  path: string;
  kind: 'file' | 'folder';
  depth: number;
  parents: string[];
}

const projectEntries: ProjectEntry[] = [
  {
    name: 'apps',
    path: 'apps',
    kind: 'folder',
    depth: 0,
    parents: []
  },
  {
    name: 'desktop',
    path: 'apps/desktop',
    kind: 'folder',
    depth: 1,
    parents: ['apps']
  },
  {
    name: 'src-main',
    path: 'apps/desktop/src-main',
    kind: 'folder',
    depth: 2,
    parents: ['apps', 'apps/desktop']
  },
  {
    name: 'src-renderer',
    path: 'apps/desktop/src-renderer',
    kind: 'folder',
    depth: 2,
    parents: ['apps', 'apps/desktop']
  },
  {
    name: 'App.vue',
    path: 'apps/desktop/src-renderer/App.vue',
    kind: 'file',
    depth: 3,
    parents: ['apps', 'apps/desktop', 'apps/desktop/src-renderer']
  },
  {
    name: 'styles.css',
    path: 'apps/desktop/src-renderer/styles.css',
    kind: 'file',
    depth: 3,
    parents: ['apps', 'apps/desktop', 'apps/desktop/src-renderer']
  },
  {
    name: 'docs',
    path: 'docs',
    kind: 'folder',
    depth: 0,
    parents: []
  },
  {
    name: 'adr',
    path: 'docs/adr',
    kind: 'folder',
    depth: 1,
    parents: ['docs']
  },
  {
    name: 'implementation',
    path: 'docs/implementation',
    kind: 'folder',
    depth: 1,
    parents: ['docs']
  },
  {
    name: 'wp1-validation.md',
    path: 'docs/implementation/wp1-validation.md',
    kind: 'file',
    depth: 2,
    parents: ['docs', 'docs/implementation']
  },
  {
    name: 'agent-terminal-implementation-plan.md',
    path: 'agent-terminal-implementation-plan.md',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'AGENTS.md',
    path: 'AGENTS.md',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'CONTEXT.md',
    path: 'CONTEXT.md',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'eslint.config.mjs',
    path: 'eslint.config.mjs',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'package.json',
    path: 'package.json',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'pnpm-workspace.yaml',
    path: 'pnpm-workspace.yaml',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'tsconfig.base.json',
    path: 'tsconfig.base.json',
    kind: 'file',
    depth: 0,
    parents: []
  },
  {
    name: 'vitest.config.ts',
    path: 'vitest.config.ts',
    kind: 'file',
    depth: 0,
    parents: []
  }
];

const adapterRoadmap = [
  { name: 'Grok Build', state: 'next' },
  { name: 'Codex', state: 'planned' },
  { name: 'OpenCode', state: 'planned' },
  { name: 'Pi', state: 'planned' }
];

const showTabs = ref(true);
const showFiles = ref(true);
const fileQuery = ref('');
const expandedPaths = ref(
  new Set(['apps', 'apps/desktop', 'apps/desktop/src-renderer', 'docs'])
);
const shellProfiles = ref<ShellProfileSummary[]>([]);
const selectedShellProfileId = ref<ShellProfileId>(DEFAULT_SHELL_PROFILE_ID);
const shellProfilesReady = ref(false);
const workspace = ref<WorkspaceDto | null>(null);
const sessionSummaries = ref<SessionSummaryDto[]>([]);
const selectedSessionId = ref<string | null>(null);
const bootstrapReady = ref(false);
/** Bumps when any pane lifecycle changes so computed status stays fresh. */
const paneTick = ref(0);
const paneRegistry = new SessionPaneRegistry();
const globalError = ref<TerminalCommandError | null>(null);

let unsubscribeData: (() => void) | null = null;
let unsubscribeExit: (() => void) | null = null;

const selectedShellProfile = computed(
  () =>
    shellProfiles.value.find(
      (profile) => profile.id === selectedShellProfileId.value
    ) ?? null
);
const selectedPersistedSession = computed(
  () =>
    sessionSummaries.value.find(
      (item) => item.session.id === selectedSessionId.value
    )?.session ?? null
);
const terminalTitle = computed(
  () =>
    selectedPersistedSession.value?.title ??
    selectedShellProfile.value?.name ??
    'Shell'
);

const activePane = computed(() => {
  void paneTick.value;
  if (selectedSessionId.value === null) {
    return null;
  }
  return paneRegistry.snapshot(selectedSessionId.value);
});

const statusLabel = computed(() => {
  const pane = activePane.value;
  const status = pane?.status ?? 'idle';
  const shellName = selectedShellProfile.value?.name ?? 'Shell';
  switch (status) {
    case 'idle':
      return 'Idle';
    case 'starting':
      return `Starting ${shellName}`;
    case 'running':
      return `${shellName} · PID ${pane?.run?.pid ?? '—'}`;
    case 'stopping':
      return 'Stopping';
    case 'exited':
      return `Exited${pane?.exitCode === null || pane?.exitCode === undefined ? '' : ` · code ${pane.exitCode}`}`;
    case 'failed':
      return 'Needs attention';
  }
  return assertNever(status);
});

const isRunning = computed(() => activePane.value?.status === 'running');
const isBusy = computed(
  () =>
    activePane.value?.status === 'starting' ||
    activePane.value?.status === 'stopping'
);
const canRestart = computed(
  () =>
    activePane.value?.status === 'exited' ||
    activePane.value?.status === 'failed' ||
    activePane.value?.status === 'idle' ||
    activePane.value === null
);
const canChangeShell = computed(
  () => !isRunning.value && !isBusy.value
);
const activeError = computed(
  () => activePane.value?.error ?? globalError.value
);

function bumpPanes(): void {
  paneTick.value += 1;
}

function paneStatus(sessionId: string): string {
  void paneTick.value;
  return paneRegistry.snapshot(sessionId)?.status ?? 'idle';
}

function paneIsRunning(sessionId: string): boolean {
  void paneTick.value;
  return paneRegistry.isRunning(sessionId);
}

function paneIsBusy(sessionId: string): boolean {
  void paneTick.value;
  return paneRegistry.isBusy(sessionId);
}

const visibleProjectEntries = computed(() => {
  const query = fileQuery.value.trim().toLocaleLowerCase();
  if (query.length > 0) {
    return projectEntries.filter((entry) =>
      entry.path.toLocaleLowerCase().includes(query)
    );
  }

  return projectEntries.filter((entry) =>
    entry.parents.every((parent) => expandedPaths.value.has(parent))
  );
});

let resizeObserver: ResizeObserver | null = null;
let resizeFrame: number | null = null;
const surfaceHost = ref<HTMLElement | null>(null);

onMounted(async () => {
  unsubscribeData = window.wayterminal.terminal.onData((event) => {
    paneRegistry.writeOutput(event.runId, event.data);
  });
  unsubscribeExit = window.wayterminal.terminal.onExit((event) => {
    paneRegistry.handleExit(event.runId, event.exitCode);
    bumpPanes();
  });

  resizeObserver = new ResizeObserver(() => {
    if (resizeFrame !== null) {
      cancelAnimationFrame(resizeFrame);
    }
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      fitAndResize();
    });
  });
  if (surfaceHost.value !== null) {
    resizeObserver.observe(surfaceHost.value);
  }

  // ADR-0008: hydrate metadata only. Never auto-create a PTY/Run on launch.
  const bootstrapped = await bootstrapWorkspace();
  if (bootstrapped) {
    await loadShellProfiles();
    await nextTick();
    focusSelectedPane();
  }
});

onBeforeUnmount(() => {
  if (resizeFrame !== null) {
    cancelAnimationFrame(resizeFrame);
  }
  resizeObserver?.disconnect();
  unsubscribeData?.();
  unsubscribeExit?.();
  paneRegistry.disposeAll();
});

function failSelected(error: TerminalCommandError): void {
  if (selectedSessionId.value === null) {
    globalError.value = error;
    return;
  }
  paneRegistry.markFailed(selectedSessionId.value, error);
  bumpPanes();
}

function onHostRef(
  sessionId: string,
  el: Element | null | { $el?: unknown }
): void {
  const host =
    el instanceof HTMLElement
      ? el
      : el !== null &&
          typeof el === 'object' &&
          '$el' in el &&
          el.$el instanceof HTMLElement
        ? el.$el
        : null;
  if (host === null) {
    return;
  }
  const pane = paneRegistry.openIfNeeded(sessionId, host);
  if (!pane.inputBound) {
    pane.terminal.onData((data) => {
      const current = paneRegistry.get(sessionId);
      if (
        current?.status === 'running' &&
        current.run !== null
      ) {
        void window.wayterminal.terminal.write({
          runId: current.run.runId,
          data
        });
      }
    });
    pane.terminal.attachCustomKeyEventHandler((event) =>
      handleTerminalKeyEvent(sessionId, event)
    );
    pane.inputBound = true;
  }
}

function focusSelectedPane(): void {
  if (selectedSessionId.value === null) {
    return;
  }
  const dims = paneRegistry.fit(selectedSessionId.value);
  if (dims !== null) {
    const pane = paneRegistry.get(selectedSessionId.value);
    if (pane !== undefined) {
      pane.lastDimensions = `${dims.cols}x${dims.rows}`;
    }
  }
  paneRegistry.get(selectedSessionId.value)?.terminal.focus();
}

async function bootstrapWorkspace(): Promise<boolean> {
  try {
    const result = await window.wayterminal.workspace.bootstrap();
    if (!result.ok) {
      bootstrapReady.value = false;
      globalError.value = {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      };
      return false;
    }
    workspace.value = result.value.workspace;
    sessionSummaries.value = result.value.sessions;
    for (const item of result.value.sessions) {
      paneRegistry.ensure(item.session.id);
    }
    selectedSessionId.value =
      result.value.sessions[0]?.session.id ?? null;
    if (result.value.sessions[0] !== undefined) {
      selectedShellProfileId.value =
        result.value.sessions[0].session.shellProfileId;
    }
    bootstrapReady.value = true;
    bumpPanes();
    return true;
  } catch (cause) {
    bootstrapReady.value = false;
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to bootstrap workspace: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
    return false;
  }
}

async function loadShellProfiles(): Promise<boolean> {
  try {
    const result = await window.wayterminal.terminal.listShellProfiles();
    if (!result.ok) {
      shellProfilesReady.value = false;
      failSelected(result.error);
      return false;
    }
    shellProfiles.value = result.value.profiles;
    if (selectedPersistedSession.value !== null) {
      selectedShellProfileId.value =
        selectedPersistedSession.value.shellProfileId;
    } else {
      selectedShellProfileId.value = DEFAULT_SHELL_PROFILE_ID;
    }
    shellProfilesReady.value = true;
    return true;
  } catch (cause) {
    shellProfilesReady.value = false;
    failSelected({
      code: 'INTERNAL_ERROR',
      message: `Failed to list shell profiles: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    return false;
  }
}

async function startTerminal(): Promise<void> {
  if (!bootstrapReady.value || selectedSessionId.value === null) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message: 'Cannot start until workspace sessions are bootstrapped'
    });
    return;
  }
  if (!shellProfilesReady.value) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        'Cannot start a shell until shell profiles have been listed successfully'
    });
    return;
  }

  const sessionId = selectedSessionId.value;
  if (
    selectedPersistedSession.value !== null &&
    selectedPersistedSession.value.shellProfileId !==
      selectedShellProfileId.value
  ) {
    const update = await window.wayterminal.session.updateShellProfile({
      sessionId,
      shellProfileId: selectedShellProfileId.value
    });
    if (!update.ok) {
      failSelected({
        code: 'INTERNAL_ERROR',
        message: update.error.message
      });
      return;
    }
    patchSession(update.value);
  }

  const dims = paneRegistry.fit(sessionId);
  if (dims === null) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message: 'Terminal host is not ready for this session'
    });
    return;
  }
  const pane = paneRegistry.get(sessionId);
  if (pane !== undefined) {
    pane.lastDimensions = `${dims.cols}x${dims.rows}`;
  }

  paneRegistry.markStarting(sessionId);
  bumpPanes();

  try {
    const result = await window.wayterminal.session.start({
      sessionId,
      cols: dims.cols,
      rows: dims.rows
    });
    if (!result.ok) {
      failSelected({
        code: mapStartErrorCode(result.error.code),
        message: result.error.message
      });
      return;
    }
    paneRegistry.markRunning(sessionId, {
      runId: result.value.runId,
      pid: result.value.pid
    });
    bumpPanes();
    paneRegistry.get(sessionId)?.terminal.focus();
  } catch (cause) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message: `Session start failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

function mapStartErrorCode(
  code: string
): TerminalCommandError['code'] {
  const allowed: TerminalCommandError['code'][] = [
    'INVALID_REQUEST',
    'INVALID_DIMENSIONS',
    'INVALID_CWD',
    'UNKNOWN_SHELL_PROFILE',
    'SHELL_NOT_FOUND',
    'SHELL_LOOKUP_FAILED',
    'PTY_SPAWN_FAILED',
    'INTERNAL_ERROR'
  ];
  if ((allowed as string[]).includes(code)) {
    return code as TerminalCommandError['code'];
  }
  return 'INTERNAL_ERROR';
}

function patchSession(next: SessionDto): void {
  sessionSummaries.value = sessionSummaries.value.map((item) =>
    item.session.id === next.id
      ? { ...item, session: next }
      : item
  );
}

async function selectSession(sessionId: string): Promise<void> {
  if (sessionId === selectedSessionId.value) {
    focusSelectedPane();
    return;
  }

  // Keep other Sessions' Runs alive — only switch the focused pane.
  selectedSessionId.value = sessionId;
  const selected = sessionSummaries.value.find(
    (item) => item.session.id === sessionId
  );
  if (selected !== undefined) {
    selectedShellProfileId.value = selected.session.shellProfileId;
  }
  await nextTick();
  focusSelectedPane();
  bumpPanes();
}

async function stopTerminal(): Promise<void> {
  if (selectedSessionId.value === null) {
    return;
  }
  const sessionId = selectedSessionId.value;
  paneRegistry.markStopping(sessionId);
  bumpPanes();
  try {
    const result = await window.wayterminal.session.stop({ sessionId });
    if (!result.ok) {
      failSelected({
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return;
    }
    paneRegistry.markExited(sessionId, null);
    bumpPanes();
  } catch (cause) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message: `Session stop failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

function handleTerminalKeyEvent(
  sessionId: string,
  event: KeyboardEvent
): boolean {
  if (event.type !== 'keydown') {
    return true;
  }

  const pane = paneRegistry.get(sessionId);
  if (pane === undefined) {
    return true;
  }

  const isModified = event.ctrlKey || event.metaKey;
  if (isModified && event.key.toLowerCase() === 'v') {
    void pasteFromClipboard(sessionId);
    return false;
  }
  if (event.shiftKey && event.key === 'Insert') {
    void pasteFromClipboard(sessionId);
    return false;
  }
  if (
    isModified &&
    event.key.toLowerCase() === 'c' &&
    pane.terminal.hasSelection()
  ) {
    void copySelectionToClipboard(sessionId);
    return false;
  }

  return true;
}

async function copySelectionToClipboard(sessionId: string): Promise<void> {
  const pane = paneRegistry.get(sessionId);
  if (pane === undefined) {
    return;
  }
  try {
    await navigator.clipboard.writeText(pane.terminal.getSelection());
  } catch (cause) {
    paneRegistry.markFailed(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Clipboard copy failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    bumpPanes();
  }
}

async function pasteFromClipboard(sessionId: string): Promise<void> {
  const pane = paneRegistry.get(sessionId);
  if (pane?.status !== 'running' || pane.run === null) {
    return;
  }
  try {
    const text = await navigator.clipboard.readText();
    if (text.length > 0) {
      await window.wayterminal.terminal.write({
        runId: pane.run.runId,
        data: text
      });
    }
  } catch (cause) {
    paneRegistry.markFailed(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Clipboard paste failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    bumpPanes();
  }
}

function profileOptionLabel(profile: ShellProfileSummary): string {
  if (profile.available) {
    return profile.name;
  }
  const detail = profile.detail?.trim();
  return detail === undefined || detail.length === 0
    ? `${profile.name} (unavailable)`
    : `${profile.name} (unavailable: ${detail})`;
}

function fitAndResize(): void {
  // Resize every open pane so background Runs keep correct TUI dimensions.
  for (const item of sessionSummaries.value) {
    const sessionId = item.session.id;
    const dims = paneRegistry.fit(sessionId);
    if (dims === null) {
      continue;
    }
    const pane = paneRegistry.get(sessionId);
    if (pane === undefined) {
      continue;
    }
    const dimensions = `${dims.cols}x${dims.rows}`;
    if (dimensions === pane.lastDimensions) {
      continue;
    }
    pane.lastDimensions = dimensions;
    if (pane.status === 'running' && pane.run !== null) {
      void window.wayterminal.terminal.resize({
        runId: pane.run.runId,
        cols: dims.cols,
        rows: dims.rows
      });
    }
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled terminal status: ${String(value)}`);
}

async function restartTerminal(): Promise<void> {
  if (selectedSessionId.value === null) {
    return;
  }
  const sessionId = selectedSessionId.value;
  const pane = paneRegistry.get(sessionId);
  pane?.terminal.reset();
  if (pane !== undefined) {
    pane.error = null;
    if (pane.status === 'failed' || pane.status === 'exited') {
      pane.status = 'idle';
    }
  }
  bumpPanes();
  await nextTick();
  await startTerminal();
}

async function createSessionTab(): Promise<void> {
  if (!bootstrapReady.value || workspace.value === null) {
    return;
  }

  // Do not stop other Sessions — multiple Runs may stay live.
  const index = sessionSummaries.value.length + 1;
  const result = await window.wayterminal.session.create({
    title: `Shell ${index}`,
    shellProfileId: selectedShellProfileId.value,
    cwd: workspace.value.cwd
  });
  if (!result.ok) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message: result.error.message
    });
    return;
  }
  sessionSummaries.value = [
    ...sessionSummaries.value,
    {
      session: result.value,
      latestRun: null,
      hasActiveRun: false
    }
  ];
  paneRegistry.ensure(result.value.id);
  paneRegistry.resetIdle(result.value.id);
  selectedSessionId.value = result.value.id;
  selectedShellProfileId.value = result.value.shellProfileId;
  bumpPanes();
  await nextTick();
  focusSelectedPane();
}

async function closeSessionTab(sessionId: string): Promise<void> {
  if (paneRegistry.isRunning(sessionId) || paneRegistry.isBusy(sessionId)) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        'Stop the session run before closing it. Closing does not stop a live process automatically.'
    });
    // Surface error on the target session if it is not the selected one.
    if (selectedSessionId.value !== sessionId) {
      paneRegistry.markFailed(sessionId, {
        code: 'INTERNAL_ERROR',
        message:
          'Stop the session run before closing it. Closing does not stop a live process automatically.'
      });
      bumpPanes();
    }
    return;
  }

  const result = await window.wayterminal.session.close({ sessionId });
  if (!result.ok) {
    const error = {
      code: 'INTERNAL_ERROR' as const,
      message: result.error.message
    };
    if (selectedSessionId.value === sessionId) {
      failSelected(error);
    } else {
      paneRegistry.markFailed(sessionId, error);
      bumpPanes();
    }
    return;
  }

  paneRegistry.dispose(sessionId);
  sessionSummaries.value = sessionSummaries.value.filter(
    (item) => item.session.id !== sessionId
  );

  if (selectedSessionId.value === sessionId) {
    const next = sessionSummaries.value[0]?.session ?? null;
    selectedSessionId.value = next?.id ?? null;
    if (next !== null) {
      selectedShellProfileId.value = next.shellProfileId;
      await nextTick();
      focusSelectedPane();
    }
  }
  bumpPanes();
}

function focusTerminal(): void {
  focusSelectedPane();
}

function toggleTabs(): void {
  showTabs.value = !showTabs.value;
  refitAfterLayoutChange();
}

function toggleFiles(): void {
  showFiles.value = !showFiles.value;
  refitAfterLayoutChange();
}

function refitAfterLayoutChange(): void {
  void nextTick(() => {
    fitAndResize();
    focusSelectedPane();
  });
}

function toggleFolder(path: string): void {
  const nextPaths = new Set(expandedPaths.value);
  if (nextPaths.has(path)) {
    nextPaths.delete(path);
  } else {
    nextPaths.add(path);
  }
  expandedPaths.value = nextPaths;
}

function isFolderOpen(entry: ProjectEntry): boolean {
  return (
    fileQuery.value.trim().length > 0 || expandedPaths.value.has(entry.path)
  );
}

function iconForEntry(entry: ProjectEntry): Component {
  if (entry.kind === 'folder') {
    return isFolderOpen(entry) ? PhFolderOpen : PhFolder;
  }
  if (entry.name.endsWith('.vue')) {
    return PhFileVue;
  }
  if (entry.name.endsWith('.ts')) {
    return PhFileTs;
  }
  if (entry.name.endsWith('.md')) {
    return PhFileMd;
  }
  if (
    entry.name.endsWith('.json') ||
    entry.name.endsWith('.css') ||
    entry.name.endsWith('.yaml')
  ) {
    return PhFileCode;
  }
  return PhFile;
}
</script>

<template>
  <main class="app-shell">
    <header class="window-bar">
      <button
        class="brand-button"
        type="button"
        title="Focus PowerShell"
        aria-label="Focus PowerShell terminal"
        @click="focusTerminal"
      >
        <PhTerminalWindow
          :size="17"
          weight="regular"
        />
        <span>WayTerminal</span>
      </button>

      <p class="window-title">
        {{ terminalTitle }}
      </p>

      <nav
        class="window-actions"
        aria-label="Workspace panels"
      >
        <button
          class="icon-button"
          :class="{ selected: showTabs }"
          type="button"
          title="Toggle terminal tabs"
          :aria-pressed="showTabs"
          @click="toggleTabs"
        >
          <PhSidebar
            :size="17"
            weight="regular"
          />
          <span class="sr-only">Toggle terminal tabs</span>
        </button>
        <button
          class="toolbar-button"
          :class="{ selected: showFiles }"
          type="button"
          title="Toggle project files"
          :aria-pressed="showFiles"
          @click="toggleFiles"
        >
          <PhFolder
            :size="16"
            weight="regular"
          />
          <span>Files</span>
        </button>
      </nav>
    </header>

    <div
      class="workspace-frame"
      :class="{
        'tabs-hidden': !showTabs,
        'files-hidden': !showFiles
      }"
    >
      <aside
        v-if="showTabs"
        class="session-sidebar"
        aria-label="Terminal tabs and adapter roadmap"
      >
        <div class="panel-heading">
          <span>TABS</span>
          <button
            class="icon-button subtle"
            type="button"
            title="Hide terminal tabs"
            aria-label="Hide terminal tabs"
            @click="toggleTabs"
          >
            <PhSidebarSimple
              :size="16"
              weight="regular"
            />
          </button>
        </div>

        <div class="session-list">
          <div
            v-for="item in sessionSummaries"
            :key="item.session.id"
            class="session-row"
            :class="{
              active: item.session.id === selectedSessionId
            }"
          >
            <button
              class="session-row-main"
              type="button"
              @click="selectSession(item.session.id)"
            >
              <PhTerminalWindow
                class="row-icon"
                :size="17"
                weight="regular"
              />
              <span class="session-copy">
                <strong>{{ item.session.title }}</strong>
                <small>{{ item.session.shellProfileId }}</small>
              </span>
              <span class="session-state">
                <PhSpinnerGap
                  v-if="paneIsBusy(item.session.id)"
                  class="spin"
                  :size="13"
                  weight="bold"
                />
                <PhCircle
                  v-else
                  :class="{
                    online: paneIsRunning(item.session.id),
                    failed: paneStatus(item.session.id) === 'failed'
                  }"
                  :size="8"
                  weight="fill"
                />
                <code>{{ paneStatus(item.session.id) }}</code>
              </span>
            </button>
            <button
              class="session-close"
              type="button"
              title="Close session"
              aria-label="Close session"
              :disabled="
                paneIsRunning(item.session.id) ||
                  paneIsBusy(item.session.id)
              "
              @click.stop="closeSessionTab(item.session.id)"
            >
              <PhX
                :size="14"
                weight="bold"
              />
            </button>
          </div>
          <button
            class="text-button"
            type="button"
            @click="createSessionTab"
          >
            New session
          </button>
        </div>

        <section
          class="roadmap"
          aria-labelledby="adapter-roadmap-heading"
        >
          <div class="section-label">
            <span id="adapter-roadmap-heading">NEXT ADAPTERS</span>
            <span>V1</span>
          </div>
          <div
            v-for="adapter in adapterRoadmap"
            :key="adapter.name"
            class="roadmap-row"
          >
            <PhRobot
              :size="16"
              weight="regular"
            />
            <span>{{ adapter.name }}</span>
            <small>{{ adapter.state }}</small>
          </div>
        </section>

        <div class="sidebar-note">
          <PhFileMd
            :size="16"
            weight="regular"
          />
          <span>
            <strong>Implementation plan</strong>
            <small>WP3 · multi-session concurrent Runs</small>
          </span>
        </div>
      </aside>

      <section
        class="terminal-pane"
        aria-label="Terminal"
      >
        <header class="terminal-heading">
          <div class="breadcrumb">
            <span class="working-directory">~/work/WayTerminal</span>
            <span class="branch">
              <PhGitBranch
                :size="15"
                weight="regular"
              />
              feat/otty-inspired-shell
            </span>
            <PhPlay
              class="play-icon"
              :size="15"
              weight="fill"
            />
            <strong>{{ terminalTitle }}</strong>
          </div>
          <div class="terminal-heading-meta">
            <label class="shell-picker">
              <span class="sr-only">Shell profile</span>
              <select
                v-model="selectedShellProfileId"
                :disabled="!canChangeShell"
                aria-label="Shell profile"
              >
                <option
                  v-for="profile in shellProfiles"
                  :key="profile.id"
                  :value="profile.id"
                  :disabled="!profile.available"
                  :title="profile.detail ?? profile.name"
                >
                  {{ profileOptionLabel(profile) }}
                </option>
              </select>
            </label>
            <span class="encoding">UTF-8 · xterm-256color</span>
          </div>
        </header>

        <div
          ref="surfaceHost"
          class="terminal-surface"
        >
          <div
            v-for="item in sessionSummaries"
            :key="item.session.id"
            :ref="(el) => onHostRef(item.session.id, el as Element | null)"
            class="terminal-host"
            :class="{
              inactive: item.session.id !== selectedSessionId
            }"
          />

          <div
            v-if="activeError"
            class="error-panel"
            role="alert"
          >
            <div>
              <p class="error-code">
                {{ activeError.code }}
              </p>
              <h2>Shell could not continue</h2>
              <p>{{ activeError.message }}</p>
            </div>
            <button
              type="button"
              @click="restartTerminal"
            >
              <PhArrowClockwise
                :size="16"
                weight="bold"
              />
              Retry
            </button>
          </div>
        </div>

        <footer class="terminal-statusbar">
          <div
            class="run-state"
            aria-live="polite"
          >
            <PhSpinnerGap
              v-if="isBusy"
              class="spin"
              :size="13"
              weight="bold"
            />
            <PhCircle
              v-else
              :class="{
                online: isRunning,
                failed: activeError
              }"
              :size="8"
              weight="fill"
            />
            <span>{{ statusLabel }}</span>
          </div>

          <div class="terminal-controls">
            <span>Ctrl+C copy/interrupt · Ctrl+V paste</span>
            <button
              v-if="isRunning"
              class="text-button danger"
              type="button"
              @click="stopTerminal"
            >
              <PhStop
                :size="13"
                weight="fill"
              />
              Stop
            </button>
            <button
              v-else-if="canRestart"
              class="text-button"
              type="button"
              @click="restartTerminal"
            >
              <PhArrowClockwise
                :size="14"
                weight="bold"
              />
              {{
                activePane?.status === 'idle' || activePane === null
                  ? 'Start'
                  : 'Restart'
              }}
            </button>
          </div>
        </footer>
      </section>

      <aside
        v-if="showFiles"
        class="file-sidebar"
        aria-label="Project file snapshot"
      >
        <div class="panel-heading">
          <span>FILES</span>
          <button
            class="icon-button subtle"
            type="button"
            title="Hide project files"
            aria-label="Hide project files"
            @click="toggleFiles"
          >
            <PhSidebarSimple
              :size="16"
              weight="regular"
            />
          </button>
        </div>

        <label class="file-search">
          <span class="sr-only">Filter project files</span>
          <PhMagnifyingGlass
            :size="15"
            weight="regular"
          />
          <input
            v-model="fileQuery"
            type="search"
            placeholder="Find"
            autocomplete="off"
          >
        </label>

        <div
          class="file-tree"
          role="tree"
          aria-label="WayTerminal project snapshot"
        >
          <template
            v-for="entry in visibleProjectEntries"
            :key="entry.path"
          >
            <button
              v-if="entry.kind === 'folder'"
              class="tree-row folder-row"
              type="button"
              role="treeitem"
              :aria-expanded="isFolderOpen(entry)"
              :style="{ paddingLeft: `${10 + entry.depth * 14}px` }"
              :title="entry.path"
              @click="toggleFolder(entry.path)"
            >
              <component
                :is="isFolderOpen(entry) ? PhCaretDown : PhCaretRight"
                class="tree-caret"
                :size="12"
                weight="bold"
              />
              <component
                :is="iconForEntry(entry)"
                :size="16"
                weight="regular"
              />
              <span>{{ entry.name }}</span>
            </button>
            <div
              v-else
              class="tree-row file-row"
              role="treeitem"
              :style="{ paddingLeft: `${25 + entry.depth * 14}px` }"
              :title="`${entry.path} · file opening follows a later work package`"
            >
              <component
                :is="iconForEntry(entry)"
                :size="16"
                weight="regular"
              />
              <span>{{ entry.name }}</span>
            </div>
          </template>

          <p
            v-if="visibleProjectEntries.length === 0"
            class="empty-tree"
          >
            No matching files
          </p>
        </div>

        <p class="snapshot-note">
          Project snapshot · file opening is not part of WP1
        </p>
      </aside>
    </div>
  </main>
</template>
