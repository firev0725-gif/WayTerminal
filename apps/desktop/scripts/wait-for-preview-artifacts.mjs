import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryDirectory = path.resolve(
  scriptDirectory,
  '..',
  '..',
  '..'
);
const defaultArtifactPath = path.join(
  repositoryDirectory,
  'release',
  'preview',
  'win-unpacked',
  'WayTerminal.exe'
);
const artifactPath =
  process.env['WAYTERMINAL_PREVIEW_ARTIFACT_PATH'] ??
  defaultArtifactPath;
const timeoutMs = Number(
  process.env['WAYTERMINAL_PREVIEW_ARTIFACT_WAIT_MS'] ?? '30000'
);

assert.equal(
  process.platform,
  'win32',
  'Preview artifact replacement preflight is Windows-only'
);
assert.equal(
  path.isAbsolute(artifactPath),
  true,
  `Preview artifact path must be absolute: ${artifactPath}`
);
assert.equal(
  Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 120_000,
  true,
  `Preview artifact wait must be an integer from 1 to 120000ms; received ${timeoutMs}`
);

const startedAt = performance.now();
if (!existsSync(artifactPath)) {
  reportReady('missing');
} else {
  const command = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$target = $env:WAYTERMINAL_PREVIEW_ARTIFACT_PATH',
    '$timeoutMs = [int]$env:WAYTERMINAL_PREVIEW_ARTIFACT_WAIT_MS',
    '$deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)',
    '$lastError = $null',
    'do {',
    '  if (!(Test-Path -LiteralPath $target -PathType Leaf)) { exit 0 }',
    '  try {',
    '    $stream = [System.IO.File]::Open(',
    '      $target,',
    '      [System.IO.FileMode]::Open,',
    '      [System.IO.FileAccess]::ReadWrite,',
    '      [System.IO.FileShare]::None',
    '    )',
    '    $stream.Dispose()',
    '    exit 0',
    '  } catch {',
    '    $lastError = $_.Exception.Message',
    '  }',
    '  Start-Sleep -Milliseconds 100',
    '} while ([DateTime]::UtcNow -lt $deadline)',
    '$matches = @(Get-Process -Name WayTerminal ' +
      '-ErrorAction SilentlyContinue | ' +
      'Where-Object { $_.Path -ieq $target })',
    '$diagnostic = [ordered]@{',
    '  pids = @($matches | ForEach-Object Id)',
    '  message = $lastError',
    '}',
    '[Console]::Error.WriteLine((' +
      '$diagnostic | ConvertTo-Json -Compress))',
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
        WAYTERMINAL_PREVIEW_ARTIFACT_PATH: artifactPath,
        WAYTERMINAL_PREVIEW_ARTIFACT_WAIT_MS: String(timeoutMs)
      },
      timeout: timeoutMs + 5_000,
      windowsHide: true
    }
  );
  if (result.error !== undefined) {
    reportFailure(
      'preview.artifact.inspection_failed',
      'PREVIEW_ARTIFACT_INSPECTION_FAILED',
      'PreviewArtifactInspectionError',
      `Failed to inspect Preview artifact replaceability: ${result.error.message}`
    );
  } else if (result.signal !== null) {
    reportFailure(
      'preview.artifact.inspection_failed',
      'PREVIEW_ARTIFACT_INSPECTION_FAILED',
      'PreviewArtifactInspectionError',
      `Preview artifact preflight terminated by signal ${result.signal}`,
      { signal: result.signal }
    );
  } else if (result.status !== 0) {
    const diagnostic = parseLockDiagnostic(result.stderr);
    if (diagnostic === null) {
      reportFailure(
        'preview.artifact.inspection_failed',
        'PREVIEW_ARTIFACT_INSPECTION_FAILED',
        'PreviewArtifactInspectionError',
        'PowerShell could not determine Preview artifact replaceability',
        {
          exitCode: result.status,
          stderr: result.stderr.trim()
        }
      );
    } else {
      reportFailure(
        'preview.artifact.locked',
        'PREVIEW_ARTIFACT_LOCKED',
        'PreviewArtifactLockedError',
        diagnostic.message ??
          'Preview artifact remained locked after the replacement deadline',
        { pids: diagnostic.pids }
      );
    }
  } else {
    reportReady('replaceable');
  }
}

function parseLockDiagnostic(stderr) {
  const line = stderr
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .filter((candidate) => candidate.length > 0)
    .at(-1);
  if (line === undefined) {
    return null;
  }
  try {
    const parsed = JSON.parse(line);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Object.hasOwn(parsed, 'pids') ||
      !Object.hasOwn(parsed, 'message')
    ) {
      return null;
    }
    const rawPids = Array.isArray(parsed.pids)
      ? parsed.pids
      : parsed.pids === null
        ? []
        : [parsed.pids];
    const pids = rawPids.filter(
      (pid) => Number.isInteger(pid) && pid > 0
    );
    const message =
      typeof parsed.message === 'string' &&
      parsed.message.length > 0
        ? parsed.message
        : null;
    return { pids, message };
  } catch {
    return null;
  }
}

function reportReady(state) {
  process.stdout.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'preview-packaging',
      event: 'preview.artifact.replaceable',
      durationMs: performance.now() - startedAt,
      context: {
        artifactPath,
        state
      }
    })}\n`
  );
}

function reportFailure(
  event,
  code,
  name,
  message,
  additionalContext = {}
) {
  process.stderr.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'preview-packaging',
      event,
      durationMs: performance.now() - startedAt,
      context: {
        artifactPath,
        timeoutMs,
        code,
        ...additionalContext
      },
      error: {
        name,
        message
      }
    })}\n`
  );
  process.exitCode = 1;
}
