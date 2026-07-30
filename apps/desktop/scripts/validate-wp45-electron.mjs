import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, '..');
const projectRoot = path.resolve(desktopDirectory, '..', '..');
const require = createRequire(import.meta.url);
const externalExecutable =
  process.env['WAYTERMINAL_VALIDATION_EXECUTABLE'];
const validationName =
  process.env['WAYTERMINAL_VALIDATION_NAME'] ?? 'wp45';
const focusOnly =
  process.env['WAYTERMINAL_VALIDATION_FOCUS_ONLY'] === '1';
assert.match(
  validationName,
  /^[a-z0-9-]+$/u,
  `Invalid validation name: ${validationName}`
);
if (externalExecutable !== undefined) {
  assert.equal(
    path.isAbsolute(externalExecutable),
    true,
    `Packaged validation executable must be absolute: ${externalExecutable}`
  );
}
const electronExecutable =
  externalExecutable ?? require('electron');
const applicationArguments =
  externalExecutable === undefined ? ['.'] : [];
const launchWorkingDirectory =
  externalExecutable === undefined
    ? desktopDirectory
    : path.dirname(externalExecutable);
const stamp = new Date()
  .toISOString()
  .replaceAll(/[-:.TZ]/gu, '')
  .slice(0, 14);
const validationDirectory = path.join(
  os.tmpdir(),
  `wayterminal-${validationName}-validation-${stamp}`
);
const userDataDirectory = path.join(validationDirectory, 'user-data');
const rootsDirectory = path.join(validationDirectory, 'roots');
const allInOneRoot = path.join(rootsDirectory, 'AllInOne');
const deployRoot = path.join(rootsDirectory, 'Deploy');
const missingRoot = path.join(rootsDirectory, 'MissingRoot');
const reportPath = path.join(validationDirectory, 'report.json');
const screenshotPath = process.env['WAYTERMINAL_VALIDATION_SCREENSHOT'];
const screenshotTheme =
  process.env['WAYTERMINAL_VALIDATION_SCREENSHOT_THEME'];
const screenshotContent =
  process.env['WAYTERMINAL_VALIDATION_SCREENSHOT_CONTENT'] ?? 'codex';
const screenshotWidth = Number.parseInt(
  process.env['WAYTERMINAL_VALIDATION_SCREENSHOT_WIDTH'] ?? '1704',
  10
);
const screenshotHeight = Number.parseInt(
  process.env['WAYTERMINAL_VALIDATION_SCREENSHOT_HEIGHT'] ?? '923',
  10
);
if (screenshotPath !== undefined) {
  assert.equal(
    path.isAbsolute(screenshotPath),
    true,
    `Validation screenshot path must be absolute: ${screenshotPath}`
  );
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
  assert.match(
    screenshotContent,
    /^(?:codex|shell)$/u,
    `Invalid screenshot content: ${screenshotContent}`
  );
  assert.ok(
    Number.isInteger(screenshotWidth) &&
      screenshotWidth >= 800 &&
      screenshotWidth <= 3840,
    `Invalid screenshot width: ${screenshotWidth}`
  );
  assert.ok(
    Number.isInteger(screenshotHeight) &&
      screenshotHeight >= 600 &&
      screenshotHeight <= 2160,
    `Invalid screenshot height: ${screenshotHeight}`
  );
}
if (screenshotTheme !== undefined) {
  assert.notEqual(
    screenshotPath,
    undefined,
    'WAYTERMINAL_VALIDATION_SCREENSHOT_THEME requires a screenshot path'
  );
  assert.match(
    screenshotTheme,
    /^(?:dark|light)$/u,
    `Invalid screenshot theme: ${screenshotTheme}`
  );
}
const ansiCsiPattern = new RegExp(
  `${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`,
  'gu'
);
const ansiOscPattern = new RegExp(
  `${String.fromCharCode(27)}\\][^${String.fromCharCode(7)}]*` +
    `(?:${String.fromCharCode(7)}|${String.fromCharCode(27)}\\\\)`,
  'gu'
);

for (const directory of [
  validationDirectory,
  userDataDirectory,
  allInOneRoot,
  deployRoot
]) {
  mkdirSync(directory, { recursive: true });
}
mkdirSync(path.join(allInOneRoot, 'live-folder'), { recursive: true });
writeFileSync(
  path.join(allInOneRoot, 'workspace-live.txt'),
  'WayTerminal live Workspace file provider validation\n',
  'utf8'
);
writeFileSync(
  path.join(allInOneRoot, 'live-folder', 'inside.txt'),
  'Nested live file\n',
  'utf8'
);

const report = {
  status: 'running',
  startedAt: new Date().toISOString(),
  validationDirectory,
  userDataDirectory,
  roots: { allInOneRoot, deployRoot, missingRoot },
  checks: []
};
let electron;
let cdp;
let focusLease;
const liveSessionIds = new Set();
let validationError;

function record(name, evidence) {
  report.checks.push({ name, result: 'pass', evidence });
  process.stdout.write(`PASS ${name}: ${evidence}\n`);
}

function persistReport() {
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

function expectOk(result, operation) {
  assert.equal(
    result?.ok,
    true,
    `${operation} failed: ${JSON.stringify(result)}`
  );
  return result.value;
}

function expectFailure(result, code, operation) {
  assert.equal(result?.ok, false, `${operation} unexpectedly succeeded`);
  assert.equal(
    result.error.code,
    code,
    `${operation} returned ${JSON.stringify(result.error)}`
  );
  return result.error;
}

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a CDP port'));
        return;
      }
      const { port } = address;
      server.close((cause) => {
        if (cause) {
          reject(cause);
        } else {
          resolve(port);
        }
      });
    });
  });
}

/**
 * The emulator under test must see an ordinary user environment. WayTerminal
 * deliberately passes the process environment through to every PTY child and
 * only overlays the emulator capability declarations (TERM, COLORTERM,
 * TERM_PROGRAM) — that is the documented contract, not a leak. But some agent
 * and CI shells export `NO_COLOR=1`, and PowerShell 7 honours it by switching
 * `$PSStyle.OutputRendering` to PlainText, which strips ANSI from child output
 * entirely. Inherited into this matrix, that would silently make every colour
 * assertion here vacuous: the text still arrives, so a probe looks alive while
 * measuring nothing. Strip it from the harness environment only, so what the
 * matrix asserts is the emulator's behaviour rather than the caller's shell.
 */
function validationChildEnvironment() {
  const env = { ...process.env };
  delete env['NO_COLOR'];
  return env;
}

async function launchElectron(label) {
  const port = await getFreePort();
  const stdoutFd = openSync(
    path.join(validationDirectory, `${label}-stdout.log`),
    'a'
  );
  const stderrFd = openSync(
    path.join(validationDirectory, `${label}-stderr.log`),
    'a'
  );
  let child;
  try {
    child = spawn(
      electronExecutable,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDirectory}`,
        ...applicationArguments
      ],
      {
        cwd: launchWorkingDirectory,
        windowsHide: true,
        stdio: ['ignore', stdoutFd, stderrFd],
        env: validationChildEnvironment()
      }
    );
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
  const target = await waitFor(
    async () => {
      const response = await fetch(
        `http://127.0.0.1:${port}/json/list`
      ).catch(() => null);
      if (response === null || !response.ok) {
        return null;
      }
      const targets = await response.json();
      return (
        targets.find(
          (candidate) =>
            candidate.type === 'page' &&
            typeof candidate.webSocketDebuggerUrl === 'string'
        ) ?? null
      );
    },
    `${label} Renderer CDP target`,
    20_000
  );
  const client = await CdpClient.connect(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  await waitForRenderer(client);
  return { child, client, port };
}

async function focusPrimaryThroughSecondInstance(
  primary,
  recordEvidence = false
) {
  const secondary = spawn(
    electronExecutable,
    [
      `--user-data-dir=${userDataDirectory}`,
      ...applicationArguments
    ],
    {
      cwd: launchWorkingDirectory,
      windowsHide: true,
      stdio: 'ignore',
      // Both instances must be launched identically for the single-instance
      // assertion to mean anything.
      env: validationChildEnvironment()
    }
  );

  try {
    const exit = await waitForChildExit(
      secondary,
      'secondary packaged instance',
      10_000
    );
    assert.equal(
      exit.signal,
      null,
      `Secondary packaged instance exited by signal ${exit.signal}`
    );
    assert.equal(
      exit.code,
      0,
      `Secondary packaged instance exited with code ${exit.code}`
    );
    assert.equal(
      primary.child.exitCode,
      null,
      'Primary packaged instance exited when a second instance launched'
    );
    assert.equal(
      await primary.client.evaluate(
        `document.readyState === 'complete'`
      ),
      true
    );
    if (recordEvidence) {
      record(
        'single instance per data profile',
        'secondary process exited cleanly, focused the primary window, and left its Renderer live'
      );
    }
  } finally {
    if (secondary.exitCode === null && secondary.signalCode === null) {
      secondary.kill();
    }
  }
}

function startElectronFocusLease(primary) {
  releaseElectronFocusLease();
  focusLease = spawn(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      [
        '$shell = New-Object -ComObject WScript.Shell',
        '$pidToFocus = [int]$env:WAYTERMINAL_VALIDATION_FOCUS_PID',
        'for ($attempt = 0; $attempt -lt 1200; $attempt += 1) { ' +
          'if (-not $shell.AppActivate($pidToFocus)) { exit 2 }; ' +
          'Start-Sleep -Milliseconds 50 }'
      ].join('; ')
    ],
    {
      env: {
        ...process.env,
        WAYTERMINAL_VALIDATION_FOCUS_PID: String(
          primary.child.pid
        )
      },
      windowsHide: true,
      stdio: 'ignore'
    }
  );
}

function releaseElectronFocusLease() {
  if (
    focusLease !== undefined &&
    focusLease.exitCode === null &&
    focusLease.signalCode === null
  ) {
    focusLease.kill();
  }
  focusLease = undefined;
}

async function confirmReadableSession(client, sessionId) {
  startElectronFocusLease(electron);
  return await waitFor(
    async () => {
      if (
        focusLease.exitCode !== null ||
        focusLease.signalCode !== null
      ) {
        throw new Error(
          `Focus lease exited before activating Electron PID ${electron.child.pid}`
        );
      }
      const outcome = await client.evaluate(`
        (async () => {
          if (
            !document.hasFocus() ||
            document.visibilityState !== 'visible'
          ) {
            return { stage: 'focus-pending' };
          }
          const selected =
            await window.wayterminal.layout.setActive(
              ${JSON.stringify({ sessionId })}
            );
          if (!selected.ok) {
            return {
              stage: 'layout-failed',
              error: selected.error
            };
          }
          const marked =
            await window.wayterminal.interaction.markRead(
              ${JSON.stringify({ sessionId })}
            );
          return { stage: 'mark-read', result: marked };
        })()
      `);
      if (outcome.stage === 'focus-pending') {
        return null;
      }
      if (outcome.stage === 'layout-failed') {
        throw new Error(
          `layout.setActive failed: ${JSON.stringify(outcome.error)}`
        );
      }
      if (outcome.result.ok) {
        return outcome.result.value ?? true;
      }
      if (
        outcome.result.error.code === 'SESSION_NOT_READABLE'
      ) {
        return null;
      }
      throw new Error(
        `interaction.markRead failed: ${JSON.stringify(outcome.result.error)}`
      );
    },
    `Main-confirmed readable Session ${sessionId}`,
    5_000
  );
}

async function waitForChildExit(child, label, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return {
      code: child.exitCode,
      signal: child.signalCode
    };
  }

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${label} to exit`));
    }, timeoutMs);
    const onError = (cause) => {
      cleanup();
      reject(cause);
    };
    const onExit = (code, signal) => {
      cleanup();
      resolve({ code, signal });
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.off('error', onError);
      child.off('exit', onExit);
    };

    child.once('error', onError);
    child.once('exit', onExit);
  });
}

async function waitForRenderer(client) {
  await waitFor(
    async () =>
      (await client.evaluate(
        `typeof window.wayterminal === 'object' &&
         document.readyState === 'complete'`
      )) === true,
    'Renderer and Preload readiness',
    20_000
  );
}

async function reloadRenderer(client) {
  await client.send('Page.reload', { ignoreCache: true });
  await waitForRenderer(client);
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const select = document.querySelector(
            'select[aria-label="Active Workspace"]'
          );
          return select instanceof HTMLSelectElement &&
            !select.disabled &&
            select.value.length > 0;
        })()
      `)) === true,
    'Renderer catalog hydration',
    20_000
  );
  await installDataCapture(client);
}

async function applyStoredTheme(client, theme) {
  await client.evaluate(`
    localStorage.setItem('wayterminal.theme', ${JSON.stringify(theme)})
  `);
  await reloadRenderer(client);
  return await waitFor(
    async () =>
      (await client.evaluate(
        `document.documentElement.dataset['theme'] ?? null`
      )) === theme,
    `stored ${theme} theme applied after Renderer reload`,
    20_000
  );
}

