import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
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
const require = createRequire(import.meta.url);
const externalExecutable =
  process.env['WAYTERMINAL_VALIDATION_EXECUTABLE'];
const validationName =
  process.env['WAYTERMINAL_VALIDATION_NAME'] ?? 'wp45';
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
const ansiCsiPattern = new RegExp(
  `${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`,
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

async function launchElectron(label) {
  const port = await getFreePort();
  const stdout = createWriteStream(
    path.join(validationDirectory, `${label}-stdout.log`),
    { flags: 'a' }
  );
  const stderr = createWriteStream(
    path.join(validationDirectory, `${label}-stderr.log`),
    { flags: 'a' }
  );
  const child = spawn(
    electronExecutable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDirectory}`,
      ...applicationArguments
    ],
    {
      cwd: launchWorkingDirectory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stdout.pipe(stdout);
  child.stderr.pipe(stderr);
  child.once('exit', () => {
    stdout.end();
    stderr.end();
  });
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

async function verifyPackagedSingleInstance(primary) {
  assert.notEqual(
    externalExecutable,
    undefined,
    'Packaged single-instance validation requires an external executable'
  );
  const secondary = spawn(
    externalExecutable,
    [`--user-data-dir=${userDataDirectory}`],
    {
      cwd: launchWorkingDirectory,
      windowsHide: true,
      stdio: 'ignore'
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
    record(
      'single instance per data profile',
      'secondary process exited cleanly while the primary packaged Renderer remained live'
    );
  } finally {
    if (secondary.exitCode === null && secondary.signalCode === null) {
      secondary.kill();
    }
  }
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
          width: Math.round(rect.width),
          labelFits: button.scrollWidth <= button.clientWidth,
          inViewport:
            rect.left >= 0 &&
            rect.right <= window.innerWidth &&
            rect.top >= 0 &&
            rect.bottom <= window.innerHeight,
          hitTarget: hit !== null && button.contains(hit),
          visibleBorder: Number.parseFloat(style.borderTopWidth) >= 1,
          visibleBackground:
            style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        };
      };
      const titlebar = document.querySelector('.window-bar');
      const titlebarRect = titlebar?.getBoundingClientRect();
      const titlebarItems = [
        '.brand-button',
        '.window-title',
        '.workspace-selector',
        '.window-actions'
      ].map((selector) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect === undefined
          ? null
          : {
              selector,
              top: rect.top,
              bottom: rect.bottom,
              center: rect.top + rect.height / 2
            };
      });
      const titlebarCenter =
        titlebarRect === undefined
          ? null
          : titlebarRect.top + titlebarRect.height / 2;
      return {
        newWorkspace: measure(findButton('New Workspace')),
        newSession: measure(findButton('New session')),
        titlebarAlignment:
          titlebarRect === undefined ||
          titlebarCenter === null ||
          titlebarItems.some((item) => item === null)
            ? null
            : {
                allInside: titlebarItems.every(
                  (item) =>
                    item.top >= titlebarRect.top &&
                    item.bottom <= titlebarRect.bottom
                ),
                maxCenterDelta: Math.max(
                  ...titlebarItems.map((item) =>
                    Math.abs(item.center - titlebarCenter)
                  )
                ),
                items: titlebarItems
              }
      };
    })()
  `);
  const { titlebarAlignment, ...actions } = result;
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
  assert.notEqual(titlebarAlignment, null, 'titlebar items are missing');
  assert.equal(
    titlebarAlignment.allInside,
    true,
    `titlebar items overflow their row: ${JSON.stringify(titlebarAlignment)}`
  );
  assert.equal(
    titlebarAlignment.maxCenterDelta <= 1,
    true,
    `titlebar items are not vertically centered: ${JSON.stringify(titlebarAlignment)}`
  );
  return actions;
}

