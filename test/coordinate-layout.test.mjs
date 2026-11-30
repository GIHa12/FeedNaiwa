import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import {
  LAYOUT_DEFAULTS,
  clampNonDesktopTarget,
  mapPhysicalToLocalDisplay,
  computeSceneLayout,
  TriggerGuard,
} from '../src/main/layout-engine.js';
import {
  PROJECT_ROOT,
  getExternalResourceRoot,
  resolveExternalResourcePath,
  parseCliArgs,
} from '../src/main/paths.js';
import { PIPE_PATH, PipeServer, parseTriggerLine } from '../src/main/pipe-server.js';
import { getDefaultHelperPath, resolveTargetOnDisplay, buildDemoScene } from '../src/main/win-bridge.js';
import { MENU_LABEL, MENU_SUBKEYS, resolveContextMenuTargets } from '../src/main/context-menu.js';

const BUBBLE_W = LAYOUT_DEFAULTS.bubbleWidth;
const BUBBLE_H = LAYOUT_DEFAULTS.bubbleHeight;

function assertWithinViewport(layout, viewportWidth, viewportHeight, bubbleW = BUBBLE_W, bubbleH = BUBBLE_H) {
  if (viewportWidth >= bubbleW + 32) {
    assert.ok(
      layout.bubbleX >= 16,
      `bubbleX (${layout.bubbleX}) should be >= 16 on width ${viewportWidth}`
    );
    assert.ok(
      layout.bubbleX + bubbleW <= viewportWidth - 16,
      `bubble right edge (${layout.bubbleX + bubbleW}) should be <= ${viewportWidth - 16}`
    );
  } else {
    assert.ok(layout.bubbleX >= 0, `bubbleX (${layout.bubbleX}) should be >= 0 on tiny screen`);
  }

  if (viewportHeight >= bubbleH + 48) {
    assert.ok(
      layout.bubbleY >= 24,
      `bubbleY (${layout.bubbleY}) should be >= 24 on height ${viewportHeight}`
    );
    assert.ok(
      layout.bubbleY <= viewportHeight - bubbleH - 24,
      `bubbleY (${layout.bubbleY}) should be <= ${viewportHeight - bubbleH - 24}`
    );
    assert.ok(
      layout.characterY >= 24,
      `characterY (${layout.characterY}) should be >= 24 on height ${viewportHeight}`
    );
    assert.ok(
      layout.characterY <= viewportHeight - bubbleH - 24,
      `characterY (${layout.characterY}) should be <= ${viewportHeight - bubbleH - 24}`
    );
  }
}

test('computeSceneLayout: center desktop icon matches reference video layout', () => {
  const layout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 1120,
    targetY: 540,
    targetWidth: 84,
    targetHeight: 96,
  });

  assert.equal(layout.side, 'left');
  assert.equal(layout.bubblePlacement, 'left-of-char');
  assert.equal(layout.targetX, 1120);
  assert.equal(layout.targetY, 540);
  assert.equal(layout.characterX, 1120 - 130); // max(125, 84/2 + 88 = 130)
  assert.equal(layout.characterY, 540);
  assert.equal(layout.entryX, -140);
  assert.equal(layout.exitX, 1920 + 160);
  assert.ok(layout.bubbleX + BUBBLE_W < layout.characterX, 'bubble sits cleanly left of character');
  assertWithinViewport(layout, 1920, 1080);
});

test('computeSceneLayout: far-left edge flips character to right side pointing left', () => {
  const layout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 64,
    targetY: 320,
    targetWidth: 84,
    targetHeight: 96,
  });

  assert.equal(layout.side, 'right');
  assert.equal(layout.bubblePlacement, 'right-of-target');
  assert.ok(layout.characterX > layout.targetX, 'character stands to the right of target');
  assert.ok(layout.entryX > 1920, 'character enters from right offscreen');
  assert.ok(layout.exitX < 0 || layout.exitX > 1920, 'character exits offscreen');
  assert.ok(layout.bubbleX > layout.characterX, 'bubble placed to the right of character');
  assertWithinViewport(layout, 1920, 1080);
});

