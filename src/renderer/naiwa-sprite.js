/**
 * Authentic Naiwa Hub Animated Sprite Actor (Default 'sprite' render mode)
 *
 * Loads `assets/naiwahub/manifest.json`, preloads & decodes every state image
 * into memory for zero-flicker state switches, handles directional horizontal
 * flipping per asset `facing` metadata, and layers silky 60fps procedural
 * squash/stretch/bounce/lunge/burp transforms on top of both animated WebPs
 * and static PNG poses.
 */

const DEFAULT_MANIFEST_PATH = '../../assets/naiwahub/manifest.json';

const STATE_FALLBACK_ORDER = [
  'point_and_ask',
  'walk_in',
  'laugh_intro',
  'laugh_outro',
];

const CORE_REQUIRED_STATES = [
  'walk_in',
  'point_and_ask',
  'eat_swallow',
  'run_away',
];

const LOOP_ONCE_STATES = new Set(['eat_swallow', 'burp']);

// Synced to assets/naiwahub/run_away.webp (8f @ 55ms = 440ms 2-step cycle;
// Contact frames #1/#5 land at 0.055s / 0.275s matching run_away.wav footstep peaks)
const RUN_AWAY_STEP_PERIOD = 0.22;
const RUN_AWAY_CONTACT_OFFSET = 0.055;
const RUN_AWAY_OMEGA = Math.PI / RUN_AWAY_STEP_PERIOD;

