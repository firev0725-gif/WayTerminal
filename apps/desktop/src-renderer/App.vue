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
  PhTerminalWindow
} from '@phosphor-icons/vue';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

import { useTerminalSession } from './composables/use-terminal-session';
import type {
  SessionDto,
  SessionSummaryDto,
  WorkspaceDto
} from '../src-shared/persistence-contract';
import {
  DEFAULT_SHELL_PROFILE_ID,
  type ShellProfileId
} from '../src-shared/shell-profiles';
import type { ShellProfileSummary } from '../src-shared/terminal-contract';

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

const terminalHost = ref<HTMLElement | null>(null);
const showTabs = ref(true);
const showFiles = ref(true);
const fileQuery = ref('');
const expandedPaths = ref(
  new Set(['apps', 'apps/desktop', 'apps/desktop/src-renderer', 'docs'])
);
const shellProfiles = ref<ShellProfileSummary[]>([]);
const selectedShellProfileId = ref<ShellProfileId>(DEFAULT_SHELL_PROFILE_ID);
const activeShellProfileId = ref<ShellProfileId | null>(null);
const shellProfilesReady = ref(false);
const workspace = ref<WorkspaceDto | null>(null);
const sessionSummaries = ref<SessionSummaryDto[]>([]);
const selectedSessionId = ref<string | null>(null);
const bootstrapReady = ref(false);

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

const terminal = new Terminal({
  cursorBlink: true,
  cursorStyle: 'bar',
  fontFamily:
    '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, monospace',
  fontSize: 14,
  lineHeight: 1.28,
  scrollback: 10_000,
  theme: {
    background: '#fbfbf8',
    foreground: '#303330',
    cursor: '#267a57',
    cursorAccent: '#fbfbf8',
    selectionBackground: '#79c9e84d',
    black: '#202321',
    brightBlack: '#7f827d',
    green: '#267a57',
    brightGreen: '#35976f',
    cyan: '#2195bd',
    brightCyan: '#42b6d7',
    blue: '#3e7fb2',
    brightBlue: '#61a4cf',
    red: '#b54c57',
    brightRed: '#d36a74',
    yellow: '#a96a22',
    brightYellow: '#ca8737',
    magenta: '#7b5fa6',
    brightMagenta: '#987bc0',
    white: '#d6d6d0',
    brightWhite: '#ffffff'
  }
});
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);

const session = useTerminalSession(
  window.wayterminal.terminal,
  window.wayterminal.session,
  (data) => {
    terminal.write(data);
  }
);

const statusLabel = computed(() => {
  const status = session.status.value;
  const shellName =
    shellProfiles.value.find(
      (profile) =>
        profile.id ===
        (activeShellProfileId.value ?? selectedShellProfileId.value)
    )?.name ?? 'Shell';
  switch (status) {
    case 'idle':
      return 'Idle';
    case 'starting':
      return `Starting ${shellName}`;
    case 'running':
      return `${shellName} · PID ${session.run.value?.pid ?? '—'}`;
    case 'stopping':
      return 'Stopping';
    case 'exited':
      return `Exited${session.exitCode.value === null ? '' : ` · code ${session.exitCode.value}`}`;
    case 'failed':
      return 'Needs attention';
  }
  return assertNever(status);
});

const isRunning = computed(() => session.status.value === 'running');
const isBusy = computed(
  () =>
    session.status.value === 'starting' ||
    session.status.value === 'stopping'
);
const canRestart = computed(
  () =>
    session.status.value === 'exited' ||
    session.status.value === 'failed' ||
    session.status.value === 'idle'
);
const canChangeShell = computed(
  () => !isRunning.value && !isBusy.value
);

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
let lastDimensions = '';

