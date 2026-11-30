/**
 * External .glb / .gltf Custom 3D Model Loader & Animation Adapter
 * Normalizes user-provided 3D models to match built-in Naiwa dimensions,
 * binds AnimationMixer clips by case-insensitive substring matching,
 * and layers procedural squash/stretch/bob fallback when clips are missing.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const STATE_CLIP_KEYWORDS = {
  idle: ['idle', 'stand', 'breathe'],
  walk_in: ['walk', 'waddle', 'move', 'stride'],
  laugh_intro: ['laugh', 'haha', 'happy', 'cheer', 'joy', 'celebrate'],
  point_and_ask: ['point', 'ask', 'talk', 'wave', 'idle'],
  eat_swallow: ['eat', 'bite', 'swallow', 'gulp', 'chomp', 'attack'],
  chew_burp: ['burp', 'chew', 'munch', 'eat', 'happy', 'idle'],
  laugh_outro: ['laugh', 'haha', 'cheer', 'happy', 'celebrate'],
  run_away: ['run', 'sprint', 'dash', 'flee', 'walk'],
  cancel_retreat: ['sad', 'cancel', 'cry', 'disappoint', 'walk'],
  file_locked: ['cough', 'hurt', 'hit', 'sad', 'shake', 'no'],
};

const LOOP_ONCE_STATES = new Set(['eat_swallow', 'file_locked']);

/**
 * Convert a local Windows/POSIX path into a clean file:/// URL.
 */
export function toModelFileUrl(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (/^(file|https?|blob|data):/i.test(trimmed)) {
    return trimmed;
  }

  // Normalize slashes
  let normalized = trimmed.replace(/\\/g, '/');

  // Encode each path segment cleanly while keeping Windows drive colon (e.g. C:) intact
  const segments = normalized.split('/').map((seg, idx) => {
    if (idx === 0 && /^[a-zA-Z]:$/.test(seg)) {
      return seg;
    }
    return encodeURIComponent(seg);
  });

  normalized = segments.join('/');
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  return `file://${normalized}`;
}

