/* oxlint-disable typescript/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Capture once at process start, not on refresh: edits on disk are not loaded runtime.
function captureRuntimeIdentity(desktopDirectory, runtimeDirectory, capturedAt = new Date().toISOString()) {
  let version = 'unknown', fingerprint = null;
  try {
    const value = JSON.parse(fs.readFileSync(path.join(desktopDirectory, 'package.json'), 'utf8')).version;
    if (typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value)) version = value;
  } catch { /* An unavailable identity must not prevent development startup. */ }
  try {
    const hash = createHash('sha256');
    for (const [directory, name] of [
      [desktopDirectory, 'main.cjs'], [desktopDirectory, 'preload.cjs'],
      [desktopDirectory, 'personal-os-store.cjs'], [desktopDirectory, 'calendar-domain.mjs'],
      [runtimeDirectory, 'memory-core.cjs'], [runtimeDirectory, 'proactive-core.cjs'],
    ]) {
      const bytes = fs.readFileSync(path.join(directory, name));
      hash.update(`${name}:${bytes.length}:`).update(bytes);
    }
    fingerprint = hash.digest('hex').slice(0, 16);
  } catch { /* Missing bundles are already reported separately. */ }
  return Object.freeze({ version, fingerprint, capturedAt });
}

module.exports = { captureRuntimeIdentity };
