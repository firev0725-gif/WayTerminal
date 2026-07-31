import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, '..');
const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const validationDirectory = mkdtempSync(
  path.join(os.tmpdir(), 'wayterminal-git-workbench-')
);
const userDataDirectory = path.join(validationDirectory, 'user-data');
const workspaceRoot = path.join(validationDirectory, 'workspace');
const screenshotPath =
  process.env['WAYTERMINAL_GIT_VALIDATION_SCREENSHOT'];
const screenshotViewportWidth = Number.parseInt(
  process.env['WAYTERMINAL_GIT_VALIDATION_VIEWPORT_WIDTH'] ?? '1690',
  10
);
const screenshotViewportHeight = Number.parseInt(
  process.env['WAYTERMINAL_GIT_VALIDATION_VIEWPORT_HEIGHT'] ?? '931',
  10
);
const screenshotDeviceScaleFactor = Number.parseFloat(
  process.env['WAYTERMINAL_GIT_VALIDATION_DEVICE_SCALE_FACTOR'] ?? '1'
);
const changesScreenshotPath =
  screenshotPath === undefined
    ? undefined
    : path.join(
        path.dirname(screenshotPath),
        `${path.basename(
          screenshotPath,
          path.extname(screenshotPath)
        )}-changes${path.extname(screenshotPath)}`
      );
const sideBySideScreenshotPath =
  screenshotPath === undefined
    ? undefined
    : path.join(
        path.dirname(screenshotPath),
        `${path.basename(
          screenshotPath,
          path.extname(screenshotPath)
        )}-side-by-side${path.extname(screenshotPath)}`
      );

if (screenshotPath !== undefined) {
  assert.equal(
    path.isAbsolute(screenshotPath),
    true,
    `Screenshot path must be absolute: ${screenshotPath}`
  );
  assert.equal(
    Number.isSafeInteger(screenshotViewportWidth) &&
      screenshotViewportWidth > 0,
    true,
    `Screenshot viewport width must be a positive integer: ${screenshotViewportWidth}`
  );
  assert.equal(
    Number.isSafeInteger(screenshotViewportHeight) &&
      screenshotViewportHeight > 0,
    true,
    `Screenshot viewport height must be a positive integer: ${screenshotViewportHeight}`
  );
  assert.equal(
    Number.isFinite(screenshotDeviceScaleFactor) &&
      screenshotDeviceScaleFactor > 0,
    true,
    `Screenshot device scale factor must be positive: ${screenshotDeviceScaleFactor}`
  );
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
}
mkdirSync(userDataDirectory, { recursive: true });
mkdirSync(workspaceRoot, { recursive: true });
createChangedRepository('frontend');
createChangedRepository('backend');

let electron;
let cdp;
let failure;
const checks = [];

function record(name, evidence) {
  checks.push({ name, evidence });
  process.stdout.write(`PASS ${name}: ${evidence}\n`);
}

function createChangedRepository(name) {
  const repositoryRoot = path.join(workspaceRoot, name);
  mkdirSync(repositoryRoot, { recursive: true });
  runGit(repositoryRoot, ['init', '--quiet']);
  runGit(repositoryRoot, ['config', 'user.name', 'WayTerminal Validation']);
  runGit(repositoryRoot, [
    'config',
    'user.email',
    'wayterminal-validation@example.invalid'
  ]);
  writeFileSync(
    path.join(repositoryRoot, 'tracked.txt'),
    `baseline ${name}\n`,
    'utf8'
  );
  if (name === 'frontend') {
    writeFileSync(
      path.join(repositoryRoot, 'partial.txt'),
      'alpha\nbeta\ngamma\n',
      'utf8'
    );
  }
  runGit(
    repositoryRoot,
    name === 'frontend'
      ? ['add', '--', 'tracked.txt', 'partial.txt']
      : ['add', '--', 'tracked.txt']
  );
  runGit(repositoryRoot, [
    'commit',
    '--quiet',
    '--message',
    `Initialize ${name}`
  ]);
  writeFileSync(
    path.join(repositoryRoot, 'tracked.txt'),
    `baseline ${name}\nworking tree ${name}\n`,
    'utf8'
  );
  writeFileSync(
    path.join(repositoryRoot, 'fresh.txt'),
    `untracked ${name}\n`,
    'utf8'
  );
  writeFileSync(path.join(repositoryRoot, 'empty.txt'), '', 'utf8');
  if (name === 'frontend') {
    writeFileSync(
      path.join(repositoryRoot, 'partial.txt'),
      'alpha staged\nbeta\ngamma\n',
      'utf8'
    );
    runGit(repositoryRoot, ['add', '--', 'partial.txt']);
    writeFileSync(
      path.join(repositoryRoot, 'partial.txt'),
      'alpha staged\nbeta\ngamma working\n',
      'utf8'
    );
    writeFileSync(
      path.join(repositoryRoot, 'stage-next.txt'),
      'stage from Review Mode\n',
      'utf8'
    );
  }
}

function runGit(cwd, args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(
    result.error,
    undefined,
    `git ${args[0]} could not start: ${result.error?.message}`
  );
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`
  );
  return result.stdout;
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
      server.close((cause) => {
        if (cause) {
          reject(cause);
        } else {
          resolve(address.port);
        }
      });
    });
  });
}

async function launchElectron() {
  const port = await getFreePort();
  const stdoutFd = openSync(
    path.join(validationDirectory, 'electron-stdout.log'),
    'a'
  );
  const stderrFd = openSync(
    path.join(validationDirectory, 'electron-stderr.log'),
    'a'
  );
  let child;
  try {
    child = spawn(
      electronExecutable,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDirectory}`,
        '.'
      ],
      {
        cwd: desktopDirectory,
        windowsHide: true,
        stdio: ['ignore', stdoutFd, stderrFd],
        env: { ...process.env }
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
            candidate.webSocketDebuggerUrl !== undefined
        ) ?? null
      );
    },
    'Electron Renderer CDP target'
  );
  return {
    child,
    client: await CdpClient.connect(target.webSocketDebuggerUrl)
  };
}

