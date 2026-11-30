/**
 * Web Audio Manager for 投喂奶蛙 (FeedNaiwa)
 * Preloads the 8 denoised WAV clips into AudioBuffers, supports seamless looping,
 * fade-out transitions, master volume & mute state, and silent graceful fallback.
 */

export const AUDIO_CLIPS = [
  'walk_steps',
  'laugh_1',
  'ask',
  'gulp',
  'chew',
  'burp',
  'laugh_2',
  'run_away',
  'cancel_retreat',
];

const FALLBACK_DURATIONS = {
  walk_steps: 1.87,
  laugh_1: 2.35,
  ask: 1.04,
  gulp: 0.35,
  chew: 1.38,
  burp: 1.03,
  laugh_2: 1.72,
  run_away: 1.34,
  cancel_retreat: 1.85,
};

export class AudioManager {
  constructor(basePath = '../../assets/audio') {
    this.baseUrl = new URL(basePath.endsWith('/') ? basePath : `${basePath}/`, import.meta.url);
    this.ctx = null;
    this.masterGain = null;
    this.buffers = new Map();
    this.loadingPromises = new Map();
    this.activeVoices = new Map();
    this.muted = false;
    this.volume = 0.92;
  }

  _ensureContext() {
    if (this.ctx) {
      return this.ctx;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;
    this.masterGain.connect(this.ctx.destination);
    return this.ctx;
  }

  async unlock() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore autoplay unlock errors until user interacts
      }
    }
  }

  async preloadAll() {
    this._ensureContext();
    await Promise.allSettled(AUDIO_CLIPS.map((name) => this.loadClip(name)));
  }

  async loadClip(name) {
    if (this.buffers.has(name)) {
      return this.buffers.get(name);
    }
    if (this.loadingPromises.has(name)) {
      return this.loadingPromises.get(name);
    }

    const ctx = this._ensureContext();
    if (!ctx) {
      return null;
    }

    const promise = (async () => {
      try {
        const clipUrl = new URL(`${name}.wav`, this.baseUrl);
        const res = await fetch(clipUrl.href);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const arrayBuf = await res.arrayBuffer();
        if (!arrayBuf || arrayBuf.byteLength === 0) {
          throw new Error('Empty audio buffer');
        }
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        this.buffers.set(name, audioBuf);
        return audioBuf;
      } catch (err) {
        // Silent graceful fallback if WAV has not been extracted yet
        console.warn(`[AudioManager] Unable to load "${name}.wav":`, err?.message || err);
        return null;
      } finally {
        this.loadingPromises.delete(name);
      }
    })();

    this.loadingPromises.set(name, promise);
    return promise;
  }

  getDuration(name) {
    const buf = this.buffers.get(name);
    if (buf && Number.isFinite(buf.duration) && buf.duration > 0) {
      return buf.duration;
    }
    return FALLBACK_DURATIONS[name] ?? 1.0;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._syncMasterGain();
  }

  setVolume(volume) {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.92;
    this.volume = clamped;
    this._syncMasterGain();
  }

  applySettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (typeof settings.muted === 'boolean') {
      this.muted = settings.muted;
    }
    if (typeof settings.volume === 'number' && Number.isFinite(settings.volume)) {
      this.volume = Math.max(0, Math.min(1, settings.volume));
    }
    this._syncMasterGain();
  }

  _syncMasterGain() {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted ? 0 : this.volume;
    const now = this.ctx.currentTime;
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(target, now, 0.025);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  /**
   * Play a preloaded clip. If not yet loaded, attempts a fast on-demand load.
   */
  play(name, options = {}) {
    const {
      loop = false,
      volume = 1.0,
      playbackRate = 1.0,
      fadeInMs = 0,
      replaceExisting = true,
    } = options;

    const ctx = this._ensureContext();
    if (!ctx) return null;

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (replaceExisting) {
      this.stop(name, 35);
    }

    const buffer = this.buffers.get(name);
    if (!buffer) {
      // Trigger lazy load in case asset appeared after startup
      this.loadClip(name).then((loaded) => {
        if (loaded && loop && this._pendingLoop === name) {
          this.play(name, options);
        }
      });
      if (loop) {
        this._pendingLoop = name;
      }
      return null;
    }

    if (loop) {
      this._pendingLoop = null;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = Boolean(loop);
    source.playbackRate.value = Math.max(0.25, Math.min(4.0, playbackRate));

    const gainNode = ctx.createGain();
    const targetGain = Math.max(0, Math.min(2.0, volume));
    const now = ctx.currentTime;

    if (fadeInMs > 0) {
      gainNode.gain.setValueAtTime(0.0001, now);
      gainNode.gain.linearRampToValueAtTime(targetGain, now + fadeInMs / 1000);
    } else {
      gainNode.gain.setValueAtTime(targetGain, now);
    }

    source.connect(gainNode);
    gainNode.connect(this.masterGain);

    const voice = { source, gainNode, stopped: false };
    let bucket = this.activeVoices.get(name);
    if (!bucket) {
      bucket = new Set();
      this.activeVoices.set(name, bucket);
    }
    bucket.add(voice);

    source.onended = () => {
      voice.stopped = true;
      bucket.delete(voice);
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    };

    try {
      source.start(now);
    } catch {
      bucket.delete(voice);
      return null;
    }

    return {
      duration: buffer.duration / source.playbackRate.value,
      stop: (fadeMs = 50) => this._stopVoice(voice, fadeMs),
    };
  }

  _stopVoice(voice, fadeMs = 50) {
    if (!voice || voice.stopped || !this.ctx) return;
    voice.stopped = true;
    const now = this.ctx.currentTime;
    const fadeSec = Math.max(0.005, fadeMs / 1000);

    try {
      voice.gainNode.gain.cancelScheduledValues(now);
      voice.gainNode.gain.setValueAtTime(Math.max(0.0001, voice.gainNode.gain.value), now);
      voice.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      voice.source.stop(now + fadeSec + 0.015);
    } catch {
      try {
        voice.source.stop();
      } catch {
        // Already stopped
      }
    }
  }

  stop(name, fadeMs = 60) {
    if (this._pendingLoop === name) {
      this._pendingLoop = null;
    }
    const bucket = this.activeVoices.get(name);
    if (!bucket || bucket.size === 0) return;
    for (const voice of Array.from(bucket)) {
      this._stopVoice(voice, fadeMs);
    }
  }

  stopAll(fadeMs = 80) {
    this._pendingLoop = null;
    for (const name of this.activeVoices.keys()) {
      this.stop(name, fadeMs);
    }
  }
}
