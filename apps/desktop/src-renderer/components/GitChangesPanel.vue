<script setup lang="ts">
import { computed } from 'vue';
import {
  PhArrowClockwise,
  PhCaretDown,
  PhFileText,
  PhGitBranch,
  PhGitDiff,
  PhSpinnerGap,
  PhWarning,
  PhX
} from '@phosphor-icons/vue';

import type { GitWorkbenchController } from '../composables/git-workbench-controller';
import type {
  ChangeEntry,
  StagingGroup
} from '../../src-shared/git-workbench-contract';

const props = defineProps<{
  controller: GitWorkbenchController;
}>();

const state = props.controller.state;
const groups: ReadonlyArray<{
  id: StagingGroup;
  label: string;
}> = [
  { id: 'untracked', label: 'UNTRACKED' },
  { id: 'unstaged', label: 'UNSTAGED' },
  { id: 'staged', label: 'STAGED · COMMIT SET' }
];

const entriesByGroup = computed(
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
const stageSelectionCount = computed(
  () =>
    state.value.selection.untracked.length +
    state.value.selection.unstaged.length
);
const unstageSelectionCount = computed(
  () => state.value.selection.staged.length
);
const commitSet = computed(() => entriesByGroup.value.staged);
const panelError = computed(() =>
  state.value.error?.operation === 'diff'
    ? null
    : state.value.error
);
const busy = computed(
  () =>
    state.value.loadingRepositories ||
    state.value.loadingStatus ||
    state.value.mutating
);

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
      <section
        v-for="group in groups"
        :key="group.id"
        class="git-change-group"
        :aria-label="group.label"
      >
        <header>
          <span>{{ group.label }}</span>
          <span>{{ entriesByGroup[group.id].length }}</span>
        </header>
        <div
          v-if="entriesByGroup[group.id].length > 0"
          class="git-change-list"
        >
          <div
            v-for="entry in entriesByGroup[group.id]"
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
              @click="controller.openDiff(entry)"
            >
              <PhFileText
                :size="15"
                weight="regular"
              />
              <span class="git-change-copy">
                <strong>{{ entry.path }}</strong>
                <small v-if="entry.originalPath !== null">
                  from {{ entry.originalPath }}
                </small>
              </span>
              <span
                class="git-change-kind"
                :class="entry.changeKind"
              >
                {{ entry.changeKind }}
              </span>
              <PhGitDiff
                class="git-diff-affordance"
                :size="14"
                weight="regular"
              />
            </button>
          </div>
        </div>
        <p
          v-else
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
