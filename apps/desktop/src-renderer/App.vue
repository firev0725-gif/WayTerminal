<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type Component
} from 'vue';
import {
  PhArrowClockwise,
  PhCaretDown,
  PhCaretRight,
  PhCaretUp,
  PhCircle,
  PhFile,
  PhFileCode,
  PhFileMd,
  PhFileTs,
  PhFileVue,
  PhFolder,
  PhFolderPlus,
  PhFolderOpen,
  PhGear,
  PhMagnifyingGlass,
  PhMoon,
  PhPaintBrushBroad,
  PhPaperPlaneRight,
  PhPencilSimple,
  PhPlay,
  PhPlus,
  PhRobot,
  PhSidebar,
  PhSidebarSimple,
  PhSpinnerGap,
  PhSplitHorizontal,
  PhSplitVertical,
  PhStop,
  PhSun,
  PhTerminalWindow,
  PhX
} from '@phosphor-icons/vue';
import '@xterm/xterm/css/xterm.css';

import LayoutTreeView from './components/LayoutTreeView.vue';
import {
  createAppTheme,
  themeLabels
} from './composables/app-theme';
import { LayoutRatioPersistence } from './composables/layout-ratio-persistence';
import { PaneRepaintController } from './composables/pane-repaint';
import { PromptComposerController } from './composables/prompt-composer-controller';
import {
  AVAILABLE_TERMINAL_PALETTES,
  SessionPaneRegistry
} from './composables/session-pane-registry';
import { SessionTerminalIo } from './composables/session-terminal-io';
import { useAgentStatusStore } from './stores/agent-status-store';
import { useSessionInteractionStore } from './stores/session-interaction-store';
import type { InteractionWorkspaceCatalogSnapshot } from '../src-shared/interaction-contract';
import type { PromptHistoryEntry } from '../src-shared/prompt-contract';
import type {
  SessionDto,
  SessionSummaryDto,
  RunStatus,
  TerminalAppearance,
  WorkspaceDto,
  WorkspaceSummaryDto
} from '../src-shared/persistence-contract';
import {
  DEFAULT_TERMINAL_APPEARANCE,
  terminalAppearanceSchema
} from '../src-shared/persistence-contract';
import type { LayoutRendererInvariant } from '../src-shared/layout-contract';
import {
  collectLayoutSessionIds,
  layoutContainsSession,
  setSplitRatioAtPath,
  type SplitDirection,
  type SplitPath,
  type WorkspaceLayout
} from '../src-shared/layout-tree';
import {
  DEFAULT_SHELL_PROFILE_ID,
  type ShellProfileId
} from '../src-shared/shell-profiles';
import type {
  ShellProfileSummary,
  TerminalCommandError,
  TerminalRun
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
const workspaceCatalog = ref<WorkspaceSummaryDto[]>([]);
const liveRunWorkspaceById = new Map<string, string>();
const workspace = ref<WorkspaceDto | null>(null);
const workspaceRootHealth = ref<
  WorkspaceSummaryDto['rootHealth'] | null
>(null);
const sessionSummaries = ref<SessionSummaryDto[]>([]);
const workspaceLayout = ref<WorkspaceLayout | null>(null);
let confirmedWorkspaceLayout: WorkspaceLayout | null = null;
const selectedSessionId = ref<string | null>(null);
const bootstrapReady = ref(false);
const createWorkspaceOpen = ref(false);
const createWorkspaceName = ref('');
const createWorkspaceRoot = ref('');
const renameWorkspaceOpen = ref(false);
const renameWorkspaceName = ref('');
const promptComposerOpen = ref(false);
const promptComposerInput = ref<HTMLTextAreaElement | null>(null);
/** Bumps when any pane lifecycle changes so computed status stays fresh. */
const paneTick = ref(0);
const paneRegistry = new SessionPaneRegistry();
const agentStatusStore = useAgentStatusStore();
const interactionStore = useSessionInteractionStore();
const promptController = new PromptComposerController(
  window.wayterminal.prompt
);
const promptState = promptController.state;
const terminalIo = new SessionTerminalIo(
  window.wayterminal.terminal,
  paneRegistry,
  bumpPanes
);
const paneRepaints = new PaneRepaintController({
  resize: async (sessionId, runId, cols, rows) =>
    await terminalIo.resize(sessionId, runId, cols, rows),
  recoverGeometry: (sessionId) => {
    paneRegistry.forgetDeliveredDimensions(sessionId);
    deliverPaneGeometry(sessionId);
  },
  scheduleRestore: (restore, delayMs) => {
    window.setTimeout(restore, delayMs);
  }
});
const globalError = ref<{ code: string; message: string } | null>(null);

const {
  theme,
  isApplying: themeIsApplying,
  failure: themeFailure,
  canToggleTheme,
  toggleTheme,
  retryTheme,
  dismissFailure: dismissThemeFailure
} = createAppTheme(
  window.wayterminal.ui,
  (next) => {
    paneRegistry.setTheme(next);
  }
);

let unsubscribeData: (() => void) | null = null;
let unsubscribeExit: (() => void) | null = null;
let unsubscribeAgentStatus: (() => void) | null = null;
let unsubscribeInteraction: (() => void) | null = null;
let unsubscribeInteractionFailure: (() => void) | null = null;
let readabilityGeneration = 0;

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

type DisplayRunStatus = RunStatus | 'idle';

const activeInteraction = computed(() =>
  selectedSessionId.value === null
    ? null
    : interactionStore.bySessionId(selectedSessionId.value)
);
const activeRunStatus = computed<DisplayRunStatus>(() =>
  selectedSessionId.value === null
    ? 'idle'
    : paneStatus(selectedSessionId.value)
);

const statusLabel = computed(() => {
  const status = activeRunStatus.value;
  const run = activeInteraction.value?.latestRun ?? null;
  const shellName = selectedShellProfile.value?.name ?? 'Shell';
  switch (status) {
    case 'idle':
      return 'Idle';
    case 'starting':
      return `Starting ${shellName}`;
    case 'running':
      return `${shellName} · PID ${run?.processId ?? '—'}`;
    case 'stopping':
      return 'Stopping';
    case 'exited':
      return `Exited${run?.exitCode === null || run?.exitCode === undefined ? '' : ` · code ${run.exitCode}`}`;
    case 'failed':
      return 'Needs attention';
    case 'interrupted':
      return 'Interrupted';
  }
  return assertNever(status);
});

const isRunning = computed(
  () =>
    activeInteraction.value?.hasActiveRun === true &&
    activeRunStatus.value === 'running'
);
const isBusy = computed(() => {
  const status = activeRunStatus.value;
  return status === 'starting' || status === 'stopping';
});
const canRestart = computed(
  () => !isRunning.value && !isBusy.value
);
const canSendPrompt = computed(
  () =>
    promptState.value.sessionId === selectedSessionId.value &&
    promptState.value.draft.trim().length > 0 &&
    !promptState.value.loading &&
    !promptState.value.saving &&
    !promptState.value.sending &&
    !promptState.value.sendBlocked &&
    activeInteraction.value?.hasActiveRun === true &&
    activeInteraction.value.latestRun?.status === 'running'
);
const canChangeShell = computed(
  () => !isRunning.value && !isBusy.value
);
const activeError = computed(
  () =>
    (themeFailure.value === null
      ? null
      : {
          code: themeFailure.value.code,
          message: `Theme synchronization failed during ${themeFailure.value.phase}: ${themeFailure.value.message}`
        }) ??
    globalError.value ??
    activePane.value?.error
);

function bumpPanes(): void {
  paneTick.value += 1;
}

function paneStatus(sessionId: string): DisplayRunStatus {
  void paneTick.value;
  const pane = paneRegistry.snapshot(sessionId);
  const interaction = interactionStore.bySessionId(sessionId);
  if (
    pane?.status === 'starting' &&
    interaction?.hasActiveRun !== true
  ) {
    return 'starting';
  }
  if (
    pane?.status === 'stopping' &&
    interaction?.latestRun?.status === 'running'
  ) {
    return 'stopping';
  }
  return interaction?.latestRun?.status ?? 'idle';
}

function paneIsRunning(sessionId: string): boolean {
  const interaction = interactionStore.bySessionId(sessionId);
  return (
    interaction?.hasActiveRun === true &&
    interaction.latestRun?.status === 'running'
  );
}

function paneIsBusy(sessionId: string): boolean {
  const status = paneStatus(sessionId);
  return status === 'starting' || status === 'stopping';
}

function paneHasUnread(sessionId: string): boolean {
  return (
    interactionStore.bySessionId(sessionId)?.unreadOutput === true
  );
}

watch(selectedSessionId, (sessionId) => {
  if (sessionId === null) {
    void promptController.flush();
    return;
  }
  void promptController.activate(sessionId);
});

/**
 * Shell availability and Session terminal palettes are independent. The
 * prototype chrome is light-only, while both concrete pane palettes remain
 * available for Agent compatibility.
 */
const paletteOptions = computed<
  { value: TerminalAppearance; label: string }[]
>(() => [
  { value: DEFAULT_TERMINAL_APPEARANCE, label: 'Palette: App theme' },
  ...AVAILABLE_TERMINAL_PALETTES.map((value) => ({
    value,
    label: `Palette: ${themeLabels[value]}`
  }))
]);

const selectedTerminalAppearance = computed<TerminalAppearance>(() => {
  const pinned =
    selectedPersistedSession.value?.terminalAppearance ??
    DEFAULT_TERMINAL_APPEARANCE;
  return paletteOptions.value.some((option) => option.value === pinned)
    ? pinned
    : DEFAULT_TERMINAL_APPEARANCE;
});

/**
 * The wheel can only replay history the host terminal actually holds. A
 * fullscreen TUI that repaints a fixed viewport (verified: Codex) never emits
 * a scrollback line and never enables mouse tracking, so the gesture is inert
 * and the status bar must say so instead of advertising it.
 */
const terminalHistoryHint = computed(() => {
  void paneTick.value;
  if (selectedSessionId.value === null) {
    return 'Shift+wheel scrollback';
  }
  return paneRegistry.hasHostScrollback(selectedSessionId.value)
    ? 'Shift+wheel scrollback'
    : 'app owns history';
});

const terminalHistoryHintDetail = computed(() =>
  terminalHistoryHint.value === 'app owns history'
    ? 'This pane has no terminal scrollback: the foreground application repaints a fixed viewport and keeps its own history. Use the application’s own keys — Codex: Ctrl+T for the transcript pager, Shift+Up/Shift+Down to scroll.'
    : 'Shift+wheel scrolls this pane’s terminal scrollback.'
);

async function onTerminalAppearanceChange(event: Event): Promise<void> {
  const sessionId = selectedSessionId.value;
  if (sessionId === null) {
    return;
  }
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) {
    throw new Error('Pane palette change fired without a select target');
  }
  const parsed = terminalAppearanceSchema.safeParse(target.value);
  if (!parsed.success) {
    throw new Error(`Unsupported pane palette: ${target.value}`);
  }
  const terminalAppearance = parsed.data;

  // Apply locally first so the live xterm restyles without waiting on IPC;
  // a rejected write is surfaced and the persisted value re-syncs the pane.
  paneRegistry.setTerminalAppearance(sessionId, terminalAppearance);
  try {
    const result =
      await window.wayterminal.session.updateTerminalAppearance({
        sessionId,
        terminalAppearance
      });
    if (!result.ok) {
      // Roll the optimistic restyle back to whatever persistence still holds.
      paneRegistry.setTerminalAppearance(
        sessionId,
        selectedTerminalAppearance.value
      );
      failSession(sessionId, {
        code: 'INTERNAL_ERROR',
        message: `${result.error.code}: ${result.error.message}`
      });
      return;
    }
    patchSession(result.value);
  } catch (cause) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Pane palette update failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

// Single sync point for the persisted pane palette so bootstrap, Workspace
// switch, create, and update all land the same way.
watch(
  sessionSummaries,
  (summaries) => {
    for (const summary of summaries) {
      paneRegistry.setTerminalAppearance(
        summary.session.id,
        summary.session.terminalAppearance
      );
    }
  },
  { deep: true, immediate: true }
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
const surfaceHost = ref<HTMLElement | null>(null);

onMounted(async () => {
  paneRegistry.observePaneState(bumpPanes);
  window.addEventListener('focus', onRendererFocus);
  document.addEventListener(
    'visibilitychange',
    onRendererVisibilityChange
  );
  unsubscribeAgentStatus =
    window.wayterminal.agentStatus.onUpdated((update) => {
      agentStatusStore.apply(update);
    });
  unsubscribeInteraction =
    window.wayterminal.interaction.onChanged((update) => {
      interactionStore.apply(update);
    });
  unsubscribeInteractionFailure =
    window.wayterminal.interaction.onFailure((failure) => {
      failSession(failure.sessionId, {
        code: failure.code,
        message: failure.message
      });
    });
  unsubscribeData = window.wayterminal.terminal.onData((event) => {
    try {
      paneRegistry.writeOutput(
        event.sessionId,
        event.runId,
        event.data
      );
    } catch (cause) {
      throw surfaceRendererInvariant('terminal output', cause);
    }
  });
  unsubscribeExit = window.wayterminal.terminal.onExit((event) => {
    try {
      paneRegistry.handleExit(
        event.sessionId,
        event.runId,
        event.exitCode
      );
      releaseLiveRun(event.runId);
      bumpPanes();
    } catch (cause) {
      throw surfaceRendererInvariant('terminal exit', cause);
    }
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
    await confirmSelectedPaneReadable();
  }
});

onBeforeUnmount(() => {
  if (resizeFrame !== null) {
    cancelAnimationFrame(resizeFrame);
  }
  if (ratioPersistTimer !== null) {
    clearTimeout(ratioPersistTimer);
    ratioPersistTimer = null;
  }
  observeLayoutFlush('renderer unmount');
  resizeObserver?.disconnect();
  unsubscribeData?.();
  unsubscribeExit?.();
  unsubscribeAgentStatus?.();
  unsubscribeInteraction?.();
  unsubscribeInteractionFailure?.();
  window.removeEventListener('focus', onRendererFocus);
  document.removeEventListener(
    'visibilitychange',
    onRendererVisibilityChange
  );
  void promptController.dispose();
  paneRegistry.disposeAll();
});

function failSelected(error: TerminalCommandError): void {
  failContext(selectedSessionId.value, error);
}

function failContext(
  sessionId: string | null,
  error: TerminalCommandError
): void {
  if (sessionId === null) {
    globalError.value = error;
    return;
  }
  failSession(sessionId, error);
}

function failSession(
  sessionId: string,
  error: TerminalCommandError
): void {
  paneRegistry.reportOperationFailure(sessionId, error);
  bumpPanes();
}

function setAuthoritativeLayout(
  layout: WorkspaceLayout | null
): void {
  confirmedWorkspaceLayout = layout;
  workspaceLayout.value = layout;
}

async function onLayoutInvariant(
  invariant: LayoutRendererInvariant
): Promise<void> {
  const contextSessionId = selectedSessionId.value;
  failContext(contextSessionId, {
    code: 'INTERNAL_ERROR',
    message: invariant.message
  });

  try {
    const result =
      await window.wayterminal.layout.reportRendererInvariant(invariant);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  } catch (cause) {
    const error =
      cause instanceof Error ? cause : new Error(String(cause));
    failContext(contextSessionId, {
      code: 'INTERNAL_ERROR',
      message: `${invariant.message} Diagnostic reporting also failed: ${error.message}`
    });
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'renderer-layout',
        event: 'layout.renderer.invariant_report_failed',
        context: {
          code: invariant.code,
          path: invariant.path.join('/')
        },
        error: {
          name: error.name,
          message: error.message,
          stack: error.stack
        }
      })
    );
  }
}