async function assertDarkGlassTones(client) {
  const evidence = await client.evaluate(`
    (() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context === null) throw new Error('Canvas 2D context is unavailable');
      const read = (selector) => {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) {
          throw new Error('Missing dark-glass surface: ' + selector);
        }
        const style = getComputedStyle(element);
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return {
          color: style.backgroundColor,
          rgba: [...context.getImageData(0, 0, 1, 1).data],
          boxShadow: style.boxShadow
        };
      };
      return {
        sidebar: read('.session-sidebar'),
        activeSession: read('.session-row.active'),
        newSession: read('.new-session-button'),
        fileSearch: read('.file-search')
      };
    })()
  `);
  const backdrop = evidence.sidebar.rgba;
  for (const [name, surface] of Object.entries({
    activeSession: evidence.activeSession,
    newSession: evidence.newSession,
    fileSearch: evidence.fileSearch
  })) {
    const [red, green, blue, alphaByte] = surface.rgba;
    assert.ok(
      Math.max(red, green, blue) <= 64,
      `${name} retained a light-theme fill in dark mode: ${surface.color}`
    );
    assert.ok(
      Math.max(red, green, blue) - Math.min(red, green, blue) <= 1,
      `${name} must stay achromatic in dark mode: ${surface.color}`
    );
    const alpha = alphaByte / 255;
    const composited = Math.round(red * alpha + backdrop[0] * (1 - alpha));
    const delta = composited - backdrop[0];
    assert.ok(
      delta >= 4 && delta <= 16,
      `${name} must remain distinct without becoming a bright slab: ` +
        `${surface.color} over ${evidence.sidebar.color} produced ${delta}`
    );
  }
  assert.doesNotMatch(
    evidence.sidebar.boxShadow,
    /rgba?\(255, 255, 255/gu,
    `dark sidebar retained a white inset highlight: ${evidence.sidebar.boxShadow}`
  );
  return evidence;
}

async function installDataCapture(client) {
  await client.evaluate(`
    (() => {
      window.__wp45StopDataCapture?.();
      window.__wp45DataEvents = [];
      window.__wp45StopDataCapture =
        window.wayterminal.terminal.onData((event) => {
          window.__wp45DataEvents.push(event);
        });
      return true;
    })()
  `);
}

async function bootstrap(client) {
  return expectOk(
    await client.evaluate(
      'window.wayterminal.workspace.bootstrap()'
    ),
    'workspace.bootstrap'
  );
}

function persistedWorkspaceState(snapshot) {
  const active = snapshot.activeWorkspace;
  assert.notEqual(active, null, 'Active Workspace snapshot is missing');
  return {
    workspace: active.workspace,
    sessions: active.sessions.map((item) => item.session),
    layout: active.layout
  };
}

async function createWorkspace(client, name, rootPath) {
  return expectOk(
    await client.evaluate(`
      window.wayterminal.workspace.create(${JSON.stringify({
        name,
        rootPath
      })})
    `),
    `workspace.create(${name})`
  );
}

async function openWorkspaceInUi(client, workspaceId) {
  await client.evaluate(`
    (() => {
      const select = document.querySelector(
        'select[aria-label="Active Workspace"]'
      );
      if (!(select instanceof HTMLSelectElement)) {
        throw new Error('Active Workspace selector is missing');
      }
      select.value = ${JSON.stringify(workspaceId)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      const selected = await client.evaluate(`
        document.querySelector(
          'select[aria-label="Active Workspace"]'
        )?.value ?? null
      `);
      return (
        snapshot.activeWorkspace?.workspace.id === workspaceId &&
        selected === workspaceId
      );
    },
    `Workspace UI switch to ${workspaceId}`
  );
  return await bootstrap(client);
}

async function selectReadableSessionInUi(client, sessionId) {
  await client.send('Page.bringToFront');
  startElectronFocusLease(electron);
  const snapshot = await bootstrap(client);
  const sessions = snapshot.activeWorkspace?.sessions ?? [];
  const index = sessions.findIndex(
    (item) => item.session.id === sessionId
  );
  assert.notEqual(
    index,
    -1,
    `Session ${sessionId} is not listed in the Active Workspace`
  );
  await client.evaluate(`window.focus(); true`);
  await client.evaluate(`
    (() => {
      const rows = [
        ...document.querySelectorAll('.session-row')
      ];
      const row = rows[${index}];
      const button = row?.querySelector('.session-row-main');
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error(
          ${JSON.stringify(`Session row ${index} is missing its activation button`)}
        );
      }
      button.click();
      return true;
    })()
  `);
  await waitFor(
    async () => {
      if (
        focusLease.exitCode !== null ||
        focusLease.signalCode !== null
      ) {
        throw new Error(
          `Focus lease exited before activating Electron PID ${electron.child.pid}`
        );
      }
      const current = await bootstrap(client);
      const activeInMain =
        current.activeWorkspace?.layout?.activeSessionId ===
        sessionId;
      const activeInRenderer = await client.evaluate(`
        (() => {
          const rows = [
            ...document.querySelectorAll('.session-row')
          ];
          return rows[${index}]?.classList.contains('active') === true &&
            document.visibilityState === 'visible';
        })()
      `);
      return activeInMain && activeInRenderer ? true : null;
    },
    `rendered Active Pane for Session ${sessionId}`,
    20_000
  );
  await confirmReadableSession(client, sessionId);
}

async function setPromptDraftInUi(client, content) {
  await ensurePromptComposerOpen(client);
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const input = document.querySelector(
            '#prompt-composer-input'
          );
          return input instanceof HTMLTextAreaElement &&
            !input.disabled;
        })()
      `)) === true,
    'Prompt Composer readiness'
  );
  await client.evaluate(`
    (() => {
      const input = document.querySelector(
        '#prompt-composer-input'
      );
      if (!(input instanceof HTMLTextAreaElement)) {
        throw new Error('Prompt Composer textarea is missing');
      }
      input.value = ${JSON.stringify(content)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      (await client.evaluate(`
        document.querySelector('#prompt-composer-input')?.value
      `)) === content,
    'Prompt Composer draft update'
  );
}

async function waitForPromptDraftInUi(client, expected) {
  await ensurePromptComposerOpen(client);
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const input = document.querySelector(
            '#prompt-composer-input'
          );
          return input instanceof HTMLTextAreaElement &&
            !input.disabled &&
            input.value === ${JSON.stringify(expected)};
        })()
      `)) === true,
    'Prompt Composer draft hydration',
    20_000
  );
}

async function ensurePromptComposerOpen(client) {
  await client.evaluate(`
    (() => {
      const button = document.querySelector(
        'button[aria-controls="prompt-composer"]'
      );
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error('Prompt Composer toggle is missing');
      }
      if (button.getAttribute('aria-expanded') !== 'true') {
        button.click();
      }
      return true;
    })()
  `);
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const button = document.querySelector(
            'button[aria-controls="prompt-composer"]'
          );
          const panel = document.querySelector('#prompt-composer');
          return button instanceof HTMLButtonElement &&
            button.getAttribute('aria-expanded') === 'true' &&
            panel instanceof HTMLElement &&
            getComputedStyle(panel).display !== 'none';
        })()
      `)) === true,
    'expanded Prompt Composer'
  );
}

async function loadPrompt(client, sessionId) {
  return expectOk(
    await client.evaluate(`
      window.wayterminal.prompt.load(
        ${JSON.stringify({ sessionId })}
      )
    `),
    `prompt.load(${sessionId})`
  );
}

async function clickButton(client, text, selector = 'button') {
  await client.evaluate(`
    (() => {
      const button = [...document.querySelectorAll(
        ${JSON.stringify(selector)}
      )].find((candidate) =>
        candidate.textContent?.replace(/\\s+/gu, ' ').trim()
          .includes(${JSON.stringify(text)})
      );
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error(
          ${JSON.stringify(`Button containing "${text}" is missing`)}
        );
      }
      if (button.disabled) {
        throw new Error(
          ${JSON.stringify(`Button containing "${text}" is disabled`)}
        );
      }
      button.click();
      return true;
    })()
  `);
}

async function waitForEnabledButton(
  client,
  text,
  selector = 'button'
) {
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const button = [...document.querySelectorAll(
            ${JSON.stringify(selector)}
          )].find((candidate) =>
            candidate.textContent?.replace(/\\s+/gu, ' ').trim()
              .includes(${JSON.stringify(text)})
          );
          return button instanceof HTMLButtonElement && !button.disabled;
        })()
      `)) === true,
    `enabled button containing "${text}"`
  );
}

async function assertPrimaryActionAffordances(client) {
  const result = await client.evaluate(`
    (() => {
      const normalize = (value) =>
        value?.replace(/\\s+/gu, ' ').trim() ?? '';
      const findButton = (label) =>
        [...document.querySelectorAll('button')].find(
          (button) => normalize(button.textContent) === label
        );
      const measure = (button) => {
        if (!(button instanceof HTMLButtonElement)) {
          return null;
        }
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return {
          className: button.className,
          width: Math.round(rect.width),
          labelFits: button.scrollWidth <= button.clientWidth,
          inViewport:
            rect.left >= 0 &&
            rect.right <= window.innerWidth &&
            rect.top >= 0 &&
            rect.bottom <= window.innerHeight,
          hitTarget: hit !== null && button.contains(hit),
          borderTopWidth: style.borderTopWidth,
          borderTopStyle: style.borderTopStyle,
          borderTopColor: style.borderTopColor,
          visibleBorder: [
            ['Top', style.borderTopWidth, style.borderTopStyle, style.borderTopColor],
            ['Right', style.borderRightWidth, style.borderRightStyle, style.borderRightColor],
            ['Bottom', style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor],
            ['Left', style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor]
          ].some(
            ([, width, borderStyle, color]) =>
              Number.parseFloat(width) > 0 &&
              borderStyle !== 'none' &&
              color !== 'rgba(0, 0, 0, 0)'
          ),
          visibleBackground:
            style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        };
      };
      const titlebar = document.querySelector('.window-bar');
      const titlebarRect = titlebar?.getBoundingClientRect();
      const titlebarItems = ['.brand-button', '.workspace-selector'].map((selector) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect === undefined
          ? null
          : {
              selector,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              center: rect.top + rect.height / 2,
              height: rect.height
            };
      });
      const titlebarCenter =
        titlebarRect === undefined
          ? null
          : titlebarRect.top + titlebarRect.height / 2;
      return {
        newWorkspace: measure(findButton('New Workspace')),
        newSession: measure(findButton('New session')),
        promptToggle: measure(findButton('Prompt')),
        promptDefaultCollapsed: (() => {
          const button = document.querySelector(
            'button[aria-controls="prompt-composer"]'
          );
          const panel = document.querySelector('#prompt-composer');
          return button instanceof HTMLButtonElement &&
            button.getAttribute('aria-expanded') === 'false' &&
            panel instanceof HTMLElement &&
            getComputedStyle(panel).display === 'none';
        })(),
        titlebarGeometry:
          titlebarRect === undefined ||
          titlebarCenter === null ||
          titlebarItems.some((item) => item === null)
            ? null
            : {
                titlebarTop: titlebarRect.top,
                titlebarBottom: titlebarRect.bottom,
                titlebarCenter,
                viewportWidth: window.innerWidth,
                items: titlebarItems
              }
      };
    })()
  `);
  const {
    titlebarGeometry,
    promptDefaultCollapsed,
    ...actions
  } = result;
  for (const [name, measurement] of Object.entries(actions)) {
    assert.notEqual(measurement, null, `${name} button is missing`);
    assert.equal(
      measurement.labelFits,
      true,
      `${name} button label is clipped: ${JSON.stringify(measurement)}`
    );
    assert.equal(
      measurement.inViewport,
      true,
      `${name} button is outside the viewport: ${JSON.stringify(measurement)}`
    );
    assert.equal(
      measurement.hitTarget,
      true,
      `${name} button is covered: ${JSON.stringify(measurement)}`
    );
    assert.equal(
      measurement.visibleBorder,
      true,
      `${name} button has no visible border: ${JSON.stringify(measurement)}`
    );
    assert.equal(
      measurement.visibleBackground,
      true,
      `${name} button has no visible background: ${JSON.stringify(measurement)}`
    );
  }
  assert.notEqual(titlebarGeometry, null, 'titlebar items are missing');
  assert.equal(
    promptDefaultCollapsed,
    true,
    'Prompt Composer is not collapsed by default'
  );
  const [brandGeometry, selectorGeometry] = titlebarGeometry.items;
  assert.equal(
    brandGeometry.top >= titlebarGeometry.titlebarTop &&
      brandGeometry.bottom <= titlebarGeometry.titlebarBottom &&
      Math.abs(brandGeometry.center - titlebarGeometry.titlebarCenter) <= 1,
    true,
    `brand is not centered inside the native titlebar: ${JSON.stringify(titlebarGeometry)}`
  );
  assert.equal(
    selectorGeometry.left >= 0 &&
      selectorGeometry.right <= titlebarGeometry.viewportWidth &&
      selectorGeometry.top >= titlebarGeometry.titlebarTop &&
      selectorGeometry.top < titlebarGeometry.titlebarBottom &&
      selectorGeometry.bottom > titlebarGeometry.titlebarBottom &&
      selectorGeometry.height >= 48,
    true,
    `floating Workspace capsule does not bridge titlebar and canvas: ${JSON.stringify(titlebarGeometry)}`
  );
  return actions;
}

