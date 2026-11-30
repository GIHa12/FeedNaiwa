/**
 * 投喂奶蛙 (FeedNaiwa) - Renderer Orchestrator
 *
 * Connects:
 * - AudioManager (8 denoised WAV sound clips)
 * - NaiwaSpriteActor (authentic Naiwa Hub animated sprite stage)
 * - Full-viewport 2D VFX canvas (golden sparkles, file crumbs, burp bubbles, dust puffs)
 * - Complete Animation & Audio State Machine + macOS Frosted Glass Confirmation Bubble
 * - Precision Electron click-through mouse forwarding & standalone ?preview=1 mode
 */

import { AudioManager } from './audio-manager.js';
import { NaiwaSpriteActor } from './naiwa-sprite.js';

// ============================================================================
// Constants & Helpers
// ============================================================================

const TIMING = Object.freeze({
  walkMin: 1.85,
  walkMax: 2.25,
  laughIntroDefault: 2.25,
  eatSwallowMin: 0.82,
  suctionDelay: 0.14,
  suctionDuration: 0.28,
  suctionPostHold: 0.22,
  chewAudioAt: 0.05,
  burpAudioAt: 1.48,
  chewBurpDuration: 2.6,
  laughOutroDefault: 1.72,
  runAwayMin: 0.95,
  runAwayMax: 1.55,
  runAwayDuration: 1.35,
  runAwayAccelFrac: 0.22,
  runAwayStepPeriod: 0.22,
  runAwayContactOffset: 0.055,
  cancelRetreatDuration: 1.45,
  cancelRetreatMin: 0.65,
  cancelRetreatMax: 1.80,
  cancelRetreatAccelFrac: 0.24,
  cancelRetreatStepPeriod: 0.52,
  cancelRetreatContactOffset: 0.13,
  fileLockedDuration: 1.9,
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(t) {
  const p = clamp(t, 0, 1);
  return 1 - Math.pow(1 - p, 3);
}

/**
 * C2-smooth push-off acceleration into steady sprint cruise.
 * Returns normalized { pos, speed } in [0, 1] so Naiwa accelerates briskly
 * over `accelFrac` without stalling in place or teleporting near the exit edge.
 */
function evaluateSprintExit(t, accelFrac = TIMING.runAwayAccelFrac) {
  const p = clamp(t, 0, 1);
  const a = clamp(accelFrac, 0.05, 0.6);
  const invHalfPi = 2 / Math.PI;
  const totalArea = 1 - a * (1 - invHalfPi);

  if (p <= a) {
    const theta = (p / a) * (Math.PI * 0.5);
    const area = a * invHalfPi * (1 - Math.cos(theta));
    return {
      pos: clamp(area / totalArea, 0, 1),
      speed: Math.sin(theta),
    };
  }

  const area = a * invHalfPi + (p - a);
  return {
    pos: clamp(area / totalArea, 0, 1),
    speed: 1,
  };
}

function formatIconSrc(iconBase64) {
  if (!iconBase64 || typeof iconBase64 !== 'string') return '';
  const trimmed = iconBase64.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

// ============================================================================
// Full-Viewport 2D VFX Canvas System
// ============================================================================

class VfxSystem {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.width = window.innerWidth || 1920;
    this.height = window.innerHeight || 1080;
    this.dpr = 1;
    this.particles = [];
    this._needsClear = false;
    this.resize(this.width, this.height);
  }

  resize(width, height) {
    if (!this.canvas || !this.ctx) return;
    this.width = Math.max(1, Math.round(width || window.innerWidth || 1920));
    this.height = Math.max(1, Math.round(height || window.innerHeight || 1080));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  hasActiveParticles() {
    return this.particles.length > 0;
  }

  clear() {
    this.particles.length = 0;
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.width, this.height);
    }
    this._needsClear = false;
  }

  /**
   * Golden 4-point sparkles, tumbling paper/file crumbs, and a crisp suction ring
   * bursting from Naiwa's mouth when the target file is swallowed.
   */
  spawnSwallowBurst(x, y) {
    // Expanding golden ring
    this.particles.push({
      kind: 'ring',
      x,
      y,
      age: 0,
      delay: 0,
      life: 0.34,
      r0: 10,
      r1: 68,
      color: '#FFE066',
    });

    // Golden sparkles
    const sparkleColors = ['#FFE066', '#FFB800', '#FFF7CC', '#FFA94D', '#FFFFFF'];
    for (let i = 0; i < 20; i += 1) {
      const angle = (Math.PI * 2 * i) / 20 + (Math.random() - 0.5) * 0.35;
      const speed = 95 + Math.random() * 195;
      this.particles.push({
        kind: 'sparkle',
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 14,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 35,
        gravity: 240,
        drag: 2.8,
        size: 5 + Math.random() * 7.5,
        rot: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 9,
        age: 0,
        delay: Math.random() * 0.04,
        life: 0.48 + Math.random() * 0.36,
        color: sparkleColors[i % sparkleColors.length],
        phase: Math.random() * Math.PI * 2,
      });
    }

    // Stylized file / paper crumbs
    const crumbColors = ['#FFFDF7', '#EFE7DA', '#DDD1BE', '#F9DF9B', '#C9B9A2'];
    for (let i = 0; i < 12; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 70 + Math.random() * 165;
      this.particles.push({
        kind: 'crumb',
        x: x + (Math.random() - 0.5) * 16,
        y: y + (Math.random() - 0.5) * 16,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 65,
        gravity: 390,
        drag: 1.9,
        w: 4.5 + Math.random() * 5.5,
        h: 3.5 + Math.random() * 4.5,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 14,
        age: 0,
        delay: Math.random() * 0.03,
        life: 0.52 + Math.random() * 0.38,
        color: crumbColors[i % crumbColors.length],
      });
    }
  }

  /**
   * Floating translucent cartoon bubbles rising from mouth during burp.
   */
  spawnBurpBubbles(x, y, dir = 1) {
    const count = 8;
    for (let i = 0; i < count; i += 1) {
      this.particles.push({
        kind: 'bubble',
        x: x + dir * (4 + Math.random() * 16) + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 10,
        vx: dir * (14 + Math.random() * 24) + (Math.random() - 0.5) * 18,
        vy: -(52 + Math.random() * 54),
        wobbleAmp: 10 + Math.random() * 14,
        wobbleFreq: 4.5 + Math.random() * 3.5,
        phase: Math.random() * Math.PI * 2,
        r0: 3.5 + Math.random() * 3.5,
        r1: 8.5 + Math.random() * 9.5,
        age: 0,
        delay: i * 0.055 + Math.random() * 0.03,
        life: 0.78 + Math.random() * 0.42,
      });
    }
  }

  /**
   * Translucent cartoon footstep dust puffs trailing behind Naiwa's feet.
   */
  spawnDustPuff(x, y, moveDir = 1, intensity = 1.0) {
    const count = intensity >= 0.8 ? 3 : 1;
    for (let i = 0; i < count; i += 1) {
      const scale = clamp(intensity, 0.35, 1.35);
      this.particles.push({
        kind: 'dust',
        x: x - moveDir * (14 + Math.random() * 20) + (Math.random() - 0.5) * 10,
        y: y - 4 - Math.random() * 10,
        vx: -moveDir * (26 + Math.random() * 64) * scale,
        vy: -(10 + Math.random() * 26) * scale,
        drag: 3.2,
        r0: (5.5 + Math.random() * 4.5) * scale,
        r1: (16 + Math.random() * 12) * scale,
        alpha: 0.34 * scale,
        age: 0,
        delay: i * 0.018,
        life: (0.34 + Math.random() * 0.24) * (0.85 + 0.15 * scale),
      });
    }
  }

  updateAndRender(dt) {
    if (!this.ctx) return;

    if (this.particles.length === 0) {
      if (this._needsClear) {
        this.ctx.clearRect(0, 0, this.width, this.height);
        this._needsClear = false;
      }
      return;
    }

    const safeDt = clamp(dt, 0, 0.05);
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    this._needsClear = true;

    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      if (p.delay > 0) {
        p.delay -= safeDt;
        continue;
      }

      p.age += safeDt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }

      const progress = p.age / p.life;

      if (p.kind === 'ring') {
        const radius = lerp(p.r0, p.r1, easeOutCubic(progress));
        const alpha = (1 - progress) * 0.72;
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = p.color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = Math.max(1.2, (1 - progress) * 4.5);
        ctx.stroke();
        ctx.restore();
      } else if (p.kind === 'sparkle') {
        const damp = Math.exp(-p.drag * safeDt);
        p.vx *= damp;
        p.vy = p.vy * damp + p.gravity * safeDt;
        p.x += p.vx * safeDt;
        p.y += p.vy * safeDt;
        p.rot += p.vRot * safeDt;

        const twinkle = 0.72 + 0.28 * Math.sin(p.age * 24 + p.phase);
        const alpha = (1 - Math.pow(progress, 1.45)) * twinkle;
        const size = p.size * (1 - progress * 0.48);

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.fillStyle = p.color;
        this._drawFourPointStar(ctx, size);
        ctx.restore();
      } else if (p.kind === 'crumb') {
        const damp = Math.exp(-p.drag * safeDt);
        p.vx *= damp;
        p.vy = p.vy * damp + p.gravity * safeDt;
        p.x += p.vx * safeDt;
        p.y += p.vy * safeDt;
        p.rot += p.vRot * safeDt;

        const alpha = 1 - Math.pow(progress, 1.8);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = 'rgba(105, 86, 62, 0.26)';
        ctx.lineWidth = 0.8;
        ctx.fillRect(-p.w * 0.5, -p.h * 0.5, p.w, p.h);
        ctx.strokeRect(-p.w * 0.5, -p.h * 0.5, p.w, p.h);
        ctx.restore();
      } else if (p.kind === 'bubble') {
        p.x += (p.vx + Math.cos(p.age * p.wobbleFreq + p.phase) * p.wobbleAmp) * safeDt;
        p.y += p.vy * safeDt;
        p.vx *= Math.exp(-1.4 * safeDt);

        const radius = lerp(p.r0, p.r1, easeOutCubic(Math.min(progress * 1.25, 1)));
        const fadeIn = Math.min(1, progress / 0.16);
        const fadeOut = progress > 0.76 ? 1 - (progress - 0.76) / 0.24 : 1;
        const alpha = fadeIn * fadeOut;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = clamp(alpha, 0, 1);

        // Translucent bubble interior
        const grad = ctx.createRadialGradient(-radius * 0.3, -radius * 0.3, radius * 0.1, 0, 0, radius);
        grad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
        grad.addColorStop(0.55, 'rgba(232, 248, 255, 0.32)');
        grad.addColorStop(1, 'rgba(255, 244, 214, 0.42)');
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        // Crisp rim
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
        ctx.stroke();

        // Cartoon glossy highlight arc
        ctx.beginPath();
        ctx.arc(-radius * 0.32, -radius * 0.32, Math.max(1.2, radius * 0.24), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fill();

        ctx.restore();
      } else if (p.kind === 'dust') {
        const damp = Math.exp(-p.drag * safeDt);
        p.vx *= damp;
        p.vy *= damp;
        p.x += p.vx * safeDt;
        p.y += p.vy * safeDt;

        const radius = lerp(p.r0, p.r1, easeOutCubic(progress));
        const alpha = p.alpha * (1 - Math.pow(progress, 1.35));

        ctx.save();
        ctx.globalAlpha = clamp(alpha, 0, 1);
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
        grad.addColorStop(0, 'rgba(255, 250, 238, 0.92)');
        grad.addColorStop(0.62, 'rgba(242, 232, 215, 0.56)');
        grad.addColorStop(1, 'rgba(242, 232, 215, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _drawFourPointStar(ctx, r) {
    const inner = r * 0.32;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(inner * 0.4, -inner * 0.4, r, 0);
    ctx.quadraticCurveTo(inner * 0.4, inner * 0.4, 0, r);
    ctx.quadraticCurveTo(-inner * 0.4, inner * 0.4, -r, 0);
    ctx.quadraticCurveTo(-inner * 0.4, -inner * 0.4, 0, -r);
    ctx.closePath();
    ctx.fill();
  }
}

// ============================================================================
// DOM References
// ============================================================================

const vfxCanvas = document.getElementById('vfx-canvas');
const fileTileEl = document.getElementById('file-tile');
const fileTileImgEl = document.getElementById('file-tile-img');
const fileTileFallbackEl = document.getElementById('file-tile-fallback');
const fileTileLabelEl = document.getElementById('file-tile-label');

const confirmBubbleEl = document.getElementById('confirm-bubble');
const bubbleFolderBadgeEl = document.getElementById('bubble-folder-badge');
const bubbleFilenameEl = document.getElementById('bubble-filename');
const btnConfirmEl = document.getElementById('btn-confirm');
const btnCancelEl = document.getElementById('btn-cancel');

const statusToastEl = document.getElementById('status-toast');
const statusToastTextEl = document.getElementById('status-toast-text');

const previewBarEl = document.getElementById('preview-bar');
const previewReplayBtn = document.getElementById('preview-replay-btn');
const previewLeftBtn = document.getElementById('preview-left-btn');
const previewLockedBtn = document.getElementById('preview-locked-btn');

// ============================================================================
// Core Subsystems & Runtime State
// ============================================================================

const api = window.naiwaAPI || null;
const isPreviewMode =
  !api || new URLSearchParams(window.location.search).get('preview') === '1';

const audio = new AudioManager('../../assets/audio');
const spriteActor = new NaiwaSpriteActor();
const vfx = new VfxSystem(vfxCanvas);

const settings = {
  muted: false,
  volume: 1.0,
};

// Viewport metrics (CSS DIP px)
let viewportWidth = window.innerWidth || 1920;
let viewportHeight = window.innerHeight || 1080;

// Mouse pass-through state
let ignoreMouseCurrent = true;
let lastPointerX = -9999;
let lastPointerY = -9999;
let bubbleVisible = false;
let bubbleCloseTimer = null;
let toastHideTimer = null;

// Preview simulation flag
let previewSimulateLocked = false;

// Animation State Machine
let activeSequenceId = 0;
let currentPayload = null;
let state = 'idle';
let stateElapsed = 0;
let stateDuration = 0;
let actorX = 0;
let actorY = 0;
let charFootY = 0;
let facingSide = 'left';
let travelDir = 1;
let retreatStartX = 0;
let swallowPulse = 0;
let decisionMade = false;

// Sub-state cues
let chewPlayed = false;
let burpPlayed = false;
let burpStartedAt = 0;
let dustTimer = 0;
let runAwayStepIndex = 0;
let runSpeedFactor = 0;
let cancelRetreatStepIndex = 0;
let confirmResult = null;
let suction = {
  ready: false,
  active: false,
  completed: false,
  elapsed: 0,
  duration: TIMING.suctionDuration,
  completedAt: 0,
  startX: 0,
  startY: 0,
};

// RAF loop control
let rafId = null;
let lastFrameTs = 0;

// ============================================================================
// Sprite Stage & Settings Sync
// ============================================================================

function reportRendererError(message) {
  const text = String(message || 'Unknown renderer error');
  console.error('[NaiwaRenderer]', text);
  if (api && typeof api.reportError === 'function') {
    api.reportError(text);
  }
}

function getSpriteStateForCurrentPhase(stateOverride = state) {
  if (stateOverride === 'chew_burp') {
    return burpPlayed ? 'burp' : 'chew';
  }
  return stateOverride;
}

function syncStageVisibility() {
  const isActive = state !== 'idle';
  const wasHidden = !spriteActor.visible;

  if (isActive) {
    spriteActor.setPosition(actorX, actorY);
    spriteActor.setFacingSide(facingSide);
    spriteActor.setTravelDirection(travelDir);
    spriteActor.setSwallowPulse(swallowPulse);
    spriteActor.setState(getSpriteStateForCurrentPhase(), {
      side: facingSide,
      travelDir,
      snapPose: wasHidden,
    });
  }
  spriteActor.setVisible(isActive);
}

function getMouthScreenPos() {
  return spriteActor.getMouthScreenPosition();
}

function applySettings(nextSettings) {
  if (!nextSettings || typeof nextSettings !== 'object') return;

  if (typeof nextSettings.muted === 'boolean') {
    settings.muted = nextSettings.muted;
  }
  if (typeof nextSettings.volume === 'number' && Number.isFinite(nextSettings.volume)) {
    settings.volume = clamp(nextSettings.volume, 0, 1);
  }

  audio.applySettings(settings);
}

// ============================================================================
// Electron Click-Through Mouse Forwarding
// ============================================================================

function setIgnoreMouse(ignore) {
  const next = Boolean(ignore);
  if (ignoreMouseCurrent === next) return;
  ignoreMouseCurrent = next;
  if (api && typeof api.setIgnoreMouseEvents === 'function') {
    api.setIgnoreMouseEvents(next);
  }
}

function isPointInElement(el, x, y, pad = 2) {
  if (!el || el.classList.contains('hidden')) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    x >= rect.left - pad &&
    x <= rect.right + pad &&
    y >= rect.top - pad &&
    y <= rect.bottom + pad
  );
}

function isPointerOverInteractive(x, y) {
  if (
    bubbleVisible &&
    confirmBubbleEl &&
    !confirmBubbleEl.classList.contains('hidden') &&
    !confirmBubbleEl.classList.contains('is-closing') &&
    isPointInElement(confirmBubbleEl, x, y, 2)
  ) {
    return true;
  }

  if (
    isPreviewMode &&
    previewBarEl &&
    !previewBarEl.classList.contains('hidden') &&
    isPointInElement(previewBarEl, x, y, 2)
  ) {
    return true;
  }

  return false;
}

function refreshMousePassThrough() {
  if (lastPointerX < -5000 || lastPointerY < -5000) {
    setIgnoreMouse(true);
    return;
  }
  setIgnoreMouse(!isPointerOverInteractive(lastPointerX, lastPointerY));
}

function handlePointerMove(event) {
  lastPointerX = event.clientX;
  lastPointerY = event.clientY;
  setIgnoreMouse(!isPointerOverInteractive(lastPointerX, lastPointerY));
}

// ============================================================================
// UI Helpers: File Tile, Confirmation Bubble, Status Toast
// ============================================================================

function resetFileTile() {
  if (!fileTileEl) return;
  fileTileEl.classList.add('hidden');
  fileTileEl.classList.remove('is-floating-card', 'is-desktop-ghost', 'is-shaking');
  fileTileEl.style.animation = '';
  fileTileEl.style.transform = 'translate(-50%, -50%) scale(1)';
  fileTileEl.style.opacity = '1';
}

function prepareFileTile(payload) {
  resetFileTile();
  if (!fileTileEl || !payload || !payload.target) return;

  const iconSrc = formatIconSrc(payload.iconBase64);
  if (iconSrc && fileTileImgEl && fileTileFallbackEl) {
    fileTileImgEl.onerror = () => {
      fileTileImgEl.classList.add('hidden');
      fileTileFallbackEl.classList.remove('hidden');
    };
    fileTileImgEl.src = iconSrc;
    fileTileImgEl.classList.remove('hidden');
    fileTileFallbackEl.classList.add('hidden');
  } else if (fileTileImgEl && fileTileFallbackEl) {
    fileTileImgEl.removeAttribute('src');
    fileTileImgEl.classList.add('hidden');
    fileTileFallbackEl.classList.remove('hidden');
  }

  if (fileTileLabelEl) {
    fileTileLabelEl.textContent = payload.fileName || '';
  }

  fileTileEl.style.left = `${Math.round(payload.target.x)}px`;
  fileTileEl.style.top = `${Math.round(payload.target.y)}px`;

  // Pop in floating frosted card for non-desktop files & demo mode
  if (!payload.isDesktopIcon || payload.isDemo) {
    fileTileEl.classList.remove('hidden');
    fileTileEl.classList.add('is-floating-card');
  }
}

function showDesktopGhostTile() {
  if (!fileTileEl || !currentPayload || !currentPayload.target) return;
  fileTileEl.style.left = `${Math.round(currentPayload.target.x)}px`;
  fileTileEl.style.top = `${Math.round(currentPayload.target.y)}px`;
  fileTileEl.style.animation = 'none';
  fileTileEl.style.transform = 'translate(-50%, -50%) scale(1)';
  fileTileEl.style.opacity = '1';
  fileTileEl.classList.remove('hidden', 'is-floating-card', 'is-shaking');
  fileTileEl.classList.add('is-desktop-ghost');
}

function shakeFileTile() {
  if (!fileTileEl || !currentPayload || !currentPayload.target) return;
  if (fileTileEl.classList.contains('hidden')) {
    showDesktopGhostTile();
  }
  fileTileEl.classList.remove('is-shaking');
  fileTileEl.style.animation = '';
  // Force reflow so CSS keyframe restarts cleanly
  void fileTileEl.offsetWidth;
  fileTileEl.classList.add('is-shaking');
}

function showConfirmBubble(payload) {
  if (!confirmBubbleEl || !payload || !payload.layout) return;

  if (bubbleCloseTimer) {
    clearTimeout(bubbleCloseTimer);
    bubbleCloseTimer = null;
  }

  const { layout } = payload;
  const bubbleW = 286;
  const bubbleH = 136;
  const clampedX = clamp(Math.round(layout.bubbleX), 12, Math.max(12, viewportWidth - bubbleW - 12));
  const clampedY = clamp(Math.round(layout.bubbleY), 12, Math.max(12, viewportHeight - bubbleH - 12));

  confirmBubbleEl.style.left = `${clampedX}px`;
  confirmBubbleEl.style.top = `${clampedY}px`;

  confirmBubbleEl.classList.remove('tail-left', 'tail-right', 'tail-none', 'is-closing', 'is-visible', 'hidden');
  if (layout.bubblePlacement === 'left-of-char') {
    confirmBubbleEl.classList.add('tail-right');
  } else if (layout.bubblePlacement === 'right-of-target') {
    confirmBubbleEl.classList.add('tail-left');
  } else {
    confirmBubbleEl.classList.add('tail-none');
  }

  // Aim speech tail cleanly toward Naiwa's head height
  const naiwaHeadY = charFootY - 142;
  const tailTop = clamp(naiwaHeadY - clampedY, 28, 96);
  confirmBubbleEl.style.setProperty('--tail-top', `${Math.round(tailTop)}px`);

  if (bubbleFilenameEl) {
    bubbleFilenameEl.textContent = payload.fileName || '';
    bubbleFilenameEl.title = payload.targetPath || payload.fileName || '';
  }

  if (bubbleFolderBadgeEl) {
    bubbleFolderBadgeEl.classList.toggle('hidden', !payload.isDirectory);
  }

  // Trigger smooth CSS entrance transition
  void confirmBubbleEl.offsetWidth;
  confirmBubbleEl.classList.add('is-visible');
  bubbleVisible = true;
  refreshMousePassThrough();
}

function closeConfirmBubble(immediate = false) {
  if (!confirmBubbleEl) return;
  bubbleVisible = false;

  if (bubbleCloseTimer) {
    clearTimeout(bubbleCloseTimer);
    bubbleCloseTimer = null;
  }

  if (immediate) {
    confirmBubbleEl.classList.remove('is-visible', 'is-closing');
    confirmBubbleEl.classList.add('hidden');
  } else if (!confirmBubbleEl.classList.contains('hidden')) {
    confirmBubbleEl.classList.remove('is-visible');
    confirmBubbleEl.classList.add('is-closing');
    bubbleCloseTimer = setTimeout(() => {
      bubbleCloseTimer = null;
      if (!bubbleVisible) {
        confirmBubbleEl.classList.remove('is-closing');
        confirmBubbleEl.classList.add('hidden');
      }
    }, 180);
  }

  refreshMousePassThrough();
}

function showStatusToast(message) {
  if (!statusToastEl) return;
  if (toastHideTimer) {
    clearTimeout(toastHideTimer);
    toastHideTimer = null;
  }
  if (statusToastTextEl) {
    statusToastTextEl.textContent = message || '文件被占用啦，奶蛙咬不动！';
  }

  const targetX = currentPayload?.target?.x ?? actorX;
  const toastX = clamp((actorX + targetX) * 0.5, 190, Math.max(190, viewportWidth - 190));
  const toastY = clamp(charFootY - 216, 76, Math.max(76, viewportHeight - 54));

  statusToastEl.style.left = `${Math.round(toastX)}px`;
  statusToastEl.style.top = `${Math.round(toastY)}px`;
  statusToastEl.classList.remove('hidden', 'is-visible');
  void statusToastEl.offsetWidth;
  statusToastEl.classList.add('is-visible');
}

function hideStatusToast(immediate = false) {
  if (!statusToastEl) return;
  if (toastHideTimer) {
    clearTimeout(toastHideTimer);
    toastHideTimer = null;
  }

  statusToastEl.classList.remove('is-visible');
  if (immediate || statusToastEl.classList.contains('hidden')) {
    statusToastEl.classList.add('hidden');
  } else {
    toastHideTimer = setTimeout(() => {
      toastHideTimer = null;
      statusToastEl.classList.add('hidden');
    }, 220);
  }
}

// ============================================================================
// Animation & Audio State Machine
// ============================================================================

function syncActorState(nextState, opts = {}) {
  const spriteState = opts.spriteState || getSpriteStateForCurrentPhase(nextState);
  spriteActor.setPosition(actorX, actorY);
  spriteActor.setFacingSide(facingSide);
  spriteActor.setTravelDirection(travelDir);
  spriteActor.setState(spriteState, {
    side: facingSide,
    travelDir,
    snapPose: Boolean(opts.snapPose),
    forceRestart: Boolean(opts.forceRestart),
  });
}

function setActorPosition(x, y) {
  actorX = x;
  actorY = y;
  spriteActor.setPosition(actorX, actorY);
}

function enterState(nextState, opts = {}) {
  state = nextState;
  stateElapsed = 0;
  dustTimer = 0;

  if (!currentPayload) return;
  const { layout } = currentPayload;

  switch (nextState) {
    case 'walk_in': {
      const dist = Math.abs(layout.characterX - layout.entryX);
      stateDuration = clamp(TIMING.walkMin + (dist / 1600) * (TIMING.walkMax - TIMING.walkMin), TIMING.walkMin, TIMING.walkMax);
      travelDir = layout.characterX >= layout.entryX ? 1 : -1;
      setActorPosition(layout.entryX, charFootY);
      syncActorState('walk_in', { snapPose: true });
      audio.play('walk_steps', { loop: true, volume: 0.9, fadeInMs: 40 });
      break;
    }

    case 'laugh_intro': {
      audio.stop('walk_steps', 80);
      setActorPosition(layout.characterX, charFootY);
      const clipDur = audio.getDuration('laugh_1');
      stateDuration = clamp(clipDur || TIMING.laughIntroDefault, 1.9, 2.6);
      syncActorState('laugh_intro');
      audio.play('laugh_1', { volume: 1.0 });
      break;
    }

    case 'point_and_ask': {
      decisionMade = false;
      stateDuration = Infinity;
      setActorPosition(layout.characterX, charFootY);
      syncActorState('point_and_ask');
      audio.play('ask', { volume: 1.0 });
      showConfirmBubble(currentPayload);
      break;
    }

    case 'eat_swallow': {
      stateDuration = TIMING.eatSwallowMin;
      confirmResult = null;
      suction = {
        ready: false,
        active: false,
        completed: false,
        elapsed: 0,
        duration: TIMING.suctionDuration,
        completedAt: 0,
        startX: currentPayload.target.x,
        startY: currentPayload.target.y,
      };
      swallowPulse = 0;
      setActorPosition(layout.characterX, charFootY);
      syncActorState('eat_swallow', { forceRestart: true });
      audio.play('gulp', { volume: 1.0 });
      triggerConfirmEatRequest(activeSequenceId, currentPayload);
      break;
    }

    case 'chew_burp': {
      stateDuration = TIMING.chewBurpDuration;
      chewPlayed = false;
      burpPlayed = false;
      burpStartedAt = 0;
      setActorPosition(layout.characterX, charFootY);
      // Starts in 'chew' (puffed-cheek loop) then switches to 'burp' at burpAudioAt
      syncActorState('chew_burp', { spriteState: 'chew' });
      break;
    }

    case 'laugh_outro': {
      const clipDur = audio.getDuration('laugh_2');
      stateDuration = clamp(clipDur || TIMING.laughOutroDefault, 1.5, 2.05);
      setActorPosition(layout.characterX, charFootY);
      syncActorState('laugh_outro');
      audio.play('laugh_2', { volume: 1.0 });
      break;
    }

    case 'run_away': {
      const dist = Math.abs(layout.exitX - layout.characterX);
      const audioDur = audio.getDuration('run_away') || TIMING.runAwayDuration;
      const distDur = dist / 820;
      stateDuration = clamp(
        lerp(audioDur, distDur, 0.55),
        TIMING.runAwayMin,
        TIMING.runAwayMax
      );
      travelDir = layout.exitX >= layout.characterX ? 1 : -1;
      runAwayStepIndex = 0;
      runSpeedFactor = 0;
      setActorPosition(layout.characterX, charFootY);
      spriteActor.setRunSpeed(0);
      syncActorState('run_away', { forceRestart: true });
      audio.play('run_away', { volume: 1.0 });
      break;
    }

    case 'file_locked': {
      audio.stop('gulp', 40);
      stateDuration = TIMING.fileLockedDuration;
      setActorPosition(layout.characterX, charFootY);
      syncActorState('file_locked');
      shakeFileTile();
      showStatusToast(opts.errorMessage || '文件被占用啦，奶蛙咬不动！');
      break;
    }

    case 'cancel_retreat': {
      audio.stop('walk_steps', 60);
      audio.stop('laugh_1', 60);
      audio.stop('ask', 60);
      audio.stop('run_away', 60);
      closeConfirmBubble(false);
      hideStatusToast();
      resetFileTile();

      retreatStartX = actorX;
      travelDir = layout.entryX >= retreatStartX ? 1 : -1;
      cancelRetreatStepIndex = 0;
      const dist = Math.abs(layout.entryX - retreatStartX);
      stateDuration = clamp(dist / 285, TIMING.cancelRetreatMin, TIMING.cancelRetreatMax);
      syncActorState('cancel_retreat', { forceRestart: true });
      audio.play('cancel_retreat', { volume: 0.95, fadeInMs: 15 });
      break;
    }

    default:
      break;
  }
}

async function triggerConfirmEatRequest(seqId, payload) {
  let result;
  try {
    if (isPreviewMode && !api) {
      // Pure browser preview simulation
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (previewSimulateLocked) {
        result = { ok: false, code: 32, error: '文件被其他程序占用啦，奶蛙咬不动！' };
      } else {
        result = { ok: true, isDemo: true, code: 0, error: null };
      }
    } else if (previewSimulateLocked && payload.isDemo) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      result = { ok: false, code: 32, error: '文件被其他程序占用啦，奶蛙咬不动！' };
    } else if (api && typeof api.confirmEat === 'function') {
      result = await api.confirmEat(payload.targetPath, Boolean(payload.isDemo));
    } else {
      result = { ok: true, isDemo: true, code: 0, error: null };
    }
  } catch (err) {
    result = {
      ok: false,
      code: -1,
      error: err?.message || '文件被占用啦，奶蛙咬不动！',
    };
  }

  // Ignore stale async completion if sequence was restarted or cancelled
  if (seqId !== activeSequenceId || state !== 'eat_swallow') {
    return;
  }

  confirmResult = result || { ok: false, error: '文件被占用啦，奶蛙咬不动！' };

  if (confirmResult.ok) {
    // Spawn desktop ghost icon right as real desktop icon disappears into Recycle Bin
    if (payload.isDesktopIcon && !payload.isDemo) {
      showDesktopGhostTile();
    } else if (fileTileEl) {
      // Disable forwards fill-mode pop animation so inline transform drives suction smoothly
      fileTileEl.style.animation = 'none';
    }

    // Align suction start with Frame 2 wide-open inhale mouth (~140ms into eat_swallow)
    suction.ready = true;
    suction.elapsed = 0;
    suction.startX = payload.target.x;
    suction.startY = payload.target.y;
    if (stateElapsed >= TIMING.suctionDelay) {
      suction.active = true;
    }
  } else {
    enterState('file_locked', {
      errorMessage: confirmResult.error || '文件被占用啦，奶蛙咬不动！',
    });
  }
}

function updateSuction(dt) {
  if (suction.completed) return;

  if (suction.ready && !suction.active && stateElapsed >= TIMING.suctionDelay) {
    suction.active = true;
    suction.elapsed = 0;
  }

  if (!suction.active) return;

  suction.elapsed += dt;
  const u = clamp(suction.elapsed / suction.duration, 0, 1);
  // Ease-in acceleration into mouth vortex
  const t = u * u * (0.35 + 0.65 * u);

  const mouth = getMouthScreenPos();
  const p0x = suction.startX;
  const p0y = suction.startY;
  const p2x = mouth.x;
  const p2y = mouth.y;
  const p1x = (p0x + p2x) * 0.5;
  const p1y = Math.min(p0y, p2y) - 52;

  const inv = 1 - t;
  const bx = inv * inv * p0x + 2 * inv * t * p1x + t * t * p2x;
  const by = inv * inv * p0y + 2 * inv * t * p1y + t * t * p2y;

  const dir = facingSide === 'left' ? 1 : -1;
  const scale = lerp(1.0, 0.08, t);
  const rotDeg = -dir * t * 340;
  const opacity = u > 0.76 ? clamp(1 - (u - 0.76) / 0.24, 0, 1) : 1;

  if (fileTileEl) {
    fileTileEl.style.left = `${bx.toFixed(1)}px`;
    fileTileEl.style.top = `${by.toFixed(1)}px`;
    fileTileEl.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)}) rotate(${rotDeg.toFixed(1)}deg)`;
    fileTileEl.style.opacity = opacity.toFixed(3);
  }

  if (u >= 1) {
    suction.active = false;
    suction.completed = true;
    suction.completedAt = stateElapsed;
    resetFileTile();

    // Golden sparkle + crumb burst & plump swallow bounce!
    vfx.spawnSwallowBurst(mouth.x, mouth.y);
    swallowPulse = 1.0;
  }
}

function handleConfirmDecision() {
  if (state !== 'point_and_ask' || decisionMade) return;
  decisionMade = true;
  audio.unlock();
  closeConfirmBubble(false);
  enterState('eat_swallow');
}

function handleCancelDecision() {
  if (state !== 'point_and_ask' || decisionMade) return;
  decisionMade = true;
  audio.unlock();
  enterState('cancel_retreat');
}

function handleExternalCancel() {
  if (state === 'idle') return;
  if (state === 'walk_in' || state === 'laugh_intro' || state === 'point_and_ask' || state === 'file_locked') {
    decisionMade = true;
    enterState('cancel_retreat');
  } else if (state !== 'cancel_retreat') {
    finishSequence();
  }
}

function finishSequence() {
  activeSequenceId += 1;
  state = 'idle';
  stateElapsed = 0;
  stateDuration = 0;
  decisionMade = false;
  confirmResult = null;
  suction.ready = false;
  suction.active = false;
  suction.completed = false;
  burpPlayed = false;
  burpStartedAt = 0;
  swallowPulse = 0;
  runAwayStepIndex = 0;
  runSpeedFactor = 0;
  cancelRetreatStepIndex = 0;
  currentPayload = null;

  audio.stopAll(90);
  closeConfirmBubble(true);
  hideStatusToast(true);
  resetFileTile();
  vfx.clear();
  spriteActor.setState('idle');
  syncStageVisibility();
  stopAnimationLoop();
  refreshMousePassThrough();

  if (api && typeof api.animationFinished === 'function') {
    api.animationFinished();
  }
}

function updateStateMachine(dt) {
  if (state === 'idle' || !currentPayload) return;

  stateElapsed += dt;
  const { layout } = currentPayload;

  // Decay plump swallow pulse smoothly
  if (swallowPulse > 0) {
    swallowPulse = Math.max(0, swallowPulse - dt * 2.8);
  }

  switch (state) {
    case 'walk_in': {
      const p = clamp(stateElapsed / Math.max(0.01, stateDuration), 0, 1);
      const eased = easeOutCubic(p);
      setActorPosition(lerp(layout.entryX, layout.characterX, eased), charFootY);

      // Subtle walking dust puffs once onscreen
      dustTimer += dt;
      if (dustTimer >= 0.28 && actorX > -40 && actorX < viewportWidth + 40 && p < 0.92) {
        dustTimer = 0;
        vfx.spawnDustPuff(actorX, actorY, travelDir, 0.45);
      }

      if (stateElapsed >= stateDuration) {
        enterState('laugh_intro');
      }
      break;
    }

    case 'laugh_intro': {
      if (stateElapsed >= stateDuration) {
        enterState('point_and_ask');
      }
      break;
    }

    case 'point_and_ask': {
      // Awaits user decision via button click or Enter/Escape
      break;
    }

    case 'eat_swallow': {
      updateSuction(dt);
      if (
        confirmResult &&
        confirmResult.ok &&
        suction.completed &&
        stateElapsed >= stateDuration &&
        stateElapsed - suction.completedAt >= TIMING.suctionPostHold
      ) {
        enterState('chew_burp');
      }
      break;
    }

    case 'chew_burp': {
      if (!chewPlayed && stateElapsed >= TIMING.chewAudioAt) {
        chewPlayed = true;
        audio.play('chew', { volume: 1.0 });
      }
      if (!burpPlayed && stateElapsed >= TIMING.burpAudioAt) {
        burpPlayed = true;
        burpStartedAt = stateElapsed;
        spriteActor.setState('burp', {
          side: facingSide,
          travelDir,
          forceRestart: true,
        });
        audio.play('burp', { volume: 1.0 });
        const mouth = getMouthScreenPos();
        const dir = facingSide === 'left' ? 1 : -1;
        vfx.spawnBurpBubbles(mouth.x, mouth.y, dir);
      }
      if (stateElapsed >= stateDuration) {
        enterState('laugh_outro');
      }
      break;
    }

    case 'laugh_outro': {
      if (stateElapsed >= stateDuration) {
        enterState('run_away');
      }
      break;
    }

    case 'run_away': {
      const p = clamp(stateElapsed / Math.max(0.01, stateDuration), 0, 1);
      const { pos, speed } = evaluateSprintExit(p, TIMING.runAwayAccelFrac);
      runSpeedFactor = speed;
      setActorPosition(lerp(layout.characterX, layout.exitX, pos), charFootY);

      // Footfall-synced sprint dust puffs matching run_away.webp Contact frames (#1/#5, 220ms cadence)
      const nextContactAt =
        TIMING.runAwayContactOffset + runAwayStepIndex * TIMING.runAwayStepPeriod;
      if (stateElapsed >= nextContactAt) {
        while (
          stateElapsed >=
          TIMING.runAwayContactOffset + runAwayStepIndex * TIMING.runAwayStepPeriod
        ) {
          runAwayStepIndex += 1;
        }
        if (actorX > -120 && actorX < viewportWidth + 120) {
          vfx.spawnDustPuff(actorX, actorY, travelDir, 0.55 + 0.55 * speed);
        }
      }

      if (stateElapsed >= stateDuration) {
        finishSequence();
      }
      break;
    }

    case 'file_locked': {
      if (stateElapsed >= stateDuration) {
        enterState('cancel_retreat');
      }
      break;
    }

    case 'cancel_retreat': {
      const p = clamp(stateElapsed / Math.max(0.01, stateDuration), 0, 1);
      const { pos, speed } = evaluateSprintExit(p, TIMING.cancelRetreatAccelFrac);
      setActorPosition(lerp(retreatStartX, layout.entryX, pos), charFootY);

      // Subtle receding dust puffs synced to cancel_retreat.webp Contact frames (#1/#5, 520ms cadence)
      const nextContactAt =
        TIMING.cancelRetreatContactOffset + cancelRetreatStepIndex * TIMING.cancelRetreatStepPeriod;
      if (stateElapsed >= nextContactAt) {
        while (
          stateElapsed >=
          TIMING.cancelRetreatContactOffset + cancelRetreatStepIndex * TIMING.cancelRetreatStepPeriod
        ) {
          cancelRetreatStepIndex += 1;
        }
        if (actorX > -60 && actorX < viewportWidth + 60) {
          vfx.spawnDustPuff(actorX, actorY, travelDir, 0.28 * speed);
        }
      }

      if (stateElapsed >= stateDuration) {
        finishSequence();
      }
      break;
    }

    default:
      break;
  }
}

// ============================================================================
// Main RAF Loop (0% GPU/CPU when idle)
// ============================================================================

function animationFrame(ts) {
  rafId = null;

  const dt = lastFrameTs > 0 ? clamp((ts - lastFrameTs) / 1000, 0, 0.05) : 1 / 60;
  lastFrameTs = ts;

  updateStateMachine(dt);

  if (state !== 'idle') {
    const spriteElapsed =
      state === 'chew_burp' && burpPlayed
        ? Math.max(0, stateElapsed - burpStartedAt)
        : stateElapsed;
    spriteActor.setSwallowPulse(swallowPulse);
    spriteActor.setRunSpeed(state === 'run_away' ? runSpeedFactor : 0);
    spriteActor.update(dt, spriteElapsed);
  }

  vfx.updateAndRender(dt);

  if (state !== 'idle' || vfx.hasActiveParticles()) {
    rafId = requestAnimationFrame(animationFrame);
  } else {
    lastFrameTs = 0;
  }
}

function startAnimationLoop() {
  if (rafId !== null) return;
  lastFrameTs = 0;
  rafId = requestAnimationFrame(animationFrame);
}

function stopAnimationLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  lastFrameTs = 0;
}

// ============================================================================
// Sequence Entry Point
// ============================================================================

async function startSequence(payload) {
  if (!payload || !payload.layout || !payload.target) return;

  // Ensure initial sprite manifest check has finished (fast bounded wait)
  await initReadyPromise;

  const seqId = ++activeSequenceId;

  audio.stopAll(40);
  closeConfirmBubble(true);
  hideStatusToast(true);
  vfx.clear();

  if (payload.settings) {
    applySettings(payload.settings);
  }

  // Abort if another trigger superseded us while awaiting preload
  if (seqId !== activeSequenceId) return;

  currentPayload = payload;
  viewportWidth = Math.max(1, Math.round(payload.viewport?.width || window.innerWidth || 1920));
  viewportHeight = Math.max(1, Math.round(payload.viewport?.height || window.innerHeight || 1080));
  handleViewportResize(viewportWidth, viewportHeight);

  const { layout } = payload;
  facingSide = layout.side === 'right' ? 'right' : 'left';
  charFootY = Math.min(viewportHeight - 16, layout.characterY + 102);

  prepareFileTile(payload);
  audio.unlock();

  // Set non-idle state before showing stage so first visible frame has correct pose & position
  enterState('walk_in');
  syncStageVisibility();
  startAnimationLoop();
}

function handleViewportResize(w = window.innerWidth, h = window.innerHeight) {
  viewportWidth = Math.max(1, Math.round(w || 1920));
  viewportHeight = Math.max(1, Math.round(h || 1080));
  vfx.resize(viewportWidth, viewportHeight);
}

// ============================================================================
// Standalone Preview Mode (?preview=1 or browser without Electron preload)
// ============================================================================

function computePreviewLayout(vw, vh, targetX, targetY) {
  const tw = 84;
  const bw = 286;
  const bh = 132;
  const edgeX = 16;
  const edgeY = 24;
  const charGap = Math.max(125, tw / 2 + 88);
  const charEdgePadX = Math.min(96, Math.floor(vw / 3));
  const maxCharX = Math.max(charEdgePadX, vw - charEdgePadX);

  const proposedLeftCharX = Math.round(targetX - charGap);
  const canStandLeft = targetX >= 210 && proposedLeftCharX >= 110;

  let side;
  let characterX;
  let entryX;
  let exitX;
  let bubblePlacement;
  let preferredBubbleX;

  if (!canStandLeft) {
    side = 'right';
    characterX = Math.round(clamp(targetX + charGap, charEdgePadX, maxCharX));
    entryX = vw + 140;
    exitX = -160;
    bubblePlacement = 'right-of-target';
    preferredBubbleX = characterX + 76;
  } else {
    side = 'left';
    characterX = Math.round(clamp(proposedLeftCharX, 110, maxCharX));
    entryX = -140;
    exitX = vw + 160;

    const leftCandidate = characterX - bw - 76;
    if (leftCandidate >= edgeX) {
      bubblePlacement = 'left-of-char';
      preferredBubbleX = leftCandidate;
    } else {
      bubblePlacement = 'right-of-target';
      preferredBubbleX = targetX + Math.round(tw / 2) + 28;
    }
  }

  const bubbleX = Math.round(clamp(preferredBubbleX, edgeX, Math.max(edgeX, vw - bw - edgeX)));
  const maxVerticalY = Math.max(edgeY, vh - bh - edgeY);
  const characterY = Math.round(clamp(targetY, Math.min(110, maxVerticalY), maxVerticalY));
  const bubbleY = Math.round(clamp(characterY - Math.round(bh * 0.65), edgeY, maxVerticalY));

  return {
    side,
    characterX,
    characterY,
    entryX,
    exitX,
    bubbleX,
    bubbleY,
    bubblePlacement,
    targetX,
    targetY,
  };
}

function buildPreviewPayload({ farLeft = false, simulateLocked = false } = {}) {
  const vw = Math.max(360, Math.round(window.innerWidth || 1280));
  const vh = Math.max(360, Math.round(window.innerHeight || 720));

  const targetX = farLeft ? 92 : Math.round(vw * 0.62);
  const targetY = Math.round(vh * 0.52);
  const layout = computePreviewLayout(vw, vh, targetX, targetY);

  return {
    targetPath: simulateLocked
      ? 'VIRTUAL://preview/正在被占用的季度报表.xlsx'
      : farLeft
        ? 'VIRTUAL://preview/左侧边缘测试文件.txt'
        : 'VIRTUAL://preview/投喂奶蛙演示文件.pdf',
    fileName: simulateLocked
      ? '正在被占用的季度报表.xlsx'
      : farLeft
        ? '左侧边缘测试文件.txt'
        : '投喂奶蛙演示文件.pdf',
    isDirectory: false,
    isDesktopIcon: false,
    isDemo: true,
    iconBase64: null,
    viewport: { width: vw, height: vh },
    target: { x: targetX, y: targetY, width: 84, height: 96 },
    layout,
    settings: { ...settings },
  };
}

function setupPreviewMode() {
  if (!isPreviewMode) return;
  document.body.classList.add('preview-mode');
  if (previewBarEl) {
    previewBarEl.classList.remove('hidden');
  }

  previewReplayBtn?.addEventListener('click', () => {
    previewSimulateLocked = false;
    startSequence(buildPreviewPayload({ farLeft: false, simulateLocked: false }));
  });

  previewLeftBtn?.addEventListener('click', () => {
    previewSimulateLocked = false;
    startSequence(buildPreviewPayload({ farLeft: true, simulateLocked: false }));
  });

  previewLockedBtn?.addEventListener('click', () => {
    previewSimulateLocked = true;
    startSequence(buildPreviewPayload({ farLeft: false, simulateLocked: true }));
  });
}

// ============================================================================
// Event Listeners & IPC Wiring
// ============================================================================

btnConfirmEl?.addEventListener('click', (event) => {
  event.stopPropagation();
  handleConfirmDecision();
});

btnCancelEl?.addEventListener('click', (event) => {
  event.stopPropagation();
  handleCancelDecision();
});

window.addEventListener('keydown', (event) => {
  if (state !== 'point_and_ask' || decisionMade) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    handleCancelDecision();
  } else if (event.key === 'Enter') {
    // Allow focused cancel button to handle its own native Enter click
    if (document.activeElement === btnCancelEl) return;
    event.preventDefault();
    handleConfirmDecision();
  }
});

// Pointer pass-through tracking (works seamlessly with Electron { forward: true })
window.addEventListener('pointermove', handlePointerMove, { passive: true });
window.addEventListener('mousemove', handlePointerMove, { passive: true });

confirmBubbleEl?.addEventListener('mouseenter', () => {
  if (bubbleVisible && !confirmBubbleEl.classList.contains('is-closing')) {
    setIgnoreMouse(false);
  }
});

confirmBubbleEl?.addEventListener('mouseleave', (event) => {
  lastPointerX = event.clientX;
  lastPointerY = event.clientY;
  setIgnoreMouse(!isPointerOverInteractive(lastPointerX, lastPointerY));
});

previewBarEl?.addEventListener('mouseenter', () => {
  if (isPreviewMode && !previewBarEl.classList.contains('hidden')) {
    setIgnoreMouse(false);
  }
});

previewBarEl?.addEventListener('mouseleave', (event) => {
  lastPointerX = event.clientX;
  lastPointerY = event.clientY;
  setIgnoreMouse(!isPointerOverInteractive(lastPointerX, lastPointerY));
});

document.documentElement.addEventListener('mouseleave', () => {
  lastPointerX = -9999;
  lastPointerY = -9999;
  setIgnoreMouse(true);
});

window.addEventListener('resize', () => {
  handleViewportResize(window.innerWidth, window.innerHeight);
});

window.addEventListener('error', (event) => {
  reportRendererError(event?.message || 'Unhandled window error');
});

window.addEventListener('unhandledrejection', (event) => {
  reportRendererError(event?.reason?.message || String(event?.reason || 'Unhandled promise rejection'));
});

// Subscribe to Electron preload IPC immediately so early events are never missed
if (api) {
  api.onSettingsChanged((nextSettings) => {
    applySettings(nextSettings);
  });

  api.onTriggerEat((payload) => {
    previewSimulateLocked = false;
    startSequence(payload).catch((err) => {
      reportRendererError(`Failed to start eat sequence: ${err?.message || err}`);
      finishSequence();
    });
  });

  api.onCancelEat(() => {
    handleExternalCancel();
  });
}

// ============================================================================
// Bootstrap: Preload Audio & Authentic Naiwa Hub Sprites
// ============================================================================

const initReadyPromise = (async () => {
  // Preload manifest/sprites and audio clips in parallel
  await Promise.allSettled([
    spriteActor.load(),
    audio.preloadAll(),
  ]);

  audio.applySettings(settings);
  syncStageVisibility();
})();

initReadyPromise.then(() => {
  if (api && typeof api.rendererReady === 'function') {
    api.rendererReady();
  }

  if (isPreviewMode) {
    setupPreviewMode();
    // Auto-start safe demo sequence in preview mode
    startSequence(buildPreviewPayload({ farLeft: false, simulateLocked: false }));
  }
});