function failStartSession(
  sessionId: string,
  error: TerminalCommandError
): void {
  paneRegistry.reportStartFailure(sessionId, error);
  bumpPanes();
}

function surfaceRendererInvariant(
  eventName: string,
  cause: unknown
): Error {
  const error =
    cause instanceof Error
      ? cause
      : new Error(String(cause));
  globalError.value = {
    code: 'INTERNAL_ERROR',
    message: `Invalid ${eventName} event: ${error.message}`
  };
  return error;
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
  // Layout tree recycles DOM: null means detach only. Keep the xterm instance
  // so openIfNeeded can re-parent it onto the next host.
  if (host === null) {
    return;
  }
  try {
    const pane = paneRegistry.openIfNeeded(sessionId, host);
    if (!pane.inputBound) {
      pane.terminal.onData((data) => {
        // Only the active pane may send PTY input (optimistic selectedSessionId).
        if (selectedSessionId.value !== sessionId) {
          return;
        }
        const current = paneRegistry.get(sessionId);
        if (
          current?.status === 'running' &&
          current.run !== null
        ) {
          void terminalIo.write(
            sessionId,
            current.run.runId,
            data,
            'Terminal input'
          );
        }
      });
      pane.terminal.attachCustomKeyEventHandler((event) => {
        if (selectedSessionId.value !== sessionId) {
          return true;
        }
        return handleTerminalKeyEvent(sessionId, event);
      });
      pane.inputBound = true;
    }
    void nextTick(() => {
      fitAndResize();
    });
  } catch (cause) {
    throw surfaceRendererInvariant('terminal host attach', cause);
  }
}

