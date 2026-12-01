'use strict';

const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  screen,
  nativeImage,
  Notification,
  dialog,
  shell,
} = require('electron');

const { TriggerGuard } = require('./layout-engine');
const {
  PROJECT_ROOT,
  getExternalResourceRoot,
  getExternalResourcePath,
  parseCliArgs,
} = require('./paths');
const winBridge = require('./win-bridge');
const { PipeServer, PIPE_PATH } = require('./pipe-server');
const contextMenu = require('./context-menu');
const updateChecker = require('./update-checker');

const RENDERER_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const PRELOAD_SCRIPT = path.join(__dirname, 'preload.js');
const PACKAGED_FALLBACK_NAIWAHUB_ICON = path.join(PROJECT_ROOT, 'assets', 'naiwahub', 'avatar.png');

const DEFAULT_SETTINGS = Object.freeze({
  muted: false,
  volume: 1.0,
});

const initialCli = parseCliArgs(process.argv);

let overlayWindow = null;
let overlayReadyPromise = null;
let resolveOverlayReady = null;
let overlayLoadFailed = false;
let tray = null;
let pipeServer = null;
let isQuitting = false;
let isMenuRegistered = false;
let isCheckingUpdate = false;
let drainTimer = null;
let settings = { ...DEFAULT_SETTINGS };

const triggerGuard = new TriggerGuard({ cooldownMs: 500, maxQueue: 3 });

function getAppVersion() {
  try {
    const version = app && typeof app.getVersion === 'function' ? app.getVersion() : '';
    if (version) return version;
  } catch {
    // Fallback below
  }
  return require('../../package.json').version;
}

function openExternalSafe(url) {
  if (updateChecker.isSafeReleaseUrl(url)) {
    shell.openExternal(url).catch((err) => {
      console.error('[update] Failed to open external URL:', err.message);
    });
  }
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function getPublicSettings() {
  return {
    muted: Boolean(settings.muted),
    volume: Number.isFinite(settings.volume) ? Math.min(1, Math.max(0, settings.volume)) : 1.0,
  };
}

function loadSettings() {
  try {
    const filePath = getSettingsPath();
    if (!fs.existsSync(filePath)) {
      settings = { ...DEFAULT_SETTINGS };
      return settings;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const hasValidVolume =
      raw.volume !== null &&
      raw.volume !== undefined &&
      raw.volume !== '' &&
      typeof raw.volume !== 'boolean' &&
      Number.isFinite(Number(raw.volume));
    settings = {
      muted: Boolean(raw.muted),
      volume: hasValidVolume
        ? Math.min(1, Math.max(0, Number(raw.volume)))
        : DEFAULT_SETTINGS.volume,
    };
  } catch (err) {
    console.error('[settings] Failed to load settings.json, using defaults:', err.message);
    settings = { ...DEFAULT_SETTINGS };
  }
  return settings;
}

function saveSettings(partial) {
  settings = {
    ...settings,
    ...partial,
  };
  const publicSettings = getPublicSettings();
  settings = publicSettings;

  try {
    const filePath = getSettingsPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(publicSettings, null, 2), 'utf8');
  } catch (err) {
    console.error('[settings] Failed to save settings.json:', err.message);
  }

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('settings:changed', publicSettings);
  }

  rebuildTrayMenu();
}

function showToast(title, body) {
  if (initialCli.smokeTest) return;
  try {
    if (Notification.isSupported()) {
      const icon = loadAppIcon();
      const notification = new Notification({
        title,
        body,
        icon: icon && !icon.isEmpty() ? icon : undefined,
      });
      notification.show();
    }
  } catch (err) {
    console.warn('[toast] Unable to display notification:', err.message);
  }
}

function loadIconFromCandidates(candidates) {
  try {
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        const img = nativeImage.createFromPath(candidate);
        if (!img.isEmpty()) return img;
      }
    }
  } catch {
    // fallback below
  }
  return nativeImage.createEmpty();
}

function loadAppIcon() {
  return loadIconFromCandidates([
    getExternalResourcePath('assets', 'icon.png'),
    getExternalResourcePath('assets', 'icon.ico'),
    path.join(PROJECT_ROOT, 'assets', 'icon.png'),
    PACKAGED_FALLBACK_NAIWAHUB_ICON,
    path.join(PROJECT_ROOT, 'assets', 'icon.ico'),
  ]);
}