async function waitFor(probe, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== null && value !== false && value !== undefined) {
        return value;
      }
    } catch (cause) {
      lastError = cause;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Timed out waiting for ${label}${
      lastError instanceof Error ? `: ${lastError.message}` : ''
    }`
  );
}

async function clickRailTab(label) {
  await cdp.evaluate(`
    (() => {
      const button = [...document.querySelectorAll('.right-rail-tab')]
        .find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)});
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error(${JSON.stringify(`${label} rail tab is missing`)});
      }
      button.click();
      return true;
    })()
  `);
}

async function selectRepository(repoPath) {
  await cdp.evaluate(`
    (() => {
      const select = document.querySelector('.git-repository-picker select');
      if (!(select instanceof HTMLSelectElement)) {
        throw new Error('Workspace Repository picker is missing');
      }
      select.value = ${JSON.stringify(repoPath)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const select = document.querySelector('.git-repository-picker select');
          const branch = document.querySelector('.git-branch');
          return select instanceof HTMLSelectElement &&
            select.value === ${JSON.stringify(repoPath)} &&
            branch?.textContent?.trim().length > 0 &&
            document.querySelector('.git-status-toolbar .spin') === null;
        })()
      `),
    `status for ${repoPath}`
  );
}

async function setChangeGroupExpanded(groupLabel, expanded) {
  await cdp.evaluate(`
    (() => {
      const group = document.querySelector(
        '.git-change-group[aria-label=${JSON.stringify(groupLabel)}]'
      );
      const toggle = group?.querySelector('.git-change-group-toggle');
      if (!(toggle instanceof HTMLButtonElement)) {
        throw new Error(
          ${JSON.stringify(`${groupLabel} group toggle is missing`)}
        );
      }
      if (toggle.getAttribute('aria-expanded') !== String(${expanded})) {
        toggle.click();
      }
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        document.querySelector(
          '.git-change-group[aria-label=${JSON.stringify(groupLabel)}] .git-change-group-toggle'
        )?.getAttribute('aria-expanded') === String(${expanded})
      `),
    `${groupLabel} group ${expanded ? 'expanded' : 'collapsed'}`
  );
}

async function clickChange(groupLabel, filePath) {
  await setChangeGroupExpanded(groupLabel, true);
  await cdp.evaluate(`
    (() => {
      const group = document.querySelector(
        '.git-change-group[aria-label=${JSON.stringify(groupLabel)}]'
      );
      const row = [...(group?.querySelectorAll('.git-change-file') ?? [])]
        .find((candidate) =>
          candidate.querySelector('strong')?.textContent?.trim() ===
            ${JSON.stringify(filePath)}
        );
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error(
          ${JSON.stringify(`${groupLabel} Change Entry is missing for ${filePath}`)}
        );
      }
      row.click();
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const overlay = document.querySelector('.git-diff-overlay');
          return overlay instanceof HTMLElement &&
            overlay.querySelector('.git-diff-title strong')
              ?.textContent?.trim() === ${JSON.stringify(filePath)} &&
            overlay.querySelector('.git-diff-diagnostic .spin') === null;
        })()
      `),
    `${groupLabel} Review entry for ${filePath}`
  );
}

async function closeReview() {
  await cdp.evaluate(`
    document.querySelector(
      'button[aria-label="Close Diff review"]'
    )?.click();
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(
        `document.querySelector('.git-diff-overlay') === null`
      ),
    'closed Diff Review overlay'
  );
}

async function validateDiffReviewCaptionSafety() {
  const evidence = await cdp.evaluate(`
    (() => {
      const windowBar = document.querySelector('.window-bar');
      const overlay = document.querySelector('.git-diff-overlay');
      const header = document.querySelector('.git-diff-header');
      const documentRow = document.querySelector('.git-diff-document-row');
      const toolbar = document.querySelector('.git-review-toolbar');
      const tools = document.querySelector('.git-review-tools');
      const close = document.querySelector('.git-diff-close');
      const title = document.querySelector('.git-diff-title');
      const action = document.querySelector('.git-review-action');
      const controls = [
        ...document.querySelectorAll('.git-diff-header button')
      ];
      if (
        !(windowBar instanceof HTMLElement) ||
        !(overlay instanceof HTMLElement) ||
        !(header instanceof HTMLElement) ||
        !(documentRow instanceof HTMLElement) ||
        !(toolbar instanceof HTMLElement) ||
        !(tools instanceof HTMLElement) ||
        !(close instanceof HTMLButtonElement) ||
        !(title instanceof HTMLElement) ||
        !(action instanceof HTMLButtonElement) ||
        controls.some(
          (control) => !(control instanceof HTMLButtonElement)
        )
      ) {
        throw new Error('Diff Review caption-safety controls are incomplete');
      }
      const captionRightInset = Number.parseFloat(
        getComputedStyle(windowBar).paddingRight
      );
      const captionHeight = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          '--window-caption-height'
        )
      );
      const captionRect = {
        left: window.innerWidth - captionRightInset,
        right: window.innerWidth,
        top: 0,
        bottom: captionHeight
      };
      const blockedControls = controls.flatMap((control) => {
        const rect = control.getBoundingClientRect();
        const intersectsCaption =
          rect.left < captionRect.right &&
          rect.right > captionRect.left &&
          rect.top < captionRect.bottom &&
          rect.bottom > captionRect.top;
        return intersectsCaption
          ? [
              control.getAttribute('aria-label') ??
                control.textContent?.replace(/\\s+/gu, ' ').trim() ??
                'unlabelled control'
            ]
          : [];
      });
      const overlayRect = overlay.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      const documentRect = documentRow.getBoundingClientRect();
      const toolbarRect = toolbar.getBoundingClientRect();
      const toolsRect = tools.getBoundingClientRect();
      const closeRect = close.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const actionRect = action.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        captionRightInset,
        captionHeight,
        blockedControls,
        headerHeight: Math.round(headerRect.height),
        documentRowHeight: Math.round(documentRect.height),
        toolbarHeight: Math.round(toolbarRect.height),
        toolbarStartsAfterCaption:
          toolbarRect.top >= captionRect.bottom,
        rowsAreContiguous:
          Math.abs(documentRect.bottom - toolbarRect.top) <= 1,
        closePrecedesTitle: closeRect.right < titleRect.left,
        actionInsideToolbar:
          actionRect.left >= toolbarRect.left &&
          actionRect.right <= toolbarRect.right &&
          actionRect.top >= toolbarRect.top &&
          actionRect.bottom <= toolbarRect.bottom,
        toolsCenterOffset: Math.round(
          toolsRect.left +
            toolsRect.width / 2 -
            (overlayRect.left + overlayRect.width / 2)
        )
      };
    })()
  `);
  assert.deepEqual(
    evidence.blockedControls,
    [],
    `Diff Review controls enter the native caption area: ${JSON.stringify(
      evidence
    )}`
  );
  assert.deepEqual(
    {
      headerHeight: evidence.headerHeight,
      documentRowHeight: evidence.documentRowHeight,
      toolbarHeight: evidence.toolbarHeight,
      toolbarStartsAfterCaption: evidence.toolbarStartsAfterCaption,
      rowsAreContiguous: evidence.rowsAreContiguous,
      closePrecedesTitle: evidence.closePrecedesTitle,
      actionInsideToolbar: evidence.actionInsideToolbar,
      toolsCenterOffset: evidence.toolsCenterOffset
    },
    {
      headerHeight: 110,
      documentRowHeight: 54,
      toolbarHeight: 56,
      toolbarStartsAfterCaption: true,
      rowsAreContiguous: true,
      closePrecedesTitle: true,
      actionInsideToolbar: true,
      toolsCenterOffset: 0
    },
    `Diff Review two-tier header geometry drifted: ${JSON.stringify(
      evidence
    )}`
  );
  record(
    'Diff Review caption safety',
    `all Review controls stayed outside the ${evidence.captionRightInset}px × ${evidence.captionHeight}px native caption area`
  );
  record(
    'Diff Review two-tier hierarchy',
    `${evidence.documentRowHeight}px document row above a ${evidence.toolbarHeight}px review toolbar with centered navigation and the file action on the right`
  );
}

