<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  PhArrowClockwise,
  PhCaretDown,
  PhCaretRight,
  PhFileText,
  PhGitBranch,
  PhGitDiff,
  PhMagnifyingGlass,
  PhSpinnerGap,
  PhWarning,
  PhX
} from '@phosphor-icons/vue';

import type { GitWorkbenchController } from '../composables/git-workbench-controller';
import {
  gitChangeKindMarker,
  gitChangeMatchesFilter,
  presentGitChangePath
} from '../git/git-change-presentation';
import type {
  ChangeEntry,
  StagingGroup
} from '../../src-shared/git-workbench-contract';

const props = defineProps<{
  controller: GitWorkbenchController;
}>();

const state = props.controller.state;
const changeFilter = ref('');
const collapsedGroups = ref<Set<StagingGroup>>(
  new Set(['untracked', 'staged'])
);
let collapsedGroupsBeforeFilter: Set<StagingGroup> | null = null;
const groups: ReadonlyArray<{
  id: StagingGroup;
  label: string;
}> = [
  { id: 'untracked', label: 'UNTRACKED' },
  { id: 'unstaged', label: 'UNSTAGED' },
  { id: 'staged', label: 'STAGED · COMMIT SET' }
];

const allEntriesByGroup = computed(
  (): Record<StagingGroup, ChangeEntry[]> => ({
    untracked: state.value.entries.filter(
      (entry) => entry.group === 'untracked'
    ),
    unstaged: state.value.entries.filter(
      (entry) => entry.group === 'unstaged'
    ),
    staged: state.value.entries.filter(
      (entry) => entry.group === 'staged'
    )
  })
);
const visibleEntriesByGroup = computed(
  (): Record<StagingGroup, ChangeEntry[]> => ({
    untracked: allEntriesByGroup.value.untracked.filter((entry) =>
      gitChangeMatchesFilter(entry, changeFilter.value)
    ),
    unstaged: allEntriesByGroup.value.unstaged.filter((entry) =>
      gitChangeMatchesFilter(entry, changeFilter.value)
    ),
    staged: allEntriesByGroup.value.staged.filter((entry) =>
      gitChangeMatchesFilter(entry, changeFilter.value)
    )
  })
);
const visibleEntryCount = computed(
  () =>
    visibleEntriesByGroup.value.untracked.length +
    visibleEntriesByGroup.value.unstaged.length +
    visibleEntriesByGroup.value.staged.length
);
const stageSelectionCount = computed(
  () =>
    state.value.selection.untracked.length +
    state.value.selection.unstaged.length
);
const unstageSelectionCount = computed(
  () => state.value.selection.staged.length
);
const commitSet = computed(() => allEntriesByGroup.value.staged);
const panelError = computed(() =>
  state.value.review === null ? state.value.error : null
);
const busy = computed(
  () =>
    state.value.loadingRepositories ||
    state.value.loadingStatus ||
    state.value.mutating
);

watch(
  () =>
    `${state.value.workspaceId ?? ''}:${state.value.selectedRepoPath ?? ''}`,
  () => {
    collapsedGroupsBeforeFilter = null;
    changeFilter.value = '';
    collapsedGroups.value = new Set(['untracked', 'staged']);
  }
);

watch(changeFilter, (next, previous) => {
  const nextActive = next.trim().length > 0;
  const previousActive = previous.trim().length > 0;
  if (nextActive && !previousActive) {
    collapsedGroupsBeforeFilter = new Set(collapsedGroups.value);
    collapsedGroups.value = new Set();
    return;
  }
  if (!nextActive && previousActive) {
    if (collapsedGroupsBeforeFilter !== null) {
      collapsedGroups.value = collapsedGroupsBeforeFilter;
    }
    collapsedGroupsBeforeFilter = null;
  }
});

function selectRepository(event: Event): void {
  const repoPath = (event.target as HTMLSelectElement).value;
  void props.controller.selectRepository(repoPath);
}

function setSelected(entry: ChangeEntry, event: Event): void {
  props.controller.setEntrySelected(
    entry,
    (event.target as HTMLInputElement).checked
  );
}

function retryPanelRequest(): void {
  void props.controller.open();
}

function updateCommitMessage(event: Event): void {
  props.controller.setCommitMessage(
    (event.target as HTMLTextAreaElement).value
  );
}