function loadWindowIcon() {
  const icon = loadIconFromCandidates([
    getExternalResourcePath('assets', 'icon.ico'),
    getExternalResourcePath('assets', 'icon.png'),
    path.join(PROJECT_ROOT, 'assets', 'icon.ico'),
    path.join(PROJECT_ROOT, 'assets', 'icon.png'),
    PACKAGED_FALLBACK_NAIWAHUB_ICON,
  ]);
  return icon && !icon.isEmpty() ? icon : undefined;
}

function getAutoLaunchEnabled() {
  try {
    const loginSettings = app.isPackaged
      ? app.getLoginItemSettings()
      : app.getLoginItemSettings({
          path: process.execPath,
          args: [PROJECT_ROOT],
        });
    return Boolean(loginSettings && loginSettings.openAtLogin);
  } catch {
    return false;
  }
}

function setAutoLaunchEnabled(enabled) {
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
      });
    } else {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: process.execPath,
        args: [PROJECT_ROOT],
      });
    }
    return true;
  } catch (err) {
    console.error('[auto-launch] Failed to update login item settings:', err.message);
    return false;
  }
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return overlayWindow;
  }

  const primary = screen.getPrimaryDisplay();
  const bounds = (primary && primary.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };

  overlayLoadFailed = false;
  overlayReadyPromise = new Promise((resolve) => {
    resolveOverlayReady = resolve;
  });

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    icon: loadWindowIcon(),
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    show: false,
    focusable: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: PRELOAD_SCRIPT,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    // Optional on some Windows configurations
  }
  win.setIgnoreMouseEvents(true, { forward: true });

  win.webContents.on('did-finish-load', () => {
    win.webContents.send('settings:changed', getPublicSettings());
    // Fallback readiness timer in case renderer hasn't emitted overlay:ready yet
    setTimeout(() => {
      if (resolveOverlayReady) {
        const fn = resolveOverlayReady;
        resolveOverlayReady = null;
        fn(true);
      }
    }, 1200);
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    overlayLoadFailed = true;
    console.error(`[overlay] did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`);
    if (resolveOverlayReady) {
      const fn = resolveOverlayReady;
      resolveOverlayReady = null;
      fn(false);
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[overlay] Renderer process gone:', details);
    overlayWindow = null;
    if (triggerGuard.isBusy()) {
      triggerGuard.release();
      scheduleQueueDrain();
    }
    if (!isQuitting && !initialCli.smokeTest) {
      setTimeout(() => createOverlayWindow(), 500);
    }
  });

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (overlayWindow === win) {
      overlayWindow = null;
    }
  });

  win.loadFile(RENDERER_HTML).catch((err) => {
    overlayLoadFailed = true;
    console.error('[overlay] Failed to load index.html:', err.message);
    if (resolveOverlayReady) {
      const fn = resolveOverlayReady;
      resolveOverlayReady = null;
      fn(false);
    }
  });

  overlayWindow = win;
  return win;
}

async function ensureOverlayReady() {
  const win = createOverlayWindow();
  if (overlayReadyPromise) {
    await overlayReadyPromise;
  }
  return win;
}

function positionOverlayOnDisplay(win, display) {
  const bounds = (display && display.bounds) || screen.getPrimaryDisplay().bounds;
  const targetBounds = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };

  // Temporarily allow resize so Electron on Windows updates width/height across heterogeneous monitors
  win.setResizable(true);
  win.setBounds(targetBounds, false);

  // Reapply once if moving across different DPI monitors caused Windows WM_DPICHANGED scaling
  const actual = win.getBounds();
  if (
    actual.x !== targetBounds.x ||
    actual.y !== targetBounds.y ||
    actual.width !== targetBounds.width ||
    actual.height !== targetBounds.height
  ) {
    win.setBounds(targetBounds, false);
  }
  win.setResizable(false);
}

function scheduleQueueDrain() {
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }

  if (isQuitting || !triggerGuard.hasQueued() || triggerGuard.isBusy()) {
    return;
  }

  const waitMs = triggerGuard.getCooldownRemainingMs();
  drainTimer = setTimeout(() => {
    drainTimer = null;
    const next = triggerGuard.takeNext();
    if (next && next.payload) {
      executeTrigger(next.payload);
    }
  }, Math.max(10, waitMs));
}