// Synced to assets/naiwahub/cancel_retreat.webp (8f @ 130ms = 1040ms 2-step cycle;
// Contact frames #1/#5 land at 0.13s / 0.65s matching cancel_retreat.wav soft footfalls)
const CANCEL_RETREAT_STEP_PERIOD = 0.52;
const CANCEL_RETREAT_CONTACT_OFFSET = 0.13;
const CANCEL_RETREAT_OMEGA = Math.PI / CANCEL_RETREAT_STEP_PERIOD;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export class NaiwaSpriteActor {
  constructor(options = {}) {
    this.manifestPath = options.manifestPath || DEFAULT_MANIFEST_PATH;
    this.stageEl = options.stageEl || document.getElementById('naiwa-sprite-stage');
    this.actorEl = options.actorEl || document.getElementById('naiwa-sprite-actor');
    this.shadowEl = options.shadowEl || document.getElementById('naiwa-sprite-shadow');
    this.bodyEl = options.bodyEl || document.getElementById('naiwa-sprite-body');
    this.imgEl = options.imgEl || document.getElementById('naiwa-sprite-img');

    this.manifest = null;
    this.states = new Map();       // stateName -> { file, url, animated, facing, width, height }
    this.preloadedImages = new Map(); // stateName -> HTMLImageElement (kept strongly referenced)
    this._available = false;
    this._loadPromise = null;

    // Actor transform & animation state
    this.visible = false;
    this.state = 'idle';
    this.stateTime = 0;
    this.totalTime = 0;
    this.actorX = 0;
    this.actorY = 0;
    this.facingSide = 'left'; // 'left' = standing left of target (face right +1); 'right' = standing right of target (face left -1)
    this.travelDir = 1;       // +1 = moving right, -1 = moving left
    this.swallowPulse = 0;    // 0..1 plump bounce when file hits mouth
    this.runSpeed = 0;        // 0..1 normalized horizontal sprint speed factor

    // Grounding offset: assets are uniformly cropped with feet at ~96% of height (4% of 210px ≈ 8px)
    this.baseFootOffsetY = 8;

    // Smoothed procedural transform channels to prevent pops on state transitions
    this._curTx = 0;
    this._curTy = 0;
    this._curRotDeg = 0;
    this._curScaleX = 1;
    this._curScaleY = 1;
    this._curShadowScale = 1;
    this._curShadowOpacity = 0.92;
    this._curShadowShiftX = 0;

    this._currentImgSrc = '';
    this._currentFlip = 1;
    this._playCounter = 0;
    this._srcSwapSeq = 0;
    this._pendingSrcSwap = false;
  }

  /**
   * Returns true iff manifest loaded and core Naiwa Hub sprite states are ready.
   */
  isAvailable() {
    return this._available;
  }

  /**
   * Fetch manifest.json and preload/decode all state images into memory so
   * every state transition has zero flicker or blank frames.
   */
  async load() {
    if (this._loadPromise) {
      return this._loadPromise;
    }

    this._loadPromise = (async () => {
      if (!this.stageEl || !this.actorEl || !this.bodyEl || !this.imgEl) {
        this._available = false;
        return false;
      }

      try {
        const manifestUrl = new URL(this.manifestPath, import.meta.url);
        const response = await fetch(manifestUrl.href);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} loading ${manifestUrl.href}`);
        }

        const data = await response.json();
        if (!data || typeof data !== 'object' || !data.states || typeof data.states !== 'object') {
          throw new Error('Invalid Naiwa Hub manifest schema');
        }

        this.manifest = data;
        this.states.clear();
        this.preloadedImages.clear();

        const entries = Object.entries(data.states);
        if (entries.length === 0) {
          throw new Error('Manifest contains no states');
        }

        const preloadJobs = entries.map(async ([stateName, meta]) => {
          if (!meta || typeof meta.file !== 'string' || !meta.file.trim()) {
            return { stateName, ok: false };
          }
          const imgUrl = new URL(meta.file, manifestUrl).href;
          const entry = {
            file: meta.file,
            url: imgUrl,
            animated: Boolean(meta.animated),
            loopOnce: Boolean(meta.loopOnce),
            facing: meta.facing === 'left' || meta.facing === 'right' ? meta.facing : 'front',
            width: Number(meta.width) || 300,
            height: Number(meta.height) || 384,
          };

          const loadedImg = await this._preloadImage(imgUrl);
          if (loadedImg) {
            this.states.set(stateName, entry);
            this.preloadedImages.set(stateName, loadedImg);
            return { stateName, ok: true };
          }
          return { stateName, ok: false };
        });

        await Promise.allSettled(preloadJobs);

        const coreReady = CORE_REQUIRED_STATES.every((name) => this.states.has(name));
        this._available = coreReady && this.states.size > 0;

        if (!this._available) {
          console.warn('[NaiwaSpriteActor] Core sprite states missing; sprite mode unavailable.');
        }

        return this._available;
      } catch (err) {
        console.warn('[NaiwaSpriteActor] Failed to load sprite manifest:', err?.message || err);
        this._available = false;
        return false;
      }
    })();

    return this._loadPromise;
  }

  _preloadImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      let settled = false;

      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(ok ? img : null);
      };

      const timer = setTimeout(() => finish(false), 5000);

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(() => finish(true)).catch(() => finish(true));
        } else {
          finish(true);
        }
      };

      img.onerror = () => finish(false);
      img.src = url;
    });
  }

  _resolveStateEntry(stateName) {
    if (this.states.has(stateName)) {
      return this.states.get(stateName);
    }
    if ((stateName === 'chew' || stateName === 'burp') && this.states.has('chew_burp')) {
      return this.states.get('chew_burp');
    }
    for (const fallback of STATE_FALLBACK_ORDER) {
      if (this.states.has(fallback)) {
        return this.states.get(fallback);
      }
    }
    const first = this.states.values().next();
    return first.done ? null : first.value;
  }

  _isLoopOnceState(stateName, entry) {
    if (!entry) return false;
    if (entry.loopOnce) return true;
    return entry.animated && LOOP_ONCE_STATES.has(stateName);
  }

  _buildPlayUrl(baseUrl, playId) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}play=${playId}`;
  }

  /**
   * Computes horizontal flip factor (1 or -1) for #naiwa-sprite-img based on
   * asset natural `facing` ("right" | "left" | "front") and desired look direction.
   */
  _computeFlipScale(stateName, entry) {
    if (!entry || entry.facing === 'front') {
      return 1;
    }

    let desiredFacing;
    if (stateName === 'walk_in' || stateName === 'run_away' || stateName === 'cancel_retreat') {
      desiredFacing = this.travelDir >= 0 ? 'right' : 'left';
    } else {
      // laugh_intro, point_and_ask, eat_swallow, chew_burp, laugh_outro, file_locked, idle
      desiredFacing = this.facingSide === 'left' ? 'right' : 'left';
    }

    if (entry.facing === 'right' && desiredFacing === 'left') {
      return -1;
    }
    if (entry.facing === 'left' && desiredFacing === 'right') {
      return -1;
    }
    return 1;
  }

  setVisible(visible) {
    const next = Boolean(visible);
    const wasVisible = this.visible;
    this.visible = next;
    if (!this.stageEl) return;

    if (next) {
      if (!wasVisible) {
        this.update(0, this.stateTime, true);
      }
      this.stageEl.classList.remove('hidden');
      this.stageEl.setAttribute('aria-hidden', 'false');
    } else {
      this.stageEl.classList.add('hidden');
      this.stageEl.setAttribute('aria-hidden', 'true');
      this._resetProceduralChannels();
    }
  }

  _resetProceduralChannels() {
    this._curTx = 0;
    this._curTy = 0;
    this._curRotDeg = 0;
    this._curScaleX = 1;
    this._curScaleY = 1;
    this._curShadowScale = 1;
    this._curShadowOpacity = 0.92;
    this._curShadowShiftX = 0;
    this.swallowPulse = 0;
    this.runSpeed = 0;
  }

  setPosition(x, y) {
    this.actorX = Number.isFinite(x) ? x : 0;
    this.actorY = Number.isFinite(y) ? y : 0;
    if (this.actorEl) {
      this.actorEl.style.transform = `translate3d(${this.actorX.toFixed(2)}px, ${this.actorY.toFixed(2)}px, 0)`;
    }
  }

  setFacingSide(side) {
    this.facingSide = side === 'right' ? 'right' : 'left';
    this._applySpriteFlip();
  }

  setTravelDirection(dir) {
    this.travelDir = dir < 0 ? -1 : 1;
    this._applySpriteFlip();
  }

  setSwallowPulse(amount) {
    this.swallowPulse = clamp(Number(amount) || 0, 0, 1);
  }

  setRunSpeed(speed) {
    this.runSpeed = clamp(Number(speed) || 0, 0, 1);
  }

  _swapImageAtomic(nextSrc, entry) {
    const swapSeq = ++this._srcSwapSeq;
    const nextFlip = this._computeFlipScale(this.state, entry);

    // Fast path when horizontal flip does not change (or Image API unavailable)
    if (typeof Image !== 'function' || this._currentFlip === nextFlip) {
      this._pendingSrcSwap = false;
      this._currentImgSrc = nextSrc;
      this.imgEl.src = nextSrc;
      this._applySpriteFlip(entry);
      return;
    }

    // Stage-decode the restarted animated WebP before swapping src + scaleX together
    // so an opposite-facing transition (e.g. laugh_outro -> run_away) never flashes backwards.
    this._pendingSrcSwap = true;
    const staged = new Image();
    staged.decoding = 'async';
    let committed = false;

    const commit = (urlToUse) => {
      if (committed || swapSeq !== this._srcSwapSeq || !this.imgEl) return;
      committed = true;
      this._pendingSrcSwap = false;
      this._currentImgSrc = urlToUse;
      this.imgEl.src = urlToUse;
      this._applySpriteFlip(entry);
    };

    const fallbackTimer = setTimeout(() => commit(entry.url), 48);

    staged.onload = () => {
      clearTimeout(fallbackTimer);
      if (typeof staged.decode === 'function') {
        staged.decode().then(() => commit(nextSrc)).catch(() => commit(nextSrc));
      } else {
        commit(nextSrc);
      }
    };
    staged.onerror = () => {
      clearTimeout(fallbackTimer);
      commit(entry.url);
    };
    staged.src = nextSrc;
  }

  setState(stateName, options = {}) {
    const prevState = this.state;
    this.state = stateName || 'idle';
    const isNewTransition =
      Boolean(options.forceRestart) || this.state !== prevState || !this.visible;

    if (isNewTransition) {
      this.stateTime = 0;
      if (this.state !== 'run_away') {
        this.runSpeed = 0;
      }
    }

    if (options.side === 'left' || options.side === 'right') {
      this.facingSide = options.side;
    }

    if (typeof options.travelDir === 'number' && options.travelDir !== 0) {
      this.travelDir = options.travelDir > 0 ? 1 : -1;
    } else if (Number.isFinite(options.fromX) && Number.isFinite(options.toX)) {
      this.travelDir = options.toX >= options.fromX ? 1 : -1;
    } else if (this.state === 'walk_in' || this.state === 'run_away') {
      this.travelDir = this.facingSide === 'left' ? 1 : -1;
    } else if (this.state === 'cancel_retreat') {
      this.travelDir = this.facingSide === 'left' ? -1 : 1;
    }

    if (this.state === 'idle') {
      this._srcSwapSeq += 1;
      this._pendingSrcSwap = false;
    } else if (this.imgEl) {
      const entry = this._resolveStateEntry(this.state);
      if (entry) {
        const shouldRestart =
          this._isLoopOnceState(this.state, entry) ||
          (Boolean(options.forceRestart) && entry.animated);
        if (shouldRestart) {
          if (isNewTransition || !this._currentImgSrc.startsWith(entry.url)) {
            this._playCounter += 1;
            const nextSrc = this._buildPlayUrl(entry.url, this._playCounter);
            this._swapImageAtomic(nextSrc, entry);
          } else {
            this._applySpriteFlip(entry);
          }
        } else {
          this._srcSwapSeq += 1;
          this._pendingSrcSwap = false;
          if (this._currentImgSrc !== entry.url) {
            this._currentImgSrc = entry.url;
            this.imgEl.src = entry.url;
          }
          this._applySpriteFlip(entry);
        }
      }
    }

    if (options.snapPose) {
      this._resetProceduralChannels();
      this.update(0, 0, true);
    }
  }

  _applySpriteFlip(entryOverride = null) {
    if (!this.imgEl || this._pendingSrcSwap) return;
    const entry = entryOverride || this._resolveStateEntry(this.state);
    const flip = this._computeFlipScale(this.state, entry);
    if (this._currentFlip !== flip) {
      this._currentFlip = flip;
      this.imgEl.style.transform = flip === -1 ? 'scaleX(-1)' : 'scaleX(1)';
    }
  }

  /**
   * Returns CSS viewport coordinates near Naiwa's mouth facing the target file,
   * tracking live procedural lunge offsets so file suction & bursts hit squarely.
   */
  getMouthScreenPosition() {
    const dir = this.facingSide === 'left' ? 1 : -1;
    return {
      x: this.actorX + dir * 24 + this._curTx * 0.65,
      y: this.actorY - 138 + this._curTy * 0.65,
    };
  }

  /**
   * Advance 60fps procedural squash/stretch/bounce/tilt transforms on
   * #naiwa-sprite-body and #naiwa-sprite-shadow.
   */
  update(dt, stateElapsed, immediate = false) {
    const safeDt = clamp(Number(dt) || 0, 0, 0.05);
    this.stateTime = typeof stateElapsed === 'number' ? stateElapsed : this.stateTime + safeDt;
    this.totalTime += safeDt;

    if ((!this.visible && !immediate) || !this.bodyEl) return;

    const t = this.stateTime;
    const dir = this.facingSide === 'left' ? 1 : -1; // +1 = target on right, -1 = target on left
    const moveDir = this.travelDir >= 0 ? 1 : -1;

    let tx = 0;
    let ty = 0;
    let rotDeg = 0;
    let sx = 1;
    let sy = 1;
    let shadowScale = 1;
    let shadowOpacity = 0.92;
    let shadowShiftX = 0;

    switch (this.state) {
      case 'walk_in': {
        // Waddling bounce + playful side-to-side sway synced to footsteps
        const step = Math.sin(t * 11.4);
        const hop = Math.abs(step);
        tx = Math.sin(t * 5.7) * 2.5;
        ty = -hop * 10.5;
        rotDeg = step * 4.0 + moveDir * 1.4;
        sx = 1 + (1 - hop) * 0.045 - hop * 0.025;
        sy = 1 - (1 - hop) * 0.04 + hop * 0.042;
        shadowScale = 1 - hop * 0.14;
        shadowOpacity = 0.94 - hop * 0.16;
        shadowShiftX = tx * 0.45;
        break;
      }

      case 'laugh_intro':
      case 'laugh_outro': {
        // Joyful rhythmic belly-laugh bounce & light comedic shake
        const bounce = Math.abs(Math.sin(t * 13.8));
        const laughWave = Math.sin(t * 13.8);
        const shake = Math.sin(t * 27.6);
        tx = shake * 1.8;
        ty = -bounce * 9.0;
        rotDeg = -dir * (1.0 + bounce * 2.4) + Math.sin(t * 6.9) * 1.7;
        sx = 1 + bounce * 0.055;
        sy = 1 - bounce * 0.042 + laughWave * 0.014;
        shadowScale = 1 - bounce * 0.12;
        shadowOpacity = 0.94 - bounce * 0.14;
        shadowShiftX = tx * 0.3;
        break;
      }

      case 'point_and_ask': {
        // Static PNG: gentle breathing + rhythmic pointing bob toward the file
        const breath = Math.sin(t * 3.2);
        const pointPulse = Math.pow(0.5 + 0.5 * Math.sin(t * 5.6), 1.65);
        tx = dir * (4.0 + pointPulse * 7.5);
        ty = -pointPulse * 4.2 + breath * 1.4;
        rotDeg = dir * (1.8 + pointPulse * 3.0);
        sx = 1 + breath * 0.022 + pointPulse * 0.02;
        sy = 1 - breath * 0.018 + pointPulse * 0.024;
        shadowScale = 1.0 - pointPulse * 0.06;
        shadowOpacity = 0.92;
        shadowShiftX = tx * 0.45;
        break;
      }

      case 'eat_swallow': {
        // Subtle forward lunge + plump swallowPulse bounce complementing Reach->Inhale->Chomp->Gulp WebP frames
        const entry = this._resolveStateEntry('eat_swallow');
        const isAnimated = Boolean(entry && entry.animated);
        const lungeSpan = isAnimated ? 0.62 : 0.56;
        const lungeProgress = clamp(t / lungeSpan, 0, 1);
        const lunge = Math.sin(lungeProgress * Math.PI);
        const pulse = this.swallowPulse;
        const amp = isAnimated ? 0.52 : 1.0;

        tx = dir * (lunge * 24.0 * amp + pulse * 5.0);
        ty = -lunge * 8.5 * amp - pulse * 5.5;
        rotDeg = dir * (lunge * 7.2 * amp - pulse * 2.6);
        sx = 1 + lunge * 0.085 * amp + pulse * 0.125;
        sy = 1 - lunge * 0.04 * amp + pulse * 0.05;
        shadowScale = 1.02 + pulse * 0.09 - lunge * 0.08 * amp;
        shadowOpacity = 0.92 - lunge * 0.09 * amp;
        shadowShiftX = tx * 0.5;
        break;
      }

      case 'chew': {
        // Subtle rhythmic happy chew bounce synced to 4-frame puffed-cheek chew.webp (~490ms cycle)
        const chewWave = Math.sin(t * 12.82);
        const chomp = Math.abs(chewWave);
        tx = chewWave * 2.2;
        ty = -chomp * 3.8;
        rotDeg = chewWave * 2.3;
        sx = 1.02 + (1 - chomp) * 0.034;
        sy = 0.99 - (1 - chomp) * 0.028;
        shadowScale = 1.03 - chomp * 0.04;
        shadowOpacity = 0.94;
        shadowShiftX = tx * 0.35;
        break;
      }

      case 'burp': {
        // Gentle satisfied upward belly-puff tilt synced to burp.webp (belly-pat -> rosy "O" burp -> pat)
        const bp = clamp((t - 0.08) / 0.88, 0, 1);
        const puff = Math.sin(bp * Math.PI);
        const activeT = Math.max(0, t - 0.12);
        const quiver = Math.sin(activeT * 26.0) * Math.exp(-activeT * 3.4) * puff;
        tx = quiver * 1.6;
        ty = -puff * 7.8;
        rotDeg = -dir * puff * 4.8 + quiver * 0.9;
        sx = 1.01 + puff * 0.085;
        sy = 1.0 + puff * 0.058;
        shadowScale = 1.02 - puff * 0.08;
        shadowOpacity = 0.93 - puff * 0.1;
        shadowShiftX = tx * 0.3;
        break;
      }

      case 'chew_burp': {
        if (t < 1.45) {
          // Rhythmic chew squash-stretch (0..1.45s)
          const chew = Math.sin(t * 17.6);
          const chomp = Math.abs(chew);
          tx = Math.sin(t * 8.8) * 2.4;
          ty = -chomp * 4.5;
          rotDeg = Math.sin(t * 8.8) * 3.4;
          sx = 1.05 + chew * 0.058;
          sy = 0.97 - chew * 0.046;
          shadowScale = 1.05 - chomp * 0.05;
          shadowOpacity = 0.95;
          shadowShiftX = tx * 0.35;
        } else {
          // Belly puff & cheeky upward tilt during burp (1.45..2.45s)
          const burpT = t - 1.45;
          const bp = clamp(burpT / 1.0, 0, 1);
          const puff = Math.sin(bp * Math.PI);
          const quiver = Math.sin(burpT * 30.0) * Math.exp(-burpT * 2.8) * puff;
          tx = quiver * 2.6;
          ty = -puff * 11.5;
          rotDeg = -dir * puff * 7.8 + quiver * 1.6;
          sx = 1.02 + puff * 0.135;
          sy = 1.0 + puff * 0.095;
          shadowScale = 1.03 + puff * 0.08 - puff * 0.14;
          shadowOpacity = 0.92 - puff * 0.15;
          shadowShiftX = tx * 0.3;
        }
        break;
      }

      case 'run_away': {
        // Synced to run_away.webp (440ms 2-step cycle; Contact frames #1/#5 at 0.055s / 0.275s)
        // with smooth takeoff ramp so transition from laugh_outro never pops or jitters.
        const ramp = Math.max(clamp(t / 0.2, 0, 1), this.runSpeed);
        const drive = 0.25 + 0.75 * ramp;
        const phase = (t - RUN_AWAY_CONTACT_OFFSET) * RUN_AWAY_OMEGA;
        const stride = Math.sin(phase);
        const hop = stride * stride;

        tx = moveDir * (4.0 * ramp);
        ty = -hop * (10.0 * drive);
        rotDeg = moveDir * (6.2 * ramp) + stride * (2.6 * drive);
        sx = 1 + (1 - hop) * (0.042 * drive) - hop * (0.032 * drive);
        sy = 1 - (1 - hop) * (0.036 * drive) + hop * (0.048 * drive);
        shadowScale = 0.98 - hop * (0.16 * drive);
        shadowOpacity = 0.92 - hop * (0.16 * drive);
        shadowShiftX = tx * 0.45;
        break;
      }

      case 'cancel_retreat': {
        // Gentle drooping alternating-step walk synced to cancel_retreat.webp
        // (1040ms 2-step cycle; Contact frames #1/#5 at 0.13s / 0.65s)
        const ramp = clamp(t / 0.22, 0, 1);
        const drive = 0.35 + 0.65 * ramp;
        const phase = (t - CANCEL_RETREAT_CONTACT_OFFSET) * CANCEL_RETREAT_OMEGA;
        const stride = Math.sin(phase);
        const hop = stride * stride;

        tx = moveDir * (1.8 * ramp);
        ty = 2.0 - hop * (6.2 * drive);
        rotDeg = moveDir * (3.6 * ramp) + stride * (1.8 * drive);
        sx = 0.99 + (1 - hop) * (0.025 * drive) - hop * (0.018 * drive);
        sy = 0.945 - (1 - hop) * (0.022 * drive) + hop * (0.028 * drive);
        shadowScale = 0.96 - hop * (0.10 * drive);
        shadowOpacity = 0.88 - hop * (0.10 * drive);
        shadowShiftX = tx * 0.4;
        break;
      }

      case 'file_locked': {
        // Damped recoil + head-shake when file is locked / unable to bite
        const decay = Math.exp(-t * 1.5);
        const shake = Math.sin(t * 26.5) * decay;
        const recoil = Math.sin(clamp(t / 0.36, 0, 1) * Math.PI) * 14.0;
        tx = -dir * recoil + shake * 8.5;
        ty = -Math.abs(shake) * 5.0;
        rotDeg = shake * 8.5 - dir * recoil * 0.24;
        sx = 1 + Math.abs(shake) * 0.05;
        sy = 0.96 - Math.abs(shake) * 0.032;
        shadowScale = 1.0 - Math.abs(shake) * 0.07;
        shadowOpacity = 0.92;
        shadowShiftX = tx * 0.45;
        break;
      }

      default: {
        const breath = Math.sin(this.totalTime * 2.8);
        sx = 1 + breath * 0.015;
        sy = 1 - breath * 0.012;
        shadowScale = 1;
        shadowOpacity = 0.9;
        break;
      }
    }

    const blendRate =
      this.state === 'run_away' || this.state === 'cancel_retreat'
        ? lerp(18, 30, clamp(t / 0.18, 0, 1))
        : 20;
    const blend = immediate ? 1 : 1 - Math.exp(-blendRate * safeDt);
    this._curTx = lerp(this._curTx, tx, blend);
    this._curTy = lerp(this._curTy, ty, blend);
    this._curRotDeg = lerp(this._curRotDeg, rotDeg, blend);
    this._curScaleX = lerp(this._curScaleX, sx, blend);
    this._curScaleY = lerp(this._curScaleY, sy, blend);
    this._curShadowScale = lerp(this._curShadowScale, shadowScale, blend);
    this._curShadowOpacity = lerp(this._curShadowOpacity, shadowOpacity, blend);
    this._curShadowShiftX = lerp(this._curShadowShiftX, shadowShiftX, blend);

    const finalTy = this._curTy + this.baseFootOffsetY;
    this.bodyEl.style.transform =
      `translate(calc(-50% + ${this._curTx.toFixed(2)}px), ${finalTy.toFixed(2)}px) ` +
      `rotate(${this._curRotDeg.toFixed(2)}deg) ` +
      `scale(${this._curScaleX.toFixed(4)}, ${this._curScaleY.toFixed(4)})`;

    if (this.shadowEl) {
      const shSx = clamp(this._curShadowScale, 0.55, 1.3);
      const shSy = clamp(this._curShadowScale * 0.96, 0.55, 1.25);
      this.shadowEl.style.transform =
        `translate(calc(-50% + ${this._curShadowShiftX.toFixed(2)}px), -44%) ` +
        `scale(${shSx.toFixed(3)}, ${shSy.toFixed(3)})`;
      this.shadowEl.style.opacity = clamp(this._curShadowOpacity, 0, 1).toFixed(3);
    }
  }

  dispose() {
    this.setVisible(false);
    this.states.clear();
    this.preloadedImages.clear();
    this._available = false;
  }
}

export default NaiwaSpriteActor;