function focusSelectedPane(): void {
  if (selectedSessionId.value === null) {
    return;
  }
  // The pane may have been unmeasurable when the last fit ran — a hidden
  // Session, a minimized window — so measure it again here. Fitting on its own
  // resizes the xterm grid without telling Main, which would leave the Run's
  // PTY on the old geometry, so it has to go through the delivering path.
  deliverPaneGeometry(selectedSessionId.value);
  paneRegistry.get(selectedSessionId.value)?.terminal.focus();
}

function onRendererFocus(): void {
  void confirmSelectedPaneReadable();
}

function onRendererVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    void confirmSelectedPaneReadable();
  }
}

async function confirmSelectedPaneReadable(): Promise<void> {
  const generation = ++readabilityGeneration;
  await nextTick();
  const sessionId = selectedSessionId.value;
  if (
    sessionId === null ||
    workspaceLayout.value === null ||
    document.visibilityState !== 'visible' ||
    !document.hasFocus()
  ) {
    return;
  }

  focusSelectedPane();
  try {
    const selection =
      await window.wayterminal.layout.setActive({ sessionId });
    if (
      generation !== readabilityGeneration ||
      selectedSessionId.value !== sessionId
    ) {
      return;
    }
    if (!selection.ok) {
      failSession(sessionId, {
        code: 'INTERNAL_ERROR',
        message: selection.error.message
      });
      return;
    }
    if (selection.value.activeSessionId !== sessionId) {
      throw new Error(
        `Main committed Active Pane ${selection.value.activeSessionId}, not ${sessionId}`
      );
    }
    setAuthoritativeLayout(selection.value);
    const marked = await interactionStore.markRead(sessionId);
    if (
      !marked.ok &&
      marked.error.code !== 'SESSION_NOT_READABLE'
    ) {
      failSession(sessionId, {
        code: 'INTERNAL_ERROR',
        message: marked.error.message
      });
    }
  } catch (cause) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Failed to confirm the readable pane: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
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
    applyCatalogSnapshot(result.value);
    await hydrateAgentStatus(result.value);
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

async function hydrateAgentStatus(
  snapshot: InteractionWorkspaceCatalogSnapshot
): Promise<void> {
  try {
    const active = snapshot.activeWorkspace;
    if (active === null) {
      agentStatusStore.hydrate({ snapshots: [] });
      return;
    }
    const result =
      await window.wayterminal.agentStatus.snapshot({
        workspaceId: active.workspace.id
      });
    if (!result.ok) {
      throw new Error(
        `${result.error.code}: ${result.error.message}`
      );
    }
    agentStatusStore.hydrate(result.value);
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to hydrate Agent Status: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
  }
}

/**
 * Apply Main-authoritative catalog. Hidden Workspace panes stay in the
 * registry so live Runs keep routing output after a switch.
 */
function applyCatalogSnapshot(
  snapshot: InteractionWorkspaceCatalogSnapshot
): void {
  interactionStore.hydrate(snapshot.interaction);
  const active = snapshot.activeWorkspace;
  const activeSummary =
    active === null
      ? null
      : snapshot.workspaces.find(
          (item) => item.workspace.id === active.workspace.id
        );
  if (active !== null && activeSummary === undefined) {
    throw new Error(
      `Active Workspace ${active.workspace.id} is absent from the catalog`
    );
  }
  resetLiveRunTracking(snapshot);
  workspaceCatalog.value = snapshot.workspaces;

  // Hydrate every Main-owned live Run once (all Workspaces). Active Session
  // overlays re-use the same Run ids and must not double-hydrate as idle→running.
  for (const live of snapshot.liveRuns) {
    paneRegistry.ensure(live.sessionId);
    if (
      live.run.status !== 'running' &&
      live.run.status !== 'stopping'
    ) {
      throw new Error(
        `Live Run ${live.run.id} for session ${live.sessionId} has non-attachable status ${live.run.status}`
      );
    }
    if (live.run.processId === null) {
      throw new Error(
        `Live Run ${live.run.id} for session ${live.sessionId} has no process id`
      );
    }
    paneRegistry.hydrateActive(
      live.sessionId,
      {
        runId: live.run.id,
        pid: live.run.processId
      },
      live.run.status
    );
  }

  if (active === null) {
    workspace.value = null;
    workspaceRootHealth.value = null;
    sessionSummaries.value = [];
    setAuthoritativeLayout(null);
    selectedSessionId.value = null;
    return;
  }

  for (const item of active.sessions) {
    paneRegistry.ensure(item.session.id);
    // Validate active Session metadata against Main-owned liveness without a
    // second hydrate path that would race the liveRuns loop above.
    readActivePaneHydration(item);
  }

  workspace.value = active.workspace;
  workspaceRootHealth.value = activeSummary!.rootHealth;
  sessionSummaries.value = active.sessions;
  setAuthoritativeLayout(active.layout);
  selectedSessionId.value =
    active.layout?.activeSessionId ??
    active.sessions[0]?.session.id ??
    null;
  if (selectedSessionId.value !== null) {
    const selected = active.sessions.find(
      (item) => item.session.id === selectedSessionId.value
    );
    if (selected !== undefined) {
      selectedShellProfileId.value = selected.session.shellProfileId;
    }
  } else if (active.sessions[0] !== undefined) {
    selectedShellProfileId.value =
      active.sessions[0].session.shellProfileId;
  }
}

function resetLiveRunTracking(
  snapshot: InteractionWorkspaceCatalogSnapshot
): void {
  const next = new Map<string, string>();
  const counts = new Map<string, number>();
  const knownWorkspaceIds = new Set(
    snapshot.workspaces.map((item) => item.workspace.id)
  );
  for (const live of snapshot.liveRuns) {
    if (!knownWorkspaceIds.has(live.workspaceId)) {
      throw new Error(
        `Live Run ${live.run.id} references unknown Workspace ${live.workspaceId}`
      );
    }
    if (next.has(live.run.id)) {
      throw new Error(
        `Live Run ${live.run.id} appears more than once in the catalog`
      );
    }
    next.set(live.run.id, live.workspaceId);
    counts.set(
      live.workspaceId,
      (counts.get(live.workspaceId) ?? 0) + 1
    );
  }
  for (const summary of snapshot.workspaces) {
    const expected = counts.get(summary.workspace.id) ?? 0;
    if (summary.activeRunCount !== expected) {
      throw new Error(
        `Workspace ${summary.workspace.id} active Run count ${summary.activeRunCount} does not match ${expected}`
      );
    }
  }
  liveRunWorkspaceById.clear();
  for (const [runId, workspaceId] of next) {
    liveRunWorkspaceById.set(runId, workspaceId);
  }
}

function registerLiveRun(runId: string, workspaceId: string): void {
  const existingWorkspaceId = liveRunWorkspaceById.get(runId);
  if (existingWorkspaceId !== undefined) {
    if (existingWorkspaceId !== workspaceId) {
      throw new Error(
        `Run ${runId} moved from Workspace ${existingWorkspaceId} to ${workspaceId}`
      );
    }
    return;
  }
  if (
    !workspaceCatalog.value.some(
      (item) => item.workspace.id === workspaceId
    )
  ) {
    throw new Error(
      `Cannot register Run ${runId} for unknown Workspace ${workspaceId}`
    );
  }
  liveRunWorkspaceById.set(runId, workspaceId);
  updateWorkspaceLiveRunCount(workspaceId);
}

function releaseLiveRun(runId: string): void {
  const workspaceId = liveRunWorkspaceById.get(runId);
  if (workspaceId === undefined) {
    return;
  }
  liveRunWorkspaceById.delete(runId);
  updateWorkspaceLiveRunCount(workspaceId);
}

function updateWorkspaceLiveRunCount(workspaceId: string): void {
  const count = [...liveRunWorkspaceById.values()].filter(
    (candidate) => candidate === workspaceId
  ).length;
  let found = false;
  workspaceCatalog.value = workspaceCatalog.value.map((summary) => {
    if (summary.workspace.id !== workspaceId) {
      return summary;
    }
    found = true;
    return { ...summary, activeRunCount: count };
  });
  if (!found) {
    throw new Error(
      `Cannot update live Run count for unknown Workspace ${workspaceId}`
    );
  }
}

async function openWorkspace(workspaceId: string): Promise<void> {
  if (workspace.value?.id === workspaceId) {
    return;
  }
  if (
    !(await flushPendingLayoutBeforeWorkspaceChange('open Workspace'))
  ) {
    return;
  }

  try {
    const result = await window.wayterminal.workspace.open({ workspaceId });
    if (!result.ok) {
      globalError.value = {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      };
      return;
    }
    // Drop any late confirm/rollback from the previous Workspace batch.
    ratioPersistence.invalidatePendingAuthoritativeUpdates();
    applyCatalogSnapshot(result.value);
    await hydrateAgentStatus(result.value);
    bumpPanes();
    await nextTick();
    fitAndResize();
    await confirmSelectedPaneReadable();
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to open workspace: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
  }
}

async function beginCreateWorkspace(): Promise<void> {
  createWorkspaceOpen.value = true;
  createWorkspaceName.value = '';
  createWorkspaceRoot.value = '';
  try {
    const picked = await window.wayterminal.workspace.selectRoot();
    if (!picked.ok) {
      globalError.value = {
        code: 'INTERNAL_ERROR',
        message: picked.error.message
      };
      return;
    }
    if (picked.value.cancelled) {
      createWorkspaceOpen.value = false;
      return;
    }
    createWorkspaceRoot.value = picked.value.path;
    createWorkspaceName.value = picked.value.suggestedName;
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to pick Workspace root: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
  }
}

async function confirmCreateWorkspace(): Promise<void> {
  if (
    !(await flushPendingLayoutBeforeWorkspaceChange('create Workspace'))
  ) {
    return;
  }
  try {
    const result = await window.wayterminal.workspace.create({
      name: createWorkspaceName.value,
      rootPath: createWorkspaceRoot.value
    });
    if (!result.ok) {
      globalError.value = {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      };
      return;
    }
    createWorkspaceOpen.value = false;
    ratioPersistence.invalidatePendingAuthoritativeUpdates();
    applyCatalogSnapshot(result.value);
    await hydrateAgentStatus(result.value);
    bootstrapReady.value = true;
    bumpPanes();
    await nextTick();
    fitAndResize();
    await confirmSelectedPaneReadable();
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to create workspace: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
  }
}

function beginRenameWorkspace(): void {
  if (workspace.value === null) {
    return;
  }
  renameWorkspaceName.value = workspace.value.name;
  renameWorkspaceOpen.value = true;
}

async function confirmRenameWorkspace(): Promise<void> {
  if (workspace.value === null) {
    return;
  }
  try {
    const result = await window.wayterminal.workspace.rename({
      workspaceId: workspace.value.id,
      name: renameWorkspaceName.value
    });
    if (!result.ok) {
      globalError.value = {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      };
      return;
    }
    renameWorkspaceOpen.value = false;
    applyCatalogSnapshot(result.value);
    await hydrateAgentStatus(result.value);
    await confirmSelectedPaneReadable();
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Failed to rename workspace: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
  }
}

const rootUnavailable = computed(
  () => workspaceRootHealth.value?.state === 'unavailable'
);
const rootUnavailableDetail = computed(() =>
  workspaceRootHealth.value?.state === 'unavailable'
    ? workspaceRootHealth.value.detail
    : null
);

function readActivePaneHydration(
  summary: SessionSummaryDto
): {
  sessionId: string;
  run: TerminalRun;
  status: 'running' | 'stopping';
} | null {
  const latestRun = summary.latestRun;
  const latestIsActive =
    latestRun !== null &&
    (latestRun.status === 'starting' ||
      latestRun.status === 'running' ||
      latestRun.status === 'stopping');
  if (!summary.hasActiveRun) {
    if (latestIsActive) {
      throw new Error(
        `Session ${summary.session.id} has active Run metadata without a Main-owned PTY`
      );
    }
    return null;
  }
  if (latestRun === null) {
    throw new Error(
      `Session ${summary.session.id} reports a live PTY without Run metadata`
    );
  }
  if (
    latestRun.status !== 'running' &&
    latestRun.status !== 'stopping'
  ) {
    throw new Error(
      `Session ${summary.session.id} reports a live PTY while Run ${latestRun.id} is ${latestRun.status}`
    );
  }
  if (latestRun.processId === null) {
    throw new Error(
      `Session ${summary.session.id} live Run ${latestRun.id} has no process id`
    );
  }
  return {
    sessionId: summary.session.id,
    run: {
      runId: latestRun.id,
      pid: latestRun.processId
    },
    status: latestRun.status
  };
}

async function loadShellProfiles(): Promise<boolean> {
  const contextSessionId = selectedSessionId.value;
  try {
    const result = await window.wayterminal.terminal.listShellProfiles();
    if (!result.ok) {
      shellProfilesReady.value = false;
      failContext(contextSessionId, result.error);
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
    failContext(contextSessionId, {
      code: 'INTERNAL_ERROR',
      message: `Failed to list shell profiles: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    return false;
  }
}

async function startTerminal(
  sessionId: string | null = selectedSessionId.value
): Promise<void> {
  if (!bootstrapReady.value || sessionId === null) {
    failContext(sessionId, {
      code: 'INTERNAL_ERROR',
      message: 'Cannot start until workspace sessions are bootstrapped'
    });
    return;
  }
  if (selectedSessionId.value !== sessionId) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Cannot start Session ${sessionId} because it is no longer the Active Pane`
    });
    return;
  }
  if (rootUnavailable.value) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message:
        rootUnavailableDetail.value ??
        'Workspace root is unavailable; cannot start a Run'
    });
    return;
  }
  if (!shellProfilesReady.value) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message:
        'Cannot start a shell until shell profiles have been listed successfully'
    });
    return;
  }

  const persistedSession = sessionSummaries.value.find(
    (item) => item.session.id === sessionId
  )?.session;
  if (persistedSession === undefined) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Session ${sessionId} has no persisted metadata`
    });
    return;
  }
  const sessionWorkspaceId = persistedSession.workspaceId;
  const shellProfileId = selectedShellProfileId.value;
  let markedStarting = false;
  try {
    if (persistedSession.shellProfileId !== shellProfileId) {
      const update =
        await window.wayterminal.session.updateShellProfile({
          sessionId,
          shellProfileId
        });
      if (!update.ok) {
        failSession(sessionId, {
          code: 'INTERNAL_ERROR',
          message: update.error.message
        });
        return;
      }
      patchSession(update.value);
    }

    const dims = paneRegistry.fit(sessionId);
    if (dims === null) {
      failSession(sessionId, {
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
    markedStarting = true;
    bumpPanes();

    const result = await window.wayterminal.session.start({
      sessionId,
      cols: dims.cols,
      rows: dims.rows
    });
    if (!result.ok) {
      failStartSession(sessionId, {
        code: mapTerminalErrorCode(result.error.code),
        message: result.error.message
      });
      return;
    }
    const becameRunning = paneRegistry.markRunning(sessionId, {
      runId: result.value.runId,
      pid: result.value.pid
    });
    if (becameRunning) {
      registerLiveRun(result.value.runId, sessionWorkspaceId);
    }
    bumpPanes();
    // The pane can be refitted while `session.start` is in flight, and the PTY
    // was created with the pre-await geometry. Reconcile now that there is a
    // Run to deliver a resize to.
    fitAndResize();
    if (
      becameRunning &&
      selectedSessionId.value === sessionId
    ) {
      paneRegistry.get(sessionId)?.terminal.focus();
    }
  } catch (cause) {
    const error = {
      code: 'INTERNAL_ERROR',
      message: `Session start failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    } as const;
    if (markedStarting) {
      failStartSession(sessionId, error);
    } else {
      failSession(sessionId, error);
    }
  }
}

