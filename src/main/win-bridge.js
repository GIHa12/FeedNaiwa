'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { mapPhysicalToLocalDisplay, computeSceneLayout } = require('./layout-engine');
const { getExternalResourcePath, resolveExternalResourcePath } = require('./paths');

function getDefaultHelperPath(pathOptions) {
  return pathOptions
    ? resolveExternalResourcePath(['native', 'win_helper.exe'], pathOptions)
    : getExternalResourcePath('native', 'win_helper.exe');
}

const DEFAULT_HELPER_PATH = getDefaultHelperPath();

function stripBom(text) {
  if (!text) return '';
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseHelperJson(stdout) {
  const cleaned = stripBom(String(stdout || '')).trim();
  if (!cleaned) {
    throw new Error('win_helper returned empty stdout');
  }
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // Attempt to parse the last JSON-looking line if helper emitted trailing diagnostics
    const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
        return JSON.parse(lines[i]);
      }
    }
    throw err;
  }
}

function execHelper(args, { helperPath, timeoutMs = 12000 } = {}) {
  const resolvedHelperPath = helperPath || getDefaultHelperPath();
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(resolvedHelperPath)) {
      reject(new Error(`未找到原生助手 ${resolvedHelperPath}，请重新安装应用或运行 npm run build:native`));
      return;
    }

    execFile(
      resolvedHelperPath,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (stdout && stdout.trim()) {
          try {
            const parsed = parseHelperJson(stdout);
            resolve(parsed);
            return;
          } catch (parseErr) {
            if (err) {
              reject(new Error(`win_helper failed: ${err.message}; stderr=${stderr || ''}`));
              return;
            }
            reject(new Error(`Invalid JSON from win_helper: ${parseErr.message}`));
            return;
          }
        }

        if (err) {
          reject(new Error(`win_helper execution error: ${err.message}${stderr ? ` (${stderr.trim()})` : ''}`));
          return;
        }

        reject(new Error('win_helper returned empty output'));
      }
    );
  });
}

function toOptionalInt(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function detectIsDirectorySafe(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Calls `native/win_helper.exe locate "<filepath>" [cursorX] [cursorY]`
 * and returns normalized physical-pixel coordinates and file metadata.
 */
async function locateTarget(targetPath, cursorX, cursorY, options = {}) {
  const normalizedPath = path.resolve(String(targetPath || ''));
  const args = ['locate', normalizedPath];
  const safeCx = toOptionalInt(cursorX);
  const safeCy = toOptionalInt(cursorY);

  if (safeCx !== null && safeCy !== null) {
    args.push(String(safeCx), String(safeCy));
  }

  try {
    const data = await execHelper(args, { ...options, timeoutMs: options.timeoutMs || 10000 });
    const parsedWidth = toOptionalInt(data.width);
    const parsedHeight = toOptionalInt(data.height);
    return {
      found: Boolean(data.found),
      isDesktopIcon: Boolean(data.isDesktopIcon),
      source: typeof data.source === 'string' ? data.source : 'cursor',
      x: toOptionalInt(data.x),
      y: toOptionalInt(data.y),
      width: parsedWidth !== null && parsedWidth > 0 ? parsedWidth : 84,
      height: parsedHeight !== null && parsedHeight > 0 ? parsedHeight : 96,
      fileName: typeof data.fileName === 'string' && data.fileName ? data.fileName : path.basename(normalizedPath),
      fullPath: typeof data.fullPath === 'string' && data.fullPath ? data.fullPath : normalizedPath,
      isDirectory: typeof data.isDirectory === 'boolean' ? data.isDirectory : detectIsDirectorySafe(normalizedPath),
      iconBase64: typeof data.iconBase64 === 'string' && data.iconBase64 ? data.iconBase64 : null,
    };
  } catch (err) {
    return {
      found: false,
      isDesktopIcon: false,
      source: 'fallback',
      x: safeCx,
      y: safeCy,
      width: 84,
      height: 96,
      fileName: path.basename(normalizedPath) || normalizedPath,
      fullPath: normalizedPath,
      isDirectory: detectIsDirectorySafe(normalizedPath),
      iconBase64: null,
      error: err.message,
    };
  }
}

/**
 * Calls `native/win_helper.exe recycle "<filepath>"` to safely move a file or
 * directory to the Windows Recycle Bin.
 */
async function recycleFile(targetPath, options = {}) {
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, code: -1, error: '无效的文件路径' };
  }

  const normalizedPath = path.resolve(targetPath);

  try {
    const data = await execHelper(['recycle', normalizedPath], {
      ...options,
      timeoutMs: options.timeoutMs || 15000,
    });
    const parsedCode = toOptionalInt(data.code);

    return {
      ok: Boolean(data.ok),
      code: parsedCode !== null ? parsedCode : data.ok ? 0 : -1,
      error: data.error ? String(data.error) : null,
    };
  } catch (err) {
    return {
      ok: false,
      code: -1,
      error: err.message || '移入回收站失败',
    };
  }
}

