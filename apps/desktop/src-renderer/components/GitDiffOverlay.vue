<script setup lang="ts">
import {
  computed,
  nextTick,
  ref,
  watch
} from 'vue';
import {
  PhArrowClockwise,
  PhCaretLeft,
  PhCaretRight,
  PhCheck,
  PhColumns,
  PhFileText,
  PhGitDiff,
  PhRows,
  PhSpinnerGap,
  PhWarning,
  PhX
} from '@phosphor-icons/vue';

import type {
  GitDiffLayout,
  GitWorkbenchController
} from '../composables/git-workbench-controller';
import { buildSideBySideHunks } from '../git/git-diff-presentation';
import type { GitDiffLine } from '../../src-shared/git-workbench-contract';

const props = defineProps<{
  controller: GitWorkbenchController;
}>();

const state = props.controller.state;
const dialogElement = ref<HTMLElement | null>(null);
let previousFocus: HTMLElement | null = null;

const review = computed(() => state.value.review);
const currentEntry = computed(() => review.value?.entry ?? null);
const reviewError = computed(() =>
  review.value === null ? null : state.value.error
);
const canMovePrevious = computed(() => {
  const current = review.value;
  return (
    current !== null &&
    current.phase !== 'complete' &&
    current.phase !== 'loading' &&
    current.phase !== 'mutating' &&
    current.phase !== 'stale' &&
    current.position > 1
  );
});
const canMoveNext = computed(() => {
  const current = review.value;
  return (
    current !== null &&
    current.phase !== 'complete' &&
    current.phase !== 'loading' &&
    current.phase !== 'mutating' &&
    current.phase !== 'stale' &&
    current.position < current.total
  );
});
const canRefresh = computed(() => {
  const current = review.value;
  return (
    current !== null &&
    current.phase !== 'loading' &&
    current.phase !== 'mutating' &&
    !state.value.loadingStatus
  );
});
const currentActionLabel = computed(() =>
  currentEntry.value?.group === 'staged'
    ? 'Unstage & Next'
    : 'Stage & Next'
);
const currentDirectionLabel = computed(() => {
  const entry = currentEntry.value;
  if (entry === null) {
    return 'Review complete';
  }
  if (entry.group === 'staged') {
    return `Staged · ${entry.changeKind}`;
  }
  if (entry.group === 'untracked') {
    return `Untracked · ${entry.changeKind}`;
  }
  return `Working tree · ${entry.changeKind}`;
});
const sideBySideHunks = computed(() => {
  const current = review.value;
  if (
    current === null ||
    current.phase === 'complete' ||
    current.value?.kind !== 'text'
  ) {
    return [];
  }
  return buildSideBySideHunks(current.value.hunks);
});

watch(
  () => state.value.review !== null,
  async (visible, wasVisible) => {
    if (visible && !wasVisible) {
      previousFocus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      await nextTick();
      dialogElement.value?.focus();
      return;
    }
    if (!visible && wasVisible) {
      await nextTick();
      if (previousFocus?.isConnected) {
        previousFocus.focus();
      } else {
        document
          .querySelector<HTMLElement>(
            '.right-rail-tab[aria-selected="true"]'
          )
          ?.focus();
      }
      previousFocus = null;
    }
  }
);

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
    props.controller.closeReview();
  }
}