function enqueueTrigger(request) {
  if (isQuitting) return;

  const result = triggerGuard.tryAcquire(request);
  if (result.status === 'started') {
    executeTrigger(result.payload);
  } else if (result.status === 'queued') {
    if (!triggerGuard.isBusy()) {
      scheduleQueueDrain();
    }
  }
}

async function executeTrigger(request) {
  try {
    const win = await ensureOverlayReady();
    if (!win || win.isDestroyed() || isQuitting) {
      triggerGuard.release();
      scheduleQueueDrain();
      return;
    }

    let display;
    let payload;

    if (request.isDemo) {
      const demoScene = winBridge.buildDemoScene(screen, getPublicSettings());
      display = demoScene.display;
      payload = demoScene.payload;
    } else {
      const located = await winBridge.locateTarget(
        request.targetPath,
        request.cursorX,
        request.cursorY
      );
      const resolved = winBridge.resolveTargetOnDisplay(located, screen);
      display = resolved.display;
      payload = {
        targetPath: located.fullPath || request.targetPath,
        fileName: located.fileName,
        isDirectory: Boolean(located.isDirectory),
        isDesktopIcon: Boolean(located.isDesktopIcon),
        isDemo: false,
        iconBase64: located.iconBase64 || null,
        viewport: resolved.viewport,
        target: resolved.target,
        layout: resolved.layout,
        settings: getPublicSettings(),
      };
    }

    positionOverlayOnDisplay(win, display);
    win.setIgnoreMouseEvents(true, { forward: true });
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.send('eat:trigger', payload);
  } catch (err) {
    console.error('[trigger] Failed to execute eat trigger:', err);
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      overlayWindow.hide();
    }
    triggerGuard.release();
    scheduleQueueDrain();
  }
}

function triggerDemo() {
  enqueueTrigger({
    targetPath: 'VIRTUAL://demo/投喂奶蛙演示文件.pdf',
    cursorX: null,
    cursorY: null,
    isDemo: true,
  });
}

async function handleRegisterContextMenu() {
  const res = await contextMenu.registerContextMenu(getExternalResourceRoot());
  isMenuRegistered = await contextMenu.isContextMenuRegistered();
  rebuildTrayMenu();
  showToast(res.ok ? '右键菜单已注册' : '右键菜单注册失败', res.message);
}

async function handleUnregisterContextMenu() {
  const res = await contextMenu.unregisterContextMenu();
  isMenuRegistered = await contextMenu.isContextMenuRegistered();
  rebuildTrayMenu();
  showToast(res.ok ? '右键菜单已卸载' : '右键菜单卸载失败', res.message);
}