async function assertEphemeralShellGeometry(client) {
  const result = await client.evaluate(`
    (() => {
      const normalize = (value) =>
        value?.replace(/\\s+/gu, ' ').trim() ?? '';
      const visible = (element) => {
        if (!(element instanceof HTMLElement)) return false;
        const rect = element.getBoundingClientRect();
        return getComputedStyle(element).display !== 'none' &&
          rect.width > 0 && rect.height > 0;
      };
      const measure = (element) => {
        if (!(element instanceof HTMLElement)) return null;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          left: rect.left,
          visible: visible(element),
          inViewport: rect.left >= 0 && rect.right <= window.innerWidth &&
            rect.top >= 0 && rect.bottom <= window.innerHeight,
          hitTarget: hit !== null && element.contains(hit),
          visibleBorder: Number.parseFloat(style.borderTopWidth) > 0 &&
            style.borderTopStyle !== 'none' &&
            style.borderTopColor !== 'rgba(0, 0, 0, 0)',
          visibleBackground:
            style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        };
      };
      const buttons = [...document.querySelectorAll('button')];
      const findButton = (label) => buttons.find(
        (button) => normalize(button.textContent) === label
      );
      const frame = document.querySelector('.workspace-frame');
      const pane = document.querySelector('.terminal-pane');
      const surface = document.querySelector('.terminal-surface');
      const frameRect = frame?.getBoundingClientRect();
      const paneRect = pane?.getBoundingClientRect();
      const surfaceRect = surface?.getBoundingClientRect();
      const workspacePicker = document.querySelector('.workspace-picker');
      const titlebar = document.querySelector('.window-bar');
      const titlebarRect = titlebar?.getBoundingClientRect();
      const titleActions = [
        document.querySelector('.window-actions button[title$="theme"]'),
        document.querySelector('.window-actions .tabs-toggle'),
        document.querySelector('.window-actions .files-toggle')
      ].map(measure);
      const measuredTitleActions = titleActions.filter(
        (measurement) => measurement !== null
      );
      return {
        newWorkspace: measure(findButton('New Workspace')),
        newSession: measure(findButton('New session')),
        titleActions,
        titleActionRightGap:
          window.innerWidth - Math.max(
            ...measuredTitleActions.map((measurement) => measurement.right)
          ),
        workspaceInsideSessionSidebar:
          workspacePicker?.closest('.session-sidebar') !== null,
        terminalHeadingCount:
          document.querySelectorAll('.terminal-heading').length,
        agentRoadmapCount:
          document.querySelectorAll('.roadmap, #adapter-roadmap-heading').length,
        commandDockCount:
          document.querySelectorAll('.terminal-statusbar').length,
        promptComposerCount:
          document.querySelectorAll('#prompt-composer').length,
        geometry:
          frameRect === undefined || paneRect === undefined ||
          surfaceRect === undefined || titlebarRect === undefined
            ? null
            : {
                titlebarHeight: titlebarRect.height,
                frameHeight: frameRect.height,
                paneTopGap: paneRect.top - frameRect.top,
                paneBottomGap: frameRect.bottom - paneRect.bottom,
                surfaceCoverage: surfaceRect.height / frameRect.height,
                paneInside:
                  paneRect.left >= frameRect.left &&
                  paneRect.right <= frameRect.right &&
                  paneRect.top >= frameRect.top &&
                  paneRect.bottom <= frameRect.bottom
              }
      };
    })()
  `);

  for (const [name, measurement] of Object.entries({
    newWorkspace: result.newWorkspace,
    newSession: result.newSession
  })) {
    assert.notEqual(measurement, null, `${name} button is missing`);
    assert.equal(measurement.visible, true, `${name} button is hidden`);
    assert.equal(measurement.inViewport, true, `${name} leaves the viewport`);
    assert.equal(measurement.hitTarget, true, `${name} is covered`);
    assert.equal(measurement.visibleBorder, true, `${name} has no border`);
    assert.equal(
      measurement.visibleBackground,
      true,
      `${name} has no background`
    );
  }
  assert.equal(
    result.titleActions.every(
      (measurement) =>
        measurement !== null &&
        measurement.visible &&
        measurement.inViewport &&
        measurement.hitTarget
    ),
    true,
    `title-bar actions are not all reachable: ${JSON.stringify(result.titleActions)}`
  );
  assert.equal(
    result.titleActionRightGap >= 128 &&
      result.titleActionRightGap <= 154,
    true,
    `title-bar actions do not end beside the native caption controls: ${JSON.stringify(result)}`
  );
  assert.equal(result.workspaceInsideSessionSidebar, true);
  assert.equal(result.terminalHeadingCount, 0, 'terminal heading still exists');
  assert.equal(result.agentRoadmapCount, 0, 'AGENTS roadmap still exists');
  assert.equal(result.commandDockCount, 0, 'bottom command dock still exists');
  assert.equal(result.promptComposerCount, 0, 'Prompt Composer still exists');
  assert.notEqual(result.geometry, null, 'terminal geometry is missing');
  assert.equal(result.geometry.titlebarHeight <= 48, true);
  assert.equal(result.geometry.paneTopGap <= 10, true);
  assert.equal(result.geometry.paneBottomGap <= 14, true);
  assert.equal(result.geometry.surfaceCoverage >= 0.96, true);
  assert.equal(result.geometry.paneInside, true);
  return result;
}

async function assertLiveWorkspaceFiles(
  client,
  workspaceId,
  workspaceRoot
) {
  const rootEvidence = await waitFor(
    async () => {
      const evidence = await client.evaluate(`
        (async () => {
          const result = await window.wayterminal.files.listDirectory({
            workspaceId: ${JSON.stringify(workspaceId)},
            relativePath: ''
          });
          const rows = [...document.querySelectorAll('.file-tree .tree-row')];
          const marker = rows.find(
            (row) => row.getAttribute('title')?.startsWith('workspace-live.txt')
          );
          const folder = rows.find(
            (row) => row.getAttribute('title') === 'live-folder'
          );
          const rootNote = document.querySelector('.snapshot-note');
          return {
            result,
            markerVisible: marker instanceof HTMLButtonElement,
            markerTitle: marker?.getAttribute('title') ?? null,
            folderVisible: folder instanceof HTMLButtonElement,
            rootNote: rootNote?.getAttribute('title') ?? null,
            staticSnapshotCopyPresent:
              document.body.textContent?.includes('Project snapshot') === true
          };
        })()
      `);
      return evidence.result.ok &&
        evidence.markerVisible &&
        evidence.folderVisible
        ? evidence
        : null;
    },
    'live Workspace root files'
  );
  assert.equal(rootEvidence.result.value.workspaceId, workspaceId);
  assert.equal(rootEvidence.result.value.directory, '');
  assert.equal(
    rootEvidence.result.value.entries.some(
      (entry) => entry.relativePath === 'workspace-live.txt'
    ),
    true
  );
  assert.equal(rootEvidence.rootNote, workspaceRoot);
  assert.equal(rootEvidence.staticSnapshotCopyPresent, false);

  await client.evaluate(`
    (() => {
      const folder = [...document.querySelectorAll('.file-tree .folder-row')]
        .find((row) => row.getAttribute('title') === 'live-folder');
      if (!(folder instanceof HTMLButtonElement)) {
        throw new Error('live-folder row is missing');
      }
      folder.click();
    })()
  `);
  const nestedEvidence = await waitFor(
    async () => {
      const evidence = await client.evaluate(`
        (() => {
          const nested = [...document.querySelectorAll('.file-tree .file-row')]
            .find(
              (row) => row.getAttribute('title')?.startsWith(
                'live-folder/inside.txt'
              )
            );
          return nested instanceof HTMLButtonElement
            ? {
                tagName: nested.tagName,
                title: nested.getAttribute('title'),
                text: nested.textContent?.trim() ?? ''
              }
            : null;
        })()
      `);
      return evidence;
    },
    'lazy nested Workspace files'
  );
  assert.match(nestedEvidence.title, /double-click to open/u);
  return { rootEvidence, nestedEvidence };
}

async function createSessionFromUi(client) {
  const before = await bootstrap(client);
  const beforeIds = new Set(
    before.activeWorkspace.sessions.map((item) => item.session.id)
  );
  await waitForEnabledButton(client, 'New session');
  await clickButton(client, 'New session');
  const created = await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      return (
        snapshot.activeWorkspace.sessions.find(
          (item) => !beforeIds.has(item.session.id)
        ) ?? null
      );
    },
    'New Session creation'
  );
  await waitForSessionHost(client, created.session.id, created.session.title);
  return created.session.id;
}

async function splitFromUi(client, direction) {
  const label = direction === 'horizontal' ? 'Split H' : 'Split V';
  const before = await bootstrap(client);
  const beforeIds = new Set(
    before.activeWorkspace.sessions.map((item) => item.session.id)
  );
  await waitForEnabledButton(
    client,
    label,
    '.terminal-controls button'
  );
  await clickButton(client, label, '.terminal-controls button');
  const created = await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      return (
        snapshot.activeWorkspace.sessions.find(
          (item) => !beforeIds.has(item.session.id)
        ) ?? null
      );
    },
    `${label} Session creation`
  );
  await waitForSessionHost(client, created.session.id, created.session.title);
  return created.session.id;
}

async function waitForStartedSession(client, sessionId, label) {
  const outcome = await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      const live =
        snapshot.liveRuns.find(
          (candidate) => candidate.sessionId === sessionId
        ) ?? null;
      if (live !== null) {
        return { live };
      }
      const error = await client.evaluate(`
        document.querySelector('.error-panel')?.textContent
          ?.replace(/\\s+/gu, ' ').trim() ?? null
      `);
      return error === null ? null : { error };
    },
    `${label} for Session ${sessionId}`,
    20_000
  );
  if (outcome.error !== undefined) {
    throw new Error(
      `Run start for Session ${sessionId} failed visibly: ${outcome.error}`
    );
  }
  const { live } = outcome;
  liveSessionIds.add(sessionId);
  await waitForRendererRunning(client, sessionId);
  await waitForPowerShellPrompt(client, live.run.id);
  return live;
}

async function waitForRendererRunning(client, sessionId) {
  await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      if (
        snapshot.activeWorkspace?.layout?.activeSessionId !== sessionId
      ) {
        return false;
      }
      return await client.evaluate(`
        (() => {
          const rowStatus = document.querySelector(
            '.session-row.active .session-state code'
          )?.textContent?.trim();
          return rowStatus === 'running' &&
            document.querySelector('.terminal-statusbar') === null &&
            document.querySelector('#prompt-composer') === null;
        })()
      `);
    },
    `Renderer running state for Session ${sessionId}`,
    20_000
  );
}

async function waitForPowerShellPrompt(client, runId, afterText) {
  await waitFor(
    async () => {
      const events = await client.evaluate(
        'window.__wp45DataEvents ?? []'
      );
      const text = compactTerminalText(
        events
          .filter((event) => event.runId === runId)
          .map((event) => event.data)
          .join('')
      );
      const afterIndex =
        afterText === undefined ? 0 : text.lastIndexOf(afterText);
      if (afterIndex === -1) {
        return false;
      }
      const promptStart = text.indexOf(
        'PS ',
        afterIndex + (afterText?.length ?? 0)
      );
      return (
        promptStart !== -1 &&
        text.indexOf('>', promptStart + 3) !== -1
      );
    },
    `PowerShell prompt for Run ${runId}`,
    20_000
  );
}

async function waitForSessionHost(client, sessionId, title) {
  await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      if (
        snapshot.activeWorkspace?.layout?.activeSessionId !== sessionId
      ) {
        return false;
      }
      return await client.evaluate(`
        (() => {
          const activeTitle = document.querySelector(
            '.session-row.active strong'
          )?.textContent?.trim();
          const activeShellProfile = document.querySelector(
            '.session-row.active .session-copy small'
          )?.textContent?.trim();
          const terminalHosts = [
            ...document.querySelectorAll('.terminal-host')
          ];
          return ${
            title === undefined
              ? 'activeTitle !== undefined'
              : `activeTitle === ${JSON.stringify(title)}`
          } &&
            terminalHosts.length > 0 &&
            terminalHosts.every(
              (host) =>
                host.querySelectorAll(':scope > .xterm').length === 1
            ) &&
            activeShellProfile === 'powershell-7';
        })()
      `);
    },
    `mounted terminal host for Session ${sessionId}`,
    20_000
  );
}

async function stopSession(client, sessionId) {
  const result = await client.evaluate(`
    window.wayterminal.session.stop(${JSON.stringify({ sessionId })})
  `);
  expectOk(result, `session.stop(${sessionId})`);
  await waitFor(
    async () => {
      const snapshot = await bootstrap(client);
      return !snapshot.liveRuns.some(
        (candidate) => candidate.sessionId === sessionId
      );
    },
    `Run stop for Session ${sessionId}`,
    20_000
  );
  liveSessionIds.delete(sessionId);
}

