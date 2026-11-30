import * as THREE from 'three';

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

function createBodyTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 512;
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, 0, 512);
  bg.addColorStop(0.0, '#FDE047'); bg.addColorStop(0.35, '#FDB813');
  bg.addColorStop(0.78, '#F59E0B'); bg.addColorStop(1.0, '#E08E05');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, 512, 512);

  const sideShade = ctx.createLinearGradient(0, 0, 512, 0);
  sideShade.addColorStop(0.0, 'rgba(180,83,9,0.18)'); sideShade.addColorStop(0.28, 'rgba(255,255,255,0)');
  sideShade.addColorStop(0.5, 'rgba(255,250,220,0.08)'); sideShade.addColorStop(0.72, 'rgba(255,255,255,0)');
  sideShade.addColorStop(1.0, 'rgba(180,83,9,0.18)');
  ctx.fillStyle = sideShade; ctx.fillRect(0, 0, 512, 512);

  // Creamy oval belly patch centered at front u = 0.5 (x = 256)
  ctx.save(); ctx.translate(256, 352); ctx.scale(1.0, 1.32);
  const belly = ctx.createRadialGradient(0, -10, 12, 0, 0, 92);
  belly.addColorStop(0.0, '#FFF5CC'); belly.addColorStop(0.72, '#FFE699');
  belly.addColorStop(0.92, 'rgba(255,230,153,0.82)'); belly.addColorStop(1.0, 'rgba(253,184,19,0)');
  ctx.fillStyle = belly; ctx.beginPath(); ctx.arc(0, 0, 92, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0.0, 'rgba(30,20,10,0.38)'); grad.addColorStop(0.55, 'rgba(30,20,10,0.16)');
  grad.addColorStop(1.0, 'rgba(30,20,10,0)');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class NaiwaCharacter {
  constructor(targetHeight = 2.0) {
    this.isCustomModel = false;
    this.height = targetHeight;
    this.group = new THREE.Group();
    this.group.name = 'NaiwaCharacter';

    this.facingSide = 'left';
    this.targetWorldPos = new THREE.Vector3();
    this.hasTargetPos = false;
    this.swallowPulse = 0;
    this._pulseSmooth = 0;
    this.state = 'idle';
    this.stateOptions = {};
    this.stateTime = 0;
    this.totalTime = 0;
    this._textures = [];

    this._buildRig(targetHeight);
  }

  _buildRig(targetHeight) {
    const bodyTex = createBodyTexture();
    const shadowTex = createShadowTexture();
    this._textures.push(bodyTex, shadowTex);

    const bodyMat = new THREE.MeshStandardMaterial({ map: bodyTex, roughness: 0.48, metalness: 0.03 });
    const limbMat = new THREE.MeshStandardMaterial({ color: 0xfdb813, roughness: 0.48, metalness: 0.03 });
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1b120c, roughness: 0.1, metalness: 0.06 });
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const browMat = new THREE.MeshStandardMaterial({ color: 0x854d0e, roughness: 0.55 });
    const cheekMat = new THREE.MeshStandardMaterial({ color: 0xff7b93, roughness: 0.75, transparent: true, opacity: 0.52 });
    const mouthInnerMat = new THREE.MeshStandardMaterial({ color: 0x4c0d19, roughness: 0.75 });
    const tongueMat = new THREE.MeshStandardMaterial({ color: 0xf472b6, roughness: 0.5 });
    const toothMat = new THREE.MeshStandardMaterial({ color: 0xfffdf5, roughness: 0.25 });

    // Soft radial contact shadow plane at y = 0.008
    const scale = targetHeight / 2.0;
    this.shadowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.2),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
    );
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = 0.008;
    this.shadowMesh.scale.setScalar(scale);
    this.shadowMesh.renderOrder = -1;
    this.group.add(this.shadowMesh);

    // Master scaled rig: feet grounded cleanly at y = 0, crown at targetHeight
    this.rigRoot = new THREE.Group();
    this.rigRoot.scale.setScalar(scale);
    this.group.add(this.rigRoot);

    this.turnRoot = new THREE.Group();
    this.rigRoot.add(this.turnRoot);
    this.bodyPivot = new THREE.Group();
    this.turnRoot.add(this.bodyPivot);

    // Continuous pear/teardrop torso + head (phiStart = PI places UV u = 0.5 at front +Z)
    const pts = [
      [0.002, 0.24], [0.28, 0.28], [0.47, 0.39], [0.59, 0.55], [0.63, 0.72],
      [0.59, 0.90], [0.51, 1.07], [0.45, 1.20], [0.48, 1.36], [0.49, 1.52],
      [0.44, 1.69], [0.34, 1.84], [0.20, 1.94], [0.08, 1.99], [0.002, 2.0],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    this.torsoMesh = new THREE.Mesh(new THREE.LatheGeometry(pts, 32, Math.PI, Math.PI * 2), bodyMat);
    this.torsoMesh.scale.set(1.0, 1.0, 1.04);
    this.bodyPivot.add(this.torsoMesh);

    // Cute stubby dino tail at back (-Z)
    this.tailPivot = new THREE.Group();
    this.tailPivot.position.set(0, 0.45, -0.52);
    const tailMesh = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.42, 16), limbMat);
    tailMesh.rotation.x = -Math.PI * 0.58;
    tailMesh.position.set(0, 0.02, -0.15);
    this.tailPivot.add(tailMesh);
    this.bodyPivot.add(this.tailPivot);

    // Expressive face group on front upper torso
    this.faceBaseZ = 0.475;
    this.faceGroup = new THREE.Group();
    this.faceGroup.position.set(0, 1.48, this.faceBaseZ);
    this.bodyPivot.add(this.faceGroup);

    const eyeGeo = new THREE.SphereGeometry(0.084, 16, 14);
    const lidGeo = new THREE.SphereGeometry(0.091, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.54);
    const catchBigGeo = new THREE.SphereGeometry(0.026, 10, 8);
    const catchSmallGeo = new THREE.SphereGeometry(0.012, 8, 6);
    const browGeo = new THREE.CapsuleGeometry(0.02, 0.085, 6, 10);
    const cheekGeo = new THREE.SphereGeometry(0.068, 12, 10);
    const nostrilGeo = new THREE.SphereGeometry(0.011, 8, 6);

    this.eyes = []; this.eyelids = []; this.brows = [];
    for (const side of [-1, 1]) {
      const eyeHolder = new THREE.Group();
      eyeHolder.position.set(side * 0.175, 0.11, -0.015); eyeHolder.rotation.y = side * 0.27;
      const eyeBall = new THREE.Mesh(eyeGeo, eyeMat); eyeBall.scale.set(0.84, 1.08, 0.56);
      const c1 = new THREE.Mesh(catchBigGeo, whiteMat); c1.position.set(0.02, 0.032, 0.044);
      const c2 = new THREE.Mesh(catchSmallGeo, whiteMat); c2.position.set(-0.022, -0.026, 0.044);
      const lid = new THREE.Mesh(lidGeo, limbMat); lid.scale.set(0.88, 1.1, 0.64); lid.rotation.x = -1.15;
      eyeHolder.add(eyeBall, c1, c2, lid);
      this.faceGroup.add(eyeHolder); this.eyes.push(eyeHolder); this.eyelids.push(lid);

      const brow = new THREE.Mesh(browGeo, browMat);
      brow.position.set(side * 0.18, 0.245, -0.01); brow.rotation.set(0, side * 0.24, Math.PI / 2);
      const cheek = new THREE.Mesh(cheekGeo, cheekMat);
      cheek.position.set(side * 0.255, -0.02, -0.075); cheek.rotation.y = side * 0.44; cheek.scale.set(1.25, 0.72, 0.32);
      const nostril = new THREE.Mesh(nostrilGeo, browMat); nostril.position.set(side * 0.032, 0.015, 0.035);
      this.faceGroup.add(brow, cheek, nostril);
      this.brows.push({ mesh: brow, side, baseY: 0.245 });
    }

    // 3D mouth cavity: dark interior + pink tongue + upper teeth bar + mouthAnchor
    this.mouthGroup = new THREE.Group(); this.mouthGroup.position.set(0, -0.105, 0.022);
    this.faceGroup.add(this.mouthGroup);
    const cavity = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 14), mouthInnerMat); cavity.scale.set(1, 1, 0.42);
    const tongue = new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 10), tongueMat);
    tongue.position.set(0, -0.056, 0.014); tongue.scale.set(1.15, 0.48, 0.7);
    const teeth = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.088, 6, 8), toothMat);
    teeth.rotation.z = Math.PI / 2; teeth.position.set(0, 0.064, 0.026);
    this.mouthAnchor = new THREE.Object3D(); this.mouthAnchor.position.set(0, 0, 0.055);
    this.mouthGroup.add(cavity, tongue, teeth, this.mouthAnchor);

    // Articulated stubby arms + extendable index finger
    const armGeo = new THREE.CapsuleGeometry(0.09, 0.21, 8, 12);
    const pawGeo = new THREE.SphereGeometry(0.102, 12, 10);
    const fingerGeo = new THREE.CapsuleGeometry(0.03, 0.135, 6, 8);
    const buildArm = (side) => {
      const pivot = new THREE.Group(); pivot.position.set(side * 0.49, 1.02, 0.06);
      const upper = new THREE.Mesh(armGeo, limbMat); upper.position.set(0, -0.14, 0);
      const paw = new THREE.Mesh(pawGeo, limbMat); paw.position.set(0, -0.30, 0.015); paw.scale.set(0.95, 1, 1.05);
      const finger = new THREE.Mesh(fingerGeo, limbMat);
      finger.position.set(0, -0.405, 0.025); finger.scale.setScalar(0.001); finger.visible = false;
      pivot.add(upper, paw, finger); this.bodyPivot.add(pivot);
      return { pivot, finger, side, extend: 0 };
    };
    this.armNegX = buildArm(-1); this.armPosX = buildArm(1);

    // Stubby legs + flattened yellow feet grounded at y = 0
    const legGeo = new THREE.CapsuleGeometry(0.105, 0.16, 8, 12);
    const footGeo = new THREE.SphereGeometry(0.14, 14, 10);
    const buildLeg = (side) => {
      const pivot = new THREE.Group(); pivot.position.set(side * 0.23, 0.34, 0.01);
      const thigh = new THREE.Mesh(legGeo, limbMat); thigh.position.set(0, -0.12, 0);
      const foot = new THREE.Mesh(footGeo, limbMat);
      foot.position.set(0, -0.256, 0.065); foot.scale.set(1.05, 0.6, 1.55); // sole at y = 0.0
      pivot.add(thigh, foot); this.turnRoot.add(pivot);
      return pivot;
    };
    this.legNegX = buildLeg(-1); this.legPosX = buildLeg(1);
  }

  setFacingSide(side) {
    this.facingSide = side === 'right' ? 'right' : 'left';
  }

  setTargetWorldPos(vec3) {
    if (!vec3) return;
    this.targetWorldPos.set(vec3.x || 0, vec3.y || 0, vec3.z || 0);
    this.hasTargetPos = true;
  }

  setSwallowPulse(amount) {
    this.swallowPulse = clamp(Number(amount) || 0, 0, 1);
  }

  setState(stateName, options = {}) {
    this.state = stateName || 'idle';
    this.stateOptions = options || {};
    this.stateTime = 0;
    const nextSide = options && (options.side || options.facingSide);
    if (nextSide) this.setFacingSide(nextSide);
  }

  getMouthWorldPosition(out = new THREE.Vector3()) {
    this.group.updateWorldMatrix(true, true);
    return this.mouthAnchor.getWorldPosition(out);
  }

  update(dt, stateElapsed) {
    const safeDt = clamp(Number(dt) || 0, 0, 0.05);
    this.totalTime += safeDt;
    this.stateTime += safeDt;
    const t = typeof stateElapsed === 'number' && Number.isFinite(stateElapsed) ? stateElapsed : this.stateTime;
    const dir = this.facingSide === 'left' ? 1 : -1;
    const k = 1 - Math.exp(-13 * safeDt);
    this._pulseSmooth = lerp(this._pulseSmooth, this.swallowPulse, 1 - Math.exp(-15 * safeDt));

    const blinkCycle = this.totalTime % 3.4;
    const blinkAmt = blinkCycle > 3.24 ? Math.sin(((blinkCycle - 3.24) / 0.16) * Math.PI) : 0;

    let bodyY = 0, bodyRx = 0, bodyRy = 0, bodyRz = 0;
    let sx = 1, sy = 1, sz = 1.04;
    let armPosRx = -0.12, armPosRz = 0.24, armNegRx = -0.12, armNegRz = -0.24;
    let fingerPos = 0, fingerNeg = 0, legPosRx = 0, legNegRx = 0;
    let legPosY = 0.34, legNegY = 0.34;
    let tailRy = Math.sin(this.totalTime * 4.5) * 0.22;
    let mouthW = 0.82, mouthH = 0.26, eyeScale = 1.0;
    let lidRx = -1.15 + blinkAmt * 1.9, browLift = 0, browTilt = 0;

    switch (this.state) {
      case 'walk_in': {
        const w = t * 9.0, step = Math.sin(w);
        bodyY = Math.abs(step) * 0.075;
        bodyRy = dir * 0.2;
        bodyRz = step * 0.085;
        bodyRx = 0.06;
        legPosRx = step * 0.56;
        legNegRx = -step * 0.56;
        armPosRx = -0.82 + Math.cos(w) * 0.08;
        armNegRx = -0.82 - Math.cos(w) * 0.08;
        armPosRz = -0.42 + Math.sin(w) * 0.06;
        armNegRz = 0.42 + Math.sin(w) * 0.06;
        mouthW = 0.96; mouthH = 0.34; tailRy = step * 0.42;
        break;
      }
      case 'laugh_intro':
      case 'laugh_outro': {
        const outro = this.state === 'laugh_outro';
        const freq = outro ? 14.5 : 13.0;
        const bounce = Math.abs(Math.sin(t * freq));
        bodyY = bounce * (outro ? 0.11 : 0.085);
        bodyRx = -(outro ? 0.26 : 0.21) - bounce * 0.08;
        bodyRz = Math.sin(t * (freq * 0.5)) * 0.06;
        sx = 1.05 - bounce * 0.05; sy = 0.95 + bounce * 0.08; sz = 1.09 - bounce * 0.04;
        armPosRx = -0.35; armNegRx = -0.35;
        armPosRz = (outro ? 0.88 : 0.66) + bounce * 0.28;
        armNegRz = -armPosRz;
        legPosRx = -bounce * 0.14; legNegRx = -bounce * 0.14;
        mouthW = 1.38; mouthH = 1.02 + bounce * 0.28;
        lidRx = 0.32; browLift = 0.032; tailRy = Math.sin(t * freq) * 0.5;
        break;
      }
      case 'point_and_ask': {
        const bob = Math.sin(t * 4.2);
        bodyY = bob * 0.025; bodyRy = dir * 0.34; bodyRz = -dir * 0.07;
        const tilt = this.hasTargetPos
          ? clamp((this.targetWorldPos.y - this.group.position.y - 1.0) * 0.2, -0.25, 0.35)
          : 0;
        if (dir > 0) {
          armPosRz = 1.48 + tilt + bob * 0.05; armPosRx = -0.22; fingerPos = 1;
          armNegRz = -0.26; armNegRx = -0.32;
        } else {
          armNegRz = -1.48 - tilt - bob * 0.05; armNegRx = -0.22; fingerNeg = 1;
          armPosRz = 0.26; armPosRx = -0.32;
        }
        eyeScale = 1.08; lidRx = -1.25 + blinkAmt * 1.9; browLift = 0.042;
        mouthW = 0.62; mouthH = 0.74 + bob * 0.05;
        break;
      }
      case 'eat_swallow': {
        const gulp = Math.sin(t * 11.0);
        bodyY = Math.abs(gulp) * 0.04; bodyRy = dir * 0.46; bodyRx = 0.18; bodyRz = -dir * 0.12;
        armPosRx = -1.02 + gulp * 0.16; armNegRx = -1.02 - gulp * 0.16;
        armPosRz = 0.28; armNegRz = -0.28;
        mouthW = 1.65; mouthH = 1.78 + gulp * 0.12;
        eyeScale = 1.06; lidRx = -1.2; browLift = 0.036;
        break;
      }
      case 'chew_burp': {
        if (t < 1.48) {
          const chew = 0.5 + 0.5 * Math.sin(t * 16.0);
          bodyY = chew * 0.03;
          sx = 1.06 - chew * 0.06; sy = 0.96 + chew * 0.06; sz = 1.12 - chew * 0.05;
          armPosRx = -0.84 + chew * 0.08; armNegRx = -0.84 + (1 - chew) * 0.08;
          armPosRz = -0.46; armNegRz = 0.46;
          mouthW = 1.04 + chew * 0.22; mouthH = 0.28 + chew * 0.48; lidRx = 0.26;
        } else {
          const bt = t - 1.48;
          const b = Math.max(0, Math.exp(-bt * 2.1) * Math.sin(Math.min(bt * 7.2, Math.PI)));
          bodyY = b * 0.065; bodyRx = -0.24 * b;
          sx = 1.0 + b * 0.09; sy = 1.0 + b * 0.05; sz = 1.04 + b * 0.11;
          armPosRx = -0.45; armNegRx = -0.45;
          armPosRz = 0.42 + b * 0.55; armNegRz = -armPosRz;
          mouthW = 0.94; mouthH = 0.34 + b * 1.05; browLift = b * 0.05; lidRx = -1.1;
        }
        break;
      }
      case 'run_away': {
        const runDir =
          typeof this.stateOptions?.travelDir === 'number' && this.stateOptions.travelDir !== 0
            ? (this.stateOptions.travelDir > 0 ? 1 : -1)
            : dir;
        const ramp = clamp(t / 0.18, 0, 1);
        const w = (t - 0.055) * (Math.PI / 0.22);
        const stride = Math.sin(w);
        const liftPos = Math.max(0, Math.cos(w));
        const liftNeg = Math.max(0, -Math.cos(w));
        bodyY = Math.abs(stride) * 0.095 * ramp;
        bodyRy = runDir * 1.24;
        bodyRx = 0.22 * ramp;
        bodyRz = stride * 0.075 * ramp;
        legPosRx = stride * 0.92 * ramp;
        legNegRx = -stride * 0.92 * ramp;
        legPosY = 0.34 + liftPos * 0.055 * ramp;
        legNegY = 0.34 + liftNeg * 0.055 * ramp;
        armPosRx = -stride * 0.95 * ramp - 0.15;
        armNegRx = stride * 0.95 * ramp - 0.15;
        armPosRz = 0.36; armNegRz = -0.36;
        mouthW = 1.22; mouthH = 0.86; eyeScale = 1.06; tailRy = stride * 0.55 * ramp;
        break;
      }
      case 'cancel_retreat': {
        const moveDir = this.travelDir >= 0 ? 1 : -1;
        const step = Math.sin((t - 0.13) * (Math.PI / 0.52));
        bodyY = Math.abs(step) * 0.032; bodyRy = moveDir * 1.18; bodyRx = 0.14;
        legPosRx = step * 0.44; legNegRx = -step * 0.44;
        legPosY = Math.max(0, step) * 0.055; legNegY = Math.max(0, -step) * 0.055;
        armPosRx = -step * 0.26 + 0.06; armNegRx = step * 0.26 + 0.06;
        armPosRz = 0.12; armNegRz = -0.12;
        mouthW = 0.54; mouthH = 0.2; browLift = -0.026; browTilt = 0.32; lidRx = 0.12; tailRy = step * 0.15;
        break;
      }
      case 'file_locked': {
        const shake = Math.exp(-t * 1.55) * Math.sin(t * 26.0);
        const jitter = Math.sin(t * 22.0) * 0.08;
        bodyRy = shake * 0.44; bodyRz = shake * 0.12; bodyRx = -0.05;
        armPosRx = -0.96 + jitter; armNegRx = -0.96 - jitter;
        armPosRz = 1.12; armNegRz = -1.12;
        mouthW = 1.18; mouthH = 0.22; browLift = -0.02; browTilt = -0.34; lidRx = 0.36;
        break;
      }
      default: {
        const breathe = Math.sin(this.totalTime * 2.6);
        bodyY = breathe * 0.014; bodyRz = Math.sin(this.totalTime * 1.3) * 0.025;
        sx = 1 + breathe * 0.018; sy = 1 - breathe * 0.015; sz = 1.04 + breathe * 0.02;
        armPosRz = 0.24 + breathe * 0.03; armNegRz = -0.24 - breathe * 0.03;
        break;
      }
    }

    // Apply swallow belly puff on top of active state
    const p = this._pulseSmooth;
    sx += p * 0.16; sy -= p * 0.04; sz += p * 0.22;

    // Smoothly blend rig transforms (turnRoot rotates & hops body+legs together)
    const isLocked = this.state === 'file_locked';
    const isRunning = this.state === 'run_away';
    const kHop = isRunning ? 1 - Math.exp(-22 * safeDt) : k;
    const kLimb = isRunning ? 1 - Math.exp(-28 * safeDt) : k;
    this.turnRoot.position.y = lerp(this.turnRoot.position.y, bodyY, kHop);
    this.turnRoot.rotation.y = lerp(this.turnRoot.rotation.y, isLocked ? 0 : bodyRy, k);
    this.bodyPivot.rotation.x = lerp(this.bodyPivot.rotation.x, bodyRx, k);
    this.bodyPivot.rotation.y = lerp(this.bodyPivot.rotation.y, isLocked ? bodyRy : 0, k);
    this.bodyPivot.rotation.z = lerp(this.bodyPivot.rotation.z, bodyRz, k);

    this.torsoMesh.scale.set(
      lerp(this.torsoMesh.scale.x, sx, k),
      lerp(this.torsoMesh.scale.y, sy, k),
      lerp(this.torsoMesh.scale.z, sz, k)
    );
    this.faceGroup.position.z = this.faceBaseZ + (this.torsoMesh.scale.z - 1.04) * 0.47;

    this.armPosX.pivot.rotation.x = lerp(this.armPosX.pivot.rotation.x, armPosRx, kLimb);
    this.armPosX.pivot.rotation.z = lerp(this.armPosX.pivot.rotation.z, armPosRz, k);
    this.armNegX.pivot.rotation.x = lerp(this.armNegX.pivot.rotation.x, armNegRx, kLimb);
    this.armNegX.pivot.rotation.z = lerp(this.armNegX.pivot.rotation.z, armNegRz, k);

    for (const [arm, targetExt] of [[this.armPosX, fingerPos], [this.armNegX, fingerNeg]]) {
      arm.extend = lerp(arm.extend, targetExt, k);
      arm.finger.visible = arm.extend > 0.04;
      arm.finger.scale.setScalar(Math.max(0.001, arm.extend));
    }

    this.legPosX.rotation.x = lerp(this.legPosX.rotation.x, legPosRx, kLimb);
    this.legNegX.rotation.x = lerp(this.legNegX.rotation.x, legNegRx, kLimb);
    this.legPosX.position.y = lerp(this.legPosX.position.y, legPosY, kLimb);
    this.legNegX.position.y = lerp(this.legNegX.position.y, legNegY, kLimb);
    this.tailPivot.rotation.y = lerp(this.tailPivot.rotation.y, tailRy, k);
    this.mouthGroup.scale.set(lerp(this.mouthGroup.scale.x, mouthW, k), lerp(this.mouthGroup.scale.y, mouthH, k), 1);

    for (let i = 0; i < 2; i++) {
      this.eyes[i].scale.setScalar(lerp(this.eyes[i].scale.x, eyeScale, k));
      this.eyelids[i].rotation.x = lerp(this.eyelids[i].rotation.x, lidRx, k);
      const b = this.brows[i];
      b.mesh.position.y = lerp(b.mesh.position.y, b.baseY + browLift, k);
      b.mesh.rotation.z = lerp(b.mesh.rotation.z, Math.PI / 2 - b.side * browTilt, k);
    }

    const shadowScale = clamp(1.0 + p * 0.14 - this.turnRoot.position.y * 0.7, 0.72, 1.25);
    this.shadowMesh.scale.setScalar(shadowScale * (this.height / 2.0));
  }

  dispose() {
    const geos = new Set();
    const mats = new Set();
    const texs = new Set(this._textures);
    this.group.traverse((obj) => {
      if (obj.geometry) geos.add(obj.geometry);
      if (obj.material) {
        for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          mats.add(m);
          if (m.map) texs.add(m.map);
          if (m.alphaMap) texs.add(m.alphaMap);
        }
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
    this._textures.length = 0;
  }
}

export default NaiwaCharacter;
