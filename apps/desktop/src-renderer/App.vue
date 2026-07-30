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
  PhCircle,
  PhDotsSixVertical,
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
  PhPencilSimple,
  PhPlus,
  PhSidebar,
  PhSidebarSimple,
  PhSpinnerGap,
  PhSplitHorizontal,
  PhSplitVertical,
  PhSun,
  PhTerminalWindow,
  PhX
} from '@phosphor-icons/vue';
import '@xterm/xterm/css/xterm.css';

import GitChangesPanel from './components/GitChangesPanel.vue';
import GitDiffOverlay from './components/GitDiffOverlay.vue';
import LayoutTreeView from './components/LayoutTreeView.vue';
import { createAppTheme } from './composables/app-theme';
import { createGitWorkbenchController } from './composables/git-workbench-controller';
import { LayoutRatioPersistence } from './composables/layout-ratio-persistence';
import { PaneRepaintController } from './composables/pane-repaint';
import { SessionPaneRegistry } from './composables/session-pane-registry';
import { SessionTerminalIo } from './composables/session-terminal-io';
import { useAgentStatusStore } from './stores/agent-status-store';
import { useSessionInteractionStore } from './stores/session-interaction-store';
import type { InteractionWorkspaceCatalogSnapshot } from '../src-shared/interaction-contract';
import type {
  SessionDto,
  SessionSummaryDto,
  RunStatus,
  WorkspaceDto,
  WorkspaceSummaryDto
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
import type { WorkspaceFileEntry } from '../src-shared/workspace-files-contract';

interface VisibleWorkspaceFileEntry extends WorkspaceFileEntry {
  depth: number;
}

const showTabs = ref(true);
const showFiles = ref(true);
const rightRailTab = ref<'files' | 'changes'>('files');
const WORKSPACE_RAIL_MIN_WIDTH = 300;
const WORKSPACE_RAIL_DEFAULT_WIDTH = 420;
const WORKSPACE_RAIL_MAX_WIDTH = 520;
const workspaceRailWidth = ref(WORKSPACE_RAIL_DEFAULT_WIDTH);
const workspaceFrameStyle = computed<Record<string, string>>(() => ({
  '--workspace-rail-width': `${workspaceRailWidth.value}px`
}));
let workspaceRailResize:
  | {
      pointerId: number;
      startClientX: number;
      startWidth: number;
    }
  | null = null;
const gitWorkbench = createGitWorkbenchController(
  window.wayterminal.git
);
const fileQuery = ref('');
const expandedPaths = ref(new Set<string>());
const fileEntriesByDirectory = ref(
  new Map<string, WorkspaceFileEntry[]>()
);
const loadingDirectoryPaths = ref(new Set<string>());
const fileSidebarError = ref<{
  code: string;
  message: string;
  operation: 'list' | 'open';
} | null>(null);
let workspaceFilesGeneration = 0;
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
const sessionContextMenu = ref<{
  sessionId: string;
  left: number;
  top: number;
} | null>(null);
const sessionContextMenuElement = ref<HTMLElement | null>(null);
const closingSessionIds = new Set<string>();
/** Bumps when any pane lifecycle changes so computed status stays fresh. */
const paneTick = ref(0);
const paneRegistry = new SessionPaneRegistry();
const agentStatusStore = useAgentStatusStore();
const interactionStore = useSessionInteractionStore();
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
    const loadedEntries = new Map<string, WorkspaceFileEntry>();
    for (const entries of fileEntriesByDirectory.value.values()) {
      for (const entry of entries) {
        loadedEntries.set(entry.relativePath, entry);
      }
    }
    return [...loadedEntries.values()]
      .filter((entry) =>
        entry.relativePath.toLocaleLowerCase().includes(query)
      )
      .map((entry): VisibleWorkspaceFileEntry => ({
        ...entry,
        depth: entry.relativePath.split('/').length - 1
      }))
      .sort((left, right) =>
        left.relativePath.localeCompare(right.relativePath)
      );
  }

  const visible: VisibleWorkspaceFileEntry[] = [];
  const appendDirectory = (relativePath: string, depth: number): void => {
    const entries = fileEntriesByDirectory.value.get(relativePath) ?? [];
    for (const entry of entries) {
      visible.push({ ...entry, depth });
      if (
        entry.kind === 'directory' &&
        expandedPaths.value.has(entry.relativePath)
      ) {
        appendDirectory(entry.relativePath, depth + 1);
      }
    }
  };
  appendDirectory('', 0);
  return visible;
});