test('computeSceneLayout: near-left edge keeps character on left and moves bubble right of target', () => {
  const layout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 280,
    targetY: 480,
    targetWidth: 84,
    targetHeight: 96,
  });

  assert.equal(layout.side, 'left');
  assert.equal(layout.bubblePlacement, 'right-of-target');
  assert.ok(layout.characterX >= 110, 'character has comfortable left margin');
  assert.ok(layout.characterX < layout.targetX, 'character stays left of target');
  assert.ok(layout.bubbleX > layout.targetX, 'bubble moves to the right of target');
  assertWithinViewport(layout, 1920, 1080);
});

test('computeSceneLayout: far-right edge keeps character and bubble unclipped inside viewport', () => {
  const layout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 1870,
    targetY: 500,
    targetWidth: 84,
    targetHeight: 96,
  });

  assert.equal(layout.side, 'left');
  assert.equal(layout.bubblePlacement, 'left-of-char');
  assert.ok(layout.characterX < layout.targetX);
  assert.ok(layout.characterX <= 1920 - 96);
  assertWithinViewport(layout, 1920, 1080);
});

test('computeSceneLayout: top and bottom edge targets clamp characterY and bubbleY safely', () => {
  const topLayout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 960,
    targetY: 20,
    targetWidth: 84,
    targetHeight: 96,
  });
  assertWithinViewport(topLayout, 1920, 1080);
  assert.ok(topLayout.characterY >= 24 && topLayout.characterY <= 1080 - BUBBLE_H - 24);
  assert.ok(topLayout.bubbleY >= 24);

  const bottomLayout = computeSceneLayout({
    viewportWidth: 1920,
    viewportHeight: 1080,
    targetX: 960,
    targetY: 1060,
    targetWidth: 84,
    targetHeight: 96,
  });
  assertWithinViewport(bottomLayout, 1920, 1080);
  assert.ok(bottomLayout.characterY <= 1080 - BUBBLE_H - 24);
  assert.ok(bottomLayout.bubbleY + BUBBLE_H <= 1080 - 24);
});

test('computeSceneLayout: small screen and ultra-compact screen never clip or produce NaN', () => {
  const smallCases = [
    { viewportWidth: 800, viewportHeight: 600, targetX: 60, targetY: 50 },
    { viewportWidth: 800, viewportHeight: 600, targetX: 300, targetY: 300 },
    { viewportWidth: 800, viewportHeight: 600, targetX: 760, targetY: 580 },
    { viewportWidth: 640, viewportHeight: 480, targetX: 350, targetY: 240 },
    { viewportWidth: 320, viewportHeight: 200, targetX: 160, targetY: 100 },
  ];

  for (const c of smallCases) {
    const layout = computeSceneLayout({
      ...c,
      targetWidth: 84,
      targetHeight: 96,
    });

    for (const key of ['characterX', 'characterY', 'entryX', 'exitX', 'bubbleX', 'bubbleY', 'targetX', 'targetY']) {
      assert.ok(Number.isFinite(layout[key]), `${key} should be finite for ${JSON.stringify(c)}`);
    }
    assertWithinViewport(layout, c.viewportWidth, c.viewportHeight);
  }
});

test('mapPhysicalToLocalDisplay: handles high-DPI 150% and negative secondary monitor offset', () => {
  // Simulate left secondary monitor: DIP bounds [-1280, 0, 1280x720] at 150% DPI scaling
  // Physical desktop icon size 126x144 -> DIP 84x96
  // Electron screenToDipPoint returned { x: -300, y: 360 }
  const mappedDesktop = mapPhysicalToLocalDisplay({
    dipPoint: { x: -300, y: 360 },
    displayBounds: { x: -1280, y: 0, width: 1280, height: 720 },
    scaleFactor: 1.5,
    physicalWidth: 126,
    physicalHeight: 144,
    isDesktopIcon: true,
  });

  assert.deepEqual(mappedDesktop.viewport, { width: 1280, height: 720 });
  assert.deepEqual(mappedDesktop.target, { x: 980, y: 360, width: 84, height: 96 });

  const layout = computeSceneLayout({
    viewportWidth: mappedDesktop.viewport.width,
    viewportHeight: mappedDesktop.viewport.height,
    targetX: mappedDesktop.target.x,
    targetY: mappedDesktop.target.y,
    targetWidth: mappedDesktop.target.width,
    targetHeight: mappedDesktop.target.height,
  });

  assert.equal(layout.side, 'left');
  assert.equal(layout.bubblePlacement, 'left-of-char');
  assertWithinViewport(layout, 1280, 720);

  // Simulate non-desktop file clicked near top-left corner of secondary monitor at 200% DPI
  const mappedFolder = mapPhysicalToLocalDisplay({
    dipPoint: { x: -1250, y: 30 },
    displayBounds: { x: -1280, y: 0, width: 1280, height: 720 },
    scaleFactor: 2.0,
    physicalWidth: 168,
    physicalHeight: 192,
    isDesktopIcon: false,
  });

  assert.deepEqual(mappedFolder.target, { x: 160, y: 140, width: 84, height: 96 });
});