function mapTerminalErrorCode(
  code: string
): TerminalCommandError['code'] {
  const allowed: TerminalCommandError['code'][] = [
    'INVALID_REQUEST',
    'INVALID_DIMENSIONS',
    'INVALID_CWD',
    'UNKNOWN_SHELL_PROFILE',
    'SHELL_NOT_FOUND',
    'SHELL_LOOKUP_FAILED',
    'PROCESS_TREE_KILL_FAILED',
    'PROCESS_EXIT_TIMEOUT',
    'PTY_RESIZE_FAILED',
    'PTY_SPAWN_FAILED',
    'PTY_WRITE_FAILED',
    'UNKNOWN_RUN',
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
    await confirmSelectedPaneReadable();
    return;
  }
  if (
    !(await flushPromptBeforeContextChange('switch Session'))
  ) {
    return;
  }

  // Optimistic activation so keystrokes cannot race into the previous pane.
  const previousSessionId = selectedSessionId.value;
  const previousLayout = workspaceLayout.value;
  selectedSessionId.value = sessionId;
  const selected = sessionSummaries.value.find(
    (item) => item.session.id === sessionId
  );
  if (selected !== undefined) {
    selectedShellProfileId.value = selected.session.shellProfileId;
  }
  bumpPanes();

  if (workspaceLayout.value === null) {
    await nextTick();
    await confirmSelectedPaneReadable();
    return;
  }

  try {
    if (layoutContainsSession(workspaceLayout.value.root, sessionId)) {
      const result = await window.wayterminal.layout.setActive({ sessionId });
      if (!result.ok) {
        selectedSessionId.value = previousSessionId;
        workspaceLayout.value = previousLayout;
        failSession(sessionId, {
          code: 'INTERNAL_ERROR',
          message: result.error.message
        });
        return;
      }
      setAuthoritativeLayout(result.value);
      selectedSessionId.value = result.value.activeSessionId;
    } else {
      const targetSessionId = workspaceLayout.value.activeSessionId;
      const result = await window.wayterminal.layout.assignPane({
        targetSessionId,
        sessionId
      });
      if (!result.ok) {
        selectedSessionId.value = previousSessionId;
        workspaceLayout.value = previousLayout;
        failSession(sessionId, {
          code: 'INTERNAL_ERROR',
          message: result.error.message
        });
        return;
      }
      setAuthoritativeLayout(result.value);
      selectedSessionId.value = result.value.activeSessionId;
    }
  } catch (cause) {
    selectedSessionId.value = previousSessionId;
    workspaceLayout.value = previousLayout;
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Layout activation failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    return;
  }

  await nextTick();
  await confirmSelectedPaneReadable();
  bumpPanes();
}