async function createSessionFromUi(client) {
  const before = await bootstrap(client);
  const beforeIds = new Set(
    before.activeWorkspace.sessions.map((item) => item.session.id)
  );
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

async function startSelectedFromUi(client, sessionId) {
  await waitForSessionHost(client, sessionId);
  await clickButton(client, 'Start', '.terminal-controls button');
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
    `Run start for Session ${sessionId}`,
    20_000
  );
  if (outcome.error !== undefined) {
    throw new Error(
      `Run start for Session ${sessionId} failed visibly: ${outcome.error}`
    );
  }
  const { live } = outcome;
  liveSessionIds.add(sessionId);
  return live;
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
          const start = [...document.querySelectorAll(
            '.terminal-controls button'
          )].find((button) =>
            button.textContent?.replace(/\\s+/gu, ' ').trim()
              .includes('Start')
          );
          const powershell = document.querySelector(
            'select[aria-label="Shell profile"] ' +
            'option[value="powershell-7"]'
          );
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
            powershell instanceof HTMLOptionElement &&
            !powershell.disabled &&
            start instanceof HTMLButtonElement &&
            !start.disabled;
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
  const prefix = `__WAYTERMINAL_${marker}_CWD__=`;
  const suffix = '=__WAYTERMINAL_CWD_END__';
  const command =
    `Write-Output ('${prefix}' + (Get-Location).Path + ` +
    `'${suffix}')\r`;
  expectOk(
    await client.evaluate(`
      window.wayterminal.terminal.write(${JSON.stringify({
        runId: live.run.id,
        data: command
      })})
    `),
    `terminal.write(${marker})`
  );
  const actualCwd = await waitFor(
    async () => {
      const events = await client.evaluate(
        'window.__wp45DataEvents ?? []'
      );
      const text = events
        .filter((event) => event.runId === live.run.id)
        .map((event) => event.data)
        .join('');
      return extractDelimitedLineValue(text, prefix, suffix);
    },
    `${marker} output`,
    20_000
  );
  assert.equal(
    normalizeWindowsPath(actualCwd),
    normalizeWindowsPath(expectedRoot),
    `${marker} reported CWD ${JSON.stringify(actualCwd)}, expected exact Workspace Root ${JSON.stringify(expectedRoot)}`
  );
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
      return events
        .filter((event) => event.runId === live.run.id)
        .map((event) => event.data)
        .join('')
        .includes(clipboardText);
    },
    'clipboard paste PTY echo',
    5_000
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const events = await client.evaluate(
    'window.__wp45DataEvents ?? []'
  );
  const output = events
    .filter((event) => event.runId === live.run.id)
    .map((event) => event.data)
    .join('')
    .replaceAll(ansiCsiPattern, '');
  const occurrences = output.split(clipboardText).length - 1;
  assert.equal(
    occurrences,
    1,
    `${shortcut.key} clipboard paste echoed ${JSON.stringify(clipboardText)} ${occurrences} times instead of once`
  );
}