async function captureScreenshot(destination) {
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: screenshotViewportWidth,
    height: screenshotViewportHeight,
    deviceScaleFactor: screenshotDeviceScaleFactor,
    mobile: false
  });
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false
  });
  writeFileSync(destination, Buffer.from(result.data, 'base64'));
}

async function closeElectron() {
  cdp?.close();
  if (electron === undefined || electron.child.exitCode !== null) {
    return;
  }
  electron.child.kill();
  await Promise.race([
    new Promise((resolve) => electron.child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000))
  ]);
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.notifications = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) {
        this.notifications.push(message);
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

  static async connect(url) {
    return await new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener(
        'open',
        () => resolve(new CdpClient(socket)),
        { once: true }
      );
      socket.addEventListener(
        'error',
        () => reject(new Error(`Failed to connect CDP WebSocket ${url}`)),
        { once: true }
      );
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

  notificationsFor(method) {
    return this.notifications.filter(
      (notification) => notification.method === method
    );
  }

  close() {
    this.socket.close();
  }
}

try {
  electron = await launchElectron();
  cdp = electron.client;
  await cdp.send('Runtime.enable');
  const created = await cdp.evaluate(`
    window.wayterminal.workspace.create(${JSON.stringify({
      name: 'Git Workbench Validation',
      rootPath: workspaceRoot
    })})
  `);
  assert.equal(
    created?.ok,
    true,
    `Workspace creation failed: ${JSON.stringify(created)}`
  );
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(
    async () =>
      await cdp.evaluate(`
        typeof window.wayterminal === 'object' &&
        document.readyState === 'complete' &&
        document.querySelectorAll('.right-rail-tab').length === 2 &&
        document.querySelector(
          'select[aria-label="Active Workspace"]'
        )?.value.length > 0
      `),
    'Workspace shell after Renderer reload'
  );

  const tabs = await cdp.evaluate(`
    [...document.querySelectorAll('.right-rail-tab')].map((button) => ({
      label: button.textContent?.trim(),
      selected: button.getAttribute('aria-selected')
    }))
  `);
  assert.deepEqual(
    tabs.map((tab) => tab.label),
    ['FILES', 'CHANGES']
  );
  assert.equal(tabs[0].selected, 'true');
  record(
    'right rail segmentation',
    'FILES and CHANGES are visible, with FILES selected initially'
  );

  const initialTheme = await cdp.evaluate(
    `document.documentElement.dataset.theme`
  );
  if (initialTheme !== 'dark') {
    await cdp.evaluate(`
      (() => {
        const toggle = document.querySelector(
          'button[title="Switch to dark theme"]'
        );
        if (!(toggle instanceof HTMLButtonElement)) {
          throw new Error('Dark theme toggle is missing');
        }
        toggle.click();
        return true;
      })()
    `);
  }
  await waitFor(
    async () =>
      await cdp.evaluate(
        `document.documentElement.dataset.theme === 'dark'`
      ),
    'dark visual validation state'
  );
  record(
    'dark visual state',
    'the source Electron shell applied the same dark theme as the approved rail reference'
  );

  await clickRailTab('CHANGES');
  const repositories = await waitFor(
    async () => {
      const result = await cdp.evaluate(`
        (() => {
          const select = document.querySelector('.git-repository-picker select');
          if (!(select instanceof HTMLSelectElement) || select.options.length !== 2) {
            return null;
          }
          return [...select.options].map((option) => ({
            value: option.value,
            label: option.textContent?.replace(/\\s+/gu, ' ').trim()
          }));
        })()
      `);
      return result;
    },
    'two discovered Workspace Repositories'
  );
  assert.deepEqual(
    repositories.map((repository) => repository.value).sort(),
    ['backend', 'frontend']
  );
  record(
    'multi-repository discovery',
    `repository picker listed ${repositories.map((entry) => entry.value).join(', ')}`
  );

  await selectRepository('frontend');
  const railEvidence = await cdp.evaluate(`
    (() => {
      const rail = document.querySelector('.file-sidebar');
      const terminal = document.querySelector('.terminal-pane');
      const resizer = document.querySelector('.workspace-rail-resizer');
      const toggle = document.querySelector('.window-actions .files-toggle');
      if (
        !(rail instanceof HTMLElement) ||
        !(terminal instanceof HTMLElement) ||
        !(resizer instanceof HTMLElement) ||
        !(toggle instanceof HTMLButtonElement)
      ) {
        throw new Error('Adaptive Workspace rail controls are incomplete');
      }
      return {
        railWidth: Math.round(rail.getBoundingClientRect().width),
        terminalWidth: Math.round(terminal.getBoundingClientRect().width),
        resizeValue: resizer.getAttribute('aria-valuenow'),
        hasVisibleTopLabel:
          toggle.querySelector(':scope > span:not(.sr-only)') !== null,
        duplicateCollapse:
          document.querySelector('.right-rail-heading > .icon-button') !== null
      };
    })()
  `);
  assert.equal(railEvidence.railWidth, 420);
  assert.equal(railEvidence.terminalWidth > railEvidence.railWidth, true);
  assert.equal(railEvidence.resizeValue, '420');
  assert.equal(railEvidence.hasVisibleTopLabel, false);
  assert.equal(railEvidence.duplicateCollapse, false);
  await cdp.evaluate(`
    (() => {
      const resizer = document.querySelector('.workspace-rail-resizer');
      if (!(resizer instanceof HTMLElement)) {
        throw new Error('Workspace rail resizer is missing');
      }
      resizer.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowLeft',
          bubbles: true
        })
      );
      return true;
    })()
  `);
  const widenedRail = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const rail = document.querySelector('.file-sidebar');
          const resizer = document.querySelector('.workspace-rail-resizer');
          const width =
            rail instanceof HTMLElement
              ? Math.round(rail.getBoundingClientRect().width)
              : 0;
          return width === 440 &&
            resizer?.getAttribute('aria-valuenow') === '440'
            ? width
            : null;
        })()
      `),
    'keyboard Workspace rail resize'
  );
  await cdp.evaluate(`
    document.querySelector('.workspace-rail-resizer')?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true
      })
    );
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        Math.round(
          document.querySelector('.file-sidebar')?.getBoundingClientRect()
            .width ?? 0
        ) === 420
      `),
    'restored Workspace rail width'
  );
  const draggedRail = await cdp.evaluate(`
    (async () => {
      const resizer = document.querySelector('.workspace-rail-resizer');
      if (!(resizer instanceof HTMLElement)) {
        throw new Error('Workspace rail resizer is missing');
      }
      const bounds = resizer.getBoundingClientRect();
      const startX = bounds.left + bounds.width / 2;
      Object.defineProperties(resizer, {
        setPointerCapture: {
          configurable: true,
          value: () => undefined
        },
        hasPointerCapture: {
          configurable: true,
          value: () => false
        }
      });
      try {
        resizer.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 41,
            clientX: startX,
            button: 0,
            bubbles: true,
            cancelable: true,
            isPrimary: true
          })
        );
        resizer.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 41,
            clientX: startX - 20,
            button: -1,
            buttons: 1,
            bubbles: true,
            cancelable: true,
            isPrimary: true
          })
        );
        resizer.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 41,
            clientX: startX - 20,
            button: 0,
            bubbles: true,
            cancelable: true,
            isPrimary: true
          })
        );
      } finally {
        delete resizer.setPointerCapture;
        delete resizer.hasPointerCapture;
      }
      await new Promise(requestAnimationFrame);
      return Math.round(
        document.querySelector('.file-sidebar')?.getBoundingClientRect()
          .width ?? 0
      );
    })()
  `);
  assert.equal(draggedRail, 440);
  await cdp.evaluate(`
    document.querySelector('.workspace-rail-resizer')?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true
      })
    );
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        Math.round(
          document.querySelector('.file-sidebar')?.getBoundingClientRect()
            .width ?? 0
        ) === 420
      `),
    'restored Workspace rail after pointer resize'
  );
  record(
    'adaptive Workspace rail',
    `the icon-only title-bar control opened a ${railEvidence.railWidth}px rail with no duplicate collapse action; keyboard and pointer resize each reached ${widenedRail}/${draggedRail}px while the terminal remained wider`
  );

  const defaultGroupState = await cdp.evaluate(`
    Object.fromEntries(
      [...document.querySelectorAll('.git-change-group')].map((group) => [
        group.getAttribute('aria-label'),
        group.querySelector('.git-change-group-toggle')
          ?.getAttribute('aria-expanded')
      ])
    )
  `);
  assert.deepEqual(defaultGroupState, {
    UNTRACKED: 'false',
    UNSTAGED: 'true',
    'STAGED · COMMIT SET': 'false'
  });
  record(
    'focused change groups',
    'Working Tree changes open by default while Untracked and Commit Set stay count-visible and collapsed'
  );
  await setChangeGroupExpanded('UNTRACKED', true);
  await setChangeGroupExpanded('STAGED · COMMIT SET', true);

  const changeEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const unstagedGroup = document.querySelector(
            '.git-change-group[aria-label="UNSTAGED"]'
          );
          const untrackedGroup = document.querySelector(
            '.git-change-group[aria-label="UNTRACKED"]'
          );
          const unstaged = [...(unstagedGroup?.querySelectorAll(
            '.git-change-file'
          ) ?? [])].find((row) => row.textContent?.includes('tracked.txt'));
          const partialUnstaged = [...(unstagedGroup?.querySelectorAll(
            '.git-change-file'
          ) ?? [])].find((row) => row.textContent?.includes('partial.txt'));
          const partialStaged = [...(document.querySelector(
            '.git-change-group[aria-label="STAGED · COMMIT SET"]'
          )?.querySelectorAll('.git-change-file') ?? [])]
            .find((row) => row.textContent?.includes('partial.txt'));
          const untrackedRows = [...(untrackedGroup?.querySelectorAll(
            '.git-change-file'
          ) ?? [])];
          const untracked = untrackedRows.find(
            (row) => row.textContent?.includes('fresh.txt')
          );
          const empty = untrackedRows.find(
            (row) => row.textContent?.includes('empty.txt')
          );
          return unstaged instanceof HTMLButtonElement &&
            unstaged.textContent?.includes('tracked.txt') &&
            partialUnstaged instanceof HTMLButtonElement &&
            partialStaged instanceof HTMLButtonElement &&
            untracked instanceof HTMLButtonElement &&
            untracked.textContent?.includes('fresh.txt') &&
            empty instanceof HTMLButtonElement &&
            document.querySelector('.git-review-button')
              ?.textContent?.replace(/\\s+/gu, ' ').trim() === 'Review 6'
            ? {
                unstagedText:
                  unstaged.textContent.replace(/\\s+/gu, ' ').trim(),
                unstagedTitle: unstaged.title,
                untrackedText:
                  untracked.textContent.replace(/\\s+/gu, ' ').trim(),
                untrackedTitle: untracked.title,
                partialUnstagedTitle: partialUnstaged.title,
                partialStagedTitle: partialStaged.title
              }
            : null;
        })()
      `),
    'frontend tracked and untracked Change Entries'
  );
  assert.match(changeEvidence.unstagedTitle, /Open unstaged diff/u);
  assert.match(changeEvidence.untrackedTitle, /Open untracked diff/u);
  assert.match(
    changeEvidence.partialUnstagedTitle,
    /Open unstaged diff for partial\.txt/u
  );
  assert.match(
    changeEvidence.partialStagedTitle,
    /Open staged diff for partial\.txt/u
  );
  record(
    'typed status projection',
    `frontend showed 6 Change Entries including unstaged ${changeEvidence.unstagedText}, untracked ${changeEvidence.untrackedText}, and empty.txt`
  );
  record(
    'partial-staging identities',
    'partial.txt appeared independently in Working Tree and Commit Set directions'
  );

  await cdp.evaluate(`
    (() => {
      const input = document.querySelector('.git-change-filter input');
      if (!(input instanceof HTMLInputElement)) {
        throw new Error('Changed-file filter is missing');
      }
      input.value = 'partial';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const filterEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const rows = [...document.querySelectorAll('.git-change-file')];
          const names = rows.map(
            (row) => row.querySelector('strong')?.textContent?.trim()
          );
          const visibleGroups = [...document.querySelectorAll(
            '.git-change-group'
          )]
            .filter(
              (group) =>
                group instanceof HTMLElement &&
                getComputedStyle(group).display !== 'none'
            )
            .map((group) => group.getAttribute('aria-label'));
          return rows.length === 2 &&
            names.every((name) => name === 'partial.txt')
            ? { names, visibleGroups }
            : null;
        })()
      `),
    'changed-file filter results'
  );
  assert.deepEqual(filterEvidence.visibleGroups, [
    'UNSTAGED',
    'STAGED · COMMIT SET'
  ]);
  record(
    'changed-file filter',
    'the filter matched both exact partial-staging identities and hid unrelated groups without changing the Review queue'
  );
  await cdp.evaluate(`
    (() => {
      const input = document.querySelector('.git-change-filter input');
      if (!(input instanceof HTMLInputElement)) {
        throw new Error('Changed-file filter is missing');
      }
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(
        `document.querySelectorAll('.git-change-file').length === 6`
      ),
    'cleared changed-file filter'
  );

  const frontendRoot = path.join(workspaceRoot, 'frontend');
  const longRepositoryPath =
    'src/main/java/com/example/orders/application/OrderService.java';
  const longFilePath = path.join(
    frontendRoot,
    ...longRepositoryPath.split('/')
  );
  mkdirSync(path.dirname(longFilePath), { recursive: true });
  writeFileSync(longFilePath, 'class OrderService { }\n', 'utf8');
  runGit(frontendRoot, ['add', '--', longRepositoryPath]);
  runGit(frontendRoot, [
    'commit',
    '--quiet',
    '--message',
    'Add nested path fixture',
    '--',
    longRepositoryPath
  ]);
  writeFileSync(
    longFilePath,
    'class OrderService {\n  void review() { }\n}\n',
    'utf8'
  );
  await cdp.evaluate(`
    document.querySelector('.git-icon-button')?.click();
    true
  `);
  const longPathEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const row = [...document.querySelectorAll('.git-change-file')]
            .find(
              (candidate) =>
                candidate.querySelector('strong')?.textContent?.trim() ===
                'OrderService.java'
            );
          const name = row?.querySelector('strong');
          const directory = row?.querySelector('small');
          const scroll = document.querySelector('.git-change-scroll');
          if (
            !(row instanceof HTMLButtonElement) ||
            !(name instanceof HTMLElement) ||
            !(directory instanceof HTMLElement) ||
            !(scroll instanceof HTMLElement)
          ) {
            return null;
          }
          return {
            name: name.textContent?.trim(),
            directory: directory.textContent?.trim(),
            nameFontSize: Number.parseFloat(getComputedStyle(name).fontSize),
            pathFontSize: Number.parseFloat(
              getComputedStyle(directory).fontSize
            ),
            listOverflowsHorizontally:
              scroll.scrollWidth > scroll.clientWidth,
            reviewLabel: document.querySelector('.git-review-button')
              ?.textContent?.replace(/\\s+/gu, ' ').trim()
          };
        })()
      `),
    'filename-first nested Change Entry'
  );
  assert.equal(longPathEvidence.name, 'OrderService.java');
  assert.equal(
    longPathEvidence.directory,
    'src/main/java/com/example/orders/application'
  );
  assert.equal(longPathEvidence.nameFontSize >= 12, true);
  assert.equal(longPathEvidence.pathFontSize >= 10, true);
  assert.equal(longPathEvidence.listOverflowsHorizontally, false);
  assert.equal(longPathEvidence.reviewLabel, 'Review 7');
  record(
    'filename-first nested path',
    `${longPathEvidence.name} stayed readable at ${longPathEvidence.nameFontSize}px above its ${longPathEvidence.pathFontSize}px parent path without horizontal overflow`
  );
  await setChangeGroupExpanded('UNTRACKED', false);
  await setChangeGroupExpanded('STAGED · COMMIT SET', false);
  const diffAffordanceOpacity = await cdp.evaluate(`
    (async () => {
      const row = [...document.querySelectorAll('.git-change-file')].find(
        (candidate) =>
          candidate.querySelector('strong')?.textContent?.trim() ===
          'OrderService.java'
      );
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error('Nested Change Entry is missing before capture');
      }
      row.focus();
      await new Promise((resolve) => setTimeout(resolve, 160));
      const affordance = row.querySelector('.git-diff-affordance');
      const opacity =
        affordance instanceof HTMLElement
          ? Number.parseFloat(getComputedStyle(affordance).opacity)
          : 0;
      row.blur();
      await new Promise((resolve) => setTimeout(resolve, 160));
      return opacity;
    })()
  `);
  assert.equal(diffAffordanceOpacity, 1);
  if (changesScreenshotPath !== undefined) {
    await captureScreenshot(changesScreenshotPath);
  }
  runGit(frontendRoot, ['restore', '--', longRepositoryPath]);
  await cdp.evaluate(`
    document.querySelector('.git-icon-button')?.click();
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        document.querySelector('.git-review-button')
          ?.textContent?.replace(/\\s+/gu, ' ').trim() === 'Review 6' &&
        ![...document.querySelectorAll('.git-change-file strong')].some(
          (candidate) =>
            candidate.textContent?.trim() === 'OrderService.java'
        )
      `),
    'restored six-entry Review source'
  );
  await setChangeGroupExpanded('UNTRACKED', true);
  await setChangeGroupExpanded('STAGED · COMMIT SET', true);

  await cdp.evaluate(`
    (() => {
      const button = document.querySelector('.git-review-button');
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error('Review changes button is missing');
      }
      button.focus();
      button.click();
      return true;
    })()
  `);
  const queueEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const overlay = document.querySelector('.git-diff-overlay');
          const path = overlay?.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const position = overlay?.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const direction = overlay?.querySelector(
            '.git-diff-title small'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const action = overlay?.querySelector('.git-review-action');
          return overlay instanceof HTMLElement &&
            path === 'empty.txt' &&
            position === '1 / 6' &&
            direction?.startsWith('Untracked') &&
            action instanceof HTMLButtonElement &&
            !action.disabled
            ? {
                path,
                position,
                direction,
                activeTag: document.activeElement?.tagName,
                activeClass:
                  document.activeElement instanceof HTMLElement
                    ? document.activeElement.className
                    : null
              }
            : null;
        })()
      `),
    'deterministic Review Queue start'
  );
  record(
    'deterministic Review Queue',
    `${queueEvidence.path} opened first at ${queueEvidence.position}; queue order is untracked, unstaged, then staged`
  );
  assert.deepEqual(
    {
      activeTag: queueEvidence.activeTag,
      activeClass: queueEvidence.activeClass
    },
    {
      activeTag: 'SECTION',
      activeClass: 'git-diff-overlay'
    },
    `Diff Review did not capture focus: ${JSON.stringify(queueEvidence)}`
  );

  await validateDiffReviewCaptionSafety();

  const altRightHandled = await cdp.evaluate(`
    (() => {
      const dialog = document.querySelector('.git-diff-overlay');
      if (!(dialog instanceof HTMLElement)) {
        throw new Error('Diff Review dialog is missing');
      }
      return !dialog.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          code: 'ArrowRight',
          altKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    })()
  `);
  assert.equal(altRightHandled, true);
  const keyboardEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const dialog = document.querySelector('.git-diff-overlay');
          const path = dialog?.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const position = dialog?.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          return dialog instanceof HTMLElement &&
            path === 'fresh.txt' &&
            position === '2 / 6' &&
            document.activeElement === dialog
            ? { path, position }
            : null;
        })()
      `),
    'modal-only Alt+Right navigation'
  );
  const escapeHandled = await cdp.evaluate(`
    (() => {
      const dialog = document.querySelector('.git-diff-overlay');
      if (!(dialog instanceof HTMLElement)) {
        throw new Error('Diff Review dialog is missing');
      }
      return !dialog.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true
        })
      );
    })()
  `);
  assert.equal(escapeHandled, true);
  await waitFor(
    async () =>
      await cdp.evaluate(`
        document.querySelector('.git-diff-overlay') === null &&
        document.activeElement?.classList.contains('git-review-button')
      `),
    'Escape close with Review button focus restoration'
  );
  record(
    'modal keyboard and focus',
    `Alt+Right moved to ${keyboardEvidence.path} at ${keyboardEvidence.position}; Escape closed the modal and restored Review button focus`
  );

  await cdp.evaluate(`
    (() => {
      const row = document.querySelector(
        '.git-change-group[aria-label="UNTRACKED"] .git-change-file[title*="fresh.txt"]'
      );
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error('Untracked Change Entry button is missing');
      }
      row.click();
      return true;
    })()
  `);
  const diffEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const overlay = document.querySelector('.git-diff-overlay');
          const line = [...document.querySelectorAll('.git-diff-line.added code')]
            .find((candidate) => candidate.textContent?.includes('untracked frontend'));
          if (!(overlay instanceof HTMLElement) || line === undefined) {
            return null;
          }
          const rect = overlay.getBoundingClientRect();
          return {
            path: overlay.querySelector('strong')?.textContent,
            height: Math.round(rect.height),
            viewportHeight: window.innerHeight,
            documentOverflow:
              document.documentElement.scrollWidth > window.innerWidth
          };
        })()
      `),
    'inline unified Diff overlay'
  );
  assert.equal(diffEvidence.path, 'fresh.txt');
  assert.equal(diffEvidence.documentOverflow, false);
  assert.equal(
    diffEvidence.height >= diffEvidence.viewportHeight - 32,
    true,
    `Diff overlay is not full-height: ${JSON.stringify(diffEvidence)}`
  );
  if (screenshotPath !== undefined) {
    await captureScreenshot(screenshotPath);
  }
  record(
    'full-height inline Diff',
    `an untracked file rendered as a typed whole-file addition in a ${diffEvidence.height}px overlay without document overflow`
  );

  await closeReview();

  await cdp.evaluate(`
    (() => {
      const row = document.querySelector(
        '.git-change-group[aria-label="UNTRACKED"] .git-change-file[title*="empty.txt"]'
      );
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error('Empty untracked Change Entry button is missing');
      }
      row.click();
      return true;
    })()
  `);
  const emptyDiffEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const overlay = document.querySelector('.git-diff-overlay');
          const heading = overlay?.querySelector(
            '.git-diff-diagnostic strong'
          )?.textContent?.trim();
          return overlay instanceof HTMLElement &&
            heading === 'New empty file'
            ? {
                path: overlay.querySelector('strong')?.textContent,
                heading
              }
            : null;
        })()
      `),
    'empty-file metadata Diff'
  );
  assert.equal(emptyDiffEvidence.path, 'empty.txt');
  record(
    'empty-file metadata Diff',
    'empty.txt produced the explicit New empty file diagnostic'
  );
  await closeReview();

  await clickChange('UNSTAGED', 'partial.txt');
  const partialDirection = await cdp.evaluate(`
    (() => {
      const overlay = document.querySelector('.git-diff-overlay');
      return {
        direction: overlay?.querySelector(
          '.git-diff-title small'
        )?.textContent?.replace(/\\s+/gu, ' ').trim(),
        position: overlay?.querySelector(
          '.git-review-position'
        )?.textContent?.replace(/\\s+/gu, ' ').trim()
      };
    })()
  `);
  assert.match(partialDirection.direction, /^Working tree/u);
  assert.equal(partialDirection.position, '4 / 6');
  await cdp.evaluate(`
    document.querySelector(
      'button[aria-label="Side-by-side Diff"]'
    )?.click();
    true
  `);
  const sideBySideEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const scroll = document.querySelector(
            '.git-diff-side-by-side'
          );
          const row = [...document.querySelectorAll(
            '.git-side-row.change'
          )].find((candidate) => {
            const oldText = candidate.querySelector(
              '.git-side-cell.old code'
            )?.textContent;
            const nextText = candidate.querySelector(
              '.git-side-cell.next code'
            )?.textContent;
            return oldText === 'gamma' &&
              nextText === 'gamma working';
          });
          if (
            !(scroll instanceof HTMLElement) ||
            !(row instanceof HTMLElement)
          ) {
            return null;
          }
          return {
            oldText: row.querySelector(
              '.git-side-cell.old code'
            )?.textContent,
            nextText: row.querySelector(
              '.git-side-cell.next code'
            )?.textContent,
            internalScroll:
              scroll.scrollWidth >= scroll.clientWidth &&
              scroll.scrollHeight >= scroll.clientHeight,
            documentOverflow:
              document.documentElement.scrollWidth > window.innerWidth,
            pressed: document.querySelector(
              'button[aria-label="Side-by-side Diff"]'
            )?.getAttribute('aria-pressed')
          };
        })()
      `),
    'side-by-side replacement alignment'
  );
  assert.equal(sideBySideEvidence.pressed, 'true');
  assert.equal(sideBySideEvidence.documentOverflow, false);
  if (sideBySideScreenshotPath !== undefined) {
    await captureScreenshot(sideBySideScreenshotPath);
  }
  record(
    'side-by-side Diff',
    `${sideBySideEvidence.oldText} aligned with ${sideBySideEvidence.nextText}; scrolling stayed inside the full-height overlay`
  );

  writeFileSync(
    path.join(frontendRoot, 'refresh-only.txt'),
    'visible only after explicit Refresh\n',
    'utf8'
  );
  await new Promise((resolve) => setTimeout(resolve, 350));
  const beforeRefresh = await cdp.evaluate(`
    (() => ({
      externalEntryVisible: [...document.querySelectorAll(
        '.git-change-file strong'
      )].some(
        (candidate) =>
          candidate.textContent?.trim() === 'refresh-only.txt'
      ),
      path: document.querySelector(
        '.git-diff-title strong'
      )?.textContent?.trim(),
      position: document.querySelector(
        '.git-review-position'
      )?.textContent?.replace(/\\s+/gu, ' ').trim()
    }))()
  `);
  assert.deepEqual(beforeRefresh, {
    externalEntryVisible: false,
    path: 'partial.txt',
    position: '4 / 6'
  });
  await cdp.evaluate(`
    document.querySelector(
      'button[aria-label="Refresh Review"]'
    )?.click();
    true
  `);
  const refreshEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const externalEntryVisible = [
            ...document.querySelectorAll('.git-change-file strong')
          ].some(
            (candidate) =>
              candidate.textContent?.trim() === 'refresh-only.txt'
          );
          const path = document.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const position = document.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const sideBySidePressed = document.querySelector(
            'button[aria-label="Side-by-side Diff"]'
          )?.getAttribute('aria-pressed');
          return externalEntryVisible &&
            path === 'partial.txt' &&
            position === '5 / 7' &&
            sideBySidePressed === 'true'
            ? { path, position, sideBySidePressed }
            : null;
        })()
      `),
    'explicit Review refresh with identity preservation'
  );
  record(
    'explicit snapshot Refresh',
    `external status stayed hidden until Refresh; ${refreshEvidence.path} retained exact identity at ${refreshEvidence.position} and kept the side-by-side layout`
  );
  await closeReview();

  await clickChange('UNTRACKED', 'stage-next.txt');
  const stageActionBefore = await cdp.evaluate(`
    (() => ({
      label: document.querySelector(
        '.git-review-action'
      )?.textContent?.replace(/\\s+/gu, ' ').trim(),
      position: document.querySelector(
        '.git-review-position'
      )?.textContent?.replace(/\\s+/gu, ' ').trim()
    }))()
  `);
  assert.deepEqual(stageActionBefore, {
    label: 'Stage & Next',
    position: '4 / 7'
  });
  await cdp.evaluate(`
    document.querySelector('.git-review-action')?.click();
    true
  `);
  const stageNextEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const path = document.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const direction = document.querySelector(
            '.git-diff-title small'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const position = document.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const action = document.querySelector('.git-review-action');
          return path === 'partial.txt' &&
            direction?.startsWith('Working tree') &&
            position === '4 / 6' &&
            action instanceof HTMLButtonElement &&
            !action.disabled
            ? { path, direction, position }
            : null;
        })()
      `),
    'Stage & Next reconciliation'
  );
  assert.equal(
    runGit(frontendRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--',
      'stage-next.txt'
    ]).trim(),
    'stage-next.txt'
  );
  record(
    'Stage & Next',
    `stage-next.txt entered the real Git index, then Review advanced to ${stageNextEvidence.path} at ${stageNextEvidence.position} without inserting the new staged identity`
  );
  await closeReview();

  await clickChange('STAGED · COMMIT SET', 'partial.txt');
  const unstageActionBefore = await cdp.evaluate(`
    (() => ({
      label: document.querySelector(
        '.git-review-action'
      )?.textContent?.replace(/\\s+/gu, ' ').trim(),
      direction: document.querySelector(
        '.git-diff-title small'
      )?.textContent?.replace(/\\s+/gu, ' ').trim(),
      position: document.querySelector(
        '.git-review-position'
      )?.textContent?.replace(/\\s+/gu, ' ').trim()
    }))()
  `);
  assert.deepEqual(unstageActionBefore, {
    label: 'Unstage & Next',
    direction: 'Staged · modified',
    position: '6 / 7'
  });
  await cdp.evaluate(`
    document.querySelector('.git-review-action')?.click();
    true
  `);
  const unstageNextEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const path = document.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const direction = document.querySelector(
            '.git-diff-title small'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const position = document.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const action = document.querySelector('.git-review-action');
          return path === 'stage-next.txt' &&
            direction?.startsWith('Staged') &&
            position === '6 / 6' &&
            action instanceof HTMLButtonElement &&
            !action.disabled
            ? { path, direction, position }
            : null;
        })()
      `),
    'Unstage & Next reconciliation'
  );
  assert.equal(
    runGit(frontendRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--',
      'partial.txt'
    ]).trim(),
    ''
  );
  assert.equal(
    runGit(frontendRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--',
      'stage-next.txt'
    ]).trim(),
    'stage-next.txt'
  );
  record(
    'Unstage & Next',
    `partial.txt left the real Git index, then Review advanced once to ${unstageNextEvidence.path} at ${unstageNextEvidence.position}`
  );
  await closeReview();

  await clickChange('UNTRACKED', 'fresh.txt');
  const indexLockPath = path.join(frontendRoot, '.git', 'index.lock');
  writeFileSync(indexLockPath, 'WayTerminal validation lock\n', 'utf8');
  await cdp.evaluate(`
    document.querySelector('.git-review-action')?.click();
    true
  `);
  const staleEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const path = document.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const position = document.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const error = document.querySelector(
            '.git-review-error-banner strong'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const action = document.querySelector('.git-review-action');
          const previous = document.querySelector(
            'button[aria-label="Previous change"]'
          );
          const next = document.querySelector(
            'button[aria-label="Next change"]'
          );
          const refresh = document.querySelector(
            'button[aria-label="Refresh Review"]'
          );
          return path === 'fresh.txt' &&
            position === '2 / 6' &&
            error?.includes(
              'Review state is stale · GIT_COMMAND_FAILED'
            ) &&
            action instanceof HTMLButtonElement &&
            action.disabled &&
            previous instanceof HTMLButtonElement &&
            previous.disabled &&
            next instanceof HTMLButtonElement &&
            next.disabled &&
            refresh instanceof HTMLButtonElement &&
            !refresh.disabled
            ? { path, position, error }
            : null;
        })()
      `),
    'typed stale Review after rejected mutation'
  );
  assert.equal(
    runGit(frontendRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--',
      'fresh.txt'
    ]).trim(),
    ''
  );
  unlinkSync(indexLockPath);
  await cdp.evaluate(`
    document.querySelector(
      'button[aria-label="Refresh Review"]'
    )?.click();
    true
  `);
  const recoveredEvidence = await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const path = document.querySelector(
            '.git-diff-title strong'
          )?.textContent?.trim();
          const position = document.querySelector(
            '.git-review-position'
          )?.textContent?.replace(/\\s+/gu, ' ').trim();
          const action = document.querySelector('.git-review-action');
          return path === 'fresh.txt' &&
            position === '2 / 6' &&
            document.querySelector('.git-review-error-banner') === null &&
            action instanceof HTMLButtonElement &&
            !action.disabled
            ? { path, position }
            : null;
        })()
      `),
    'explicit Refresh recovery from stale Review'
  );
  record(
    'typed mutation failure recovery',
    `${staleEvidence.error} preserved ${staleEvidence.path} at ${staleEvidence.position}; removing the real index lock and Refresh recovered ${recoveredEvidence.path} without replaying Stage`
  );
  await closeReview();

  await selectRepository('backend');
  await clickRailTab('FILES');
  await waitFor(
    async () =>
      await cdp.evaluate(`
        document.querySelector('.file-tree') instanceof HTMLElement &&
        document.querySelector('.git-changes-panel') === null
      `),
    'FILES tab after CHANGES'
  );
  await cdp.evaluate(`
    (() => {
      const row = [...document.querySelectorAll('.file-tree .folder-row')]
        .find((candidate) => candidate.getAttribute('title') === 'frontend');
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error('frontend FILES row is missing');
      }
      row.click();
      return true;
    })()
  `);
  await clickRailTab('CHANGES');
  await waitFor(
    async () =>
      await cdp.evaluate(`
        (() => {
          const select = document.querySelector('.git-repository-picker select');
          return select instanceof HTMLSelectElement &&
            select.value === 'frontend';
        })()
      `),
    'FILES-driven repository follow'
  );
  await clickRailTab('FILES');
  record(
    'FILES follow and round-trip',
    'a FILES single-click selected frontend; CHANGES preserved it and switched back to FILES'
  );

  const rendererConsoleErrors = cdp
    .notificationsFor('Runtime.consoleAPICalled')
    .filter((notification) => notification.params?.type === 'error');
  const rendererExceptions = cdp.notificationsFor(
    'Runtime.exceptionThrown'
  );
  assert.deepEqual(
    {
      consoleErrors: rendererConsoleErrors.length,
      exceptions: rendererExceptions.length
    },
    { consoleErrors: 0, exceptions: 0 },
    `Renderer console was not clean: ${JSON.stringify({
      rendererConsoleErrors,
      rendererExceptions
    })}`
  );
  record(
    'Renderer console',
    'no console.error calls or uncaught Renderer exceptions were observed across the interaction matrix'
  );

  writeFileSync(
    path.join(validationDirectory, 'report.json'),
    `${JSON.stringify(
      {
        status: 'passed',
        validationDirectory,
        workspaceRoot,
        screenshotPath: screenshotPath ?? null,
        changesScreenshotPath: changesScreenshotPath ?? null,
        sideBySideScreenshotPath: sideBySideScreenshotPath ?? null,
        screenshotViewport:
          screenshotPath === undefined
            ? null
            : {
                width: screenshotViewportWidth,
                height: screenshotViewportHeight,
                deviceScaleFactor: screenshotDeviceScaleFactor
              },
        checks
      },
      null,
      2
    )}\n`,
    'utf8'
  );
  process.stdout.write(
    `Git workbench Electron validation passed (${checks.length}/${checks.length}).\n`
  );
  process.stdout.write(`Evidence: ${validationDirectory}\n`);
} catch (cause) {
  failure = cause;
  writeFileSync(
    path.join(validationDirectory, 'report.json'),
    `${JSON.stringify(
      {
        status: 'failed',
        validationDirectory,
        workspaceRoot,
        error:
          cause instanceof Error
            ? { message: cause.message, stack: cause.stack }
            : { message: String(cause) },
        checks
      },
      null,
      2
    )}\n`,
    'utf8'
  );
} finally {
  await closeElectron();
}

if (failure !== undefined) {
  process.stderr.write(`Evidence: ${validationDirectory}\n`);
  throw failure;
}