async function splitActivePane(direction: SplitDirection): Promise<void> {
  if (
    !bootstrapReady.value ||
    workspace.value === null ||
    selectedSessionId.value === null ||
    workspaceLayout.value === null
  ) {
    return;
  }
  if (rootUnavailable.value) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        rootUnavailableDetail.value ??
        'Workspace root is unavailable; cannot create a Session'
    });
    return;
  }
  if (!shellProfilesReady.value) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        'Cannot split and start a Session until shell profiles have been listed successfully'
    });
    return;
  }
  if (!(await flushPromptBeforeContextChange('split Pane'))) {
    return;
  }

  const targetSessionId = selectedSessionId.value;
  const index = sessionSummaries.value.length + 1;
  try {
    const result = await window.wayterminal.layout.splitCreate({
      targetSessionId,
      direction,
      title: `Shell ${index}`,
      shellProfileId: selectedShellProfileId.value
    });
    if (!result.ok) {
      failSession(targetSessionId, {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return;
    }

    sessionSummaries.value = [
      ...sessionSummaries.value,
      {
        session: result.value.session,
        latestRun: null,
        hasActiveRun: false
      }
    ];
    paneRegistry.ensure(result.value.session.id);
    paneRegistry.resetIdle(result.value.session.id);
    setAuthoritativeLayout(result.value.layout);
    selectedSessionId.value = result.value.layout.activeSessionId;
    selectedShellProfileId.value = result.value.session.shellProfileId;
    bumpPanes();
    await nextTick();
    fitAndResize();
    await confirmSelectedPaneReadable();
    await startTerminal(result.value.session.id);
  } catch (cause) {
    failSession(targetSessionId, {
      code: 'INTERNAL_ERROR',
      message: `Split failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

async function closeActivePane(): Promise<void> {
  if (selectedSessionId.value === null || workspaceLayout.value === null) {
    return;
  }
  if (!(await flushPromptBeforeContextChange('close Pane'))) {
    return;
  }
  const sessionId = selectedSessionId.value;
  try {
    const result = await window.wayterminal.layout.closePane({ sessionId });
    if (!result.ok) {
      failSession(sessionId, {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return;
    }
    setAuthoritativeLayout(result.value);
    selectedSessionId.value = result.value.activeSessionId;
    const selected = sessionSummaries.value.find(
      (item) => item.session.id === selectedSessionId.value
    );
    if (selected !== undefined) {
      selectedShellProfileId.value = selected.session.shellProfileId;
    }
    await nextTick();
    fitAndResize();
    await confirmSelectedPaneReadable();
    bumpPanes();
  } catch (cause) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Close pane failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

let ratioPersistTimer: ReturnType<typeof setTimeout> | null = null;
const ratioPersistence = new LayoutRatioPersistence({
  write: async (request) =>
    await window.wayterminal.layout.setRatio(request),
  readConfirmedLayout: () => confirmedWorkspaceLayout,
  confirm(layout) {
    setAuthoritativeLayout(layout);
    void nextTick(() => {
      fitAndResize();
    });
  },
  rollback(layout) {
    workspaceLayout.value = layout;
    void nextTick(() => {
      fitAndResize();
    });
  },
  reportFailure(failure) {
    failContext(selectedSessionId.value, {
      code: 'INTERNAL_ERROR',
      message: failure.message
    });
  }
});

function clearRatioPersistTimer(): void {
  if (ratioPersistTimer === null) {
    return;
  }
  clearTimeout(ratioPersistTimer);
  ratioPersistTimer = null;
}

async function flushPendingLayoutBeforeWorkspaceChange(
  operation: string
): Promise<boolean> {
  if (!(await flushPromptBeforeContextChange(operation))) {
    return false;
  }
  clearRatioPersistTimer();
  const flush = ratioPersistence.flush();
  if (flush === null) {
    return true;
  }
  try {
    await flush;
    return true;
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Cannot ${operation} until pending layout persistence succeeds: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
    return false;
  }
}

async function flushPromptBeforeContextChange(
  operation: string
): Promise<boolean> {
  try {
    const saved = await promptController.flush();
    if (saved) {
      return true;
    }
    const failure = promptState.value.error;
    globalError.value = {
      code: failure?.code ?? 'INTERNAL_ERROR',
      message:
        failure?.message ??
        `Cannot ${operation} until the Prompt draft is saved`
    };
    return false;
  } catch (cause) {
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message: `Cannot ${operation} until the Prompt draft is saved: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    };
    return false;
  }
}

function observeLayoutFlush(operation: string): void {
  const flush = ratioPersistence.flush();
  if (flush === null) {
    return;
  }
  void flush.catch((cause: unknown) => {
    const message = `${operation} layout persistence failed: ${
      cause instanceof Error ? cause.message : String(cause)
    }`;
    globalError.value = {
      code: 'INTERNAL_ERROR',
      message
    };
    console.error(message, cause);
  });
}

function onLayoutRatio(path: SplitPath, ratio: number): void {
  if (workspaceLayout.value === null) {
    return;
  }
  const known = new Set(
    sessionSummaries.value.map((item) => item.session.id)
  );
  try {
    workspaceLayout.value = setSplitRatioAtPath(
      workspaceLayout.value,
      path,
      ratio,
      known
    );
  } catch (cause) {
    failContext(selectedSessionId.value, {
      code: 'INTERNAL_ERROR',
      message: `Invalid layout ratio update: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
    return;
  }
  if (workspace.value === null) {
    return;
  }
  ratioPersistence.stage({
    workspaceId: workspace.value.id,
    path: [...path],
    ratio
  });
  void nextTick(() => {
    fitAndResize();
  });

  if (ratioPersistTimer !== null) {
    clearTimeout(ratioPersistTimer);
  }
  ratioPersistTimer = setTimeout(() => {
    ratioPersistTimer = null;
    observeLayoutFlush('debounced ratio');
  }, 120);
}

function onLayoutRatioCommit(): void {
  clearRatioPersistTimer();
  observeLayoutFlush('committed ratio');
}

async function stopTerminal(): Promise<void> {
  if (selectedSessionId.value === null) {
    return;
  }
  const sessionId = selectedSessionId.value;
  const interaction = interactionStore.bySessionId(sessionId);
  const runId = interaction?.latestRun?.id;
  if (
    runId === undefined ||
    interaction?.hasActiveRun !== true
  ) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Session ${sessionId} has no Main-verified Run to stop`
    });
    return;
  }
  paneRegistry.markStopping(sessionId);
  bumpPanes();
  try {
    const result = await window.wayterminal.session.stop({ sessionId });
    if (!result.ok) {
      failSession(sessionId, {
        code: mapTerminalErrorCode(result.error.code),
        message: result.error.message
      });
      return;
    }
    paneRegistry.confirmStopped(sessionId, runId);
    releaseLiveRun(runId);
    bumpPanes();
  } catch (cause) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Session stop failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

function onPromptInput(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLTextAreaElement)) {
    throw new Error(
      'Prompt input event did not originate from a textarea'
    );
  }
  promptController.updateDraft(target.value);
}

function togglePromptComposer(): void {
  promptComposerOpen.value = !promptComposerOpen.value;
  if (!promptComposerOpen.value) {
    return;
  }
  void nextTick(() => {
    const input = promptComposerInput.value;
    if (input !== null && !input.disabled) {
      input.focus();
    }
  });
}

async function sendPrompt(): Promise<void> {
  if (!canSendPrompt.value) {
    return;
  }
  const runId = activeInteraction.value?.latestRun?.id;
  if (runId === undefined) {
    return;
  }
  await promptController.send(runId);
}

function reusePromptHistory(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) {
    throw new Error(
      'Prompt history event did not originate from a select'
    );
  }
  if (target.value.length > 0) {
    promptController.reuseHistory(target.value);
  }
  target.value = '';
}