async function handleCheckForUpdates() {
  if (isCheckingUpdate) return;
  isCheckingUpdate = true;
  rebuildTrayMenu();

  try {
    const currentVersion = getAppVersion();
    const result = await updateChecker.checkForUpdates({ currentVersion });
    const icon = loadWindowIcon();

    if (result.ok && result.hasUpdate) {
      const detailParts = [];
      if (result.installerAsset) {
        const sizeLabel = formatFileSize(result.installerAsset.size);
        detailParts.push(
          `安装包：${result.installerAsset.name}${sizeLabel ? `（${sizeLabel}）` : ''}`
        );
      }
      const trimmedNotes = (result.notes || '').trim();
      if (trimmedNotes) {
        const preview = trimmedNotes.length > 400
          ? `${trimmedNotes.slice(0, 400).trimEnd()}\n...`
          : trimmedNotes;
        detailParts.push(`更新说明：\n${preview}`);
      }
      detailParts.push('下载新安装包后直接双击覆盖安装即可，现有设置会保留。');

      if (result.installerAsset) {
        const { response } = await dialog.showMessageBox({
          type: 'info',
          icon,
          title: '投喂奶蛙 - 发现新版本',
          message: `发现新版本 ${result.tagName}（当前版本 v${result.currentVersion}）`,
          detail: detailParts.join('\n\n'),
          buttons: ['下载安装包', '查看更新说明', '稍后再说'],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        });
        if (response === 0) {
          openExternalSafe(result.installerAsset.downloadUrl);
        } else if (response === 1) {
          openExternalSafe(result.releaseUrl);
        }
      } else {
        const { response } = await dialog.showMessageBox({
          type: 'info',
          icon,
          title: '投喂奶蛙 - 发现新版本',
          message: `发现新版本 ${result.tagName}（当前版本 v${result.currentVersion}）`,
          detail: detailParts.join('\n\n'),
          buttons: ['前往下载页', '稍后再说'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        if (response === 0) {
          openExternalSafe(result.releaseUrl);
        }
      }
      return;
    }

    if (result.ok && !result.hasUpdate) {
      const { response } = await dialog.showMessageBox({
        type: 'info',
        icon,
        title: '投喂奶蛙 - 检查更新',
        message: `当前已是最新版本（v${result.currentVersion}）`,
        detail: `GitHub 最新正式版：${result.tagName}`,
        buttons: ['好的', '打开 Releases 页面'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response === 1) {
        openExternalSafe(result.releaseUrl);
      }
      return;
    }

    const { response } = await dialog.showMessageBox({
      type: result.status === 'no-release' ? 'info' : 'warning',
      icon,
      title: '投喂奶蛙 - 检查更新',
      message: result.status === 'no-release' ? '暂未检测到已发布的版本' : '检查更新失败',
      detail: `${result.message}\n\n你也可以直接前往 GitHub Releases 页面查看最新版本。`,
      buttons: ['打开 Releases 页面', '关闭'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) {
      openExternalSafe(result.releaseUrl || updateChecker.RELEASES_PAGE_URL);
    }
  } finally {
    isCheckingUpdate = false;
    rebuildTrayMenu();
  }
}

function rebuildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;

  const autoLaunch = getAutoLaunchEnabled();
  const publicSettings = getPublicSettings();
  const version = getAppVersion();

  const menuTemplate = [
    {
      label: '🧪 演示测试（投喂虚拟文件）',
      click: () => triggerDemo(),
    },
    {
      label: '🔊 静音切换',
      type: 'checkbox',
      checked: publicSettings.muted,
      click: (menuItem) => {
        saveSettings({ muted: Boolean(menuItem.checked) });
      },
    },
    { type: 'separator' },
    {
      label: isMenuRegistered ? '🔧 注册右键菜单（已注册）' : '🔧 注册右键菜单',
      click: () => {
        handleRegisterContextMenu().catch((err) => {
          console.error('[tray] Register context menu error:', err);
        });
      },
    },
    {
      label: '🗑️ 卸载右键菜单',
      click: () => {
        handleUnregisterContextMenu().catch((err) => {
          console.error('[tray] Unregister context menu error:', err);
        });
      },
    },
    {
      label: '⚙️ 开机自启动',
      type: 'checkbox',
      checked: autoLaunch,
      click: (menuItem) => {
        setAutoLaunchEnabled(Boolean(menuItem.checked));
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: isCheckingUpdate ? '🔄 正在检查更新...' : '🔄 检查更新',
      enabled: !isCheckingUpdate,
      click: () => {
        handleCheckForUpdates().catch((err) => {
          console.error('[update] Check error:', err);
        });
      },
    },
    {
      label: `ℹ️ 当前版本 v${version}（GitHub Releases）`,
      click: () => openExternalSafe(updateChecker.RELEASES_PAGE_URL),
    },
    { type: 'separator' },
    {
      label: '❌ 退出投喂奶蛙',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];

  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate));
}

function createSystemTray() {
  if (tray && !tray.isDestroyed()) return tray;

  const icon = loadAppIcon();
  tray = new Tray(icon);
  tray.setToolTip(`投喂奶蛙 (FeedNaiwa) v${getAppVersion()}`);
  tray.on('click', () => {
    if (tray && !tray.isDestroyed()) {
      tray.popUpContextMenu();
    }
  });

  rebuildTrayMenu();

  contextMenu
    .isContextMenuRegistered()
    .then((registered) => {
      isMenuRegistered = registered;
      rebuildTrayMenu();
    })
    .catch(() => {});

  return tray;
}

function registerIpcHandlers() {
  ipcMain.on('overlay:set-ignore-mouse', (_event, ignore) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    if (ignore) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      overlayWindow.setIgnoreMouseEvents(false);
    }
  });

  ipcMain.handle('eat:confirm', async (_event, payload) => {
    const filePath = payload && typeof payload.filePath === 'string' ? payload.filePath : '';
    const isDemo = Boolean(payload && payload.isDemo);

    if (isDemo) {
      return { ok: true, isDemo: true, code: 0, error: null };
    }

    return winBridge.recycleFile(filePath);
  });

  ipcMain.on('overlay:finished', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      overlayWindow.hide();
    }
    triggerGuard.release();
    scheduleQueueDrain();
  });

  ipcMain.on('overlay:ready', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('settings:changed', getPublicSettings());
    }
    if (resolveOverlayReady) {
      const fn = resolveOverlayReady;
      resolveOverlayReady = null;
      fn(true);
    }
  });

  ipcMain.on('overlay:error', (_event, msg) => {
    console.error('[renderer:error]', String(msg));
  });
}