/**
 * Converts physical pixel coordinates from `win_helper.exe` into Electron DIP
 * screen space, locates the owning display, converts to overlay-local DIP
 * coordinates, and computes the edge-safe Naiwa scene layout.
 */
function resolveTargetOnDisplay(locateResult, electronScreen) {
  let dipPoint;

  if (Number.isFinite(locateResult.x) && Number.isFinite(locateResult.y)) {
    dipPoint = electronScreen.screenToDipPoint({
      x: Math.round(locateResult.x),
      y: Math.round(locateResult.y),
    });
  } else {
    dipPoint = electronScreen.getCursorScreenPoint();
  }

  const display = electronScreen.getDisplayNearestPoint(dipPoint) || electronScreen.getPrimaryDisplay();
  const scaleFactor = display.scaleFactor || 1;

  const mapped = mapPhysicalToLocalDisplay({
    dipPoint,
    displayBounds: display.bounds,
    scaleFactor,
    physicalWidth: locateResult.width,
    physicalHeight: locateResult.height,
    isDesktopIcon: Boolean(locateResult.isDesktopIcon),
  });

  const layout = computeSceneLayout({
    viewportWidth: mapped.viewport.width,
    viewportHeight: mapped.viewport.height,
    targetX: mapped.target.x,
    targetY: mapped.target.y,
    targetWidth: mapped.target.width,
    targetHeight: mapped.target.height,
  });

  return {
    display,
    viewport: mapped.viewport,
    target: mapped.target,
    layout,
  };
}

/**
 * Builds a completely safe virtual file demo trigger payload that never touches
 * any real file on disk.
 */
function buildDemoScene(electronScreen, settings) {
  const cursorDip = electronScreen.getCursorScreenPoint();
  const display = electronScreen.getDisplayNearestPoint(cursorDip) || electronScreen.getPrimaryDisplay();
  const viewport = {
    width: Math.max(1, Math.round(display.bounds.width)),
    height: Math.max(1, Math.round(display.bounds.height)),
  };

  const target = {
    x: Math.round(viewport.width * 0.62),
    y: Math.round(viewport.height * 0.48),
    width: 84,
    height: 96,
  };

  const layout = computeSceneLayout({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    targetX: target.x,
    targetY: target.y,
    targetWidth: target.width,
    targetHeight: target.height,
  });

  return {
    display,
    payload: {
      targetPath: 'VIRTUAL://demo/投喂奶蛙演示文件.pdf',
      fileName: '投喂奶蛙演示文件.pdf',
      isDirectory: false,
      isDesktopIcon: false,
      isDemo: true,
      iconBase64: null,
      viewport,
      target,
      layout,
      settings: {
        muted: Boolean(settings && settings.muted),
        volume: Number.isFinite(settings && settings.volume) ? settings.volume : 1.0,
      },
    },
  };
}

module.exports = {
  DEFAULT_HELPER_PATH,
  getDefaultHelperPath,
  locateTarget,
  recycleFile,
  resolveTargetOnDisplay,
  buildDemoScene,
};