function promptHistoryLabel(
  entry: PromptHistoryEntry
): string {
  const firstLine = entry.content
    .split(/\r\n|\r|\n/, 1)[0]!
    .trim();
  const compact = firstLine.length > 0 ? firstLine : '(blank line)';
  return compact.length > 48
    ? `${compact.slice(0, 48)}…`
    : compact;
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
    // Let Chromium emit the native paste event, which xterm normalizes and
    // forwards through onData. Returning false prevents Ctrl+V from also being
    // interpreted as terminal input without creating a second clipboard write.
    return false;
  }
  if (event.shiftKey && event.key === 'Insert') {
    // Shift+Insert follows the same native xterm paste path as Ctrl/Cmd+V.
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
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Clipboard copy failed: ${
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
  // Prefer laid-out panes; still resize any mounted host so background Runs stay correct.
  const sessionIds =
    workspaceLayout.value === null
      ? sessionSummaries.value.map((item) => item.session.id)
      : [
          ...new Set([
            ...collectLayoutSessionIds(workspaceLayout.value.root),
            ...sessionSummaries.value.map((item) => item.session.id)
          ])
        ];

  for (const sessionId of sessionIds) {
    deliverPaneGeometry(sessionId);
  }
}

/**
 * Fits one pane and delivers the resulting geometry to Main.
 *
 * Fitting and telling Main are one operation: the fit resizes the xterm grid
 * immediately, so a geometry that never reaches the PTY leaves the Run drawing
 * to the wrong row count until an unrelated size change happens to break the
 * dedupe.
 */
function deliverPaneGeometry(sessionId: string): void {
  const delivery = paneRegistry.fitForDelivery(sessionId);
  if (delivery === null) {
    return;
  }
  void terminalIo
    .resize(
      sessionId,
      delivery.runId,
      delivery.cols,
      delivery.rows
    )
    .then((delivered) => {
      if (!delivered) {
        // Main never took this geometry, so it must not stay recorded as
        // delivered or the next fit would dedupe against a size the PTY
        // does not have.
        paneRegistry.forgetDeliveredDimensions(sessionId);
      }
    });
}

/**
 * Bounces the selected pane's PTY geometry by one row and back so a
 * differentially repainting TUI reflows from its own state — the deliberate
 * form of the Prompt Composer toggle's accidental repair. Only a live Run has
 * anything to repaint; the xterm grid, the layout, and `lastDimensions` never
 * move, so delivered geometry stays truthful throughout.
 */
function repaintSelectedPane(): void {
  const sessionId = selectedSessionId.value;
  if (sessionId === null) {
    return;
  }
  const pane = paneRegistry.get(sessionId);
  if (pane === undefined || pane.status !== 'running' || pane.run === null) {
    return;
  }
  paneRepaints.repaint(sessionId, {
    runId: pane.run.runId,
    cols: pane.terminal.cols,
    rows: pane.terminal.rows
  });
}

function assertNever(value: never): never {
  throw new Error(`Unhandled terminal status: ${String(value)}`);
}

async function restartTerminal(): Promise<void> {
  if (selectedSessionId.value === null) {
    return;
  }
  const sessionId = selectedSessionId.value;
  paneRegistry.resetIdle(sessionId);
  bumpPanes();
  await nextTick();
  await startTerminal(sessionId);
}

async function createSessionTab(): Promise<void> {
  if (!bootstrapReady.value || workspace.value === null) {
    return;
  }
  if (rootUnavailable.value) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        rootUnavailableDetail.value ??
        'Workspace root is unavailable; cannot create a Session'
    });
    return;
  }
  if (!shellProfilesReady.value) {
    failSelected({
      code: 'INTERNAL_ERROR',
      message:
        'Cannot create and start a Session until shell profiles have been listed successfully'
    });
    return;
  }
  if (
    !(await flushPromptBeforeContextChange('create Session'))
  ) {
    return;
  }

  // Do not stop other Sessions — multiple Runs may stay live.
  const contextSessionId = selectedSessionId.value;
  const index = sessionSummaries.value.length + 1;
  try {
    const result = await window.wayterminal.session.create({
      workspaceId: workspace.value.id,
      title: `Shell ${index}`,
      shellProfileId: selectedShellProfileId.value
    });
    if (!result.ok) {
      failContext(contextSessionId, {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return;
    }
    const created = result.value.session;
    sessionSummaries.value = [
      ...sessionSummaries.value,
      {
        session: created,
        latestRun: null,
        hasActiveRun: false
      }
    ];
    paneRegistry.ensure(created.id);
    paneRegistry.resetIdle(created.id);
    setAuthoritativeLayout(result.value.layout);
    selectedShellProfileId.value = created.shellProfileId;

    // If the new Session is already the sole (re-seeded) pane, focus it.
    // Otherwise bind it into the active pane before its automatic start.
    if (
      layoutContainsSession(result.value.layout.root, created.id)
    ) {
      selectedSessionId.value = result.value.layout.activeSessionId;
      bumpPanes();
      await nextTick();
      fitAndResize();
      await confirmSelectedPaneReadable();
      await startTerminal(created.id);
      return;
    }

    await selectSession(created.id);
    if (selectedSessionId.value === created.id) {
      await startTerminal(created.id);
    }
  } catch (cause) {
    failContext(contextSessionId, {
      code: 'INTERNAL_ERROR',
      message: `Session create failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

async function closeSessionTab(sessionId: string): Promise<void> {
  if (paneIsRunning(sessionId) || paneIsBusy(sessionId)) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message:
        'Stop the session run before closing it. Closing does not stop a live process automatically.'
    });
    return;
  }
  if (
    sessionId === selectedSessionId.value &&
    !(await flushPromptBeforeContextChange('close Session'))
  ) {
    return;
  }

  try {
    const result = await window.wayterminal.session.close({ sessionId });
    if (!result.ok) {
      failSession(sessionId, {
        code: 'INTERNAL_ERROR',
        message: result.error.message
      });
      return;
    }

    paneRegistry.dispose(sessionId);
    sessionSummaries.value = sessionSummaries.value.filter(
      (item) => item.session.id !== sessionId
    );
    // Main is the authority for post-close layout (no Renderer re-derivation).
    setAuthoritativeLayout(result.value.layout);

    selectedSessionId.value =
      result.value.layout?.activeSessionId ??
      sessionSummaries.value[0]?.session.id ??
      null;
    if (selectedSessionId.value !== null) {
      const next = sessionSummaries.value.find(
        (item) => item.session.id === selectedSessionId.value
      );
      if (next !== undefined) {
        selectedShellProfileId.value = next.session.shellProfileId;
      }
      await nextTick();
      fitAndResize();
      await confirmSelectedPaneReadable();
    }
    bumpPanes();
  } catch (cause) {
    failSession(sessionId, {
      code: 'INTERNAL_ERROR',
      message: `Session close failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`
    });
  }
}

function focusTerminal(): void {
  void confirmSelectedPaneReadable();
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

      <div class="workspace-selector">
        <label class="workspace-picker">
          <span class="sr-only">Active Workspace</span>
          <select
            :value="workspace?.id ?? ''"
            :disabled="workspaceCatalog.length === 0"
            aria-label="Active Workspace"
            @change="
              openWorkspace(
                ($event.target as HTMLSelectElement).value
              )
            "
          >
            <!--
              Customizable select markup: an explicit light-DOM button so the
              closed state can be centered and styled with theme tokens. Vue's
              compiler still validates native button and span children against
              the classic select/option content models, so dynamic components
              render the same elements without tripping the nesting checks.
            -->
            <component
              :is="'button'"
              class="workspace-picker-button"
            >
              <selectedcontent />
            </component>
            <option
              v-if="workspaceCatalog.length === 0"
              value=""
            >
              No workspace
            </option>
            <option
              v-for="entry in workspaceCatalog"
              :key="entry.workspace.id"
              :value="entry.workspace.id"
            >
              <!--
                Customizable select explicitly allows rich option markup, but
                Vue's compiler still validates option children against the
                classic HTML content model and warns. Dynamic components
                render the same spans without tripping the nesting check.
              -->
              <component
                :is="'span'"
                class="workspace-option-name"
              >{{
                entry.workspace.name
              }}</component>
              <component
                :is="'span'"
                class="workspace-option-meta"
              >
                · {{ entry.workspace.cwd }}
                <template v-if="entry.activeRunCount > 0">
                  ({{ entry.activeRunCount }} run{{
                    entry.activeRunCount === 1 ? '' : 's'
                  }})
                </template>
                <template v-if="entry.rootHealth.state === 'unavailable'">
                  · root unavailable
                </template>
              </component>
            </option>
          </select>
          <PhCaretDown
            class="picker-caret"
            :size="13"
            weight="bold"
            aria-hidden="true"
          />
        </label>
        <button
          class="toolbar-button workspace-create-button"
          type="button"
          title="New Workspace"
          @click="beginCreateWorkspace"
        >
          <PhFolderPlus
            :size="15"
            weight="bold"
          />
          <span>New Workspace</span>
        </button>
        <button
          class="toolbar-button workspace-rename-button"
          type="button"
          title="Rename Workspace"
          aria-label="Rename Workspace"
          :disabled="workspace === null"
          @click="beginRenameWorkspace"
        >
          <PhPencilSimple
            :size="14"
            weight="regular"
          />
          <span class="sr-only">Rename Workspace</span>
        </button>
      </div>

      <p class="window-title">
        {{ terminalTitle }}
      </p>

      <nav
        class="window-actions"
        aria-label="Workspace panels"
      >
        <button
          v-if="canToggleTheme"
          class="icon-button"
          type="button"
          :title="
            theme === 'dark'
              ? 'Switch to light theme'
              : 'Switch to dark theme'
          "
          :aria-pressed="theme === 'dark'"
          :disabled="themeIsApplying"
          @click="toggleTheme"
        >
          <PhSun
            v-if="theme === 'dark'"
            :size="17"
            weight="regular"
          />
          <PhMoon
            v-else
            :size="17"
            weight="regular"
          />
          <span class="sr-only">Toggle color theme</span>
        </button>
        <button
          class="icon-button tabs-toggle"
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
          class="toolbar-button files-toggle"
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
          <span>SESSIONS</span>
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
                    failed: paneStatus(item.session.id) === 'failed',
                    unread: paneHasUnread(item.session.id)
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
            class="new-session-button"
            type="button"
            :disabled="
              rootUnavailable || !bootstrapReady || !shellProfilesReady
            "
            @click="createSessionTab"
          >
            <PhPlus
              :size="14"
              weight="bold"
            />
            <span>New session</span>
          </button>
        </div>

        <section
          class="roadmap"
          aria-labelledby="adapter-roadmap-heading"
        >
          <div class="section-label">
            <span id="adapter-roadmap-heading">AGENTS</span>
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

        <div class="sidebar-footer">
          <button
            class="icon-button subtle"
            type="button"
            title="Settings are outside this visual prototype"
            aria-label="Settings are outside this visual prototype"
            disabled
          >
            <PhGear
              :size="16"
              weight="regular"
            />
          </button>
          <button
            class="icon-button subtle"
            type="button"
            title="Hide terminal sessions"
            aria-label="Hide terminal sessions"
            @click="toggleTabs"
          >
            <PhSidebarSimple
              :size="16"
              weight="regular"
            />
          </button>
        </div>
      </aside>

      <section
        class="terminal-pane"
        aria-label="Terminal"
      >
        <div
          v-if="createWorkspaceOpen"
          class="workspace-dialog"
        >
          <h3>New Workspace</h3>
          <label>
            Name
            <input
              v-model="createWorkspaceName"
              type="text"
            >
          </label>
          <label>
            Root
            <input
              v-model="createWorkspaceRoot"
              type="text"
              readonly
            >
          </label>
          <div class="workspace-dialog-actions">
            <button
              class="toolbar-button"
              type="button"
              @click="createWorkspaceOpen = false"
            >
              Cancel
            </button>
            <button
              class="toolbar-button primary"
              type="button"
              :disabled="
                createWorkspaceName.trim().length === 0 ||
                  createWorkspaceRoot.trim().length === 0
              "
              @click="confirmCreateWorkspace"
            >
              Create
            </button>
          </div>
        </div>
        <div
          v-if="renameWorkspaceOpen"
          class="workspace-dialog"
        >
          <h3>Rename Workspace</h3>
          <label>
            Name
            <input
              v-model="renameWorkspaceName"
              type="text"
            >
          </label>
          <div class="workspace-dialog-actions">
            <button
              class="toolbar-button"
              type="button"
              @click="renameWorkspaceOpen = false"
            >
              Cancel
            </button>
            <button
              class="toolbar-button primary"
              type="button"
              :disabled="renameWorkspaceName.trim().length === 0"
              @click="confirmRenameWorkspace"
            >
              Save
            </button>
          </div>
        </div>
        <header class="terminal-heading">
          <div class="breadcrumb">
            <span class="working-directory">{{
              workspace?.cwd ?? 'No workspace'
            }}</span>
            <span
              v-if="rootUnavailable"
              class="root-warning"
              :title="rootUnavailableDetail ?? undefined"
            >
              Root unavailable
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
                <component
                  :is="'button'"
                  class="shell-picker-button"
                >
                  <selectedcontent />
                </component>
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
              <PhCaretDown
                class="picker-caret"
                :size="12"
                weight="bold"
                aria-hidden="true"
              />
            </label>
            <label class="shell-picker">
              <span class="sr-only">Pane palette</span>
              <select
                :value="selectedTerminalAppearance"
                :disabled="selectedPersistedSession === null"
                aria-label="Pane palette"
                title="Pin this Session's terminal palette. Agents that hardcode their own colours (Codex) stay legible when pinned to Dark."
                @change="onTerminalAppearanceChange"
              >
                <component
                  :is="'button'"
                  class="shell-picker-button"
                >
                  <selectedcontent />
                </component>
                <option
                  v-for="option in paletteOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
              </select>
              <PhCaretDown
                class="picker-caret"
                :size="12"
                weight="bold"
                aria-hidden="true"
              />
            </label>
            <span class="encoding">UTF-8 · xterm-256color</span>
          </div>
        </header>

        <div
          ref="surfaceHost"
          class="terminal-surface"
        >
          <div
            v-if="bootstrapReady && workspace === null"
            class="workspace-empty"
          >
            <h2>Create a Workspace</h2>
            <p>
              Choose a local project folder. New terminals start in that root
              without a manual
              <code>cd</code>.
            </p>
            <button
              class="toolbar-button primary"
              type="button"
              @click="beginCreateWorkspace"
            >
              New Workspace
            </button>
          </div>
          <LayoutTreeView
            v-else-if="workspaceLayout !== null"
            :layout="workspaceLayout"
            :active-session-id="selectedSessionId"
            @activate="selectSession"
            @set-ratio="onLayoutRatio"
            @ratio-commit="onLayoutRatioCommit"
            @host-ref="onHostRef"
            @invariant-error="onLayoutInvariant"
          />
          <div
            v-else
            class="terminal-empty"
          >
            <p>No sessions in this workspace.</p>
            <button
              class="text-button"
              type="button"
              :disabled="
                rootUnavailable ||
                  !bootstrapReady ||
                  !shellProfilesReady
              "
              @click="createSessionTab"
            >
              New session
            </button>
          </div>

          <div
            v-if="activeError"
            class="error-panel"
            role="alert"
          >
            <div>
              <p class="error-code">
                {{ activeError.code }}
              </p>
              <h2>
                {{
                  themeFailure === null
                    ? 'Shell could not continue'
                    : 'Theme could not synchronize'
                }}
              </h2>
              <p>{{ activeError.message }}</p>
            </div>
            <div class="error-actions">
              <button
                v-if="themeFailure !== null"
                type="button"
                :disabled="themeIsApplying"
                @click="dismissThemeFailure"
              >
                <PhX
                  :size="16"
                  weight="bold"
                />
                Dismiss
              </button>
              <button
                type="button"
                :disabled="themeIsApplying"
                @click="
                  themeFailure === null
                    ? restartTerminal()
                    : retryTheme()
                "
              >
                <PhArrowClockwise
                  :size="16"
                  weight="bold"
                />
                {{ themeFailure === null ? 'Retry' : 'Retry theme' }}
              </button>
            </div>
          </div>
        </div>

        <section
          v-show="promptComposerOpen"
          id="prompt-composer"
          class="prompt-composer"
          aria-label="Prompt Composer"
        >
          <div class="prompt-composer-heading">
            <label for="prompt-composer-input">
              Prompt
              <span>
                {{
                  selectedPersistedSession?.title ??
                    'No active Session'
                }}
              </span>
            </label>
            <div class="prompt-composer-meta">
              <span
                v-if="promptState.saving || promptState.sending"
                class="prompt-progress"
              >
                <PhSpinnerGap
                  class="spin"
                  :size="12"
                  weight="bold"
                />
                {{ promptState.sending ? 'Sending' : 'Saving' }}
              </span>
              <select
                v-if="promptState.history.length > 0"
                class="prompt-history"
                aria-label="Reuse a recent Prompt"
                value=""
                @change="reusePromptHistory"
              >
                <option
                  value=""
                  disabled
                >
                  Recent prompts
                </option>
                <option
                  v-for="entry in promptState.history"
                  :key="entry.submissionId"
                  :value="entry.submissionId"
                >
                  {{ promptHistoryLabel(entry) }}
                </option>
              </select>
            </div>
          </div>
          <div class="prompt-composer-body">
            <textarea
              id="prompt-composer-input"
              ref="promptComposerInput"
              :value="promptState.draft"
              :disabled="
                selectedSessionId === null ||
                  promptState.sessionId !== selectedSessionId ||
                  promptState.loading ||
                  promptState.sending
              "
              rows="3"
              placeholder="Write a multiline prompt… Enter adds a line; Ctrl+Enter sends."
              @input="onPromptInput"
              @keydown.ctrl.enter.prevent="sendPrompt"
            />
            <button
              class="prompt-send"
              type="button"
              :disabled="!canSendPrompt"
              @click="sendPrompt"
            >
              <PhPaperPlaneRight
                :size="15"
                weight="fill"
              />
              Send
            </button>
          </div>
          <p
            v-if="promptState.error"
            class="prompt-error"
            role="alert"
          >
            {{ promptState.error.message }}
          </p>
        </section>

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
            <span
              class="terminal-history-copy"
              :title="terminalHistoryHintDetail"
            >
              Ctrl+C copy/interrupt · Ctrl+V paste ·
              {{ terminalHistoryHint }}
            </span>
            <button
              class="text-button"
              type="button"
              title="Force the application to redraw this pane — repairs a spliced or stale Codex display"
              aria-label="Repaint pane"
              :disabled="!isRunning"
              @click="repaintSelectedPane"
            >
              <PhPaintBrushBroad
                :size="13"
                weight="bold"
              />
              Repaint
            </button>
            <button
              class="text-button prompt-toggle"
              type="button"
              :title="
                promptComposerOpen
                  ? 'Hide Prompt Composer'
                  : 'Show Prompt Composer'
              "
              aria-controls="prompt-composer"
              :aria-expanded="promptComposerOpen"
              @click="togglePromptComposer"
            >
              <PhPaperPlaneRight
                :size="13"
                weight="fill"
              />
              Prompt
              <PhCaretDown
                v-if="promptComposerOpen"
                :size="11"
                weight="bold"
              />
              <PhCaretUp
                v-else
                :size="11"
                weight="bold"
              />
            </button>
            <button
              class="text-button"
              type="button"
              title="Split horizontally"
              aria-label="Split horizontally"
              :disabled="
                rootUnavailable ||
                  !shellProfilesReady ||
                  workspaceLayout === null ||
                  selectedSessionId === null
              "
              @click="splitActivePane('horizontal')"
            >
              <PhSplitHorizontal
                :size="14"
                weight="bold"
              />
              Split H
            </button>
            <button
              class="text-button"
              type="button"
              title="Split vertically"
              aria-label="Split vertically"
              :disabled="
                rootUnavailable ||
                  !shellProfilesReady ||
                  workspaceLayout === null ||
                  selectedSessionId === null
              "
              @click="splitActivePane('vertical')"
            >
              <PhSplitVertical
                :size="14"
                weight="bold"
              />
              Split V
            </button>
            <button
              class="text-button close-pane-button"
              type="button"
              title="Close pane (keeps session)"
              aria-label="Close pane"
              :disabled="
                workspaceLayout === null ||
                  selectedSessionId === null ||
                  workspaceLayout.root.type === 'pane'
              "
              @click="closeActivePane"
            >
              Close pane
            </button>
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
              :disabled="rootUnavailable || !shellProfilesReady"
              @click="restartTerminal"
            >
              <PhArrowClockwise
                :size="14"
                weight="bold"
              />
              {{
                activeRunStatus === 'idle' ? 'Start' : 'Restart'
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
