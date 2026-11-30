'use strict';

const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Safely detects whether the current process is a packaged Electron app.
 * Never throws when executed under plain Node.js (e.g. `node --test`).
 */
function detectIsPackaged() {
  try {
    if (process.versions && process.versions.electron) {
      const electron = require('electron');
      if (electron && electron.app && typeof electron.app.isPackaged === 'boolean') {
        return electron.app.isPackaged;
      }
    }
  } catch {
    // Plain Node.js runtime or early bootstrap
  }
  return false;
}

/**
 * Returns the base directory containing unpacked external resources
 * (`native/win_helper.exe`, `native/feed_naiwa_trigger.exe`, `assets/icon.ico`, `assets/icon.png`).
 *
 * - Packaged (`app.isPackaged === true`): `process.resourcesPath`
 * - Development (`app.isPackaged === false`): `PROJECT_ROOT`
 */
function getExternalResourceRoot(options = {}) {
  const isPackaged =
    typeof options.isPackaged === 'boolean' ? options.isPackaged : detectIsPackaged();
  const resourcesPath =
    typeof options.resourcesPath === 'string' && options.resourcesPath.trim()
      ? options.resourcesPath.trim()
      : process.resourcesPath;
  const projectRoot =
    typeof options.projectRoot === 'string' && options.projectRoot.trim()
      ? options.projectRoot.trim()
      : PROJECT_ROOT;

  if (isPackaged && typeof resourcesPath === 'string' && resourcesPath.trim()) {
    return path.resolve(resourcesPath);
  }
  return path.resolve(projectRoot);
}

/**
 * Resolves a path under the external resource root with optional runtime overrides
 * (handy for deterministic unit testing of packaged vs dev layouts).
 */
function resolveExternalResourcePath(segments, options = {}) {
  const list = Array.isArray(segments) ? segments : [segments];
  return path.join(getExternalResourceRoot(options), ...list.filter(Boolean));
}

/**
 * Resolves an unpacked external resource path using the active runtime mode.
 * Example: `getExternalResourcePath('native', 'win_helper.exe')`
 */
function getExternalResourcePath(...segments) {
  return path.join(getExternalResourceRoot(), ...segments.filter(Boolean));
}

function parseOptionalInt(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return null;
  }
  const val = Number(raw);
  return Number.isFinite(val) ? Math.round(val) : null;
}

/**
 * Parses CLI arguments for both dev (`[electron.exe, ".", "--eat", ...]`) and
 * packaged (`[FeedNaiwa.exe, "--eat", ...]`) invocations, including
 * Electron `second-instance` command lines with extra Chromium switches.
 */
function parseCliArgs(argv) {
  const tokens = Array.isArray(argv) ? argv.slice(1) : [];
  let eatPath = null;
  let cx = null;
  let cy = null;
  let demo = false;
  let smokeTest = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const arg = typeof tokens[i] === 'string' ? tokens[i] : '';
    if (arg === '--eat' && i + 1 < tokens.length) {
      eatPath = tokens[i + 1];
      i += 1;
    } else if (arg.startsWith('--eat=')) {
      eatPath = arg.slice('--eat='.length);
    } else if (arg === '--cx' && i + 1 < tokens.length) {
      const val = parseOptionalInt(tokens[i + 1]);
      if (val !== null) cx = val;
      i += 1;
    } else if (arg.startsWith('--cx=')) {
      const val = parseOptionalInt(arg.slice('--cx='.length));
      if (val !== null) cx = val;
    } else if (arg === '--cy' && i + 1 < tokens.length) {
      const val = parseOptionalInt(tokens[i + 1]);
      if (val !== null) cy = val;
      i += 1;
    } else if (arg.startsWith('--cy=')) {
      const val = parseOptionalInt(arg.slice('--cy='.length));
      if (val !== null) cy = val;
    } else if (arg === '--demo') {
      demo = true;
    } else if (arg === '--smoke-test') {
      smokeTest = true;
    }
  }

  return { eatPath, cx, cy, demo, smokeTest };
}

module.exports = {
  PROJECT_ROOT,
  detectIsPackaged,
  getExternalResourceRoot,
  resolveExternalResourcePath,
  getExternalResourcePath,
  parseCliArgs,
};