async function assertRunCwd(client, live, expectedRoot, marker) {
  await client.evaluate('window.__wp45DataEvents = []');
  const expectedSignature = createHash('sha256')
    .update(expectedRoot, 'utf8')
    .digest('hex')
    .toUpperCase()
    .slice(0, 32);
  const command =
    `([Convert]::ToHexString(` +
    `[Security.Cryptography.SHA256]::HashData(` +
    `[Text.Encoding]::UTF8.GetBytes((Get-Location).Path)))).Substring(0,32)\r`;
  expectOk(
    await client.evaluate(`
      window.wayterminal.terminal.write(${JSON.stringify({
        runId: live.run.id,
        data: command
      })})
    `),
    `terminal.write(${marker})`
  );
  try {
    await waitFor(
      async () => {
        const events = await client.evaluate(
          'window.__wp45DataEvents ?? []'
        );
        const text = events
          .filter((event) => event.runId === live.run.id)
          .map((event) => event.data)
          .join('');
        return compactTerminalText(text).includes(expectedSignature);
      },
      `${marker} output`,
      20_000
    );
  } catch (cause) {
    const events = await client.evaluate(
      'window.__wp45DataEvents ?? []'
    );
    const matchingEvents = events.filter(
      (event) => event.runId === live.run.id
    );
    const text = matchingEvents
      .map((event) => event.data)
      .join('');
    const compact = compactTerminalText(text);
    const diagnostics = {
      matchingEventCount: matchingEvents.length,
      receivedByteLength: Buffer.byteLength(text, 'utf8'),
      expectedSignatureSeen: compact.includes(expectedSignature),
      observedSignatures: compact.match(/[A-F0-9]{32}/gu) ?? []
    };
    throw new Error(
      `${marker} output diagnostics: ${JSON.stringify(diagnostics)}`,
      { cause }
    );
  }
  await waitForPowerShellPrompt(client, live.run.id, expectedSignature);
}

/**
 * Read the shipped floor out of the renderer source instead of restating it, so
 * the matrix can never assert a value production no longer uses.
 */
function readPaneContrastFloor() {
  const source = readFileSync(
    path.join(
      desktopDirectory,
      'src-renderer',
      'composables',
      'session-pane-registry.ts'
    ),
    'utf8'
  );
  const declared = source.match(
    /TERMINAL_MINIMUM_CONTRAST_RATIO\s*=\s*([0-9]+(?:\.[0-9]+)?)/u
  );
  assert.equal(
    declared !== null,
    true,
    'session-pane-registry.ts no longer declares TERMINAL_MINIMUM_CONTRAST_RATIO'
  );
  const floor = Number.parseFloat(declared[1]);
  assert.equal(
    floor >= 4.5,
    true,
    `pane legibility floor regressed below WCAG AA: ${floor}`
  );
  return floor;
}

/** WCAG relative luminance for a `rgb(r, g, b)` computed-style string. */
function computedRelativeLuminance(css) {
  const channels = css
    .replace(/^rgba?\(|\)$/gu, '')
    .split(',')
    .slice(0, 3)
    .map((part) => {
      const value = Number.parseFloat(part.trim()) / 255;
      return value <= 0.039_28
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  return (
    0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  );
}

function computedContrastRatio(a, b) {
  const first = computedRelativeLuminance(a);
  const second = computedRelativeLuminance(b);
  return (
    (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
  );
}

/**
 * End-to-end proof of the pane legibility floor, through the real PTY and the
 * real renderer. The probe reproduces exactly what Codex v0.146.0 does to its
 * composer — a hardcoded `48;2;41;41;41` background with no foreground SGR —
 * so the glyphs inherit the pane default. Untreated on the light palette that
 * pair renders at 1.02:1 and the text is invisible; xterm's per-cell floor must
 * lift the rendered foreground instead, without WayTerminal touching a byte.
 */
async function assertPaneContrastFloor(client, live, minimumContrastRatio) {
  const marker = 'WTCONTRASTPROBE';
  // The clipboard cases leave text at the prompt. Cancel that line rather
  // than submitting it, so no bogus command error precedes the probe.
  expectOk(
    await client.evaluate(`
      window.wayterminal.terminal.write(${JSON.stringify({
        runId: live.run.id,
        data: '\u0003\r'
      })})
    `),
    'terminal.write(contrast floor clear pending input)'
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  /*
   * Pin the host's colour rendering before emitting the band. PowerShell 7
   * strips ANSI from its own output whenever `$PSStyle.OutputRendering` is
   * `PlainText`, which it selects for reasons outside this probe's control
   * (NO_COLOR, a TERM it does not like, redirection detection). When that
   * happens the marker text still arrives and only the colour is gone, so the
   * probe looks alive while measuring nothing — observed twice. What is under
   * test is how the emulator *renders* a hardcoded background, not how a shell
   * decides to colour its output, so state the requirement instead of
   * inheriting it. Guarded because Windows PowerShell 5.1 has no $PSStyle.
   */
  const command =
    `if ($null -ne $PSStyle) { $PSStyle.OutputRendering = 'Ansi' }; ` +
    `Write-Host ([char]27 + "[48;2;41;41;41m" + ` +
    `${JSON.stringify(marker)} + [char]27 + "[0m")\r`;
  expectOk(
    await client.evaluate(`
      window.wayterminal.terminal.write(${JSON.stringify({
        runId: live.run.id,
        data: command
      })})
    `),
    'terminal.write(contrast floor probe)'
  );
  const readBandCells = async () =>
    await client.evaluate(`
      (() => {
        const spans = [
          ...document.querySelectorAll('.xterm-rows span')
        ].filter((span) => {
          const style = getComputedStyle(span);
          return (
            style.backgroundColor === 'rgb(41, 41, 41)' &&
            (span.textContent ?? '').trim().length > 0
          );
        });
        return spans.map((span) => ({
          text: span.textContent,
          color: getComputedStyle(span).color,
          background: getComputedStyle(span).backgroundColor
        }));
      })()
    `);
  let cells;
  try {
    cells = await waitFor(
      async () => {
        const observed = await readBandCells();
        const rendered = observed.map((cell) => cell.text).join('');
        return rendered.includes(marker) ? observed : false;
      },
      'agent-hardcoded band rendered in the pane',
      20_000
    );
  } catch (cause) {
    const events = await client.evaluate('window.__wp45DataEvents ?? []');
    const text = compactTerminalText(
      events
        .filter((event) => event.runId === live.run.id)
        .map((event) => event.data)
        .join('')
    );
    const paneSurvey = await client.evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.xterm-rows')];
        const spans = rows.flatMap((row) => [...row.querySelectorAll('span')]);
        const backgrounds = new Map();
        for (const span of spans) {
          const key = getComputedStyle(span).backgroundColor;
          backgrounds.set(key, (backgrounds.get(key) ?? 0) + 1);
        }
        return {
          rowContainers: rows.length,
          spanCount: spans.length,
          backgrounds: [...backgrounds.entries()]
        };
      })()
    `);
    const markerSeenInPtyOutput = text.includes(marker);
    const bandCellsFound = (await readBandCells()).length;
    /*
     * Marker text present with no coloured cell anywhere in the pane means the
     * SGR never reached the emulator. Report that as an observation, not a
     * diagnosis: the probe cannot see *why* — a host that rendered PlainText
     * despite the pinned `$PSStyle.OutputRendering`, or a row that left the
     * rendered viewport, look identical from here. Naming a single cause here
     * previously sent a reader after NO_COLOR when NO_COLOR was not set.
     */
    const noColourReachedEmulator =
      markerSeenInPtyOutput &&
      bandCellsFound === 0 &&
      paneSurvey.backgrounds.every(
        ([background]) => background === 'rgba(0, 0, 0, 0)'
      );
    throw new Error(
      `contrast floor probe diagnostics: ${JSON.stringify({
        markerSeenInPtyOutput,
        bandCellsFound,
        noColourReachedEmulator,
        hint: noColourReachedEmulator
          ? 'marker text arrived but no cell in the pane carries any background: the SGR did not reach the emulator. Candidates, in order: the host rendered PlainText anyway, NO_COLOR in the environment the app inherited, or the probe row is outside the rendered viewport. This is not a floor regression — the floor cannot act on a cell that has no background.'
          : 'the band reached the emulator but its rendered foreground was not measurable',
        paneSurvey,
        ptyTail: text.slice(-600)
      })}`,
      { cause }
    );
  }
  const worst = cells.reduce((lowest, cell) => {
    const ratio = computedContrastRatio(cell.color, cell.background);
    return lowest === null || ratio < lowest.ratio
      ? { ratio, color: cell.color, background: cell.background }
      : lowest;
  }, null);
  assert.equal(
    worst !== null,
    true,
    'contrast probe rendered no cell on the agent-hardcoded band'
  );
  // Tolerance covers only 8-bit channel rounding in xterm's search for a
  // conforming foreground, not a genuine shortfall: white on this band reaches
  // 14.5:1, so the floor is comfortably achievable here.
  assert.equal(
    worst.ratio + 0.05 >= minimumContrastRatio,
    true,
    `text on the agent-hardcoded band renders below the pane legibility ` +
      `floor: ${JSON.stringify(worst)} against ${minimumContrastRatio}`
  );
  await waitForPowerShellPrompt(client, live.run.id, marker);
  return worst;
}

async function assertPromptDeliveredOnce(
  client,
  live,
  sessionId,
  content,
  expectedOutput,
  prefix,
  suffix,
  logSecret
) {
  await client.evaluate('window.__wp45DataEvents = []');
  await setPromptDraftInUi(client, content);
  await waitFor(
    async () =>
      (await client.evaluate(`
        (() => {
          const button = document.querySelector('.prompt-send');
          return button instanceof HTMLButtonElement &&
            !button.disabled;
        })()
      `)) === true,
    'enabled Prompt send action',
    20_000
  );
  await confirmReadableSession(client, sessionId);
  await client.evaluate(`
    (() => {
      const button = document.querySelector('.prompt-send');
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error('Prompt send button is missing');
      }
      button.click();
      return true;
    })()
  `);

  const result = await waitFor(
    async () => {
      const snapshot = await loadPrompt(client, sessionId);
      const entry =
        snapshot.history.find(
          (candidate) => candidate.content === content
        ) ?? null;
      return snapshot.draft.content === '' && entry !== null
        ? { snapshot, entry }
        : null;
    },
    'durable Prompt delivery history',
    20_000
  );
  await waitForPromptDraftInUi(client, '');
  assert.equal(result.entry.sessionId, sessionId);
  assert.equal(result.entry.runId, live.run.id);

  await waitFor(
    async () => {
      const events = await client.evaluate(
        'window.__wp45DataEvents ?? []'
      );
      const text = events
        .filter((event) => event.runId === live.run.id)
        .map((event) => event.data)
        .join('');
      return collectDelimitedCandidates(
        text,
        prefix,
        suffix
      ).includes(expectedOutput)
        ? true
        : null;
    },
    'Prompt terminal output',
    20_000
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const events = await client.evaluate(
    'window.__wp45DataEvents ?? []'
  );
  const terminalText = events
    .filter((event) => event.runId === live.run.id)
    .map((event) => event.data)
    .join('');
  assert.equal(
    collectDelimitedCandidates(
      terminalText,
      prefix,
      suffix
    ).filter((candidate) => candidate === expectedOutput).length,
    1,
    'The exact Prompt output was not observed exactly once'
  );

  await waitFor(
    () => {
      const log = readFileSync(
        path.join(validationDirectory, 'initial-stdout.log'),
        'utf8'
      );
      const phases = [
        ...log.matchAll(
          new RegExp(
            `"phase":"([^"]+)".*?"submissionId":"${result.entry.submissionId}"`,
            'gu'
          )
        )
      ].map((match) => match[1]);
      return [
        'started',
        'target-verified',
        'terminal-write',
        'persistence'
      ].every((phase) => phases.includes(phase))
        ? true
        : null;
    },
    'Prompt structured phase logs'
  );
  const structuredLog = readFileSync(
    path.join(validationDirectory, 'initial-stdout.log'),
    'utf8'
  );
  assert.equal(
    structuredLog.includes(logSecret),
    false,
    'Prompt content leaked into structured logs'
  );

  await client.evaluate(`
    (() => {
      const select = document.querySelector(
        'select[aria-label="Reuse a recent Prompt"]'
      );
      if (!(select instanceof HTMLSelectElement)) {
        throw new Error('Prompt history selector is missing');
      }
      select.value = ${JSON.stringify(result.entry.submissionId)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()
  `);
  await waitForPromptDraftInUi(client, content);
  return result.entry;
}

function writeSystemClipboard(text) {
  const command = [
    '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
    '$value = [Console]::In.ReadToEnd()',
    'Set-Clipboard -Value $value'
  ].join('; ');
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      command
    ],
    {
      encoding: 'utf8',
      input: text,
      windowsHide: true
    }
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  assert.equal(
    result.status,
    0,
    `Failed to set the Windows clipboard: ${result.stderr.trim()}`
  );
}

async function assertClipboardPasteDeliveredOnce(
  client,
  live,
  shortcut,
  clipboardText
) {
  await client.evaluate('window.__wp45DataEvents = []');
  writeSystemClipboard(clipboardText);
  await client.send('Page.bringToFront');
  const focused = await client.evaluate(`
    (() => {
      const textarea = document.querySelector(
        '.layout-pane.active .xterm-helper-textarea'
      );
      if (!(textarea instanceof HTMLTextAreaElement)) {
        throw new Error('Active xterm textarea is missing');
      }
      textarea.focus();
      return document.activeElement === textarea;
    })()
  `);
  assert.equal(focused, true, 'Active xterm textarea did not receive focus');

  await client.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...shortcut
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    ...shortcut
  });

  await waitFor(
    async () => {
      const events = await client.evaluate(
        'window.__wp45DataEvents ?? []'
      );
      const output = compactTerminalText(
        events
          .filter((event) => event.runId === live.run.id)
          .map((event) => event.data)
          .join('')
      );
      return output.includes(clipboardText);
    },
    'clipboard paste PTY echo',
    5_000
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const events = await client.evaluate(
    'window.__wp45DataEvents ?? []'
  );
  const output = compactTerminalText(
    events
      .filter((event) => event.runId === live.run.id)
      .map((event) => event.data)
      .join('')
  );
  const occurrences = output.split(clipboardText).length - 1;
  assert.equal(
    occurrences,
    1,
    `${shortcut.key} clipboard paste echoed ${JSON.stringify(clipboardText)} ${occurrences} times instead of once`
  );
}

