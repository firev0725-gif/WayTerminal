import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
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

if (screenshotPath !== undefined) {
  assert.equal(
    path.isAbsolute(screenshotPath),
    true,
    `Screenshot path must be absolute: ${screenshotPath}`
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
  runGit(repositoryRoot, ['add', '--', 'tracked.txt']);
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

async function captureScreenshot(destination) {
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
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
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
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
            untracked instanceof HTMLButtonElement &&
            untracked.textContent?.includes('fresh.txt') &&
            empty instanceof HTMLButtonElement
            ? {
                unstagedText:
                  unstaged.textContent.replace(/\\s+/gu, ' ').trim(),
                unstagedTitle: unstaged.title,
                untrackedText:
                  untracked.textContent.replace(/\\s+/gu, ' ').trim(),
                untrackedTitle: untracked.title
              }
            : null;
        })()
      `),
    'frontend tracked and untracked Change Entries'
  );
  assert.match(changeEvidence.unstagedTitle, /Open unstaged diff/u);
  assert.match(changeEvidence.untrackedTitle, /Open untracked diff/u);
  record(
    'typed status projection',
    `frontend showed unstaged ${changeEvidence.unstagedText}, untracked ${changeEvidence.untrackedText}, and empty.txt`
  );
  if (changesScreenshotPath !== undefined) {
    await captureScreenshot(changesScreenshotPath);
  }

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

  await cdp.evaluate(`
    document.querySelector('button[aria-label="Close diff"]')?.click();
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(
        `document.querySelector('.git-diff-overlay') === null`
      ),
    'closed Diff overlay'
  );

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
  await cdp.evaluate(`
    document.querySelector('button[aria-label="Close diff"]')?.click();
    true
  `);
  await waitFor(
    async () =>
      await cdp.evaluate(
        `document.querySelector('.git-diff-overlay') === null`
      ),
    'closed empty-file Diff overlay'
  );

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

  writeFileSync(
    path.join(validationDirectory, 'report.json'),
    `${JSON.stringify(
      {
        status: 'passed',
        validationDirectory,
        workspaceRoot,
        screenshotPath: screenshotPath ?? null,
        changesScreenshotPath: changesScreenshotPath ?? null,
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
