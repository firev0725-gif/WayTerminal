<script setup lang="ts">
import { computed, ref } from 'vue';

import type { LayoutRendererInvariant } from '../../src-shared/layout-contract';
import type { LayoutNode, SplitPath } from '../../src-shared/layout-tree';
import LayoutNodeView from './LayoutNodeView.vue';

const props = defineProps<{
  node: LayoutNode;
  activeSessionId: string | null;
  /** Path from the workspace layout root to this node. */
  path?: SplitPath;
}>();

const emit = defineEmits<{
  activate: [sessionId: string];
  hostRef: [sessionId: string, el: Element | null];
  dragStart: [
    event: PointerEvent,
    path: SplitPath,
    direction: 'horizontal' | 'vertical',
    ratio: number,
    container: HTMLElement
  ];
  dragMove: [event: PointerEvent];
  dragEnd: [event: PointerEvent];
  invariantError: [error: LayoutRendererInvariant];
}>();

const splitEl = ref<HTMLElement | null>(null);
const paneSessionId = computed(() =>
  props.node.type === 'pane' ? props.node.sessionId : null
);
const splitNode = computed(() =>
  props.node.type === 'split' ? props.node : null
);

function resolveHost(
  el: Element | null | { $el?: unknown }
): HTMLElement | null {
  if (el instanceof HTMLElement) {
    return el;
  }
  if (
    el !== null &&
    typeof el === 'object' &&
    '$el' in el &&
    el.$el instanceof HTMLElement
  ) {
    return el.$el;
  }
  return null;
}

function onPaneHostRef(
  sessionId: string,
  el: Element | null | { $el?: unknown }
): void {
  emit('hostRef', sessionId, resolveHost(el));
}

function childPath(side: 'first' | 'second'): SplitPath {
  return [...(props.path ?? []), side];
}

function onSplitterPointerDown(
  event: PointerEvent,
  node: Extract<LayoutNode, { type: 'split' }>
): void {
  if (splitEl.value === null) {
    emit('invariantError', {
      code: 'MISSING_SPLIT_CONTAINER',
      message: `Cannot start split drag: container is missing for path [${(props.path ?? []).join('/')}]`,
      path: [...(props.path ?? [])],
      direction: node.direction,
      containerSize: null
    });
    return;
  }
  emit(
    'dragStart',
    event,
    props.path ?? [],
    node.direction,
    node.ratio,
    splitEl.value
  );
}
</script>

<template>
  <div
    v-if="paneSessionId !== null"
    class="layout-pane"
    :class="{ active: paneSessionId === activeSessionId }"
    @mousedown="emit('activate', paneSessionId)"
  >
    <div
      :ref="
        (el) => {
          if (paneSessionId !== null) {
            onPaneHostRef(paneSessionId, el as Element | null);
          }
        }
      "
      class="terminal-host"
    />
  </div>
  <div
    v-else-if="splitNode !== null"
    ref="splitEl"
    class="layout-split"
    :class="splitNode.direction"
    :style="{ '--split-ratio': String(splitNode.ratio) }"
  >
    <div class="layout-split-first">
      <LayoutNodeView
        :node="splitNode.first"
        :active-session-id="activeSessionId"
        :path="childPath('first')"
        @activate="emit('activate', $event)"
        @host-ref="(id, el) => emit('hostRef', id, el)"
        @drag-start="
          (e, path, dir, ratio, el) => emit('dragStart', e, path, dir, ratio, el)
        "
        @drag-move="emit('dragMove', $event)"
        @drag-end="emit('dragEnd', $event)"
        @invariant-error="emit('invariantError', $event)"
      />
    </div>
    <div
      class="layout-splitter"
      :class="splitNode.direction"
      role="separator"
      :aria-orientation="
        splitNode.direction === 'horizontal' ? 'vertical' : 'horizontal'
      "
      @pointerdown="onSplitterPointerDown($event, splitNode)"
      @pointermove="emit('dragMove', $event)"
      @pointerup="emit('dragEnd', $event)"
      @pointercancel="emit('dragEnd', $event)"
    />
    <div class="layout-split-second">
      <LayoutNodeView
        :node="splitNode.second"
        :active-session-id="activeSessionId"
        :path="childPath('second')"
        @activate="emit('activate', $event)"
        @host-ref="(id, el) => emit('hostRef', id, el)"
        @drag-start="
          (e, path, dir, ratio, el) => emit('dragStart', e, path, dir, ratio, el)
        "
        @drag-move="emit('dragMove', $event)"
        @drag-end="emit('dragEnd', $event)"
        @invariant-error="emit('invariantError', $event)"
      />
    </div>
  </div>
</template>