test('clampNonDesktopTarget: clamps corners into safe margins and handles small viewports', () => {
  assert.deepEqual(
    clampNonDesktopTarget({ viewportWidth: 1920, viewportHeight: 1080, x: 10, y: 15 }),
    { x: 160, y: 140 }
  );
  assert.deepEqual(
    clampNonDesktopTarget({ viewportWidth: 1920, viewportHeight: 1080, x: 1915, y: 1075 }),
    { x: 1760, y: 940 }
  );
  assert.deepEqual(
    clampNonDesktopTarget({ viewportWidth: 280, viewportHeight: 200, x: 5, y: 5 }),
    { x: 140, y: 100 }
  );
});

test('TriggerGuard: enforces busy lock, deduplication, bounded queue, and post-finish cooldown', () => {
  let clock = 1000;
  const guard = new TriggerGuard({
    cooldownMs: 500,
    maxQueue: 2,
    now: () => clock,
  });

  // 1. First trigger starts immediately
  const r1 = guard.tryAcquire({ targetPath: 'C:\\Desktop\\a.txt' });
  assert.equal(r1.accepted, true);
  assert.equal(r1.status, 'started');
  assert.equal(guard.isBusy(), true);

  // 2. Duplicate while active is rejected (case-insensitive)
  const rDupActive = guard.tryAcquire({ targetPath: 'c:\\desktop\\A.TXT' });
  assert.equal(rDupActive.accepted, false);
  assert.equal(rDupActive.status, 'duplicate');

  // 3. Distinct items are queued up to maxQueue
  const r2 = guard.tryAcquire({ targetPath: 'C:\\Desktop\\b.txt' });
  assert.equal(r2.accepted, true);
  assert.equal(r2.status, 'queued');
  assert.equal(r2.position, 1);

  // Duplicate of queued item is rejected
  const rDupQueued = guard.tryAcquire({ targetPath: 'C:\\Desktop\\b.txt' });
  assert.equal(rDupQueued.accepted, false);
  assert.equal(rDupQueued.status, 'duplicate');

  const r3 = guard.tryAcquire({ targetPath: 'C:\\Desktop\\c.txt' });
  assert.equal(r3.accepted, true);
  assert.equal(r3.status, 'queued');
  assert.equal(r3.position, 2);

  // 4. Queue full rejects additional items
  const r4 = guard.tryAcquire({ targetPath: 'C:\\Desktop\\d.txt' });
  assert.equal(r4.accepted, false);
  assert.equal(r4.status, 'rejected');
  assert.equal(r4.reason, 'queue-full');

  // 5. Release enters cooldown; takeNext blocked until cooldown expires
  const rel = guard.release();
  assert.equal(guard.isBusy(), false);
  assert.equal(rel.queueLength, 2);
  assert.equal(guard.isInCooldown(), true);
  assert.equal(guard.getCooldownRemainingMs(), 500);
  assert.equal(guard.takeNext(), null);

  // 6. Halfway through cooldown still blocked
  clock += 250;
  assert.equal(guard.isInCooldown(), true);
  assert.equal(guard.getCooldownRemainingMs(), 250);
  assert.equal(guard.takeNext(), null);

  // 7. Cooldown expired -> takeNext starts b.txt
  clock += 250;
  assert.equal(guard.isInCooldown(), false);
  const next1 = guard.takeNext();
  assert.ok(next1);
  assert.equal(next1.status, 'started');
  assert.equal(next1.payload.targetPath, 'C:\\Desktop\\b.txt');
  assert.equal(guard.isBusy(), true);
  assert.equal(guard.getQueueLength(), 1);

  // 8. Finish b.txt, advance past cooldown, start c.txt
  guard.release();
  clock += 500;
  const next2 = guard.takeNext();
  assert.ok(next2);
  assert.equal(next2.payload.targetPath, 'C:\\Desktop\\c.txt');
  assert.equal(guard.getQueueLength(), 0);

  // 9. Reset clears everything cleanly
  guard.reset();
  assert.equal(guard.isBusy(), false);
  assert.equal(guard.isInCooldown(), false);
  assert.equal(guard.getQueueLength(), 0);
});