function setLayout(layout: GitDiffLayout): void {
  props.controller.setDiffLayout(layout);
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    props.controller.closeReview();
    return;
  }
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    event.preventDefault();
    event.stopPropagation();
    void props.controller.moveReview(
      event.key === 'ArrowLeft' ? 'previous' : 'next'
    );
    return;
  }
  if (event.key !== 'Tab') {
    return;
  }

  const dialog = dialogElement.value;
  if (dialog === null) {
    return;
  }
  const focusable = [
    ...dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [href], input:not(:disabled), ' +
        'select:not(:disabled), textarea:not(:disabled), ' +
        '[tabindex]:not([tabindex="-1"])'
    )
  ].filter((element) => !element.hasAttribute('hidden'));
  if (focusable.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable.at(-1);
  if (first === undefined || last === undefined) {
    return;
  }
  if (
    event.shiftKey &&
    (document.activeElement === first ||
      !dialog.contains(document.activeElement))
  ) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (
    !event.shiftKey &&
    (document.activeElement === last ||
      !dialog.contains(document.activeElement))
  ) {
    event.preventDefault();
    first.focus();
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="review !== null"
      class="git-diff-backdrop"
      role="presentation"
      @mousedown="closeFromBackdrop"
    >
      <section
        ref="dialogElement"
        class="git-diff-overlay"
        role="dialog"
        aria-modal="true"
        :aria-label="
          currentEntry === null
            ? 'Git Diff review complete'
            : `Diff review for ${currentEntry.path}`
        "
        tabindex="-1"
        @keydown="handleDialogKeydown"
      >
        <header class="git-diff-header">
          <div class="git-diff-document-row">
            <button
              class="git-diff-close"
              type="button"
              title="Close Diff review · Escape"
              aria-label="Close Diff review"
              :disabled="review.phase === 'mutating'"
              @click="controller.closeReview"
            >
              <PhX
                :size="17"
                weight="bold"
              />
            </button>

            <div class="git-diff-title">
              <PhGitDiff
                :size="18"
                weight="regular"
              />
              <span>
                <strong>
                  {{ currentEntry?.path ?? 'Review complete' }}
                </strong>
                <small>{{ currentDirectionLabel }}</small>
              </span>
            </div>
          </div>

          <div
            class="git-review-toolbar"
            role="toolbar"
            aria-label="Diff review controls"
          >
            <div class="git-review-tools">
              <div
                class="git-review-navigation"
                role="group"
                aria-label="Diff review navigation"
              >
                <button
                  type="button"
                  title="Previous change · Alt+Left"
                  aria-label="Previous change"
                  :disabled="!canMovePrevious"
                  @click="controller.moveReview('previous')"
                >
                  <PhCaretLeft
                    :size="15"
                    weight="bold"
                  />
                </button>
                <span
                  class="git-review-position"
                  aria-live="polite"
                >
                  {{
                    review.phase === 'complete'
                      ? 'Complete'
                      : `${review.position} / ${review.total}`
                  }}
                </span>
                <button
                  type="button"
                  title="Next change · Alt+Right"
                  aria-label="Next change"
                  :disabled="!canMoveNext"
                  @click="controller.moveReview('next')"
                >
                  <PhCaretRight
                    :size="15"
                    weight="bold"
                  />
                </button>
              </div>

              <div
                class="git-diff-layout-toggle"
                role="group"
                aria-label="Diff layout"
              >
                <button
                  type="button"
                  title="Inline Diff"
                  aria-label="Inline Diff"
                  :aria-pressed="state.diffLayout === 'inline'"
                  :class="{ active: state.diffLayout === 'inline' }"
                  @click="setLayout('inline')"
                >
                  <PhRows
                    :size="14"
                    weight="bold"
                  />
                </button>
                <button
                  type="button"
                  title="Side-by-side Diff"
                  aria-label="Side-by-side Diff"
                  :aria-pressed="state.diffLayout === 'side-by-side'"
                  :class="{
                    active: state.diffLayout === 'side-by-side'
                  }"
                  @click="setLayout('side-by-side')"
                >
                  <PhColumns
                    :size="14"
                    weight="bold"
                  />
                </button>
              </div>

              <button
                class="git-review-refresh"
                type="button"
                title="Refresh Review"
                aria-label="Refresh Review"
                :disabled="!canRefresh"
                @click="controller.refreshReview"
              >
                <PhSpinnerGap
                  v-if="state.loadingStatus"
                  class="spin"
                  :size="15"
                  weight="bold"
                />
                <PhArrowClockwise
                  v-else
                  :size="15"
                  weight="bold"
                />
              </button>
            </div>

            <button
              v-if="currentEntry !== null"
              class="git-review-action"
              type="button"
              :disabled="review.phase !== 'ready'"
              @click="controller.applyCurrentReviewAction"
            >
              <PhSpinnerGap
                v-if="review.phase === 'mutating'"
                class="spin"
                :size="14"
                weight="bold"
              />
              <PhCheck
                v-else
                :size="14"
                weight="bold"
              />
              {{ currentActionLabel }}
            </button>
          </div>
        </header>

        <div
          class="git-diff-body"
          :class="{ stale: review.phase === 'stale' }"
        >
          <div
            v-if="reviewError !== null"
            class="git-review-error-banner"
            role="alert"
          >
            <PhWarning
              :size="17"
              weight="fill"
            />
            <div>
              <strong>
                {{
                  review.phase === 'stale'
                    ? `Review state is stale · ${reviewError.code}`
                    : reviewError.code
                }}
              </strong>
              <p>{{ reviewError.message }}</p>
            </div>
            <button
              type="button"
              :disabled="!canRefresh"
              @click="controller.refreshReview"
            >
              <PhArrowClockwise
                :size="14"
                weight="bold"
              />
              Refresh
            </button>
          </div>

          <div class="git-diff-content">
            <div
              v-if="review.phase === 'loading'"
              class="git-diff-diagnostic"
              role="status"
            >
              <PhSpinnerGap
                class="spin"
                :size="24"
                weight="bold"
              />
              <p>Loading typed Diff…</p>
            </div>

            <div
              v-else-if="review.phase === 'complete'"
              class="git-diff-diagnostic git-review-complete"
              role="status"
            >
              <PhCheck
                :size="28"
                weight="bold"
              />
              <strong>Review complete</strong>
              <p>
                The current Review Queue has no remaining successor.
                Refresh to build a new queue from repository status.
              </p>
            </div>

            <div
              v-else-if="
                (review.phase === 'failed' ||
                  review.phase === 'stale') &&
                  review.value === null
              "
              class="git-diff-diagnostic error"
            >
              <PhWarning
                :size="26"
                weight="fill"
              />
              <strong>No trusted Diff is available</strong>
              <p>
                Refresh the Review state or close the overlay.
              </p>
            </div>

            <div
              v-else-if="review.value?.kind === 'binary'"
              class="git-diff-diagnostic"
            >
              <PhFileText
                :size="26"
                weight="regular"
              />
              <strong>Binary file</strong>
              <p>This file cannot be rendered as a text Diff.</p>
            </div>

            <div
              v-else-if="review.value?.kind === 'too-large'"
              class="git-diff-diagnostic"
            >
              <PhWarning
                :size="26"
                weight="regular"
              />
              <strong>Diff too large</strong>
              <p>
                {{ review.value.changedLines.toLocaleString() }}
                changed lines exceed the safe Renderer limit.
              </p>
            </div>

            <div
              v-else-if="review.value?.kind === 'metadata-only'"
              class="git-diff-diagnostic"
            >
              <PhFileText
                :size="26"
                weight="regular"
              />
              <strong>
                {{
                  review.value.reason === 'new-empty-file'
                    ? 'New empty file'
                    : 'Metadata-only change'
                }}
              </strong>
              <p>
                {{
                  review.value.reason === 'new-empty-file'
                    ? 'This file has no text lines to display.'
                    : 'Git reported a file change with no changed text lines.'
                }}
              </p>
            </div>

            <div
              v-else-if="
                review.value?.kind === 'text' &&
                  review.value.hunks.length === 0
              "
              class="git-diff-diagnostic"
            >
              <PhGitDiff
                :size="26"
                weight="regular"
              />
              <strong>No Diff in this direction</strong>
              <p>The selected Change Entry has no renderable lines.</p>
            </div>

            <div
              v-else-if="
                review.value?.kind === 'text' &&
                  state.diffLayout === 'inline'
              "
              class="git-diff-scroll git-diff-inline"
            >
              <section
                v-for="(hunk, hunkIndex) in review.value.hunks"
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
                  <span class="git-line-sign">
                    {{ lineSign(line) }}
                  </span>
                  <code>{{ line.text }}</code>
                </div>
              </section>
            </div>

            <div
              v-else-if="
                review.value?.kind === 'text' &&
                  state.diffLayout === 'side-by-side'
              "
              class="git-diff-scroll git-diff-side-by-side"
            >
              <section
                v-for="(hunk, hunkIndex) in sideBySideHunks"
                :key="`${hunk.header}:${hunkIndex}`"
                class="git-side-hunk"
              >
                <header>{{ hunk.header }}</header>
                <div
                  v-for="(row, rowIndex) in hunk.rows"
                  :key="rowIndex"
                  class="git-side-row"
                  :class="row.kind"
                >
                  <div
                    class="git-side-cell old"
                    :class="row.old?.kind ?? 'empty'"
                  >
                    <span class="git-line-number">
                      {{ row.old?.lineNumber ?? '' }}
                    </span>
                    <span class="git-line-sign">
                      {{
                        row.old?.kind === 'removed'
                          ? '−'
                          : ' '
                      }}
                    </span>
                    <code>{{ row.old?.text ?? '' }}</code>
                  </div>
                  <div
                    class="git-side-cell next"
                    :class="row.next?.kind ?? 'empty'"
                  >
                    <span class="git-line-number">
                      {{ row.next?.lineNumber ?? '' }}
                    </span>
                    <span class="git-line-sign">
                      {{ row.next?.kind === 'added' ? '+' : ' ' }}
                    </span>
                    <code>{{ row.next?.text ?? '' }}</code>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
</template>