watch(
  () => workspace.value?.id ?? null,
  (workspaceId) => {
    void resetWorkspaceFiles(workspaceId);
    gitWorkbench.setWorkspace(workspaceId);
    if (
      workspaceId !== null &&
      showFiles.value &&
      rightRailTab.value === 'changes'
    ) {
      void gitWorkbench.open();
    }
  }
);

let resizeObserver: ResizeObserver | null = null;
let resizeFrame: number | null = null;
const surfaceHost = ref<HTMLElement | null>(null);

onMounted(async () => {
  window.addEventListener('focus', onRendererFocus);
  window.addEventListener('pointerdown', onGlobalPointerDown);
  window.addEventListener('keydown', onGlobalKeyDown);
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

  // Workspaces persist, Sessions do not. Startup cleanup leaves the Active
  // Workspace empty, so mount one Shell 1 pane and start it only after xterm
  // and shell-profile prerequisites are ready.
  const bootstrapped = await bootstrapWorkspace();
  if (bootstrapped) {
    const profilesReady = await loadShellProfiles();
    await nextTick();
    if (
      profilesReady &&
      workspace.value !== null &&
      sessionSummaries.value.length === 0
    ) {
      await createSessionTab();
    } else {
      await confirmSelectedPaneReadable();
    }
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
  window.removeEventListener('pointerdown', onGlobalPointerDown);
  window.removeEventListener('keydown', onGlobalKeyDown);
  document.removeEventListener(
    'visibilitychange',
    onRendererVisibilityChange
  );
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
  if (
    selectedSessionId.value === null ||
    gitWorkbench.state.value.review !== null
  ) {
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
    if (sessionSummaries.value.length === 0) {
      await createSessionTab();
    } else {
      fitAndResize();
      await confirmSelectedPaneReadable();
    }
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
    if (selectedSessionId.value !== null) {
      await startTerminal(selectedSessionId.value);
    }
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
      focusSelectedPane();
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

async function splitSessionPane(
  targetSessionId: string,
  direction: SplitDirection
): Promise<void> {
  if (
    !bootstrapReady.value ||
    workspace.value === null ||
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
  if (!layoutContainsSession(workspaceLayout.value.root, targetSessionId)) {
    await selectSession(targetSessionId);
    if (
      selectedSessionId.value !== targetSessionId ||
      workspaceLayout.value === null ||
      !layoutContainsSession(workspaceLayout.value.root, targetSessionId)
    ) {
      return;
    }
  }

  const target = sessionSummaries.value.find(
    (item) => item.session.id === targetSessionId
  );
  if (target === undefined) {
    failSession(targetSessionId, {
      code: 'INTERNAL_ERROR',
      message: `Cannot split unknown Session ${targetSessionId}`
    });
    return;
  }
  try {
    const result = await window.wayterminal.layout.splitCreate({
      targetSessionId,
      direction,
      title: nextShellTitle(),
      shellProfileId: target.session.shellProfileId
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
 * Bounces one pane's PTY geometry by one row and back so a
 * differentially repainting TUI reflows from its own state — the deliberate
 * repair for upstream inline-TUI rendering defects. Only a live Run has
 * anything to repaint; the xterm grid, layout, and `lastDimensions` never move.
 */
function repaintSessionPane(sessionId: string): void {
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
  // Do not stop other Sessions — multiple Runs may stay live.
  const contextSessionId = selectedSessionId.value;
  try {
    const result = await window.wayterminal.session.create({
      workspaceId: workspace.value.id,
      title: nextShellTitle(),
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
  if (closingSessionIds.has(sessionId)) {
    return;
  }
  closingSessionIds.add(sessionId);
  const trackedRunId = interactionStore.bySessionId(sessionId)?.latestRun?.id;
  const pane = paneRegistry.get(sessionId);
  if (pane?.status === 'running' && pane.run !== null) {
    paneRegistry.markStopping(sessionId);
    bumpPanes();
  }
  try {
    const result = await window.wayterminal.session.close({ sessionId });
    if (!result.ok) {
      failSession(sessionId, {
        code: mapTerminalErrorCode(result.error.code),
        message: result.error.message
      });
      return;
    }

    paneRegistry.dispose(sessionId);
    if (trackedRunId !== undefined) {
      releaseLiveRun(trackedRunId);
    }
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
  } finally {
    closingSessionIds.delete(sessionId);
  }
}

function nextShellTitle(): string {
  const used = new Set<number>();
  for (const summary of sessionSummaries.value) {
    const match = /^Shell (\d+)$/.exec(summary.session.title);
    if (match !== null) {
      used.add(Number(match[1]));
    }
  }
  let index = 1;
  while (used.has(index)) {
    index += 1;
  }
  return `Shell ${index}`;
}

function canSplitSession(sessionId: string): boolean {
  return (
    bootstrapReady.value &&
    workspace.value !== null &&
    workspaceLayout.value !== null &&
    !rootUnavailable.value &&
    shellProfilesReady.value &&
    sessionSummaries.value.some((item) => item.session.id === sessionId)
  );
}

function canRepaintSession(sessionId: string): boolean {
  void paneTick.value;
  const pane = paneRegistry.get(sessionId);
  return (
    pane?.status === 'running' &&
    pane.run !== null &&
    pane.terminal.rows >= 3
  );
}

function openSessionContextMenu(
  event: MouseEvent,
  sessionId: string
): void {
  event.preventDefault();
  event.stopPropagation();
  showSessionContextMenu(sessionId, event.clientX, event.clientY);
}

function onSessionRowKeydown(
  event: KeyboardEvent,
  sessionId: string
): void {
  if (
    event.key !== 'ContextMenu' &&
    !(event.shiftKey && event.key === 'F10')
  ) {
    return;
  }
  event.preventDefault();
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) {
    throw new Error('Session context-menu key event has no element target');
  }
  const bounds = target.getBoundingClientRect();
  showSessionContextMenu(sessionId, bounds.right - 8, bounds.top + 28);
}

function showSessionContextMenu(
  sessionId: string,
  clientX: number,
  clientY: number
): void {
  const menuWidth = 206;
  const menuHeight = 188;
  sessionContextMenu.value = {
    sessionId,
    left: Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8)),
    top: Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8))
  };
  void nextTick(() => {
    sessionContextMenuElement.value
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus();
  });
}

function dismissSessionContextMenu(): void {
  sessionContextMenu.value = null;
}

function onGlobalPointerDown(event: PointerEvent): void {
  if (sessionContextMenu.value === null) {
    return;
  }
  const target = event.target;
  if (
    target instanceof Node &&
    sessionContextMenuElement.value?.contains(target)
  ) {
    return;
  }
  dismissSessionContextMenu();
}

function onGlobalKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    dismissSessionContextMenu();
  }
}

async function splitFromSessionContextMenu(
  direction: SplitDirection
): Promise<void> {
  const target = sessionContextMenu.value;
  if (target === null) {
    return;
  }
  dismissSessionContextMenu();
  await splitSessionPane(target.sessionId, direction);
}

function repaintFromSessionContextMenu(): void {
  const target = sessionContextMenu.value;
  if (target === null) {
    return;
  }
  dismissSessionContextMenu();
  repaintSessionPane(target.sessionId);
}

async function closeFromSessionContextMenu(): Promise<void> {
  const target = sessionContextMenu.value;
  if (target === null) {
    return;
  }
  dismissSessionContextMenu();
  await closeSessionTab(target.sessionId);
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
  if (
    showFiles.value &&
    rightRailTab.value === 'changes'
  ) {
    void gitWorkbench.open();
  }
  refitAfterLayoutChange();
}

function startWorkspaceRailResize(event: PointerEvent): void {
  if (event.button !== 0) {
    return;
  }
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) {
    throw new Error('Workspace rail resize has no element target');
  }
  workspaceRailResize = {
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startWidth: workspaceRailWidth.value
  };
  target.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function continueWorkspaceRailResize(event: PointerEvent): void {
  const resize = workspaceRailResize;
  if (resize === null || resize.pointerId !== event.pointerId) {
    return;
  }
  workspaceRailWidth.value = clampWorkspaceRailWidth(
    resize.startWidth + resize.startClientX - event.clientX
  );
}

function finishWorkspaceRailResize(event: PointerEvent): void {
  const resize = workspaceRailResize;
  if (resize === null || resize.pointerId !== event.pointerId) {
    return;
  }
  workspaceRailResize = null;
  const target = event.currentTarget;
  if (
    target instanceof HTMLElement &&
    target.hasPointerCapture(event.pointerId)
  ) {
    target.releasePointerCapture(event.pointerId);
  }
}

function resizeWorkspaceRailWithKeyboard(event: KeyboardEvent): void {
  const step = event.shiftKey ? 40 : 20;
  let nextWidth: number;
  switch (event.key) {
    case 'ArrowLeft':
      nextWidth = workspaceRailWidth.value + step;
      break;
    case 'ArrowRight':
      nextWidth = workspaceRailWidth.value - step;
      break;
    case 'Home':
      nextWidth = WORKSPACE_RAIL_MIN_WIDTH;
      break;
    case 'End':
      nextWidth = WORKSPACE_RAIL_MAX_WIDTH;
      break;
    default:
      return;
  }
  event.preventDefault();
  workspaceRailWidth.value = clampWorkspaceRailWidth(nextWidth);
}

function clampWorkspaceRailWidth(width: number): number {
  return Math.min(
    WORKSPACE_RAIL_MAX_WIDTH,
    Math.max(WORKSPACE_RAIL_MIN_WIDTH, Math.round(width))
  );
}

function selectRightRailTab(tab: 'files' | 'changes'): void {
  if (rightRailTab.value === tab) {
    return;
  }
  rightRailTab.value = tab;
  if (tab === 'changes') {
    void gitWorkbench.open();
  }
}

function refitAfterLayoutChange(): void {
  void nextTick(() => {
    fitAndResize();
    focusSelectedPane();
  });
}

async function resetWorkspaceFiles(
  workspaceId: string | null
): Promise<void> {
  const generation = ++workspaceFilesGeneration;
  fileQuery.value = '';
  expandedPaths.value = new Set();
  fileEntriesByDirectory.value = new Map();
  loadingDirectoryPaths.value = new Set();
  fileSidebarError.value = null;
  if (workspaceId === null) {
    return;
  }
  await loadWorkspaceDirectory(workspaceId, '', generation);
}

async function loadWorkspaceDirectory(
  workspaceId: string,
  relativePath: string,
  generation = workspaceFilesGeneration
): Promise<boolean> {
  if (fileEntriesByDirectory.value.has(relativePath)) {
    return true;
  }
  if (loadingDirectoryPaths.value.has(relativePath)) {
    return false;
  }
  setDirectoryLoading(relativePath, true);
  try {
    const result = await window.wayterminal.files.listDirectory({
      workspaceId,
      relativePath
    });
    if (
      generation !== workspaceFilesGeneration ||
      workspace.value?.id !== workspaceId
    ) {
      return false;
    }
    if (!result.ok) {
      fileSidebarError.value = {
        ...result.error,
        operation: 'list'
      };
      return false;
    }
    const nextDirectories = new Map(fileEntriesByDirectory.value);
    nextDirectories.set(relativePath, result.value.entries);
    fileEntriesByDirectory.value = nextDirectories;
    fileSidebarError.value = null;
    return true;
  } catch (cause) {
    if (
      generation === workspaceFilesGeneration &&
      workspace.value?.id === workspaceId
    ) {
      fileSidebarError.value = {
        code: 'INTERNAL_ERROR',
        message: `Workspace files request failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        operation: 'list'
      };
    }
    return false;
  } finally {
    if (generation === workspaceFilesGeneration) {
      setDirectoryLoading(relativePath, false);
    }
  }
}

function setDirectoryLoading(relativePath: string, loading: boolean): void {
  const nextLoading = new Set(loadingDirectoryPaths.value);
  if (loading) {
    nextLoading.add(relativePath);
  } else {
    nextLoading.delete(relativePath);
  }
  loadingDirectoryPaths.value = nextLoading;
}

async function toggleFolder(
  entry: VisibleWorkspaceFileEntry
): Promise<void> {
  const path = entry.relativePath;
  const nextPaths = new Set(expandedPaths.value);
  if (nextPaths.has(path)) {
    nextPaths.delete(path);
    expandedPaths.value = nextPaths;
    return;
  }
  const workspaceId = workspace.value?.id;
  if (workspaceId === undefined) {
    return;
  }
  if (!(await loadWorkspaceDirectory(workspaceId, path))) {
    return;
  }
  nextPaths.add(path);
  expandedPaths.value = nextPaths;
}

function selectWorkspaceFileEntry(
  entry: VisibleWorkspaceFileEntry
): void {
  void gitWorkbench.followWorkspaceFile(entry.relativePath);
  if (entry.kind === 'directory') {
    void toggleFolder(entry);
  }
}

function isFolderOpen(entry: VisibleWorkspaceFileEntry): boolean {
  return (
    fileQuery.value.trim().length > 0 ||
    expandedPaths.value.has(entry.relativePath)
  );
}

function isDirectoryLoading(relativePath: string): boolean {
  return loadingDirectoryPaths.value.has(relativePath);
}

async function openWorkspaceFile(
  entry: VisibleWorkspaceFileEntry
): Promise<void> {
  const workspaceId = workspace.value?.id;
  if (workspaceId === undefined || entry.kind !== 'file') {
    return;
  }
  try {
    const result = await window.wayterminal.files.openFile({
      workspaceId,
      relativePath: entry.relativePath
    });
    if (!result.ok) {
      fileSidebarError.value = {
        ...result.error,
        operation: 'open'
      };
      return;
    }
    fileSidebarError.value = null;
  } catch (cause) {
    fileSidebarError.value = {
      code: 'INTERNAL_ERROR',
      message: `Workspace file open failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      operation: 'open'
    };
  }
}

function retryWorkspaceFiles(): void {
  void resetWorkspaceFiles(workspace.value?.id ?? null);
}

function handleFileSidebarErrorAction(): void {
  if (fileSidebarError.value?.operation === 'list') {
    retryWorkspaceFiles();
    return;
  }
  fileSidebarError.value = null;
}

function iconForEntry(entry: VisibleWorkspaceFileEntry): Component {
  if (entry.kind === 'directory') {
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
          class="icon-button files-toggle"
          :class="{ selected: showFiles }"
          type="button"
          title="Toggle Workspace rail"
          :aria-pressed="showFiles"
          @click="toggleFiles"
        >
          <PhSidebarSimple
            class="right-rail-toggle-icon"
            :size="17"
            weight="regular"
          />
          <span class="sr-only">Toggle Workspace rail</span>
        </button>
      </nav>
    </header>

    <div
      class="workspace-frame"
      :class="{
        'tabs-hidden': !showTabs,
        'files-hidden': !showFiles
      }"
      :style="workspaceFrameStyle"
    >
      <aside
        v-if="showTabs"
        class="session-sidebar"
        aria-label="Workspace and terminal sessions"
      >
        <div class="panel-heading">
          <span>WORKSPACE</span>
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

        <section class="sidebar-workspace">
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
                <component
                  :is="'span'"
                  class="workspace-option-name"
                >{{ entry.workspace.name }}</component>
                <component
                  :is="'span'"
                  class="workspace-option-meta"
                >
                  · {{ entry.workspace.cwd }}
                  <template v-if="entry.activeRunCount > 0">
                    · {{ entry.activeRunCount }} live
                  </template>
                  <template v-if="entry.rootHealth.state === 'unavailable'">
                    · unavailable
                  </template>
                </component>
              </option>
            </select>
            <PhCaretDown
              class="picker-caret"
              :size="12"
              weight="bold"
              aria-hidden="true"
            />
          </label>
          <div class="workspace-sidebar-actions">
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
              class="icon-button workspace-rename-button"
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
            </button>
          </div>
        </section>

        <div class="section-label sessions-heading">
          <span>SESSIONS</span>
          <span>{{ sessionSummaries.length }}</span>
        </div>

        <div class="session-list">
          <div
            v-for="item in sessionSummaries"
            :key="item.session.id"
            class="session-row"
            :class="{
              active: item.session.id === selectedSessionId
            }"
            @contextmenu="openSessionContextMenu($event, item.session.id)"
          >
            <button
              class="session-row-main"
              type="button"
              title="Select session · right-click for pane actions"
              aria-haspopup="menu"
              @click="selectSession(item.session.id)"
              @keydown="onSessionRowKeydown($event, item.session.id)"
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
              title="Close session and clean up its process"
              aria-label="Close session and clean up its process"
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
                v-if="themeFailure !== null"
                type="button"
                :disabled="themeIsApplying"
                @click="retryTheme"
              >
                <PhArrowClockwise
                  :size="16"
                  weight="bold"
                />
                Retry theme
              </button>
              <button
                v-else-if="selectedSessionId !== null"
                type="button"
                @click="closeSessionTab(selectedSessionId)"
              >
                <PhX
                  :size="16"
                  weight="bold"
                />
                Close session
              </button>
            </div>
          </div>
        </div>
      </section>

      <div
        v-if="showFiles"
        class="workspace-rail-resizer"
        role="separator"
        tabindex="0"
        aria-label="Resize Workspace rail"
        aria-orientation="vertical"
        :aria-valuemin="WORKSPACE_RAIL_MIN_WIDTH"
        :aria-valuemax="WORKSPACE_RAIL_MAX_WIDTH"
        :aria-valuenow="workspaceRailWidth"
        title="Drag to resize Workspace rail"
        @pointerdown="startWorkspaceRailResize"
        @pointermove="continueWorkspaceRailResize"
        @pointerup="finishWorkspaceRailResize"
        @pointercancel="finishWorkspaceRailResize"
        @lostpointercapture="finishWorkspaceRailResize"
        @keydown="resizeWorkspaceRailWithKeyboard"
      >
        <PhDotsSixVertical
          :size="17"
          weight="bold"
          aria-hidden="true"
        />
      </div>

      <aside
        v-if="showFiles"
        class="file-sidebar"
        :aria-label="
          rightRailTab === 'files'
            ? 'Active Workspace files'
            : 'Active Workspace changes'
        "
      >
        <div class="panel-heading right-rail-heading">
          <div
            class="right-rail-tabs"
            role="tablist"
            aria-label="Workspace rail"
          >
            <button
              class="right-rail-tab"
              :class="{ active: rightRailTab === 'files' }"
              type="button"
              role="tab"
              :aria-selected="rightRailTab === 'files'"
              @click="selectRightRailTab('files')"
            >
              FILES
            </button>
            <button
              class="right-rail-tab"
              :class="{ active: rightRailTab === 'changes' }"
              type="button"
              role="tab"
              :aria-selected="rightRailTab === 'changes'"
              @click="selectRightRailTab('changes')"
            >
              CHANGES
            </button>
          </div>
        </div>

        <template v-if="rightRailTab === 'files'">
          <label class="file-search">
            <span class="sr-only">Filter loaded Workspace files</span>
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
            aria-label="Active Workspace file tree"
          >
            <div
              v-if="fileSidebarError !== null"
              class="file-sidebar-error"
              role="alert"
            >
              <strong>{{ fileSidebarError.code }}</strong>
              <span>{{ fileSidebarError.message }}</span>
              <button
                type="button"
                @click="handleFileSidebarErrorAction"
              >
                {{ fileSidebarError.operation === 'list' ? 'Retry' : 'Dismiss' }}
              </button>
            </div>
            <template
              v-for="entry in visibleProjectEntries"
              :key="entry.relativePath"
            >
              <button
                v-if="entry.kind === 'directory'"
                class="tree-row folder-row"
                type="button"
                role="treeitem"
                :aria-expanded="isFolderOpen(entry)"
                :disabled="isDirectoryLoading(entry.relativePath)"
                :style="{ paddingLeft: `${10 + entry.depth * 14}px` }"
                :title="entry.relativePath"
                @click="selectWorkspaceFileEntry(entry)"
              >
                <PhSpinnerGap
                  v-if="isDirectoryLoading(entry.relativePath)"
                  class="tree-caret spin"
                  :size="12"
                  weight="bold"
                />
                <component
                  :is="isFolderOpen(entry) ? PhCaretDown : PhCaretRight"
                  v-else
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
              <button
                v-else
                class="tree-row file-row"
                type="button"
                role="treeitem"
                :style="{ paddingLeft: `${25 + entry.depth * 14}px` }"
                :title="`${entry.relativePath} · double-click to open with the default application`"
                @click="selectWorkspaceFileEntry(entry)"
                @dblclick.prevent="openWorkspaceFile(entry)"
                @keydown.enter="openWorkspaceFile(entry)"
              >
                <component
                  :is="iconForEntry(entry)"
                  :size="16"
                  weight="regular"
                />
                <span>{{ entry.name }}</span>
              </button>
            </template>

            <p
              v-if="
                fileSidebarError === null &&
                  !isDirectoryLoading('') &&
                  visibleProjectEntries.length === 0
              "
              class="empty-tree"
            >
              {{ fileQuery.trim().length > 0 ? 'No matching files' : 'Folder is empty' }}
            </p>
            <p
              v-if="isDirectoryLoading('')"
              class="empty-tree"
            >
              Loading Workspace files…
            </p>
          </div>

          <p
            class="snapshot-note"
            :title="workspace?.cwd ?? 'No active Workspace'"
          >
            {{ workspace?.cwd ?? 'No active Workspace' }}
          </p>
        </template>
        <GitChangesPanel
          v-else
          :controller="gitWorkbench"
        />
      </aside>
    </div>

    <GitDiffOverlay :controller="gitWorkbench" />

    <Teleport to="body">
      <div
        v-if="sessionContextMenu !== null"
        ref="sessionContextMenuElement"
        class="session-context-menu"
        role="menu"
        aria-label="Session pane actions"
        :style="{
          left: `${sessionContextMenu.left}px`,
          top: `${sessionContextMenu.top}px`
        }"
        @contextmenu.prevent
      >
        <button
          type="button"
          role="menuitem"
          :disabled="!canSplitSession(sessionContextMenu.sessionId)"
          @click="splitFromSessionContextMenu('horizontal')"
        >
          <PhSplitHorizontal
            :size="15"
            weight="bold"
          />
          <span>Split H</span>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canSplitSession(sessionContextMenu.sessionId)"
          @click="splitFromSessionContextMenu('vertical')"
        >
          <PhSplitVertical
            :size="15"
            weight="bold"
          />
          <span>Split V</span>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!canRepaintSession(sessionContextMenu.sessionId)"
          @click="repaintFromSessionContextMenu"
        >
          <PhPaintBrushBroad
            :size="15"
            weight="bold"
          />
          <span>Repaint</span>
        </button>
        <div
          class="session-context-separator"
          role="separator"
        />
        <button
          class="danger"
          type="button"
          role="menuitem"
          @click="closeFromSessionContextMenu"
        >
          <PhX
            :size="15"
            weight="bold"
          />
          <span>Close session</span>
        </button>
      </div>
    </Teleport>
  </main>
</template>