function isGroupVisible(group: StagingGroup): boolean {
  return (
    changeFilter.value.trim().length === 0 ||
    visibleEntriesByGroup.value[group].length > 0
  );
}

function isGroupExpanded(group: StagingGroup): boolean {
  return !collapsedGroups.value.has(group);
}

function toggleGroup(group: StagingGroup): void {
  const next = new Set(collapsedGroups.value);
  if (next.has(group)) {
    next.delete(group);
  } else {
    next.add(group);
  }
  collapsedGroups.value = next;
}

function groupCount(group: StagingGroup): string {
  const visible = visibleEntriesByGroup.value[group].length;
  const total = allEntriesByGroup.value[group].length;
  return changeFilter.value.trim().length > 0
    ? `${visible} / ${total}`
    : String(total);
}
</script>

<template>
  <section
    class="git-changes-panel"
    aria-label="Git changes"
  >
    <div class="git-repository-controls">
      <label class="git-repository-picker">
        <span class="sr-only">Workspace Repository</span>
        <select
          :value="state.selectedRepoPath ?? '__none__'"
          :disabled="
            state.repositories.length === 0 ||
              state.loadingRepositories ||
              state.mutating
          "
          aria-label="Workspace Repository"
          @change="selectRepository"
        >
          <option
            v-if="state.repositories.length === 0"
            value="__none__"
          >
            No repository
          </option>
          <option
            v-for="repository in state.repositories"
            :key="repository.repoPath"
            :value="repository.repoPath"
          >
            {{ repository.name }}
            {{ repository.repoPath === '' ? ' · Workspace Root' : '' }}
          </option>
        </select>
        <PhCaretDown
          class="git-picker-caret"
          :size="12"
          weight="bold"
          aria-hidden="true"
        />
      </label>

      <div class="git-status-toolbar">
        <span
          class="git-branch"
          :title="state.branch ?? 'Detached HEAD or no status loaded'"
        >
          <PhGitBranch
            :size="14"
            weight="regular"
          />
          <span>{{ state.branch ?? 'Detached HEAD' }}</span>
        </span>
        <button
          class="git-review-button"
          type="button"
          :disabled="busy || state.entries.length === 0"
          @click="controller.openReview()"
        >
          <PhGitDiff
            :size="13"
            weight="bold"
          />
          Review {{ state.entries.length || '' }}
        </button>
        <button
          class="git-icon-button"
          type="button"
          title="Refresh repositories and changes"
          aria-label="Refresh repositories and changes"
          :disabled="busy || state.workspaceId === null"
          @click="controller.open"
        >
          <PhSpinnerGap
            v-if="state.loadingRepositories || state.loadingStatus"
            class="spin"
            :size="14"
            weight="bold"
          />
          <PhArrowClockwise
            v-else
            :size="14"
            weight="bold"
          />
        </button>
      </div>
    </div>

    <label
      v-if="state.selectedRepoPath !== null"
      class="git-change-filter"
    >
      <span class="sr-only">Filter changed files</span>
      <PhMagnifyingGlass
        :size="16"
        weight="regular"
      />
      <input
        v-model="changeFilter"
        type="search"
        placeholder="Filter changed files"
        autocomplete="off"
      >
    </label>

    <div
      v-if="panelError !== null"
      class="git-panel-error"
      role="alert"
    >
      <PhWarning
        :size="17"
        weight="fill"
      />
      <div>
        <strong>{{ panelError.code }}</strong>
        <p>{{ panelError.message }}</p>
      </div>
      <div class="git-error-actions">
        <button
          v-if="
            panelError.operation === 'repositories' ||
              panelError.operation === 'status'
          "
          type="button"
          @click="retryPanelRequest"
        >
          Retry
        </button>
        <button
          type="button"
          @click="controller.clearError"
        >
          Dismiss
        </button>
      </div>
    </div>

    <div
      v-if="
        state.workspaceId !== null &&
          state.repositories.length > 0
      "
      class="git-change-scroll"
    >
      <p
        v-if="changeFilter.trim().length > 0 && visibleEntryCount === 0"
        class="git-filter-empty"
      >
        No changed files match “{{ changeFilter.trim() }}”
      </p>
      <section
        v-for="group in groups"
        v-show="isGroupVisible(group.id)"
        :key="group.id"
        class="git-change-group"
        :aria-label="group.label"
      >
        <header>
          <button
            class="git-change-group-toggle"
            type="button"
            :aria-expanded="isGroupExpanded(group.id)"
            @click="toggleGroup(group.id)"
          >
            <component
              :is="isGroupExpanded(group.id) ? PhCaretDown : PhCaretRight"
              :size="13"
              weight="bold"
            />
            <span>{{ group.label }}</span>
          </button>
          <span class="git-change-group-count">
            {{ groupCount(group.id) }}
          </span>
        </header>
        <div
          v-if="
            isGroupExpanded(group.id) &&
              visibleEntriesByGroup[group.id].length > 0
          "
          class="git-change-list"
        >
          <div
            v-for="entry in visibleEntriesByGroup[group.id]"
            :key="`${entry.group}:${entry.path}`"
            class="git-change-row"
          >
            <label class="git-change-checkbox">
              <input
                type="checkbox"
                :checked="
                  state.selection[entry.group].includes(entry.path)
                "
                :disabled="busy"
                @change="setSelected(entry, $event)"
              >
              <span class="sr-only">
                Select {{ entry.path }} for
                {{ entry.group === 'staged' ? 'unstage' : 'stage' }}
              </span>
            </label>
            <button
              class="git-change-file"
              type="button"
              :title="`Open ${entry.group} diff for ${entry.path}`"
              :disabled="state.mutating"
              @click="controller.openReview(entry)"
            >
              <PhFileText
                :size="15"
                weight="regular"
              />
              <span class="git-change-copy">
                <strong>{{ presentGitChangePath(entry.path).name }}</strong>
                <small :title="entry.path">
                  {{ presentGitChangePath(entry.path).directory }}
                </small>
              </span>
              <span
                class="git-change-kind"
                :class="entry.changeKind"
                :title="entry.changeKind"
              >
                {{ gitChangeKindMarker(entry.changeKind) }}
              </span>
              <span
                class="git-diff-affordance"
                aria-hidden="true"
              >
                <PhGitDiff
                  :size="15"
                  weight="regular"
                />
              </span>
            </button>
          </div>
        </div>
        <p
          v-else-if="
            isGroupExpanded(group.id) &&
              changeFilter.trim().length === 0
          "
          class="git-group-empty"
        >
          No {{ group.id }} files
        </p>
      </section>
    </div>

    <div
      v-else-if="
        state.workspaceId !== null &&
          !state.loadingRepositories &&
          panelError === null
      "
      class="git-empty-state"
    >
      <PhGitBranch
        :size="24"
        weight="regular"
      />
      <p>Open CHANGES to discover repositories in this Workspace.</p>
    </div>

    <footer
      v-if="state.selectedRepoPath !== null"
      class="git-change-actions"
    >
      <div class="git-stage-actions">
        <button
          type="button"
          :disabled="stageSelectionCount === 0 || busy"
          @click="controller.stageSelected"
        >
          Stage {{ stageSelectionCount || '' }}
        </button>
        <button
          type="button"
          :disabled="unstageSelectionCount === 0 || busy"
          @click="controller.unstageSelected"
        >
          Unstage {{ unstageSelectionCount || '' }}
        </button>
      </div>

      <div
        v-if="state.lastCommit !== null"
        class="git-commit-success"
        role="status"
      >
        Committed {{ state.lastCommit.pathCount }} files ·
        <code>{{ state.lastCommit.commitId.slice(0, 8) }}</code>
        <button
          type="button"
          title="Dismiss commit result"
          aria-label="Dismiss commit result"
          @click="controller.setCommitMessage('')"
        >
          <PhX
            :size="12"
            weight="bold"
          />
        </button>
      </div>

      <label class="git-commit-message">
        <span>
          COMMIT SET · {{ commitSet.length }}
        </span>
        <textarea
          :value="state.commitMessage"
          rows="3"
          maxlength="20000"
          placeholder="Commit message"
          :disabled="state.mutating"
          @input="updateCommitMessage"
        />
      </label>
      <button
        class="git-commit-button"
        type="button"
        :disabled="
          commitSet.length === 0 ||
            state.commitMessage.trim().length === 0 ||
            busy
        "
        @click="controller.commit"
      >
        <PhSpinnerGap
          v-if="state.mutating"
          class="spin"
          :size="14"
          weight="bold"
        />
        Commit {{ commitSet.length || '' }}
      </button>
    </footer>
  </section>
</template>