test('parseTriggerLine & PipeServer: round-trips UTF-8 Chinese paths and handles null cursor coords', async () => {
  assert.deepEqual(
    parseTriggerLine('\uFEFF{"targetPath":"C:\\\\Desktop\\\\授权委托书.pdf","cursorX":null,"cursorY":null}'),
    { targetPath: 'C:\\Desktop\\授权委托书.pdf', cursorX: null, cursorY: null }
  );

  const testPipe = `\\\\.\\pipe\\naiwa_unit_test_${process.pid}_${Date.now()}`;
  const received = [];
  const server = new PipeServer({
    pipePath: testPipe,
    onTrigger: (msg) => received.push(msg),
  });

  await server.start();
  try {
    await new Promise((resolve, reject) => {
      const client = net.createConnection(testPipe, () => {
        client.write(
          `${JSON.stringify({ targetPath: 'C:\\Users\\Test\\Desktop\\奶蛙测试.txt', cursorX: 1420, cursorY: 460 })}\n`,
          'utf8',
          () => {
            client.end();
          }
        );
      });
      client.on('close', resolve);
      client.on('error', reject);
    });

    // Wait a tick for server socket data/end handlers to flush
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      targetPath: 'C:\\Users\\Test\\Desktop\\奶蛙测试.txt',
      cursorX: 1420,
      cursorY: 460,
    });
  } finally {
    await server.stop();
  }
});