function createSoftShadowPlane(radius = 0.62) {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(20, 14, 8, 0.36)');
  grad.addColorStop(0.55, 'rgba(20, 14, 8, 0.16)');
  grad.addColorStop(1, 'rgba(20, 14, 8, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const geo = new THREE.PlaneGeometry(radius * 2, radius * 1.35);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.9,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.008;
  mesh.renderOrder = -1;
  return mesh;
}

class CustomGlbCharacter {
  constructor(gltf, targetHeight = 2.0) {
    this.isCustomModel = true;
    this.height = targetHeight;
    this.group = new THREE.Group();
    this.rig = new THREE.Group();
    this.group.add(this.rig);

    this.shadow = createSoftShadowPlane(0.66);
    this.group.add(this.shadow);

    this.model = gltf.scene || gltf.scenes?.[0];
    if (!this.model) {
      throw new Error('GLB contains no scene');
    }

    // Normalize bounding box height to targetHeight with feet grounded at y = 0
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const safeHeight = size.y > 0.0001 ? size.y : 1.0;
    const scaleFactor = targetHeight / safeHeight;
    this.model.scale.multiplyScalar(scaleFactor);

    this.model.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(this.model);
    const scaledCenter = new THREE.Vector3();
    scaledBox.getCenter(scaledCenter);

    this.model.position.x -= scaledCenter.x;
    this.model.position.z -= scaledCenter.z;
    this.model.position.y -= scaledBox.min.y;

    this.model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
        if (obj.material) {
          obj.material.needsUpdate = true;
        }
      }
    });

    this.rig.add(this.model);

    // AnimationMixer + substring clip map
    this.clips = Array.isArray(gltf.animations) ? gltf.animations : [];
    this.mixer = this.clips.length > 0 ? new THREE.AnimationMixer(this.model) : null;
    this.actions = new Map();
    this.activeAction = null;
    this.hasClipForState = false;

    this._mapStateClips();

    // Shared controller state
    this.state = 'idle';
    this.stateTime = 0;
    this.totalTime = 0;
    this.facingSide = 'left'; // 'left' means standing left of target, facing right (+X)
    this.targetWorldPos = new THREE.Vector3(1.5, 0, 0);
    this.swallowPulse = 0;
    this._baseYaw = 0;
    this._currentYaw = 0;
  }

  _mapStateClips() {
    if (!this.mixer || this.clips.length === 0) return;

    for (const [stateName, keywords] of Object.entries(STATE_CLIP_KEYWORDS)) {
      let matched = null;
      for (const kw of keywords) {
        matched = this.clips.find((clip) => (clip.name || '').toLowerCase().includes(kw));
        if (matched) break;
      }
      if (matched) {
        const action = this.mixer.clipAction(matched);
        if (LOOP_ONCE_STATES.has(stateName)) {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        } else {
          action.setLoop(THREE.LoopRepeat, Infinity);
        }
        this.actions.set(stateName, action);
      }
    }
  }

  setFacingSide(side) {
    this.facingSide = side === 'right' ? 'right' : 'left';
  }

  setTargetWorldPos(vec3) {
    if (vec3) {
      this.targetWorldPos.copy(vec3);
    }
  }

  setSwallowPulse(amount) {
    this.swallowPulse = Math.max(0, Math.min(1, amount));
  }

  setState(stateName, options = {}) {
    this.state = stateName || 'idle';
    this.stateTime = 0;
    if (options.side) {
      this.setFacingSide(options.side);
    }

    const nextAction = this.actions.get(this.state) || null;
    this.hasClipForState = Boolean(nextAction);

    if (nextAction !== this.activeAction) {
      if (this.activeAction) {
        this.activeAction.fadeOut(0.18);
      }
      if (nextAction) {
        nextAction.reset();
        nextAction.fadeIn(0.18);
        nextAction.play();
      }
      this.activeAction = nextAction;
    } else if (nextAction && LOOP_ONCE_STATES.has(this.state)) {
      nextAction.reset().play();
    }
  }

  getMouthWorldPosition(out = new THREE.Vector3()) {
    const dir = this.facingSide === 'left' ? 1 : -1;
    out.set(dir * 0.22, this.height * 0.72, 0.38);
    this.rig.localToWorld(out);
    return out;
  }

  update(dt, stateElapsed) {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    this.stateTime = typeof stateElapsed === 'number' ? stateElapsed : this.stateTime + safeDt;
    this.totalTime += safeDt;

    if (this.mixer) {
      this.mixer.update(safeDt);
    }

    const dir = this.facingSide === 'left' ? 1 : -1; // +1 = pointing right, -1 = pointing left
    let targetYaw = 0;
    let posY = 0;
    let posX = 0;
    let rotX = 0;
    let rotZ = 0;
    let scaleX = 1;
    let scaleY = 1;
    let scaleZ = 1;

    // Subtle procedural fallback animation layered softly when clip is missing (or lighter when clip exists)
    const fall = this.hasClipForState ? 0.35 : 1.0;
    const t = this.stateTime;

    switch (this.state) {
      case 'walk_in': {
        targetYaw = dir * 0.62;
        const step = Math.sin(t * 10.5);
        posY = Math.abs(step) * 0.09 * fall;
        rotZ = step * 0.09 * fall;
        scaleY = 1 + Math.abs(step) * 0.04 * fall;
        scaleX = 1 - Math.abs(step) * 0.03 * fall;
        break;
      }
      case 'laugh_intro':
      case 'laugh_outro': {
        targetYaw = dir * 0.14;
        const laughBounce = Math.abs(Math.sin(t * 14.0));
        rotX = (-0.22 - laughBounce * 0.1) * fall;
        posY = laughBounce * 0.06 * fall;
        scaleX = 1 + laughBounce * 0.05 * fall;
        scaleY = 1 - laughBounce * 0.04 * fall;
        break;
      }
      case 'point_and_ask': {
        targetYaw = dir * 0.25;
        const bob = Math.sin(t * 3.6);
        posY = bob * 0.025 * fall;
        rotZ = -dir * (0.04 + bob * 0.025) * fall;
        break;
      }
      case 'eat_swallow': {
        targetYaw = dir * 0.72;
        const lunge = Math.sin(Math.min(t / 0.55, 1) * Math.PI);
        posX = dir * lunge * 0.22 * fall;
        rotX = lunge * 0.18 * fall;
        scaleX = 1 + (lunge * 0.1 + this.swallowPulse * 0.12) * fall;
        scaleY = 1 + (lunge * 0.06 - this.swallowPulse * 0.05) * fall;
        break;
      }
      case 'chew_burp': {
        targetYaw = dir * 0.1;
        if (t < 1.55) {
          const chew = Math.sin(t * 16.0);
          scaleX = 1 + (0.06 + chew * 0.04) * fall;
          scaleY = 1 - (0.03 + chew * 0.03) * fall;
          rotZ = Math.sin(t * 7.5) * 0.04 * fall;
        } else {
          const burpPhase = Math.max(0, Math.sin(Math.min((t - 1.55) / 0.75, 1) * Math.PI));
          rotX = -burpPhase * 0.16 * fall;
          scaleY = 1 + burpPhase * 0.08 * fall;
          scaleX = 1 + burpPhase * 0.06 * fall;
        }
        break;
      }
      case 'run_away': {
        // Face exit direction based on horizontal travel (handled via yaw override or facing)
        targetYaw = dir * 1.12;
        const sprint = Math.sin(t * 20.0);
        posY = Math.abs(sprint) * 0.14 * fall;
        rotX = 0.24 * fall;
        rotZ = sprint * 0.11 * fall;
        break;
      }
      case 'cancel_retreat': {
        targetYaw = -dir * 0.85;
        const droop = Math.sin(t * 6.8);
        rotX = 0.14 * fall;
        posY = Math.abs(droop) * 0.04 * fall;
        rotZ = droop * 0.05 * fall;
        break;
      }
      case 'file_locked': {
        targetYaw = dir * 0.22;
        const shake = Math.sin(t * 24.0) * Math.exp(-t * 1.4);
        rotZ = shake * 0.16 * fall;
        rotX = -0.08 * fall;
        break;
      }
      default: {
        const breath = Math.sin(this.totalTime * 2.6);
        scaleY = 1 + breath * 0.015;
        scaleX = 1 - breath * 0.01;
        break;
      }
    }

    const yawLerp = 1 - Math.exp(-10 * safeDt);
    this._currentYaw = THREE.MathUtils.lerp(this._currentYaw, targetYaw, yawLerp);

    this.rig.position.set(posX, posY, 0);
    this.rig.rotation.set(rotX, this._currentYaw, rotZ);
    this.rig.scale.set(scaleX, scaleY, scaleZ);

    // Subtle shadow pulse tied to jump height
    const shadowScale = Math.max(0.65, 1 - posY * 1.4);
    this.shadow.scale.set(shadowScale, 1, shadowScale);
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.model);
    }
    this.group.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry?.dispose?.();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m) continue;
          m.map?.dispose?.();
          m.normalMap?.dispose?.();
          m.roughnessMap?.dispose?.();
          m.metalnessMap?.dispose?.();
          m.dispose?.();
        }
      }
    });
  }
}

const sharedLoader = new GLTFLoader();

/**
 * Load a custom .glb/.gltf model and wrap it in the shared Naiwa character interface.
 */
export async function loadCustomGlbCharacter(filePath, targetHeight = 2.0) {
  const url = toModelFileUrl(filePath);
  if (!url) {
    throw new Error('Empty custom model path');
  }

  return new Promise((resolve, reject) => {
    sharedLoader.load(
      url,
      (gltf) => {
        try {
          const character = new CustomGlbCharacter(gltf, targetHeight);
          resolve(character);
        } catch (err) {
          reject(err);
        }
      },
      undefined,
      (err) => {
        reject(err instanceof Error ? err : new Error(String(err?.message || err || 'GLB load failed')));
      }
    );
  });
}
