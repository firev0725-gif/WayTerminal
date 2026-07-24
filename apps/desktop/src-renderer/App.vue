<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

import { useTerminalSession } from './composables/use-terminal-session';

const terminalHost = ref<HTMLElement | null>(null);
const terminal = new Terminal({
  cursorBlink: true,
  cursorStyle: 'bar',
  fontFamily:
    '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, monospace',
  fontSize: 14,
  lineHeight: 1.25,
  scrollback: 10_000,
  theme: {
    background: '#0a0d12',
    foreground: '#dce3ec',
    cursor: '#75d8a3',
    cursorAccent: '#0a0d12',
    selectionBackground: '#315f4c99',
    black: '#0a0d12',
    brightBlack: '#59636f',
    green: '#75d8a3',
    brightGreen: '#9aebbc',
    cyan: '#66c9d5',
    brightCyan: '#91e3ec',
    blue: '#79a7ff',
    brightBlue: '#a4c4ff',
    red: '#ff7b86',
    brightRed: '#ff9ca5',
    yellow: '#e3c66d',
    brightYellow: '#f2da8e',
    magenta: '#c59cff',
    brightMagenta: '#d9bdff',
    white: '#dce3ec',
    brightWhite: '#ffffff'
  }
});
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);

const session = useTerminalSession(
  window.wayterminal.terminal,
  (data) => {
    terminal.write(data);
  }
);
const statusLabel = computed(() => {
  const status = session.status.value;
  switch (status) {
    case 'idle':
      return 'Idle';
    case 'starting':
      return 'Starting PowerShell';
    case 'running':
      return `PowerShell · PID ${session.run.value?.pid ?? '—'}`;
    case 'stopping':
      return 'Stopping';
    case 'exited':
      return `Exited${session.exitCode.value === null ? '' : ` · code ${session.exitCode.value}`}`;
    case 'failed':
      return 'Needs attention';
  }
  return assertNever(status);
});
const isRunning = computed(
  () => session.status.value === 'running'
);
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

  await startTerminal();
});

onBeforeUnmount(() => {
  if (resizeFrame !== null) {
    cancelAnimationFrame(resizeFrame);
  }
  resizeObserver?.disconnect();
  session.dispose();
  terminal.dispose();
});

async function startTerminal(): Promise<void> {
  fitAddon.fit();
  lastDimensions = `${terminal.cols}x${terminal.rows}`;
  await session.start(terminal.cols, terminal.rows);
  terminal.focus();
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

async function retry(): Promise<void> {
  session.clearError();
  terminal.reset();
  await startTerminal();
}
</script>

<template>
  <main class="app-shell">
    <header class="topbar">
      <div class="brand-lockup">
        <div
          class="brand-mark"
          aria-hidden="true"
        >
          <span>&gt;_</span>
        </div>
        <div>
          <h1>WayTerminal</h1>
          <p>PowerShell vertical slice</p>
        </div>
      </div>

      <div class="run-state">
        <span
          class="status-dot"
          :class="{ active: isRunning, failed: session.error.value }"
          aria-hidden="true"
        />
        <span>{{ statusLabel }}</span>
        <button
          v-if="isRunning"
          class="quiet-button"
          type="button"
          @click="session.stop"
        >
          Stop
        </button>
      </div>
    </header>

    <section
      class="terminal-card"
      aria-label="PowerShell terminal"
    >
      <div class="terminal-chrome">
        <span>pwsh.exe</span>
        <span class="terminal-meta">UTF-8 · xterm-256color</span>
      </div>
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
          <h2>PowerShell could not continue</h2>
          <p>{{ session.error.value.message }}</p>
        </div>
        <button
          type="button"
          @click="retry"
        >
          Retry
        </button>
      </div>
    </section>

    <footer>
      <span>Ctrl+C interrupts the foreground command</span>
      <span>Close protection verifies the full process tree</span>
    </footer>
  </main>
</template>