async function closeElectron(instance) {
  let closeRequestError;
  if (instance?.client !== undefined) {
    try {
      await instance.client.evaluate('window.close(); true');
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

function extractDelimitedLineValue(text, prefix, suffix) {
  for (const rawLine of text.split(/\r\n|\n|\r/u)) {
    const line = rawLine
      .replaceAll(ansiCsiPattern, '')
      .trim();
    if (line.startsWith(prefix) && line.endsWith(suffix)) {
      return line.slice(prefix.length, -suffix.length);
    }
  }
  return null;
}

function normalizeWindowsPath(value) {
  return path.win32.normalize(value).toUpperCase();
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
  if (externalExecutable !== undefined) {
    await verifyPackagedSingleInstance(electron);
  }

  const empty = await bootstrap(cdp);
  assert.deepEqual(empty.workspaces, []);
  assert.equal(empty.activeWorkspace, null);
  assert.deepEqual(empty.liveRuns, []);
  record('fresh empty database', 'zero Workspaces and zero live Runs');

  let snapshot = await createWorkspace(cdp, 'AllInOne', allInOneRoot);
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
    `AllInOne=${allInOneId}, Deploy=${deployId}, idle Sessions only`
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
  const actionAffordances = await assertPrimaryActionAffordances(cdp);
  record(
    'primary action affordances',
    `New Workspace ${actionAffordances.newWorkspace.width}px and New session ${actionAffordances.newSession.width}px; both unclipped, uncovered, bordered, and filled; titlebar groups share one centered row`
  );
  const newSessionId = await createSessionFromUi(cdp);
  let live = await startSelectedFromUi(cdp, newSessionId);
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

  const themeBefore = await cdp.evaluate(`
    (() => ({
      theme: document.documentElement.dataset['theme'] ?? null,
      xtermBackground: getComputedStyle(
        document.querySelector('.xterm-scrollable-element')
      ).backgroundColor
    }))()
  `);
  assert.match(
    themeBefore.theme,
    /^(light|dark)$/u,
    'boot theme is missing'
  );
  const toggledTheme = themeBefore.theme === 'dark' ? 'light' : 'dark';
  const themeToggleSelector = '.window-actions button[title$="theme"]';
  await cdp.evaluate(`
    document.querySelector(${JSON.stringify(themeToggleSelector)}).click()
  `);
  await waitFor(
    async () =>
      (await cdp.evaluate(`
        document.documentElement.dataset['theme'] === ${JSON.stringify(toggledTheme)} &&
        localStorage.getItem('wayterminal.theme') === ${JSON.stringify(toggledTheme)} &&
        getComputedStyle(
          document.querySelector('.xterm-scrollable-element')
        ).backgroundColor !== ${JSON.stringify(themeBefore.xtermBackground)}
      `)) === true,
    'theme toggle propagation to document, storage, and xterm'
  );
  const toggledXtermBackground = await cdp.evaluate(`
    getComputedStyle(
      document.querySelector('.xterm-scrollable-element')
    ).backgroundColor
  `);
  await reloadRenderer(cdp);
  await waitFor(
    async () =>
      (await cdp.evaluate(`
        document.documentElement.dataset['theme'] === ${JSON.stringify(toggledTheme)} &&
        getComputedStyle(
          document.querySelector('.xterm-scrollable-element')
        ).backgroundColor === ${JSON.stringify(toggledXtermBackground)}
      `)) === true,
    'theme persistence across Renderer reload'
  );
  await cdp.evaluate(`
    document.querySelector(${JSON.stringify(themeToggleSelector)}).click()
  `);
  await waitFor(
    async () =>
      (await cdp.evaluate(`
        document.documentElement.dataset['theme'] === ${JSON.stringify(themeBefore.theme)} &&
        getComputedStyle(
          document.querySelector('.xterm-scrollable-element')
        ).backgroundColor === ${JSON.stringify(themeBefore.xtermBackground)}
      `)) === true,
    'theme restore round trip'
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
      return appliedThemes.includes('light') &&
        appliedThemes.includes('dark')
        ? true
        : null;
    },
    'native title bar overlay application in Main logs'
  );
  record(
    'theme toggle is applied, persisted, and mirrored natively',
    `${themeBefore.theme} → ${toggledTheme} → ${themeBefore.theme}; document, xterm, and localStorage switched together; the choice survived a Renderer reload; Main logged ui.theme.applied for both themes`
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
  const allInOneLive = await startSelectedFromUi(
    cdp,
    allInOneSplitSessionId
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
  const deployLive = await startSelectedFromUi(
    cdp,
    deploySplitSessionId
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
    'AllInOne horizontal; Deploy vertical; Session identities disjoint'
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

  await stopSession(cdp, deploySplitSessionId);
  await stopSession(cdp, allInOneSplitSessionId);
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
  record(
    'application restart is metadata-only',
    'catalog, Active Workspace, and both Workspace Session/layout snapshots restored exactly with zero live Runs'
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