/**
 * ConPTY ends a render pass wherever it wrote last, so a pane the user is not
 * typing into must paint no cursor at all. xterm marks the cursor cell with
 * `xterm-cursor` whether or not it is focused and carries the appearance in a
 * second class, so this asserts the painted result: a bar while focused, and
 * neither a style class nor any drawn box-shadow/outline once blurred.
 */
async function assertUnfocusedPaneOwnsNoCursor(client) {
  await client.send('Page.bringToFront');
  const focused = await client.evaluate(`
    (() => {
      const textarea = document.querySelector(
        '.layout-pane.active .xterm-helper-textarea'
      );
      if (!(textarea instanceof HTMLTextAreaElement)) {
        throw new Error('Active xterm textarea is missing');
      }
      textarea.focus();
      return document.activeElement === textarea;
    })()
  `);
  assert.equal(
    focused,
    true,
    'Active xterm textarea did not receive focus for the cursor policy check'
  );

  /*
   * The focused bar is drawn by an inset box-shadow that the blink keyframe
   * clears at 50%, so appearance while focused is read from the class list and
   * only the stable unfocused state is measured from computed style.
   */
  const readCursorPaint = `
    (() => {
      const cursor = document.querySelector(
        '.layout-pane.active .xterm-cursor'
      );
      if (!(cursor instanceof HTMLElement)) {
        return null;
      }
      const style = getComputedStyle(cursor);
      return {
        classes: cursor.className,
        boxShadow: style.boxShadow,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        backgroundColor: style.backgroundColor
      };
    })()
  `;
  const focusedCursor = await waitFor(
    async () => {
      const paint = await client.evaluate(readCursorPaint);
      return paint !== null && /xterm-cursor-bar/u.test(paint.classes)
        ? paint
        : false;
    },
    'focused pane cursor bar',
    15_000
  );

  const blurred = await client.evaluate(`
    (() => {
      const textarea = document.querySelector(
        '.layout-pane.active .xterm-helper-textarea'
      );
      if (!(textarea instanceof HTMLTextAreaElement)) {
        throw new Error('Active xterm textarea disappeared before blur');
      }
      textarea.blur();
      return document.activeElement !== textarea;
    })()
  `);
  assert.equal(blurred, true, 'Active xterm textarea kept focus after blur');

  const unfocusedCursor = await waitFor(
    async () => {
      const paint = await client.evaluate(readCursorPaint);
      if (paint === null) {
        // No cursor cell at all also satisfies "an unfocused pane paints none".
        return { classes: '<absent>', boxShadow: 'none' };
      }
      return /xterm-cursor-(bar|block|underline|outline)/u.test(paint.classes)
        ? false
        : paint;
    },
    'unfocused pane cursor appearance removal',
    15_000
  );
  if (unfocusedCursor.classes !== '<absent>') {
    assert.equal(
      unfocusedCursor.boxShadow,
      'none',
      `Unfocused pane cursor still draws a bar: ${unfocusedCursor.boxShadow}`
    );
    assert.ok(
      unfocusedCursor.outlineStyle === 'none' ||
        unfocusedCursor.outlineWidth === '0px',
      `Unfocused pane cursor still draws an outline: ${unfocusedCursor.outlineStyle} ${unfocusedCursor.outlineWidth}`
    );
  }

  return { focusedCursor, unfocusedCursor };
}

async function closeElectron(instance) {
  let closeRequestError;
  if (instance?.client !== undefined) {
    try {
      await instance.client.send('Browser.close');
    } catch (cause) {
      closeRequestError = cause;
    }
    instance.client.close();
  }
  if (instance?.child === undefined) {
    if (closeRequestError !== undefined) {
      throw closeRequestError;
    }
    return;
  }
  let gracefulExit;
  try {
    gracefulExit = await waitForChildExit(
      instance.child,
      'Electron',
      10_000
    );
  } catch (cause) {
    closeRequestError =
      closeRequestError === undefined
        ? cause
        : new AggregateError(
            [closeRequestError, cause],
            'Electron close request and graceful exit wait both failed'
          );
  }
  if (gracefulExit !== undefined) {
    if (
      gracefulExit.code !== 0 ||
      gracefulExit.signal !== null
    ) {
      throw new AggregateError(
        [closeRequestError].filter(
          (cause) => cause !== undefined
        ),
        `Electron exited uncleanly (code=${gracefulExit.code}, signal=${gracefulExit.signal})`
      );
    }
    verifyPackagedProcessTreeReleased();
    return;
  }

  const pid = instance.child.pid;
  const forced = spawnSync(
    'taskkill.exe',
    ['/PID', String(pid), '/T', '/F'],
    { windowsHide: true, encoding: 'utf8' }
  );
  if (forced.error !== undefined) {
    throw new AggregateError(
      [forced.error, closeRequestError].filter(
        (cause) => cause !== undefined
      ),
      `Electron PID ${pid} did not exit gracefully and forced process-tree cleanup could not start`
    );
  }
  const forcedFailures = [closeRequestError].filter(
    (cause) => cause !== undefined
  );
  if (forced.status !== 0) {
    forcedFailures.push(
      new Error(
        `taskkill exited with code ${forced.status}: ${forced.stderr.trim()}`
      )
    );
  }
  try {
    await waitForChildExit(
      instance.child,
      'forced Electron process-tree cleanup',
      10_000
    );
  } catch (cause) {
    forcedFailures.push(cause);
  }
  if (
    instance.child.exitCode === null &&
    instance.child.signalCode === null
  ) {
    throw new AggregateError(
      forcedFailures,
      `Electron PID ${pid} and its process tree remained alive after forced cleanup`
    );
  }
  throw new AggregateError(
    forcedFailures,
    `Electron PID ${pid} required forced process-tree cleanup after the graceful close deadline`
  );
}

function verifyPackagedProcessTreeReleased() {
  if (externalExecutable === undefined) {
    return;
  }
  assert.equal(
    existsSync(externalExecutable),
    true,
    `Packaged Electron executable disappeared during validation: ${externalExecutable}`
  );
  const result = spawnSync(
    process.execPath,
    [path.join(scriptDirectory, 'wait-for-preview-artifacts.mjs')],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        WAYTERMINAL_PREVIEW_ARTIFACT_PATH: externalExecutable,
        WAYTERMINAL_PREVIEW_ARTIFACT_WAIT_MS: '30000'
      },
      timeout: 35_000,
      windowsHide: true
    }
  );
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.error !== undefined) {
    throw new Error(
      `Failed to verify packaged Electron process-tree release for ${externalExecutable}`,
      { cause: result.error }
    );
  }
  if (result.signal !== null) {
    throw new Error(
      `Packaged Electron process-tree release check terminated by signal ${result.signal}: ${externalExecutable}`
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `Packaged Electron process tree still owns ${externalExecutable}: ${result.stderr.trim()}`
    );
  }
}

async function cleanupValidation() {
  const failures = [];
  releaseElectronFocusLease();
  if (cdp !== undefined) {
    for (const sessionId of [...liveSessionIds]) {
      try {
        await stopSession(cdp, sessionId);
      } catch (cause) {
        failures.push(
          new Error(`Failed to stop validation Session ${sessionId}`, {
            cause
          })
        );
      }
    }
  }
  try {
    await closeElectron(electron);
  } catch (cause) {
    failures.push(
      new Error('Failed to close the validation Electron process tree', {
        cause
      })
    );
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `Validation cleanup failed in ${failures.length} operation(s)`
    );
  }
}

async function waitFor(
  probe,
  description,
  timeoutMs = 10_000,
  throwOnTimeout = true
) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) {
        return value;
      }
    } catch (cause) {
      lastError = cause;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!throwOnTimeout) {
    return false;
  }
  throw new Error(
    `Timed out waiting for ${description}${
      lastError instanceof Error ? `: ${lastError.message}` : ''
    }`
  );
}

function collectDelimitedCandidates(text, prefix, suffix) {
  const candidates = [];
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const prefixIndex = text.indexOf(prefix, searchFrom);
    if (prefixIndex === -1) {
      break;
    }
    const valueStart = prefixIndex + prefix.length;
    const suffixIndex = text.indexOf(suffix, valueStart);
    if (suffixIndex === -1) {
      break;
    }
    candidates.push(
      text
        .slice(valueStart, suffixIndex)
        .replaceAll(ansiOscPattern, '')
        .replaceAll(ansiCsiPattern, '')
        .replaceAll(/\r\n|\n|\r/gu, '')
        .trim()
    );
    searchFrom = suffixIndex + suffix.length;
  }
  return candidates;
}

function compactTerminalText(text) {
  return text
    .replaceAll(ansiOscPattern, '')
    .replaceAll(ansiCsiPattern, '')
    .replaceAll(/\r\n|\n|\r/gu, '');
}

async function captureRendererScreenshot(client, outputPath) {
  const width = screenshotWidth;
  const height = screenshotHeight;
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: width,
    screenHeight: height
  });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const viewport = await client.evaluate(`
    ({
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio
    })
  `);
  assert.equal(viewport.width, width);
  assert.equal(viewport.height, height);
  assert.equal(
    Math.abs(viewport.devicePixelRatio - 1) < 0.000_001,
    true,
    `Expected devicePixelRatio 1, got ${viewport.devicePixelRatio}`
  );
  const capture = await client.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false
  });
  writeFileSync(outputPath, Buffer.from(capture.data, 'base64'));
  await client.send('Emulation.clearDeviceMetricsOverride');
  return viewport;
}

async function assertGlassShellResponsive(client) {
  const results = [];
  for (const width of [1120, 800]) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 923,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: width,
      screenHeight: 923
    });
    await new Promise((resolve) => setTimeout(resolve, 350));
    const result = await client.evaluate(`
      (() => {
        const isVisible = (selector) => {
          const element = document.querySelector(selector);
          if (!(element instanceof HTMLElement)) {
            return false;
          }
          const rect = element.getBoundingClientRect();
          return getComputedStyle(element).display !== 'none' &&
            rect.width > 0 && rect.height > 0;
        };
        const insideViewport = (selector) => {
          const element = document.querySelector(selector);
          if (!(element instanceof HTMLElement)) {
            return false;
          }
          const rect = element.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= window.innerWidth &&
            rect.top >= 0 && rect.bottom <= window.innerHeight;
        };
        return {
          width: window.innerWidth,
          horizontalOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
          sessionVisible: isVisible('.session-sidebar'),
          filesVisible: isVisible('.file-sidebar'),
          tabsToggleVisible: isVisible('.window-actions .tabs-toggle'),
          filesToggleVisible: isVisible('.window-actions .files-toggle'),
          selectorInside:
            !isVisible('.session-sidebar') ||
            insideViewport('.sidebar-workspace .workspace-picker'),
          commandDockAbsent:
            document.querySelector('.terminal-statusbar') === null,
          promptComposerAbsent:
            document.querySelector('#prompt-composer') === null,
          terminalHeadingAbsent:
            document.querySelector('.terminal-heading') === null
        };
      })()
    `);
    assert.equal(result.width, width);
    assert.equal(
      result.horizontalOverflow,
      false,
      `glass shell overflows horizontally at ${width}px: ${JSON.stringify(result)}`
    );
    assert.equal(result.selectorInside, true);
    assert.equal(result.commandDockAbsent, true);
    assert.equal(result.promptComposerAbsent, true);
    assert.equal(
      result.terminalHeadingAbsent,
      true,
      `terminal heading returned at ${width}px: ${JSON.stringify(result)}`
    );
    if (width === 1120) {
      assert.equal(result.sessionVisible, true);
      assert.equal(result.filesVisible, false);
      assert.equal(result.tabsToggleVisible, true);
      assert.equal(result.filesToggleVisible, true);
    } else {
      assert.equal(result.sessionVisible, false);
      assert.equal(result.filesVisible, false);
      assert.equal(result.tabsToggleVisible, true);
      assert.equal(result.filesToggleVisible, true);
    }
    results.push(result);
  }
  await client.send('Emulation.clearDeviceMetricsOverride');
  await new Promise((resolve) => setTimeout(resolve, 350));
  return results;
}

