import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, '..');
const repositoryDirectory = path.resolve(
  desktopDirectory,
  '..',
  '..'
);
const desktopPackage = JSON.parse(
  readFileSync(path.join(desktopDirectory, 'package.json'), 'utf8')
);
assert.equal(
  typeof desktopPackage.version,
  'string',
  'Desktop package version must be a string'
);
const installerPath = path.join(
  repositoryDirectory,
  'release',
  'preview',
  `WayTerminal-${desktopPackage.version}-x64-setup.exe`
);
const electronValidationScript = path.join(
  scriptDirectory,
  'validate-wp45-electron.mjs'
);
const validationDirectory = mkdtempSync(
  path.join(os.tmpdir(), 'wayterminal-preview-installer-validation-')
);
const installDirectory = path.join(validationDirectory, 'installed');
const reportPath = path.join(validationDirectory, 'report.json');
const report = {
  status: 'running',
  startedAt: new Date().toISOString(),
  validationDirectory,
  installerPath,
  installDirectory,
  checks: []
};

try {
  assert.equal(
    existsSync(installerPath),
    true,
    `Preview installer is missing: ${installerPath}`
  );
  report.installerSha256 = createHash('sha256')
    .update(readFileSync(installerPath))
    .digest('hex');

  runExecutable(
    installerPath,
    ['/S', '/currentuser', `/D=${installDirectory}`],
    'silent current-user install'
  );
  const installedExecutable = path.join(
    installDirectory,
    'WayTerminal.exe'
  );
  assert.equal(
    existsSync(installedExecutable),
    true,
    `Installed executable is missing: ${installedExecutable}`
  );
  record(
    'silent current-user install',
    `installed WayTerminal into disposable directory ${installDirectory}`
  );

  runExecutable(
    process.execPath,
    [electronValidationScript],
    'installed application Electron matrix',
    {
      WAYTERMINAL_VALIDATION_EXECUTABLE: installedExecutable,
      WAYTERMINAL_VALIDATION_NAME: 'preview-installed'
    }
  );
  record(
    'installed application Electron matrix',
    'installed executable passed the full packaged SQLite, PTY, Workspace, reload, restart, and single-instance matrix'
  );
  waitForExecutableExit(installedExecutable, 30_000);

  const uninstallerName = readdirSync(installDirectory).find(
    (name) => /^uninstall .*\.exe$/iu.test(name)
  );
  assert.notEqual(
    uninstallerName,
    undefined,
    `Uninstaller is missing from ${installDirectory}`
  );
  runExecutable(
    path.join(installDirectory, uninstallerName),
    ['/S'],
    'silent uninstall'
  );
  await waitFor(
    () => !existsSync(installedExecutable),
    'installed executable removal',
    30_000
  );
  record(
    'silent uninstall',
    'disposable installation was removed without touching any project directory'
  );

  report.status = 'passed';
  report.finishedAt = new Date().toISOString();
  persistReport();
  process.stdout.write(`REPORT ${reportPath}\n`);
} catch (cause) {
  report.status = 'failed';
  report.finishedAt = new Date().toISOString();
  report.error = {
    name: cause instanceof Error ? cause.name : 'Error',
    message: cause instanceof Error ? cause.message : String(cause),
    stack: cause instanceof Error ? cause.stack : undefined
  };
  persistReport();
  throw cause;
}

function runExecutable(
  executablePath,
  args,
  operation,
  environment = {}
) {
  const result = spawnSync(executablePath, args, {
    cwd: repositoryDirectory,
    env: {
      ...process.env,
      ...environment
    },
    windowsHide: true,
    stdio: 'inherit',
    timeout: 180_000
  });
  if (result.error !== undefined) {
    throw new Error(`${operation} failed`, {
      cause: result.error
    });
  }
  assert.equal(
    result.signal,
    null,
    `${operation} terminated by signal ${result.signal}`
  );
  assert.equal(
    result.status,
    0,
    `${operation} exited with code ${result.status}`
  );
}

function record(name, evidence) {
  report.checks.push({ name, result: 'pass', evidence });
  process.stdout.write(`PASS ${name}: ${evidence}\n`);
}

function persistReport() {
  writeFileSync(
    reportPath,
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8'
  );
}

function waitForExecutableExit(executablePath, timeoutMs) {
  const command = [
    '$target = $env:WAYTERMINAL_VALIDATION_PROCESS_PATH',
    '$deadline = [DateTime]::UtcNow.AddMilliseconds(' +
      '$env:WAYTERMINAL_VALIDATION_PROCESS_TIMEOUT_MS)',
    'do {',
    '  $matches = @(Get-Process -Name WayTerminal ' +
      '-ErrorAction SilentlyContinue | ' +
      'Where-Object { $_.Path -ieq $target })',
    '  if ($matches.Count -eq 0) { exit 0 }',
    '  Start-Sleep -Milliseconds 100',
    '} while ([DateTime]::UtcNow -lt $deadline)',
    '[Console]::Error.WriteLine(' +
      "'WayTerminal processes still own the installed executable: ' + " +
      "(($matches | ForEach-Object Id) -join ', '))",
    'exit 1'
  ].join('\n');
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
      env: {
        ...process.env,
        WAYTERMINAL_VALIDATION_PROCESS_PATH: executablePath,
        WAYTERMINAL_VALIDATION_PROCESS_TIMEOUT_MS: String(timeoutMs)
      },
      windowsHide: true
    }
  );
  if (result.error !== undefined) {
    throw new Error(
      'Failed to inspect installed WayTerminal processes',
      { cause: result.error }
    );
  }
  assert.equal(
    result.status,
    0,
    `Installed WayTerminal process cleanup failed: ${result.stderr.trim()}`
  );
}

async function waitFor(predicate, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