test('win-bridge resolveTargetOnDisplay: converts physical pixels via screenToDipPoint on high-DPI secondary display', () => {
  const secondaryDisplay = {
    id: 2,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1.5,
  };

  const mockScreen = {
    screenToDipPoint({ x, y }) {
      // Simulate physical -> DIP on 150% left monitor: physical (-1800, 600) -> DIP (-1200, 400)
      return { x: Math.round(x / 1.5), y: Math.round(y / 1.5) };
    },
    getDisplayNearestPoint() {
      return secondaryDisplay;
    },
    getPrimaryDisplay() {
      return { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
    },
    getCursorScreenPoint() {
      return { x: 500, y: 500 };
    },
  };

  const resolved = resolveTargetOnDisplay(
    {
      found: true,
      isDesktopIcon: true,
      source: 'shell-com',
      x: -1800,
      y: 600,
      width: 126,
      height: 144,
    },
    mockScreen
  );

  assert.equal(resolved.display.id, 2);
  assert.deepEqual(resolved.viewport, { width: 1920, height: 1080 });
  assert.deepEqual(resolved.target, { x: 720, y: 400, width: 84, height: 96 });
  assert.equal(resolved.layout.side, 'left');
  assert.equal(resolved.layout.bubblePlacement, 'left-of-char');
  assertWithinViewport(resolved.layout, 1920, 1080);

  const demoDefault = buildDemoScene(mockScreen, { muted: false, volume: 0.8 });
  assert.equal(demoDefault.payload.isDemo, true);
  assert.equal(demoDefault.payload.fileName, '投喂奶蛙演示文件.pdf');
  assert.deepEqual(demoDefault.payload.settings, { muted: false, volume: 0.8 });

  const demoMuted = buildDemoScene(mockScreen, { muted: true, volume: 0.5 });
  assert.deepEqual(demoMuted.payload.settings, { muted: true, volume: 0.5 });
});

test('paths & branding: resolves external binaries and icons under resourcesPath when packaged and PROJECT_ROOT in dev', () => {
  const fakeResources = 'C:\\Users\\Demo\\AppData\\Local\\Programs\\FeedNaiwa\\resources';
  const fakeAsarRoot = path.join(fakeResources, 'app.asar');

  // Packaged mode -> must resolve outside app.asar directly under process.resourcesPath
  const packagedOpts = {
    isPackaged: true,
    resourcesPath: fakeResources,
    projectRoot: fakeAsarRoot,
  };
  assert.equal(getExternalResourceRoot(packagedOpts), path.resolve(fakeResources));
  assert.equal(
    getDefaultHelperPath(packagedOpts),
    path.join(fakeResources, 'native', 'win_helper.exe')
  );
  assert.deepEqual(resolveContextMenuTargets(packagedOpts), {
    triggerExe: path.join(fakeResources, 'native', 'feed_naiwa_trigger.exe'),
    iconPath: path.join(fakeResources, 'assets', 'icon.ico'),
  });
  assert.equal(
    resolveExternalResourcePath(['assets', 'icon.png'], packagedOpts),
    path.join(fakeResources, 'assets', 'icon.png')
  );

  // Dev mode -> resolves under PROJECT_ROOT even if resourcesPath is set
  const devOpts = {
    isPackaged: false,
    resourcesPath: fakeResources,
    projectRoot: PROJECT_ROOT,
  };
  assert.equal(getExternalResourceRoot(devOpts), path.resolve(PROJECT_ROOT));
  assert.equal(
    getDefaultHelperPath(devOpts),
    path.join(PROJECT_ROOT, 'native', 'win_helper.exe')
  );
  assert.deepEqual(resolveContextMenuTargets(devOpts), {
    triggerExe: path.join(PROJECT_ROOT, 'native', 'feed_naiwa_trigger.exe'),
    iconPath: path.join(PROJECT_ROOT, 'assets', 'icon.ico'),
  });
  assert.equal(
    resolveExternalResourcePath(['assets', 'icon.png'], devOpts),
    path.join(PROJECT_ROOT, 'assets', 'icon.png')
  );

  // FeedNaiwa pipe & HKCU context menu branding constants
  assert.equal(PIPE_PATH, '\\\\.\\pipe\\feed_naiwa');
  assert.equal(MENU_LABEL, '投喂给奶蛙');
  assert.deepEqual(MENU_SUBKEYS, [
    'Software\\Classes\\*\\shell\\FeedNaiwa',
    'Software\\Classes\\Directory\\shell\\FeedNaiwa',
  ]);
});

test('parseCliArgs: handles packaged exe, dev electron, second-instance flags, and negative multi-monitor coords', () => {
  // Packaged cold start & second-instance argv (no "." projectRoot arg, extra Chromium switches)
  assert.deepEqual(
    parseCliArgs([
      'C:\\Users\\Demo\\AppData\\Local\\Programs\\FeedNaiwa\\FeedNaiwa.exe',
      '--eat',
      'C:\\Users\\Demo\\Desktop\\授权委托书 11.30.27.pdf',
      '--cx',
      '-420',
      '--cy',
      '380',
      '--original-process-start-time=13300000000',
    ]),
    {
      eatPath: 'C:\\Users\\Demo\\Desktop\\授权委托书 11.30.27.pdf',
      cx: -420,
      cy: 380,
      demo: false,
      smokeTest: false,
    }
  );

  // Dev mode with "=" flag syntax
  assert.deepEqual(
    parseCliArgs([
      'd:\\VibeCoding\\nailong\\node_modules\\electron\\dist\\electron.exe',
      '.',
      '--eat=C:\\Temp\\test.txt',
      '--cx=100',
      '--cy=200',
    ]),
    {
      eatPath: 'C:\\Temp\\test.txt',
      cx: 100,
      cy: 200,
      demo: false,
      smokeTest: false,
    }
  );

  // Packaged --demo & --smoke-test
  assert.deepEqual(parseCliArgs(['FeedNaiwa.exe', '--demo']), {
    eatPath: null,
    cx: null,
    cy: null,
    demo: true,
    smokeTest: false,
  });
  assert.deepEqual(parseCliArgs(['FeedNaiwa.exe', '--smoke-test']), {
    eatPath: null,
    cx: null,
    cy: null,
    demo: false,
    smokeTest: true,
  });
});