class CdpClient {
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener(
        'error',
        () => reject(new Error(`Failed to connect CDP WebSocket ${url}`)),
        { once: true }
      );
    });
    return new CdpClient(socket);
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined) {
        return;
      }
      const pending = this.pending.get(message.id);
      if (pending === undefined) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error !== undefined) {
        pending.reject(
          new Error(
            `CDP ${pending.method} failed: ${JSON.stringify(message.error)}`
          )
        );
      } else {
        pending.resolve(message.result);
      }
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        pending.reject(new Error('CDP WebSocket closed'));
      }
      this.pending.clear();
    });
  }

  async send(method, params = {}) {
    const id = ++this.nextId;
    const response = new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
    });
    this.socket.send(JSON.stringify({ id, method, params }));
    return await response;
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (response.exceptionDetails !== undefined) {
      const detail =
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text;
      throw new Error(`Renderer evaluation failed: ${detail}`);
    }
    return response.result.value;
  }

  close() {
    this.socket.close();
  }
}

try {
  electron = await launchElectron('initial');
  cdp = electron.client;
  await installDataCapture(cdp);
  await focusPrimaryThroughSecondInstance(electron, true);

  const empty = await bootstrap(cdp);
  assert.deepEqual(empty.workspaces, []);
  assert.equal(empty.activeWorkspace, null);
  assert.deepEqual(empty.liveRuns, []);
  record('fresh empty database', 'zero Workspaces and zero live Runs');

  let snapshot = await createWorkspace(cdp, 'WayTerminal', allInOneRoot);
  const allInOneId = snapshot.activeWorkspace.workspace.id;
  const initialAllInOneSessionId =
    snapshot.activeWorkspace.sessions[0].session.id;
  assert.equal(
    snapshot.activeWorkspace.sessions[0].session.cwd,
    allInOneRoot
  );
  snapshot = await createWorkspace(cdp, 'Deploy', deployRoot);
  const deployId = snapshot.activeWorkspace.workspace.id;
  assert.equal(snapshot.workspaces.length, 2);
  assert.equal(
    snapshot.activeWorkspace.sessions[0].session.cwd,
    deployRoot
  );
  record(
    'create two Workspaces',
    `WayTerminal=${allInOneId}, Deploy=${deployId}, idle Sessions only`
  );

  const duplicate = await cdp.evaluate(`
    window.wayterminal.workspace.create(${JSON.stringify({
      name: 'Equivalent duplicate',
      rootPath: `${allInOneRoot}${path.sep}`
    })})
  `);
  expectFailure(
    duplicate,
    'WORKSPACE_PATH_EXISTS',
    'equivalent Workspace root create'
  );
  record(
    'equivalent root rejection',
    'trailing-separator spelling returned WORKSPACE_PATH_EXISTS'
  );

  await reloadRenderer(cdp);
  await openWorkspaceInUi(cdp, allInOneId);
  const liveWorkspaceFiles = await assertLiveWorkspaceFiles(
    cdp,
    allInOneId,
    allInOneRoot
  );
  record(
    'active Workspace files are live',
    `root marker and lazy nested file came from ${allInOneRoot}; file rows are buttons advertising default-application open and the static project snapshot copy is absent (${liveWorkspaceFiles.nestedEvidence.text})`
  );
  const actionAffordances = focusOnly
    ? await assertEphemeralShellGeometry(cdp)
    : await assertPrimaryActionAffordances(cdp);
  record(
    'primary action affordances',
    focusOnly
      ? `Workspace controls are inside the Session rail; New Workspace ${actionAffordances.newWorkspace.width}px and New session ${actionAffordances.newSession.width}px are reachable; title-bar panel actions end ${actionAffordances.titleActionRightGap.toFixed(1)}px before the native controls; terminal heading, AGENTS roadmap, bottom dock, and Prompt Composer are absent; terminal surface covers ${(actionAffordances.geometry.surfaceCoverage * 100).toFixed(1)}% of the workspace height`
      : `New Workspace ${actionAffordances.newWorkspace.width}px, New session ${actionAffordances.newSession.width}px, and collapsed Prompt ${actionAffordances.promptToggle.width}px; all unclipped, uncovered, bordered, and filled; the brand stays centered in native chrome while the Workspace capsule bridges chrome and canvas`
  );
  const newSessionId = await createSessionFromUi(cdp);
  let live = await waitForStartedSession(
    cdp,
    newSessionId,
    'automatic New Session Run start'
  );
  await assertRunCwd(cdp, live, allInOneRoot, 'WP45_NEW_SESSION_CWD');
  await assertClipboardPasteDeliveredOnce(
    cdp,
    live,
    {
      modifiers: 2,
      key: 'v',
      code: 'KeyV',
      windowsVirtualKeyCode: 86,
      nativeVirtualKeyCode: 86
    },
    '测试文本'
  );
  await assertClipboardPasteDeliveredOnce(
    cdp,
    live,
    {
      modifiers: 8,
      key: 'Insert',
      code: 'Insert',
      windowsVirtualKeyCode: 45,
      nativeVirtualKeyCode: 45
    },
    '第二段文本'
  );
  record(
    'clipboard paste is delivered once',
    'Ctrl+V and Shift+Insert each reached the PTY exactly once'
  );

  const contrastFloor = readPaneContrastFloor();
  const contrastEvidence = await assertPaneContrastFloor(
    cdp,
    live,
    contrastFloor
  );
  record(
    'pane legibility floor survives an agent-hardcoded background',
    `text on a hardcoded 48;2;41;41;41 band renders at ` +
      `${contrastEvidence.ratio.toFixed(2)}:1 ` +
      `(${contrastEvidence.color} on ${contrastEvidence.background}) ` +
      `against the ${contrastFloor}:1 floor, on the light pane palette, with ` +
      `no PTY parsing, ANSI rewriting, or Agent-type palette inference`
  );

  if (screenshotTheme !== undefined) {
    await applyStoredTheme(cdp, screenshotTheme);
    if (screenshotTheme === 'dark') {
      const darkGlass = await assertDarkGlassTones(cdp);
      record(
        'dark glass controls stay restrained',
        `active Session ${darkGlass.activeSession.color}, New session ` +
          `${darkGlass.newSession.color}, Files search ` +
          `${darkGlass.fileSearch.color}; each stays achromatic and within ` +
          '4-16 RGB levels of its sidebar'
      );
    }
  }

  if (screenshotPath !== undefined) {
    if (screenshotContent === 'codex') {
      expectOk(
        await cdp.evaluate(`
          window.wayterminal.terminal.write(
            ${JSON.stringify({
              runId: live.run.id,
              data: '\u0003\r'
            })}
          )
        `),
        'terminal.write(glass-shell clear pending input)'
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      const captureCommand =
        `Set-Location -LiteralPath ${JSON.stringify(projectRoot)}; codex\r`;
      expectOk(
        await cdp.evaluate(`
          window.wayterminal.terminal.write(${JSON.stringify({
            runId: live.run.id,
            data: captureCommand
          })})
        `),
        'terminal.write(glass-shell capture content)'
      );
      await waitFor(
        async () => {
          const events = await cdp.evaluate(
            'window.__wp45DataEvents ?? []'
          );
          return compactTerminalText(
            events
              .filter((event) => event.runId === live.run.id)
              .map((event) => event.data)
              .join('')
          ).includes('OpenAI Codex');
        },
        'glass-shell Codex capture content',
        40_000
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const captureViewport = await captureRendererScreenshot(
      cdp,
      screenshotPath
    );
    record(
      'glass-shell implementation screenshot',
      `${screenshotPath} at ${captureViewport.width}x${captureViewport.height} ` +
        `CSS pixels with ${screenshotContent} content`
    );
    const responsiveResults = await assertGlassShellResponsive(cdp);
    record(
      'glass-shell responsive collapse',
      `1120px hides Files while keeping both title-bar toggles reachable; 800px hides both sidebars; Workspace selector and document stay inside the viewport while the terminal heading, dock, and Prompt Composer remain absent (${responsiveResults.map((result) => result.width).join(' / ')}px)`
    );
  }

  if (focusOnly) {
    const cursorPolicy = await assertUnfocusedPaneOwnsNoCursor(cdp);
    record(
      'unfocused pane paints no cursor',
      `focused pane cursor cell drew a bar (${cursorPolicy.focusedCursor.classes}); after blur the same cell kept no appearance class (${cursorPolicy.unfocusedCursor.classes}) and drew box-shadow ${cursorPolicy.unfocusedCursor.boxShadow}, so a ConPTY cursor park cannot surface as a hollow block in an unfocused pane`
    );

    const contextMenu = await cdp.evaluate(`
      (() => {
        const row = document.querySelector('.session-row.active');
        if (!(row instanceof HTMLElement)) {
          throw new Error('Active Session row is missing');
        }
        const bounds = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: bounds.right - 12,
          clientY: bounds.top + 24,
          button: 2
        }));
        return true;
      })()
    `);
    assert.equal(contextMenu, true);
    const contextMenuEvidence = await waitFor(
      async () => {
        const state = await cdp.evaluate(`
          (() => {
            const menu = document.querySelector('.session-context-menu');
            if (!(menu instanceof HTMLElement)) return null;
            const rect = menu.getBoundingClientRect();
            return {
              labels: [...menu.querySelectorAll('button')].map((button) =>
                button.textContent?.replace(/\\s+/gu, ' ').trim()
              ),
              disabled: [...menu.querySelectorAll('button')].map(
                (button) => button.disabled
              ),
              insideViewport:
                rect.left >= 0 && rect.right <= window.innerWidth &&
                rect.top >= 0 && rect.bottom <= window.innerHeight
            };
          })()
        `);
        return state?.labels.length === 4 ? state : null;
      },
      'Session context menu'
    );
    assert.deepEqual(contextMenuEvidence.labels, [
      'Split H',
      'Split V',
      'Repaint',
      'Close session'
    ]);
    assert.deepEqual(contextMenuEvidence.disabled, [false, false, false, false]);
    assert.equal(contextMenuEvidence.insideViewport, true);
    await cdp.evaluate(`
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true
      }));
      true
    `);
    record(
      'Session context menu owns pane actions',
      'right-click on the exact running Session exposed enabled Split H, Split V, Repaint, and Close session actions inside the viewport'
    );

    const beforeDirectClose = await bootstrap(cdp);
    const closeIndex = beforeDirectClose.activeWorkspace.sessions.findIndex(
      (item) => item.session.id === newSessionId
    );
    assert.notEqual(closeIndex, -1, 'direct-close Session disappeared early');
    await cdp.evaluate(`
      (() => {
        const row = document.querySelectorAll('.session-row')[${closeIndex}];
        const close = row?.querySelector('.session-close');
        if (!(close instanceof HTMLButtonElement)) {
          throw new Error('Direct Session close button is missing');
        }
        if (close.disabled) {
          throw new Error('Direct Session close button is disabled');
        }
        close.click();
        return true;
      })()
    `);
    await waitFor(
      async () => {
        const current = await bootstrap(cdp);
        return !current.activeWorkspace.sessions.some(
          (item) => item.session.id === newSessionId
        ) && !current.liveRuns.some(
          (item) => item.sessionId === newSessionId
        );
      },
      'active Session direct close cleanup',
      20_000
    );
    liveSessionIds.delete(newSessionId);
    await waitFor(
      () =>
        readFileSync(
          path.join(validationDirectory, 'initial-stdout.log'),
          'utf8'
        ).includes(`"event":"session.close.succeeded"`) &&
        readFileSync(
          path.join(validationDirectory, 'initial-stdout.log'),
          'utf8'
        ).includes(`"sessionId":"${newSessionId}"`),
      'structured direct-close success log'
    );
    record(
      'active Session closes in one action',
      `${newSessionId} stopped its live PTY, disappeared with its Run, and logged session.close.succeeded without a separate Stop action`
    );

    const discardSessionId = await createSessionFromUi(cdp);
    await waitForStartedSession(
      cdp,
      discardSessionId,
      'pre-restart disposable Session start'
    );
    const beforeRestart = await bootstrap(cdp);
    const priorSessionIds = beforeRestart.activeWorkspace.sessions.map(
      (item) => item.session.id
    );
    await stopSession(cdp, discardSessionId);
    releaseElectronFocusLease();
    await closeElectron(electron);
    cdp = undefined;
    electron = await launchElectron('ephemeral-restart');
    cdp = electron.client;
    await installDataCapture(cdp);
    const restarted = await waitFor(
      async () => {
        const current = await bootstrap(cdp);
        const sessions = current.activeWorkspace?.sessions ?? [];
        return sessions.length === 1 &&
          sessions[0].session.title === 'Shell 1' &&
          current.liveRuns.length === 1 &&
          current.liveRuns[0].sessionId === sessions[0].session.id
          ? current
          : null;
      },
      'fresh Shell 1 automatic start after full application restart',
      20_000
    );
    const restartedSessionId =
      restarted.activeWorkspace.sessions[0].session.id;
    assert.equal(priorSessionIds.includes(restartedSessionId), false);
    assert.equal(
      restarted.activeWorkspace.layout.activeSessionId,
      restartedSessionId
    );
    liveSessionIds.add(restartedSessionId);
    await waitFor(
      () => {
        const log = readFileSync(
          path.join(validationDirectory, 'ephemeral-restart-stdout.log'),
          'utf8'
        );
        return /"event":"app\.persistence\.initialized"/u.test(log) &&
          /"discardedSessionCount":[1-9][0-9]*/u.test(log);
      },
      'observable startup Session cleanup log'
    );
    record(
      'full restart discards prior Sessions and auto-starts one Shell 1',
      `discarded ${priorSessionIds.length} Active Workspace Session id(s), created ${restartedSessionId}, mounted one single-pane layout, started one Run, and logged non-zero discardedSessionCount`
    );

    if (screenshotPath !== undefined) {
      const restartedRun = restarted.liveRuns[0].run;
      if (screenshotContent === 'codex') {
        const captureCommand =
          `Set-Location -LiteralPath ${JSON.stringify(projectRoot)}; codex\r`;
        expectOk(
          await cdp.evaluate(`
            window.wayterminal.terminal.write(${JSON.stringify({
              runId: restartedRun.id,
              data: captureCommand
            })})
          `),
          'terminal.write(post-restart capture content)'
        );
        await waitFor(
          async () => {
            const events = await cdp.evaluate(
              'window.__wp45DataEvents ?? []'
            );
            return compactTerminalText(
              events
                .filter((event) => event.runId === restartedRun.id)
                .map((event) => event.data)
                .join('')
            ).includes('OpenAI Codex');
          },
          'post-restart Codex capture content',
          40_000
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const captureViewport = await captureRendererScreenshot(
        cdp,
        screenshotPath
      );
      record(
        'post-restart ephemeral shell screenshot',
        `${screenshotPath} at ${captureViewport.width}x${captureViewport.height} ` +
          `CSS pixels with one automatically started Shell 1 and ` +
          `${screenshotContent} content`
      );
    }

    await cleanupValidation();
    report.finishedAt = new Date().toISOString();
    report.status = 'passed';
    persistReport();
    process.stdout.write(`REPORT ${reportPath}\n`);
    process.exit(0);
  }

  /*
   * Both shells ship. The pearl-white glass shell stays the default for a fresh
   * profile and Main's boot baseline, but the choice is now the user's, so this
   * check asserts the restoration cannot be half-applied: the toggle has to be
   * reachable, a stored choice has to survive a real Renderer reload with
   * coherent surfaces, and Main's native title-bar overlay has to follow both
   * ways — an overlay left on the other shell is the visible failure this
   * guards. It replaces the light-only coherence check rather than dropping it,
   * following the precedent set for matrix check 7 in
   * docs/implementation/theme-withdrawal-validation.md.
   */
  const themeToggleSelector = '.window-actions button[title$="theme"]';
  const readThemeSurfaces = async () =>
    await cdp.evaluate(`
      (() => ({
        theme: document.documentElement.dataset['theme'] ?? null,
        toggles: document.querySelectorAll(
          ${JSON.stringify(themeToggleSelector)}
        ).length,
        paper: getComputedStyle(document.documentElement)
          .getPropertyValue('--paper')
          .trim(),
        xtermBackground: getComputedStyle(
          document.querySelector('.xterm-scrollable-element')
        ).backgroundColor,
        viewportBackground: getComputedStyle(
          document.querySelector('.xterm-viewport')
        ).backgroundColor
      }))()
    `);
  const isAchromatic = (css) => {
    const channels = css
      .replace(/^rgba?\(|\)$/gu, '')
      .split(',')
      .slice(0, 3)
      .map((part) => Number.parseInt(part.trim(), 10));
    return channels.every((channel) => channel === channels[0]);
  };

  const lightSurfaces = await readThemeSurfaces();
  assert.equal(
    lightSurfaces.theme,
    'light',
    'a fresh profile must boot the light glass shell Main paints as its baseline'
  );
  assert.equal(
    lightSurfaces.toggles,
    1,
    'shipping both shells must expose exactly one reachable theme toggle'
  );
  assert.equal(
    lightSurfaces.paper,
    '#f7f8f9',
    'the light glass shell --paper must match its xterm base surface'
  );
  assert.equal(
    lightSurfaces.xtermBackground,
    'rgb(247, 248, 249)',
    'xterm background must stay flush with the pearl-white terminal surface'
  );
  assert.equal(
    lightSurfaces.viewportBackground,
    'rgb(247, 248, 249)',
    'xterm viewport gutter must follow the pane palette, not xterm\'s stock #000'
  );

  // A stored dark choice must now be honoured, not clamped away, and it must
  // carry the whole shell with it rather than only the document attribute.
  await cdp.evaluate(`
    localStorage.setItem('wayterminal.theme', 'dark')
  `);
  await reloadRenderer(cdp);
  const darkSurfaces = await waitFor(
    async () => {
      const surfaces = await readThemeSurfaces();
      return surfaces.theme === 'dark' &&
        surfaces.xtermBackground !== lightSurfaces.xtermBackground
        ? surfaces
        : false;
    },
    'stored dark choice honoured across a Renderer reload',
    20_000
  );
  assert.equal(
    darkSurfaces.toggles,
    1,
    'the theme toggle must stay reachable on the dark shell'
  );
  assert.equal(
    darkSurfaces.paper,
    '#2e2e2e',
    'the dark shell --paper must match its xterm base surface'
  );
  assert.equal(
    darkSurfaces.xtermBackground,
    'rgb(46, 46, 46)',
    'xterm background must stay flush with the dark terminal surface'
  );
  assert.equal(
    darkSurfaces.viewportBackground,
    darkSurfaces.xtermBackground,
    'the xterm viewport gutter must follow the dark pane palette too'
  );
  assert.equal(
    isAchromatic(darkSurfaces.xtermBackground),
    true,
    `dark shell surfaces must stay achromatic, got ${darkSurfaces.xtermBackground}`
  );
  const darkGlass = await assertDarkGlassTones(cdp);

  // Round-trip back explicitly rather than clearing the key: the OS preference
  // on a validation host is unknown, and the rest of the matrix should not
  // inherit whichever shell that happens to select.
  await cdp.evaluate(`
    localStorage.setItem('wayterminal.theme', 'light')
  `);
  await reloadRenderer(cdp);
  await waitFor(
    async () => {
      const surfaces = await readThemeSurfaces();
      return (
        surfaces.theme === 'light' &&
        surfaces.toggles === 1 &&
        surfaces.xtermBackground === lightSurfaces.xtermBackground &&
        surfaces.viewportBackground === lightSurfaces.viewportBackground
      );
    },
    'stored light choice restores the glass shell after a Renderer reload',
    20_000
  );
  await waitFor(
    () => {
      const appliedThemes = [
        ...readFileSync(
          path.join(validationDirectory, 'initial-stdout.log'),
          'utf8'
        ).matchAll(
          /"event":"ui\.theme\.applied".*?"theme":"(light|dark)"/gu
        )
      ].map((match) => match[1]);
      // Both shells have to reach Main, or the native overlay can be left
      // painted for a shell the Renderer is no longer showing.
      return appliedThemes.includes('light') && appliedThemes.includes('dark')
        ? appliedThemes
        : null;
    },
    'native title bar overlay applied for both shells in Main logs'
  );
  record(
    'both shells stay coherent end to end',
    `fresh profile boots light (--paper ${lightSurfaces.paper}, xterm ${lightSurfaces.xtermBackground}, viewport gutter ${lightSurfaces.viewportBackground}) with one reachable toggle; a stored dark choice survived a Renderer reload with achromatic surfaces (--paper ${darkSurfaces.paper}, xterm ${darkSurfaces.xtermBackground}) and restrained controls (active Session ${darkGlass.activeSession.color}, New session ${darkGlass.newSession.color}, Files search ${darkGlass.fileSearch.color}); a stored light choice restored the glass shell; Main logged ui.theme.applied for both shells`
  );
  await stopSession(cdp, newSessionId);
  const firstRunId = live.run.id;
  await clickButton(cdp, 'Restart', '.terminal-controls button');
  live = await waitFor(
    async () => {
      const current = await bootstrap(cdp);
      return (
        current.liveRuns.find(
          (candidate) =>
            candidate.sessionId === newSessionId &&
            candidate.run.id !== firstRunId
        ) ?? null
      );
    },
    'Session restart',
    20_000
  );
  liveSessionIds.add(newSessionId);
  await assertRunCwd(cdp, live, allInOneRoot, 'WP45_RESTART_CWD');
  await stopSession(cdp, newSessionId);
  record(
    'new and restarted Session exact CWD',
    `${newSessionId} used ${allInOneRoot} on both Runs`
  );

  const allInOneSplitSessionId = await splitFromUi(cdp, 'horizontal');
  const allInOneLive = await waitForStartedSession(
    cdp,
    allInOneSplitSessionId,
    'automatic Split Run start'
  );
  await assertRunCwd(
    cdp,
    allInOneLive,
    allInOneRoot,
    'WP45_ALLINONE_SPLIT_CWD'
  );
  const allInOneBeforeSwitch = await bootstrap(cdp);

  await openWorkspaceInUi(cdp, deployId);
  const deploySplitSessionId = await splitFromUi(cdp, 'vertical');
  const deployLive = await waitForStartedSession(
    cdp,
    deploySplitSessionId,
    'automatic Split Run start'
  );
  await assertRunCwd(
    cdp,
    deployLive,
    deployRoot,
    'WP45_DEPLOY_SPLIT_CWD'
  );
  snapshot = await bootstrap(cdp);
  assert.equal(snapshot.liveRuns.length, 2);
  assert.equal(
    allInOneBeforeSwitch.activeWorkspace.layout.root.direction,
    'horizontal'
  );
  assert.equal(snapshot.activeWorkspace.layout.root.direction, 'vertical');
  assert.equal(
    new Set(
      allInOneBeforeSwitch.activeWorkspace.sessions.map(
        (item) => item.session.id
      )
    ).has(deploySplitSessionId),
    false
  );
  record(
    'independent Session lists and layouts',
    'WayTerminal horizontal; Deploy vertical; Session identities disjoint'
  );

  const beforeRename = snapshot;
  const renamed = expectOk(
    await cdp.evaluate(`
      window.wayterminal.workspace.rename(${JSON.stringify({
        workspaceId: deployId,
        name: 'Deploy Renamed'
      })})
    `),
    'workspace.rename(Deploy)'
  );
  assert.equal(renamed.activeWorkspace.workspace.cwd, deployRoot);
  assert.deepEqual(
    renamed.activeWorkspace.sessions.map((item) => item.session.id),
    beforeRename.activeWorkspace.sessions.map((item) => item.session.id)
  );
  assert.deepEqual(
    renamed.activeWorkspace.layout,
    beforeRename.activeWorkspace.layout
  );
  const renamedLive = renamed.liveRuns.find(
    (candidate) => candidate.sessionId === deploySplitSessionId
  );
  assert.equal(renamedLive.run.id, deployLive.run.id);
  assert.equal(renamedLive.run.processId, deployLive.run.processId);
  record(
    'rename preserves owned state',
    `Run ${deployLive.run.id} / PID ${deployLive.run.processId} unchanged`
  );

  await openWorkspaceInUi(cdp, allInOneId);
  await openWorkspaceInUi(cdp, deployId);
  const afterSwitch = await bootstrap(cdp);
  const deployAfterSwitch = afterSwitch.liveRuns.find(
    (candidate) => candidate.sessionId === deploySplitSessionId
  );
  assert.equal(deployAfterSwitch.run.id, deployLive.run.id);
  assert.equal(deployAfterSwitch.run.processId, deployLive.run.processId);
  assert.equal(afterSwitch.liveRuns.length, 2);
  await assertRunCwd(
    cdp,
    deployAfterSwitch,
    deployRoot,
    'WP45_SWITCH_RETURN_CONTROL'
  );
  await assertRunCwd(
    cdp,
    allInOneLive,
    allInOneRoot,
    'WP45_HIDDEN_RUN_CONTROL'
  );
  const selectorText = await cdp.evaluate(`
    [...document.querySelectorAll(
      'select[aria-label="Active Workspace"] option'
    )].map((option) => option.textContent?.replace(/\\s+/gu, ' ').trim())
  `);
  assert.equal(
    selectorText.filter((text) => text.includes('(1 run)')).length,
    2
  );
  record(
    'switch preserves live Runs and control',
    `two exact Run IDs/PIDs retained; both catalog counts show 1`
  );

  const liveBeforeReload = new Map(
    afterSwitch.liveRuns.map((item) => [
      item.run.id,
      item.run.processId
    ])
  );
  await reloadRenderer(cdp);
  const afterReload = await bootstrap(cdp);
  assert.equal(afterReload.liveRuns.length, 2);
  for (const item of afterReload.liveRuns) {
    assert.equal(liveBeforeReload.get(item.run.id), item.run.processId);
  }
  const deployAfterReload = afterReload.liveRuns.find(
    (candidate) => candidate.sessionId === deploySplitSessionId
  );
  await assertRunCwd(
    cdp,
    deployAfterReload,
    deployRoot,
    'WP45_RELOAD_DEPLOY_CONTROL'
  );
  const allInOneAfterReload = afterReload.liveRuns.find(
    (candidate) => candidate.sessionId === allInOneSplitSessionId
  );
  await assertRunCwd(
    cdp,
    allInOneAfterReload,
    allInOneRoot,
    'WP45_RELOAD_ALLINONE_CONTROL'
  );
  record(
    'Renderer reload reconciles two Workspaces',
    'both exact Run IDs/PIDs reattached and accepted input/output'
  );

  await selectReadableSessionInUi(cdp, deploySplitSessionId);
  const deployReadable = await bootstrap(cdp);
  assert.equal(
    deployReadable.interaction.sessions.find(
      (state) => state.sessionId === deploySplitSessionId
    )?.unreadOutput,
    false
  );
  const unreadOutputMarker = `__WP5_UNREAD_${stamp}__`;
  expectOk(
    await cdp.evaluate(`
      window.wayterminal.terminal.write(
        ${JSON.stringify({
          runId: allInOneAfterReload.run.id,
          data: `Write-Output '${unreadOutputMarker}'\r`
        })}
      )
    `),
    'terminal.write(WP5 hidden unread probe)'
  );
  await waitFor(
    async () => {
      const current = await bootstrap(cdp);
      return current.interaction.sessions.find(
        (state) => state.sessionId === allInOneSplitSessionId
      )?.unreadOutput === true
        ? true
        : null;
    },
    'hidden Session unread state',
    20_000
  );
  await openWorkspaceInUi(cdp, allInOneId);
  await selectReadableSessionInUi(
    cdp,
    allInOneSplitSessionId
  );
  await waitFor(
    async () => {
      const current = await bootstrap(cdp);
      const interaction = current.interaction.sessions.find(
        (state) => state.sessionId === allInOneSplitSessionId
      );
      const activeRow = await cdp.evaluate(`
        (() => {
          const row = document.querySelector('.session-row.active');
          return {
            hasUnread: row?.querySelector('.unread') !== null,
            status:
              row?.querySelector('.session-state code')
                ?.textContent?.trim() ?? null
          };
        })()
      `);
      return interaction?.unreadOutput === false &&
        interaction.hasActiveRun === true &&
        interaction.latestRun?.status === 'running' &&
        activeRow.hasUnread === false &&
        activeRow.status === 'running'
        ? true
        : null;
    },
    'exact Session unread clear and authoritative Run state',
    20_000
  );
  record(
    'authoritative unread and Run presentation',
    'hidden AllInOne output set unread; selecting, rendering, and confirming that exact Session cleared it; its row remained Main-verified running'
  );

  await openWorkspaceInUi(cdp, deployId);
  await selectReadableSessionInUi(cdp, deploySplitSessionId);
  const promptLogSecret = `WP5_LOG_SECRET_${stamp}`;
  const promptValues = [
    `${promptLogSecret}-第一行-${'甲乙丙丁戊己庚辛壬癸'.repeat(6)}`,
    `第二行-${'天地玄黄宇宙洪荒'.repeat(8)}`,
    `third-line-${'αβγδεζηθ'.repeat(10)}`
  ];
  const promptOutputPrefix = '__WTP5=';
  const promptOutputSuffix = '=WTP5__';
  const promptOutputSignature = [
    String(promptValues.length),
    ...promptValues.map((value) => String(value.length)),
    promptValues[0][0],
    promptValues[1][0],
    promptValues[2].at(-1)
  ].join(':');
  const promptContent = [
    '$wp5Prompt = @(',
    ...promptValues.map((value) => `  '${value}'`),
    ')',
    `Write-Output ('${promptOutputPrefix}' + ` +
      "$wp5Prompt.Count + ':' + " +
      "$wp5Prompt[0].Length + ':' + " +
      "$wp5Prompt[1].Length + ':' + " +
      "$wp5Prompt[2].Length + ':' + " +
      "$wp5Prompt[0][0] + ':' + " +
      "$wp5Prompt[1][0] + ':' + " +
      `$wp5Prompt[2][-1] + '${promptOutputSuffix}')`
  ].join('\n');
  const promptHistoryEntry = await assertPromptDeliveredOnce(
    cdp,
    deployAfterReload,
    deploySplitSessionId,
    promptContent,
    promptOutputSignature,
    promptOutputPrefix,
    promptOutputSuffix,
    promptLogSecret
  );
  record(
    'exact multiline Prompt delivery and reusable history',
    `submission ${promptHistoryEntry.submissionId} reached only Run ${promptHistoryEntry.runId} once; Unicode lines were preserved, history reused the exact content, and structured logs omitted content`
  );

  const deployDraft =
    `Deploy draft ${stamp}\n` +
    'second line remains owned by the Deploy Session';
  const allInOneDraft =
    `AllInOne 草稿 ${stamp}\n` +
    '不会移动到另一个 Workspace 或 Session';
  await setPromptDraftInUi(cdp, deployDraft);
  await openWorkspaceInUi(cdp, allInOneId);
  await selectReadableSessionInUi(
    cdp,
    allInOneSplitSessionId
  );
  await setPromptDraftInUi(cdp, allInOneDraft);
  await openWorkspaceInUi(cdp, deployId);
  await selectReadableSessionInUi(cdp, deploySplitSessionId);
  await waitForPromptDraftInUi(cdp, deployDraft);
  await openWorkspaceInUi(cdp, allInOneId);
  await selectReadableSessionInUi(
    cdp,
    allInOneSplitSessionId
  );
  await waitForPromptDraftInUi(cdp, allInOneDraft);
  assert.equal(
    (await loadPrompt(cdp, deploySplitSessionId)).draft.content,
    deployDraft
  );
  assert.equal(
    (await loadPrompt(cdp, allInOneSplitSessionId)).draft.content,
    allInOneDraft
  );
  record(
    'Prompt drafts stay isolated while switching',
    'exact per-Session drafts round-tripped across both Workspace switches without cross-assignment'
  );

  await stopSession(cdp, deploySplitSessionId);
  expectOk(
    await cdp.evaluate(`
      window.wayterminal.terminal.write(
        ${JSON.stringify({
          runId: allInOneAfterReload.run.id,
          data: 'exit 7\r'
        })}
      )
    `),
    'terminal.write(non-zero exit)'
  );
  await waitFor(
    async () => {
      const current = await bootstrap(cdp);
      const interaction = current.interaction.sessions.find(
        (state) => state.sessionId === allInOneSplitSessionId
      );
      const visible = await cdp.evaluate(`
        (() => ({
          rowStatus:
            document.querySelector(
              '.session-row.active .session-state code'
            )?.textContent?.trim() ?? null,
          statusLabel:
            document.querySelector(
              '.terminal-statusbar .run-state span'
            )?.textContent?.trim() ?? null
        }))()
      `);
      return !current.liveRuns.some(
        (item) => item.sessionId === allInOneSplitSessionId
      ) &&
        interaction?.latestRun?.status === 'exited' &&
        interaction.latestRun.exitCode === 7 &&
        interaction.hasActiveRun === false &&
        visible.rowStatus === 'exited' &&
        visible.statusLabel === 'Exited · code 7'
        ? true
        : null;
    },
    'non-zero Run exit diagnostics',
    20_000
  );
  liveSessionIds.delete(allInOneSplitSessionId);
  const initialStructuredLog = readFileSync(
    path.join(validationDirectory, 'initial-stdout.log'),
    'utf8'
  );
  assert.equal(
    initialStructuredLog.includes(
      '"component":"notification-service"'
    ),
    false,
    'Run output or exit unexpectedly reached NotificationService'
  );
  record(
    'non-zero exit remains Run diagnostic only',
    'exit code 7 appeared in authoritative Session and statusbar state; no NotificationService event was produced'
  );
  releaseElectronFocusLease();

  const persistedWorkspaceStates = new Map();
  for (const workspaceId of [allInOneId, deployId]) {
    const current = await openWorkspaceInUi(cdp, workspaceId);
    persistedWorkspaceStates.set(
      workspaceId,
      persistedWorkspaceState(current)
    );
  }
  await openWorkspaceInUi(cdp, allInOneId);
  const beforeRestart = await bootstrap(cdp);
  const persistedActiveWorkspaceId =
    beforeRestart.activeWorkspace.workspace.id;
  await closeElectron(electron);
  const databaseBytes = readFileSync(
    path.join(userDataDirectory, 'wayterminal.sqlite')
  );
  assert.equal(
    databaseBytes.includes(
      Buffer.from(unreadOutputMarker, 'utf8')
    ),
    false,
    'PTY output content was found in the WayTerminal database'
  );
  electron = await launchElectron('restart');
  cdp = electron.client;
  await installDataCapture(cdp);
  const restarted = await bootstrap(cdp);
  assert.equal(
    restarted.activeWorkspace.workspace.id,
    persistedActiveWorkspaceId
  );
  assert.equal(restarted.workspaces.length, 2);
  assert.deepEqual(restarted.liveRuns, []);
  for (const [workspaceId, expectedState] of persistedWorkspaceStates) {
    const current =
      restarted.activeWorkspace.workspace.id === workspaceId
        ? restarted
        : await openWorkspaceInUi(cdp, workspaceId);
    assert.deepEqual(
      persistedWorkspaceState(current),
      expectedState,
      `Workspace ${workspaceId} metadata, Sessions, or layout changed across application restart`
    );
  }
  assert.equal(
    persistedWorkspaceStates
      .get(allInOneId)
      .sessions.some(
        (session) => session.id === initialAllInOneSessionId
      ),
    true
  );
  const restartedDeployPrompt = await loadPrompt(
    cdp,
    deploySplitSessionId
  );
  const restartedAllInOnePrompt = await loadPrompt(
    cdp,
    allInOneSplitSessionId
  );
  assert.equal(
    restartedDeployPrompt.draft.content,
    deployDraft
  );
  assert.equal(
    restartedAllInOnePrompt.draft.content,
    allInOneDraft
  );
  assert.deepEqual(
    restartedDeployPrompt.history.find(
      (entry) =>
        entry.submissionId ===
        promptHistoryEntry.submissionId
    ),
    promptHistoryEntry
  );
  await waitForPromptDraftInUi(cdp, deployDraft);
  await openWorkspaceInUi(cdp, allInOneId);
  await waitForPromptDraftInUi(cdp, allInOneDraft);
  record(
    'application restart is metadata-only',
    'catalog, Active Workspace, and both Workspace Session/layout snapshots restored exactly with zero live Runs; PTY output was absent from SQLite'
  );
  record(
    'Prompt drafts and history survive restart',
    `both isolated drafts restored; submission ${promptHistoryEntry.submissionId} retained its exact Session/Run correlation`
  );

  mkdirSync(missingRoot, { recursive: true });
  const missingCreated = await createWorkspace(
    cdp,
    'Missing Root',
    missingRoot
  );
  const missingWorkspaceId =
    missingCreated.activeWorkspace.workspace.id;
  const missingSessionId =
    missingCreated.activeWorkspace.sessions[0].session.id;
  rmSync(missingRoot, { recursive: true });
  await reloadRenderer(cdp);
  const unavailable = await bootstrap(cdp);
  const missingSummary = unavailable.workspaces.find(
    (item) => item.workspace.id === missingWorkspaceId
  );
  assert.equal(missingSummary.rootHealth.state, 'unavailable');
  assert.equal(
    unavailable.activeWorkspace.workspace.id,
    missingWorkspaceId
  );
  expectFailure(
    await cdp.evaluate(`
      window.wayterminal.session.create(${JSON.stringify({
        workspaceId: missingWorkspaceId,
        title: 'Blocked'
      })})
    `),
    'INVALID_WORKSPACE_ROOT',
    'Session create with unavailable Root'
  );
  expectFailure(
    await cdp.evaluate(`
      window.wayterminal.session.start(${JSON.stringify({
        sessionId: missingSessionId,
        cols: 80,
        rows: 24
      })})
    `),
    'INVALID_WORKSPACE_ROOT',
    'Run start with unavailable Root'
  );
  const disabledState = await cdp.evaluate(`
    (() => {
      const buttons = [...document.querySelectorAll('button')];
      const find = (text) => buttons.find((button) =>
        button.textContent?.replace(/\\s+/gu, ' ').trim().includes(text)
      )?.disabled;
      return {
        newSession: find('New session'),
        splitH: find('Split H'),
        splitV: find('Split V'),
        start: [...document.querySelectorAll('.terminal-controls button')]
          .find((button) =>
            button.textContent?.replace(/\\s+/gu, ' ').trim()
              .includes('Start')
          )?.disabled
      };
    })()
  `);
  assert.deepEqual(disabledState, {
    newSession: true,
    splitH: true,
    splitV: true,
    start: true
  });
  const invalidRootResult = await cdp.evaluate(`
    window.wayterminal.workspace.create(${JSON.stringify({
      name: 'Invalid root',
      rootPath: path.join(rootsDirectory, 'does-not-exist')
    })})
  `);
  expectFailure(
    invalidRootResult,
    'INVALID_WORKSPACE_ROOT',
    'Workspace create with invalid Root'
  );
  record(
    'unavailable Root fail-fast behavior',
    'metadata remains selectable; UI disabled; Session create/Run start/invalid create rejected'
  );

} catch (cause) {
  validationError = cause;
}

try {
  await cleanupValidation();
} catch (cleanupCause) {
  validationError =
    validationError === undefined
      ? cleanupCause
      : new AggregateError(
          [validationError, cleanupCause],
          'Validation and cleanup both failed'
        );
}

report.finishedAt = new Date().toISOString();
if (validationError === undefined) {
  report.status = 'passed';
  persistReport();
  process.stdout.write(`REPORT ${reportPath}\n`);
} else {
  report.status = 'failed';
  report.error = {
    name:
      validationError instanceof Error
        ? validationError.name
        : 'Error',
    message:
      validationError instanceof Error
        ? validationError.message
        : String(validationError),
    stack:
      validationError instanceof Error
        ? validationError.stack
        : undefined
  };
  persistReport();
  throw validationError;
}