async function startPipeServer() {
  const pipePath = initialCli.smokeTest
    ? `${PIPE_PATH}_smoke_${process.pid}`
    : PIPE_PATH;

  pipeServer = new PipeServer({
    pipePath,
    onTrigger: (msg) => {
      enqueueTrigger({
        targetPath: msg.targetPath,
        cursorX: msg.cursorX,
        cursorY: msg.cursorY,
        isDemo: false,
      });
    },
    onError: (err) => {
      console.error('[pipe-server] Error:', err.message);
    },
  });

  try {
    await pipeServer.start();
  } catch (err) {
    console.error('[pipe-server] Failed to listen on pipe:', err.message);
  }
}

async function shutdownCleanly() {
  isQuitting = true;
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  triggerGuard.clearQueue();

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.webContents.send('eat:cancel');
    } catch {
      // ignore
    }
    overlayWindow.destroy();
    overlayWindow = null;
  }

  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }

  if (pipeServer) {
    await pipeServer.stop();
    pipeServer = null;
  }
}

function bootstrap() {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.feednaiwa.app');
  }

  if (!initialCli.smokeTest) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      app.quit();
      return;
    }

    app.on('second-instance', (_event, commandLine) => {
      const parsed = parseCliArgs(commandLine);
      if (parsed.eatPath) {
        enqueueTrigger({
          targetPath: parsed.eatPath,
          cursorX: parsed.cx,
          cursorY: parsed.cy,
          isDemo: false,
        });
      } else if (parsed.demo) {
        triggerDemo();
      }
    });
  }

  app.on('window-all-closed', (event) => {
    if (!isQuitting) {
      event.preventDefault();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (drainTimer) {
      clearTimeout(drainTimer);
      drainTimer = null;
    }
    triggerGuard.clearQueue();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      try {
        overlayWindow.webContents.send('eat:cancel');
      } catch {
        // ignore
      }
    }
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
  });

  app.on('will-quit', () => {
    if (pipeServer) {
      pipeServer.stop().catch(() => {});
    }
  });

  app.whenReady().then(async () => {
    loadSettings();
    registerIpcHandlers();
    createSystemTray();
    await startPipeServer();

    const win = createOverlayWindow();

    if (initialCli.smokeTest) {
      const safetyTimer = setTimeout(async () => {
        console.error('[smoke-test] Timed out waiting for overlay readiness.');
        await shutdownCleanly();
        app.exit(1);
      }, 10000);

      const loadedOk = await overlayReadyPromise;
      const failed = overlayLoadFailed || !loadedOk || !win || win.isDestroyed();
      setTimeout(async () => {
        clearTimeout(safetyTimer);
        await shutdownCleanly();
        if (failed) {
          console.error('[smoke-test] Overlay window failed to load cleanly.');
          app.exit(1);
        } else {
          console.log('[smoke-test] Overlay window loaded cleanly; exiting 0.');
          app.exit(0);
        }
      }, 2000);
      return;
    }

    if (initialCli.eatPath) {
      enqueueTrigger({
        targetPath: initialCli.eatPath,
        cursorX: initialCli.cx,
        cursorY: initialCli.cy,
        isDemo: false,
      });
    } else if (initialCli.demo) {
      triggerDemo();
    }
  });
}

bootstrap();