onMounted(async () => {
  const host = terminalHost.value;
  if (host === null) {
    throw new Error('Terminal host element was not mounted');
  }

  terminal.open(host);
  await nextTick();
  fitAddon.fit();
  terminal.focus();

  terminal.onData((data) => {
    if (session.status.value === 'running') {
      void session.write(data);
    }
  });
  terminal.attachCustomKeyEventHandler((event) =>
    handleTerminalKeyEvent(event)
  );

  resizeObserver = new ResizeObserver(() => {
    if (resizeFrame !== null) {
      cancelAnimationFrame(resizeFrame);
    }
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      fitAndResize();
    });
  });
  resizeObserver.observe(host);

  // ADR-0008: hydrate metadata only. Never auto-create a PTY/Run on launch.
  const bootstrapped = await bootstrapWorkspace();
  if (bootstrapped) {
    await loadShellProfiles();
  }
});

onBeforeUnmount(() => {
  if (resizeFrame !== null) {
    cancelAnimationFrame(resizeFrame);
  }
  resizeObserver?.disconnect();
  if (
    session.status.value === 'running' &&
    selectedSessionId.value !== null
  ) {
    void session.stopForSession(selectedSessionId.value);
  }
  session.dispose();
  terminal.dispose();
});

async function bootstrapWorkspace(): Promise<boolean> {
  try {
    const result = await window.wayterminal.workspace.bootstrap();
    if (!result.ok) {
      bootstrapReady.value = false;
      session.fail({
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return false;
    }
    workspace.value = result.value.workspace;
    sessionSummaries.value = result.value.sessions;
    selectedSessionId.value =
      result.value.sessions[0]?.session.id ?? null;
    if (result.value.sessions[0] !== undefined) {
      selectedShellProfileId.value =
        result.value.sessions[0].session.shellProfileId;
    }
    bootstrapReady.value = true;
    return true;
  } catch (cause) {
    bootstrapReady.value = false;
    session.fail({
      code: 'INTERNAL_ERROR',
      message: `Failed to bootstrap workspace: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    return false;
  }
}

async function loadShellProfiles(): Promise<boolean> {
  try {
    const result = await window.wayterminal.terminal.listShellProfiles();
    if (!result.ok) {
      shellProfilesReady.value = false;
      session.fail(result.error);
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
    session.fail({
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
    session.fail({
      code: 'INTERNAL_ERROR',
      message: 'Cannot start until workspace sessions are bootstrapped'
    });
    return;
  }
  if (!shellProfilesReady.value) {
    session.fail({
      code: 'INTERNAL_ERROR',
      message:
        'Cannot start a shell until shell profiles have been listed successfully'
    });
    return;
  }

  if (
    selectedPersistedSession.value !== null &&
    selectedPersistedSession.value.shellProfileId !==
      selectedShellProfileId.value
  ) {
    const update = await window.wayterminal.session.updateShellProfile({
      sessionId: selectedSessionId.value,
      shellProfileId: selectedShellProfileId.value
    });
    if (!update.ok) {
      session.fail({
        code: 'INTERNAL_ERROR',
        message: update.error.message
      });
      return;
    }
    patchSession(update.value);
  }

  fitAddon.fit();
  lastDimensions = `${terminal.cols}x${terminal.rows}`;
  activeShellProfileId.value = selectedShellProfileId.value;
  await session.startForSession(
    selectedSessionId.value,
    terminal.cols,
    terminal.rows
  );
  terminal.focus();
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
    terminal.focus();
    return;
  }

  // Single visible pane: stop the live Run before switching focus.
  if (isRunning.value || isBusy.value) {
    await stopTerminal();
  }

  selectedSessionId.value = sessionId;
  const selected = sessionSummaries.value.find(
    (item) => item.session.id === sessionId
  );
  if (selected !== undefined) {
    selectedShellProfileId.value = selected.session.shellProfileId;
  }
  // A different Session is a fresh pane — show Start, not Restart.
  prepareIdlePane();
  terminal.focus();
}

async function stopTerminal(): Promise<void> {
  if (selectedSessionId.value === null) {
    return;
  }
  await session.stopForSession(selectedSessionId.value);
}

/** Clear exited/failed pane state when focusing a Session that is not live. */
function prepareIdlePane(): void {
  if (isRunning.value || isBusy.value) {
    return;
  }
  session.resetToIdle();
  terminal.reset();
}

function handleTerminalKeyEvent(event: KeyboardEvent): boolean {
  if (event.type !== 'keydown') {
    return true;
  }

  const isModified = event.ctrlKey || event.metaKey;
  if (isModified && event.key.toLowerCase() === 'v') {
    void pasteFromClipboard();
    return false;
  }
  if (event.shiftKey && event.key === 'Insert') {
    void pasteFromClipboard();
    return false;
  }
  if (
    isModified &&
    event.key.toLowerCase() === 'c' &&
    terminal.hasSelection()
  ) {
    void copySelectionToClipboard();
    return false;
  }

  return true;
}

async function copySelectionToClipboard(): Promise<void> {
  try {
    await navigator.clipboard.writeText(terminal.getSelection());
  } catch (cause) {
    session.fail({
      code: 'INTERNAL_ERROR',
      message: `Clipboard copy failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

async function pasteFromClipboard(): Promise<void> {
  if (session.status.value !== 'running') {
    return;
  }
  try {
    const text = await navigator.clipboard.readText();
    if (text.length > 0) {
      await session.write(text);
    }
  } catch (cause) {
    session.fail({
      code: 'INTERNAL_ERROR',
      message: `Clipboard paste failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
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
  fitAddon.fit();
  const dimensions = `${terminal.cols}x${terminal.rows}`;
  if (
    dimensions === lastDimensions ||
    session.status.value !== 'running'
  ) {
    return;
  }
  lastDimensions = dimensions;
  void session.resize(terminal.cols, terminal.rows);
}

function assertNever(value: never): never {
  throw new Error(`Unhandled terminal status: ${String(value)}`);
}

async function restartTerminal(): Promise<void> {
  session.clearError();
  terminal.reset();
  await nextTick();
  await startTerminal();
}

async function createSessionTab(): Promise<void> {
  if (!bootstrapReady.value || workspace.value === null) {
    return;
  }

  if (isRunning.value || isBusy.value) {
    await stopTerminal();
  }

  const index = sessionSummaries.value.length + 1;
  const result = await window.wayterminal.session.create({
    title: `Shell ${index}`,
    shellProfileId: selectedShellProfileId.value,
    cwd: workspace.value.cwd
  });
  if (!result.ok) {
    session.fail({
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
  selectedSessionId.value = result.value.id;
  selectedShellProfileId.value = result.value.shellProfileId;
  // New Session has never run in this pane — always Start, never Restart.
  prepareIdlePane();
  terminal.focus();
}

function focusTerminal(): void {
  terminal.focus();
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
    terminal.focus();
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
          <button
            v-for="item in sessionSummaries"
            :key="item.session.id"
            class="session-row"
            :class="{
              active: item.session.id === selectedSessionId
            }"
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
                v-if="
                  item.session.id === selectedSessionId && isBusy
                "
                class="spin"
                :size="13"
                weight="bold"
              />
              <PhCircle
                v-else
                :class="{
                  online:
                    item.session.id === selectedSessionId && isRunning,
                  failed:
                    item.session.id === selectedSessionId &&
                    session.error.value
                }"
                :size="8"
                weight="fill"
              />
              <code>{{
                item.latestRun?.status ?? 'idle'
              }}</code>
            </span>
          </button>
          <button
            class="text-button"
            type="button"
            :disabled="isRunning || isBusy"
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
            <small>WP1 baseline · single live Run</small>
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

        <div class="terminal-surface">
          <div
            ref="terminalHost"
            class="terminal-host"
          />

          <div
            v-if="session.error.value"
            class="error-panel"
            role="alert"
          >
            <div>
              <p class="error-code">
                {{ session.error.value.code }}
              </p>
              <h2>Shell could not continue</h2>
              <p>{{ session.error.value.message }}</p>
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
                failed: session.error.value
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
              {{ session.status.value === 'idle' ? 'Start' : 'Restart' }}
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
