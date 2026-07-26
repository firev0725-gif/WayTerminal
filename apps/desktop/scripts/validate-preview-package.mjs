import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
const executablePath = path.join(
  repositoryDirectory,
  'release',
  'preview',
  'win-unpacked',
  'WayTerminal.exe'
);
const validationScript = path.join(
  scriptDirectory,
  'validate-wp45-electron.mjs'
);

assert.equal(
  existsSync(executablePath),
  true,
  `Packaged executable is missing: ${executablePath}`
);

const result = spawnSync(process.execPath, [validationScript], {
  cwd: repositoryDirectory,
  env: {
    ...process.env,
    WAYTERMINAL_VALIDATION_EXECUTABLE: executablePath,
    WAYTERMINAL_VALIDATION_NAME: 'preview-package'
  },
  encoding: 'utf8',
  stdio: 'inherit',
  windowsHide: true
});

if (result.error !== undefined) {
  throw result.error;
}
if (result.signal !== null) {
  throw new Error(
    `Packaged validation terminated by signal ${result.signal}`
  );
}
assert.equal(
  result.status,
  0,
  `Packaged validation failed with exit code ${result.status}`
);
