'use strict';

/**
 * Pure DPI/edge-safe scene layout calculator and concurrency guard.
 * Zero Electron imports so it is cleanly unit-testable with `node --test`.
 */

const LAYOUT_DEFAULTS = Object.freeze({
  targetWidth: 84,
  targetHeight: 96,
  bubbleWidth: 280,
  bubbleHeight: 132,
  edgeMarginX: 16,
  edgeMarginY: 24,
  charGapMin: 125,
  charGapExtra: 88,
  minLeftCharX: 110,
  farLeftFlipTargetX: 210,
  charEdgePadX: 96,
  charMinY: 110,
  bubbleGapFromChar: 76,
  bubbleGapFromTarget: 28,
  offscreenEntryPad: 140,
  offscreenExitPad: 160,
  nonDesktopMarginX: 160,
  nonDesktopMarginY: 140,
});

function clamp(value, min, max) {
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

function clampAxisForBox(preferred, boxSize, viewportSize, margin) {
  const maxPos = viewportSize - boxSize - margin;
  if (maxPos < margin) {
    return Math.max(0, Math.round((viewportSize - boxSize) / 2));
  }
  return Math.round(clamp(preferred, margin, maxPos));
}

/**
 * Clamps a non-desktop floating file card target into safe margins so Naiwa
 * and the confirmation bubble always have comfortable visual room.
 */
function clampNonDesktopTarget({
  viewportWidth,
  viewportHeight,
  x,
  y,
  marginX = LAYOUT_DEFAULTS.nonDesktopMarginX,
  marginY = LAYOUT_DEFAULTS.nonDesktopMarginY,
}) {
  const vw = Math.max(1, Number(viewportWidth) || 1920);
  const vh = Math.max(1, Number(viewportHeight) || 1080);
  const safeX = Number.isFinite(x) ? x : vw / 2;
  const safeY = Number.isFinite(y) ? y : vh / 2;

  const clampedX =
    vw <= marginX * 2
      ? Math.round(vw / 2)
      : Math.round(clamp(safeX, marginX, vw - marginX));

  const clampedY =
    vh <= marginY * 2
      ? Math.round(vh / 2)
      : Math.round(clamp(safeY, marginY, vh - marginY));

  return { x: clampedX, y: clampedY };
}

/**
 * Maps an Electron DIP screen point + target display bounds + scaleFactor
 * into viewport-local DIP coordinates and icon dimensions.
 */
function mapPhysicalToLocalDisplay({
  dipPoint,
  displayBounds,
  scaleFactor = 1,
  physicalWidth = LAYOUT_DEFAULTS.targetWidth,
  physicalHeight = LAYOUT_DEFAULTS.targetHeight,
  isDesktopIcon = false,
  nonDesktopMarginX = LAYOUT_DEFAULTS.nonDesktopMarginX,
  nonDesktopMarginY = LAYOUT_DEFAULTS.nonDesktopMarginY,
}) {
  const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const boundsX = Number.isFinite(displayBounds && displayBounds.x) ? displayBounds.x : 0;
  const boundsY = Number.isFinite(displayBounds && displayBounds.y) ? displayBounds.y : 0;
  const viewportWidth = Math.max(1, Math.round(Number(displayBounds && displayBounds.width) || 1920));
  const viewportHeight = Math.max(1, Math.round(Number(displayBounds && displayBounds.height) || 1080));

  const rawLocalX = Math.round((Number(dipPoint && dipPoint.x) || 0) - boundsX);
  const rawLocalY = Math.round((Number(dipPoint && dipPoint.y) || 0) - boundsY);

  const width = Math.max(
    32,
    Math.round(
      (Number.isFinite(physicalWidth) && physicalWidth > 0
        ? physicalWidth
        : LAYOUT_DEFAULTS.targetWidth) / safeScale
    )
  );
  const height = Math.max(
    32,
    Math.round(
      (Number.isFinite(physicalHeight) && physicalHeight > 0
        ? physicalHeight
        : LAYOUT_DEFAULTS.targetHeight) / safeScale
    )
  );

  let localX;
  let localY;

  if (!isDesktopIcon) {
    const clamped = clampNonDesktopTarget({
      viewportWidth,
      viewportHeight,
      x: rawLocalX,
      y: rawLocalY,
      marginX: nonDesktopMarginX,
      marginY: nonDesktopMarginY,
    });
    localX = clamped.x;
    localY = clamped.y;
  } else {
    const padX = Math.min(24, Math.floor(viewportWidth / 2));
    const padY = Math.min(24, Math.floor(viewportHeight / 2));
    localX = Math.round(clamp(rawLocalX, padX, Math.max(padX, viewportWidth - padX)));
    localY = Math.round(clamp(rawLocalY, padY, Math.max(padY, viewportHeight - padY)));
  }

  return {
    viewport: { width: viewportWidth, height: viewportHeight },
    target: { x: localX, y: localY, width, height },
  };
}

/**
 * Computes edge-safe scene layout in viewport-local DIP coordinates.
 *
 * Returns:
 *   {
 *     side: 'left' | 'right',
 *     characterX,
 *     characterY,
 *     entryX,
 *     exitX,
 *     bubbleX,
 *     bubbleY,
 *     bubblePlacement: 'left-of-char' | 'right-of-target',
 *     targetX,
 *     targetY,
 *   }
 */
function computeSceneLayout({
  viewportWidth,
  viewportHeight,
  targetX,
  targetY,
  targetWidth = LAYOUT_DEFAULTS.targetWidth,
  targetHeight = LAYOUT_DEFAULTS.targetHeight,
  bubbleWidth = LAYOUT_DEFAULTS.bubbleWidth,
  bubbleHeight = LAYOUT_DEFAULTS.bubbleHeight,
}) {
  const vw = Math.max(1, Math.round(Number(viewportWidth) || 1920));
  const vh = Math.max(1, Math.round(Number(viewportHeight) || 1080));
  const tw = Math.max(24, Number(targetWidth) || LAYOUT_DEFAULTS.targetWidth);
  const th = Math.max(24, Number(targetHeight) || LAYOUT_DEFAULTS.targetHeight);
  const bw = Math.max(120, Math.round(Number(bubbleWidth) || LAYOUT_DEFAULTS.bubbleWidth));
  const bh = Math.max(64, Math.round(Number(bubbleHeight) || LAYOUT_DEFAULTS.bubbleHeight));

  const tx = Math.round(Number.isFinite(targetX) ? targetX : vw / 2);
  const ty = Math.round(Number.isFinite(targetY) ? targetY : vh / 2);

  const edgeX = LAYOUT_DEFAULTS.edgeMarginX;
  const edgeY = LAYOUT_DEFAULTS.edgeMarginY;
  const charGap = Math.max(LAYOUT_DEFAULTS.charGapMin, tw / 2 + LAYOUT_DEFAULTS.charGapExtra);
  const charEdgePadX = Math.min(LAYOUT_DEFAULTS.charEdgePadX, Math.floor(vw / 3));
  const maxCharX = Math.max(charEdgePadX, vw - charEdgePadX);

  const proposedLeftCharX = Math.round(tx - charGap);
  const canStandLeft =
    tx >= LAYOUT_DEFAULTS.farLeftFlipTargetX &&
    proposedLeftCharX >= LAYOUT_DEFAULTS.minLeftCharX;

  let side;
  let characterX;
  let entryX;
  let exitX;
  let bubblePlacement;
  let preferredBubbleX;

  if (!canStandLeft) {
    // Target is right near the far-left edge: flip Naiwa to stand to the right of target pointing left.
    side = 'right';
    characterX = Math.round(clamp(tx + charGap, charEdgePadX, maxCharX));
    entryX = vw + LAYOUT_DEFAULTS.offscreenEntryPad;
    exitX = -LAYOUT_DEFAULTS.offscreenExitPad;
    bubblePlacement = 'right-of-target';
    preferredBubbleX = characterX + LAYOUT_DEFAULTS.bubbleGapFromChar;
  } else {
    side = 'left';
    characterX = Math.round(clamp(proposedLeftCharX, LAYOUT_DEFAULTS.minLeftCharX, maxCharX));
    entryX = -LAYOUT_DEFAULTS.offscreenEntryPad;
    exitX = vw + LAYOUT_DEFAULTS.offscreenExitPad;

    const leftBubbleCandidateX = characterX - bw - LAYOUT_DEFAULTS.bubbleGapFromChar;
    if (leftBubbleCandidateX >= edgeX) {
      bubblePlacement = 'left-of-char';
      preferredBubbleX = leftBubbleCandidateX;
    } else {
      // Room for character on left, but bubble wouldn't fit left of character.
      bubblePlacement = 'right-of-target';
      preferredBubbleX = tx + Math.round(tw / 2) + LAYOUT_DEFAULTS.bubbleGapFromTarget;
    }
  }

  const bubbleX = clampAxisForBox(preferredBubbleX, bw, vw, edgeX);

  // Vertical clamping: keep both characterY and bubbleY strictly inside [24, vh - bh - 24]
  // (or centered safely if the screen is extraordinarily short).
  const maxVerticalY = vh - bh - edgeY;
  let characterY;
  let bubbleY;

  if (maxVerticalY < edgeY) {
    const fallbackY = Math.max(0, Math.round((vh - bh) / 2));
    characterY = fallbackY;
    bubbleY = fallbackY;
  } else {
    const minCharY = Math.min(Math.max(edgeY, LAYOUT_DEFAULTS.charMinY), maxVerticalY);
    characterY = Math.round(clamp(ty, minCharY, maxVerticalY));
    const preferredBubbleY = characterY - Math.round(bh * 0.65);
    bubbleY = clampAxisForBox(preferredBubbleY, bh, vh, edgeY);
  }

  return {
    side,
    characterX,
    characterY,
    entryX,
    exitX,
    bubbleX,
    bubbleY,
    bubblePlacement,
    targetX: tx,
    targetY: ty,
  };
}

/**
 * Concurrency guard preventing overlapping eat animations, deduplicating rapid
 * repeated clicks on the same path, bounding queued requests, and enforcing a
 * brief post-finish cooldown.
 */
class TriggerGuard {
  constructor({ cooldownMs = 600, maxQueue = 3, now = () => Date.now() } = {}) {
    this.cooldownMs = Math.max(0, Number(cooldownMs) || 0);
    this.maxQueue = Math.max(0, Math.floor(Number(maxQueue) || 0));
    this._now = typeof now === 'function' ? now : () => Date.now();

    this._busy = false;
    this._active = null;
    this._lastFinishedAt = -Infinity;
    this._queue = [];
  }

  isBusy() {
    return this._busy;
  }

  getActive() {
    return this._active;
  }

  getQueueLength() {
    return this._queue.length;
  }

  hasQueued() {
    return this._queue.length > 0;
  }

  getCooldownRemainingMs() {
    if (this._busy || this.cooldownMs <= 0) return 0;
    const elapsed = this._now() - this._lastFinishedAt;
    if (elapsed >= this.cooldownMs) return 0;
    return Math.max(0, Math.ceil(this.cooldownMs - elapsed));
  }

  isInCooldown() {
    return this.getCooldownRemainingMs() > 0;
  }

  _normalizeKey(payload) {
    if (!payload || typeof payload.targetPath !== 'string') return null;
    return payload.targetPath.trim().toLowerCase();
  }

  _isDuplicate(payload) {
    const key = this._normalizeKey(payload);
    if (!key) return false;
    if (this._active && this._normalizeKey(this._active) === key) {
      return true;
    }
    return this._queue.some((item) => this._normalizeKey(item) === key);
  }

  /**
   * Attempts to acquire execution for a trigger payload.
   * Returns:
   *  - { accepted: true, status: 'started', payload }
   *  - { accepted: true, status: 'queued', position }
   *  - { accepted: false, status: 'duplicate', reason: 'already-active-or-queued' }
   *  - { accepted: false, status: 'rejected', reason: 'queue-full' }
   */
  tryAcquire(payload) {
    if (!this._busy && !this.isInCooldown()) {
      this._busy = true;
      this._active = payload;
      return { accepted: true, status: 'started', payload };
    }

    if (this._isDuplicate(payload)) {
      return { accepted: false, status: 'duplicate', reason: 'already-active-or-queued' };
    }

    if (this._queue.length < this.maxQueue) {
      this._queue.push(payload);
      return { accepted: true, status: 'queued', position: this._queue.length };
    }

    return { accepted: false, status: 'rejected', reason: 'queue-full' };
  }

  /**
   * Marks the active sequence complete and starts the post-finish cooldown.
   */
  release() {
    const finished = this._active;
    this._busy = false;
    this._active = null;
    this._lastFinishedAt = this._now();
    return {
      finished,
      queueLength: this._queue.length,
      cooldownRemainingMs: this.getCooldownRemainingMs(),
    };
  }

  /**
   * Starts the next queued item if not busy and cooldown has elapsed.
   */
  takeNext() {
    if (this._busy || this.isInCooldown() || this._queue.length === 0) {
      return null;
    }
    const payload = this._queue.shift();
    this._busy = true;
    this._active = payload;
    return { accepted: true, status: 'started', payload };
  }

  clearQueue() {
    this._queue = [];
  }

  reset() {
    this._busy = false;
    this._active = null;
    this._lastFinishedAt = -Infinity;
    this._queue = [];
  }
}

module.exports = {
  LAYOUT_DEFAULTS,
  clampNonDesktopTarget,
  mapPhysicalToLocalDisplay,
  computeSceneLayout,
  TriggerGuard,
};
