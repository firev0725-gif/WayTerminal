<script setup lang="ts">
import { ref } from 'vue';

import type { LayoutRendererInvariant } from '../../src-shared/layout-contract';
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type SplitPath,
  type WorkspaceLayout
} from '../../src-shared/layout-tree';
import LayoutNodeView from './LayoutNodeView.vue';

defineProps<{
  layout: WorkspaceLayout;
  activeSessionId: string | null;
}>();

const emit = defineEmits<{
  activate: [sessionId: string];
  setRatio: [path: SplitPath, ratio: number];
  ratioCommit: [];
  hostRef: [sessionId: string, el: Element | null];
  invariantError: [error: LayoutRendererInvariant];
}>();

const dragState = ref<{
  path: SplitPath;
  direction: 'horizontal' | 'vertical';
  startPos: number;
  startRatio: number;
  containerSize: number;
  handle: HTMLElement;
} | null>(null);

function onHostRef(sessionId: string, el: Element | null): void {
  emit('hostRef', sessionId, el);
}

function onActivate(sessionId: string): void {
  emit('activate', sessionId);
}

function onDragStart(
  event: PointerEvent,
  path: SplitPath,
  direction: 'horizontal' | 'vertical',
  ratio: number,
  container: HTMLElement
): void {
  event.preventDefault();
  const rect = container.getBoundingClientRect();
  const containerSize =
    direction === 'horizontal' ? rect.width : rect.height;
  if (!Number.isFinite(containerSize) || containerSize <= 0) {
    emit('invariantError', {
      code: 'INVALID_SPLIT_CONTAINER_SIZE',
      message: `Cannot start split drag: container size is ${containerSize} for path [${path.join('/')}]`,
      path: [...path],
      direction,
      containerSize: Number.isFinite(containerSize)
        ? containerSize
        : null
    });
    return;
  }
  const handle = event.currentTarget;
  if (!(handle instanceof HTMLElement)) {
    emit('invariantError', {
      code: 'INVALID_SPLITTER_HANDLE',
      message: `Split drag handle is not an HTMLElement for path [${path.join('/')}]`,
      path: [...path],
      direction,
      containerSize
    });
    return;
  }
  dragState.value = {
    path: [...path],
    direction,
    startPos:
      direction === 'horizontal' ? event.clientX : event.clientY,
    startRatio: ratio,
    containerSize,
    handle
  };
  handle.setPointerCapture(event.pointerId);
}

function onDragMove(event: PointerEvent): void {
  const state = dragState.value;
  if (state === null) {
    return;
  }
  const delta =
    (state.direction === 'horizontal'
      ? event.clientX
      : event.clientY) - state.startPos;
  const next = state.startRatio + delta / state.containerSize;
  const clamped = Math.min(
    MAX_SPLIT_RATIO,
    Math.max(MIN_SPLIT_RATIO, next)
  );
  emit('setRatio', state.path, Number(clamped.toFixed(4)));
}

function onDragEnd(event: PointerEvent): void {
  const state = dragState.value;
  if (state === null) {
    return;
  }
  dragState.value = null;
  const handle = state.handle;
  if (handle.hasPointerCapture(event.pointerId)) {
    handle.releasePointerCapture(event.pointerId);
  }
  emit('ratioCommit');
}
</script>

<template>
  <div class="layout-tree-root">
    <LayoutNodeView
      :node="layout.root"
      :active-session-id="activeSessionId"
      :path="[]"
      @activate="onActivate"
      @host-ref="onHostRef"
      @drag-start="onDragStart"
      @drag-move="onDragMove"
      @drag-end="onDragEnd"
      @invariant-error="emit('invariantError', $event)"
    />
  </div>
</template>
