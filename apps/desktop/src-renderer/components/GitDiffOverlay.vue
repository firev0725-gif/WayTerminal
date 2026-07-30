<script setup lang="ts">
import { computed } from 'vue';
import {
  PhArrowClockwise,
  PhFileText,
  PhGitDiff,
  PhSpinnerGap,
  PhWarning,
  PhX
} from '@phosphor-icons/vue';

import type { GitWorkbenchController } from '../composables/git-workbench-controller';
import type {
  ChangeEntry,
  GitDiffLine
} from '../../src-shared/git-workbench-contract';

const props = defineProps<{
  controller: GitWorkbenchController;
}>();

const state = props.controller.state;
const diff = computed(() => state.value.diff);
const diffError = computed(() =>
  state.value.error?.operation === 'diff'
    ? state.value.error
    : null
);

function retryDiff(): void {
  const current = diff.value;
  if (current === null) {
    return;
  }
  const entry = state.value.entries.find(
    (candidate) =>
      candidate.path === current.path &&
      (candidate.group === 'staged') === current.staged
  );
  if (entry !== undefined) {
    void props.controller.openDiff(entry);
  }
}

function lineSign(line: GitDiffLine): string {
  if (line.kind === 'added') {
    return '+';
  }
  if (line.kind === 'removed') {
    return '−';
  }
  return ' ';
}

function closeFromBackdrop(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    props.controller.closeDiff();
  }
}

function entryForCurrentDiff(): ChangeEntry | null {
  const current = diff.value;
  if (current === null) {
    return null;
  }
  return (
    state.value.entries.find(
      (candidate) =>
        candidate.path === current.path &&
        (candidate.group === 'staged') === current.staged
    ) ?? null
  );
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="diff !== null"
      class="git-diff-backdrop"
      role="presentation"
      @mousedown="closeFromBackdrop"
    >
      <section
        class="git-diff-overlay"
        role="dialog"
        aria-modal="true"
        :aria-label="`Diff for ${diff.path}`"
      >
        <header class="git-diff-header">
          <div>
            <PhGitDiff
              :size="18"
              weight="regular"
            />
            <span>
              <strong>{{ diff.path }}</strong>
              <small>{{ diff.staged ? 'Staged' : 'Working tree' }}</small>
            </span>
          </div>
          <button
            type="button"
            title="Close diff"
            aria-label="Close diff"
            @click="controller.closeDiff"
          >
            <PhX
              :size="17"
              weight="bold"
            />
          </button>
        </header>

        <div class="git-diff-body">
          <div
            v-if="state.loadingDiff"
            class="git-diff-diagnostic"
            role="status"
          >
            <PhSpinnerGap
              class="spin"
              :size="24"
              weight="bold"
            />
            <p>Loading typed diff…</p>
          </div>

          <div
            v-else-if="diffError !== null"
            class="git-diff-diagnostic error"
            role="alert"
          >
            <PhWarning
              :size="26"
              weight="fill"
            />
            <strong>{{ diffError.code }}</strong>
            <p>{{ diffError.message }}</p>
            <div>
              <button
                v-if="entryForCurrentDiff() !== null"
                type="button"
                @click="retryDiff"
              >
                <PhArrowClockwise
                  :size="14"
                  weight="bold"
                />
                Retry
              </button>
              <button
                type="button"
                @click="controller.closeDiff"
              >
                Close
              </button>
            </div>
          </div>

          <div
            v-else-if="diff.value?.kind === 'binary'"
            class="git-diff-diagnostic"
          >
            <PhFileText
              :size="26"
              weight="regular"
            />
            <strong>Binary file</strong>
            <p>This file cannot be rendered as a text diff.</p>
          </div>

          <div
            v-else-if="diff.value?.kind === 'too-large'"
            class="git-diff-diagnostic"
          >
            <PhWarning
              :size="26"
              weight="regular"
            />
            <strong>Diff too large</strong>
            <p>
              {{ diff.value.changedLines.toLocaleString() }} changed lines
              exceed the safe Renderer limit.
            </p>
          </div>

          <div
            v-else-if="diff.value?.kind === 'metadata-only'"
            class="git-diff-diagnostic"
          >
            <PhFileText
              :size="26"
              weight="regular"
            />
            <strong>
              {{
                diff.value.reason === 'new-empty-file'
                  ? 'New empty file'
                  : 'Metadata-only change'
              }}
            </strong>
            <p>
              {{
                diff.value.reason === 'new-empty-file'
                  ? 'This file has no text lines to display.'
                  : 'Git reported a file change with no changed text lines.'
              }}
            </p>
          </div>

          <div
            v-else-if="
              diff.value?.kind === 'text' &&
                diff.value.hunks.length === 0
            "
            class="git-diff-diagnostic"
          >
            <PhGitDiff
              :size="26"
              weight="regular"
            />
            <strong>No diff in this direction</strong>
            <p>The selected Change Entry has no renderable lines.</p>
          </div>

          <div
            v-else-if="diff.value?.kind === 'text'"
            class="git-diff-scroll"
          >
            <section
              v-for="(hunk, hunkIndex) in diff.value.hunks"
              :key="`${hunk.header}:${hunkIndex}`"
              class="git-diff-hunk"
            >
              <header>{{ hunk.header }}</header>
              <div
                v-for="(line, lineIndex) in hunk.lines"
                :key="lineIndex"
                class="git-diff-line"
                :class="line.kind"
              >
                <span class="git-line-number">
                  {{ line.oldLineNumber ?? '' }}
                </span>
                <span class="git-line-number">
                  {{ line.newLineNumber ?? '' }}
                </span>
                <span class="git-line-sign">{{ lineSign(line) }}</span>
                <code>{{ line.text }}</code>
              </div>
            </section>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>
