import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, '..');
const require = createRequire(
  path.join(desktopDirectory, 'package.json')
);

const expectedVendorPrebuilds = [
  resolvePackageFile(
    'better-sqlite3',
    'prebuilds',
    'win32-x64.node'
  ),
  resolvePackageFile(
    'node-pty',
    'prebuilds',
    'win32-x64',
    'conpty.node'
  ),
  resolvePackageFile(
    'node-pty',
    'prebuilds',
    'win32-x64',
    'conpty_console_list.node'
  ),
  resolvePackageFile(
    'node-pty',
    'prebuilds',
    'win32-x64',
    'pty.node'
  )
];

for (const prebuildPath of expectedVendorPrebuilds) {
  assert.equal(
    existsSync(prebuildPath),
    true,
    `Required vendor native prebuild is missing: ${prebuildPath}`
  );
}

process.stdout.write(
  `Verified ${expectedVendorPrebuilds.length} vendor win32-x64 native prebuilds.\n`
);

function resolvePackageFile(packageName, ...segments) {
  const packageJsonPath = require.resolve(
    `${packageName}/package.json`
  );
  return path.join(path.dirname(packageJsonPath), ...segments);
}
