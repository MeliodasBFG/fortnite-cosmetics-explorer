import * as THREE from 'three';

export interface PickaxeGeometryInfo {
  /** Local-space point at the tip/head of the blade for VFX trail outer edge */
  bladeTipLocal: THREE.Vector3;
  /** Local-space point midway down the blade for VFX trail inner edge */
  bladeMidLocal: THREE.Vector3;
  /** True when the weapon's cutting edge / head is oriented along local X instead of local Z */
  edgeAlongX: boolean;
  /** True when the mesh geometry or name indicates a sword / katana / blade */
  isSwordLike: boolean;
  /** Primary VFX accent color extracted from emissive/blade materials */
  primaryColor: THREE.Color;
  /** Secondary bright core color for slash highlights and sparks */
  secondaryColor: THREE.Color;
}

const SWORD_NAME_RE =
  /sword|katana|blade|saber|sabre|claymore|rapier|scimitar|cutlass|machete|dagger|espada|sable|filo|hoja|broadsword|longsword|wakizashi|odachi/i;

/**
 * Analyzes a loaded 3D pickaxe/sword mesh to determine:
 * 1. Exact blade tip & mid-blade local anchor points for the 3D slash trail VFX.
 * 2. Whether the cutting edge / pickaxe head points along local X vs local Z so
 *    swords & axes ALWAYS strike with their sharp edge instead of their flat face.
 * 3. Dominant emissive/material accent color for authentic swing trail & impact sparks.
 */
export function analyzePickaxeGeometry(
  root: THREE.Object3D,
  cosmeticName?: string
): PickaxeGeometryInfo {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();

  const fullBox = new THREE.Box3();
  const v = new THREE.Vector3();

  // First pass: full bounding box in root-local coordinates
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const geom = mesh.geometry;
    if (!geom) return;
    const pos = geom.getAttribute('position');
    if (!pos) return;
    const toLocal = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 1200));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
        fullBox.expandByPoint(v);
      }
    }
  });

  if (fullBox.isEmpty()) {
    fullBox.set(new THREE.Vector3(-0.08, 0, -0.08), new THREE.Vector3(0.08, 1.1, 0.08));
  }

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  fullBox.getSize(size);
  fullBox.getCenter(center);

  // Determine the longest shaft axis (usually Y in normalized Fortnite models)
  const yCut = fullBox.min.y + size.y * 0.42;
  const upperBox = new THREE.Box3();

  // Second pass: measure upper 58% (blade / pickaxe head, ignoring handle/hilt)
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const geom = mesh.geometry;
    if (!geom) return;
    const pos = geom.getAttribute('position');
    if (!pos) return;
    const toLocal = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 1500));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && v.y >= yCut) {
        upperBox.expandByPoint(v);
      }
    }
  });

  const headSize = new THREE.Vector3();
  const headCenter = new THREE.Vector3();
  if (!upperBox.isEmpty()) {
    upperBox.getSize(headSize);
    upperBox.getCenter(headCenter);
  } else {
    headSize.copy(size);
    headCenter.copy(center);
  }

  // Wide horizontal axis of the upper blade/head = cutting-edge axis!
  // Thin horizontal axis = flat face of the blade!
  // If headSize.x > headSize.z * 1.32, the cutting edge faces ±X while the flat face faces ±Z.
  const edgeAlongX = headSize.x > headSize.z * 1.32;

  const horizMax = Math.max(headSize.x, headSize.z, 0.001);
  const horizMin = Math.max(Math.min(headSize.x, headSize.z), 0.001);
  const flatRatio = horizMax / horizMin;
  const isSlenderBlade =
    size.y > horizMax * 2.1 && flatRatio >= 2.0 && horizMax <= size.y * 0.42;
  const isSwordLike =
    Boolean(cosmeticName && SWORD_NAME_RE.test(cosmeticName)) || isSlenderBlade;

  // Compute blade tip and mid-blade points along the leading edge
  const tipY = fullBox.max.y - size.y * 0.03;
  const midY = fullBox.min.y + size.y * 0.56;
  const edgeOffset = Math.min(horizMax * 0.35, 0.14);

  const bladeTipLocal = new THREE.Vector3(
    headCenter.x + (edgeAlongX ? edgeOffset : 0),
    tipY,
    headCenter.z + (edgeAlongX ? 0 : edgeOffset)
  );
  const bladeMidLocal = new THREE.Vector3(
    headCenter.x + (edgeAlongX ? edgeOffset * 0.5 : 0),
    midY,
    headCenter.z + (edgeAlongX ? 0 : edgeOffset * 0.5)
  );

  // Extract dominant emissive or saturated accent color from weapon materials
  const primaryColor = extractPickaxeAccentColor(root);
  const secondaryColor = primaryColor.clone().lerp(new THREE.Color('#ffffff'), 0.62);

  return {
    bladeTipLocal,
    bladeMidLocal,
    edgeAlongX,
    isSwordLike,
    primaryColor,
    secondaryColor,
  };
}

function extractPickaxeAccentColor(root: THREE.Object3D): THREE.Color {
  let bestEmissive: { color: THREE.Color; score: number } | null = null;
  let bestAlbedo: { color: THREE.Color; score: number } | null = null;
  const hsl = { h: 0, s: 0, l: 0 };

  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mats = Array.isArray((obj as THREE.Mesh).material)
      ? ((obj as THREE.Mesh).material as THREE.Material[])
      : [(obj as THREE.Mesh).material as THREE.Material];

    for (const mat of mats) {
      if (!mat) continue;
      const std = mat as THREE.MeshStandardMaterial;
      if (std.emissive && std.emissive.isColor) {
        const em = std.emissive.clone();
        em.getHSL(hsl);
        const lum = em.r * 0.3 + em.g * 0.59 + em.b * 0.11;
        const intensity = typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 1;
        const score = lum * intensity * (0.4 + hsl.s);
        if (lum > 0.08 && (!bestEmissive || score > bestEmissive.score)) {
          bestEmissive = { color: em, score };
        }
      }
      if (std.color && std.color.isColor) {
        const col = std.color.clone();
        col.getHSL(hsl);
        const score = hsl.s * (1 - Math.abs(hsl.l - 0.52));
        if (hsl.s > 0.28 && hsl.l > 0.18 && hsl.l < 0.88 && (!bestAlbedo || score > bestAlbedo.score)) {
          bestAlbedo = { color: col, score };
        }
      }
    }
  });

  if (bestEmissive) {
    const c = (bestEmissive as { color: THREE.Color }).color;
    c.getHSL(hsl);
    return new THREE.Color().setHSL(hsl.h, Math.max(hsl.s, 0.72), Math.max(hsl.l, 0.56));
  }
  if (bestAlbedo) {
    const c = (bestAlbedo as { color: THREE.Color }).color;
    c.getHSL(hsl);
    return new THREE.Color().setHSL(hsl.h, Math.max(hsl.s, 0.75), 0.58);
  }
  // Crisp Fortnite kinetic cyan-blue default for metallic/steel blades
  return new THREE.Color('#38bdf8');
}

interface SparkParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

const MAX_TRAIL_SAMPLES = 26;
const SPARK_COUNT = 28;

/**
 * Real-time Three.js Pickaxe Swing VFX Controller:
 * - Sweeping additive 3D slash ribbon tracking the real world-space blade tip & mid-blade.
 * - Impact spark burst + expanding shockwave ring + brief flash light at the strike apex.
 */
export class PickaxeSwingVfxController {
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();

  // Dynamic slash trail ribbon
  private readonly trailGeom: THREE.BufferGeometry;
  private readonly trailMat: THREE.MeshBasicMaterial;
  private readonly trailMesh: THREE.Mesh;
  private readonly trailPositions: Float32Array;
  private readonly trailColors: Float32Array;
  private readonly samples: Array<{ tip: THREE.Vector3; mid: THREE.Vector3; age: number }> = [];

  // Impact spark burst
  private readonly sparkGeom: THREE.BufferGeometry;
  private readonly sparkMat: THREE.PointsMaterial;
  private readonly sparkPoints: THREE.Points;
  private readonly sparkPositions: Float32Array;
  private readonly sparks: SparkParticle[] = [];

  // Impact shockwave ring & flash light
  private readonly ringMesh: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly flashLight: THREE.PointLight;

  private active = false;
  private elapsed = 0;
  private swingDuration = 0.58;
  private impactTriggered = false;
  private impactElapsed = 0;
  private targetObject: THREE.Object3D | null = null;
  private geomInfo: PickaxeGeometryInfo | null = null;

  private readonly tmpTip = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = 'PickaxeSwingVfxGroup';
    this.group.visible = false;

    // 1. Slash ribbon mesh (triangle strip expanded as indexed triangles)
    const maxVerts = MAX_TRAIL_SAMPLES * 2;
    this.trailPositions = new Float32Array(maxVerts * 3);
    this.trailColors = new Float32Array(maxVerts * 3);
    const indices: number[] = [];
    for (let i = 0; i < MAX_TRAIL_SAMPLES - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    this.trailGeom = new THREE.BufferGeometry();
    this.trailGeom.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailGeom.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    this.trailGeom.setIndex(indices);
    this.trailGeom.setDrawRange(0, 0);

    this.trailMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.trailMesh = new THREE.Mesh(this.trailGeom, this.trailMat);
    this.trailMesh.frustumCulled = false;
    this.group.add(this.trailMesh);

    // 2. Radial impact spark particles
    this.sparkPositions = new Float32Array(SPARK_COUNT * 3);
    this.sparkGeom = new THREE.BufferGeometry();
    this.sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkMat = new THREE.PointsMaterial({
      color: '#ffffff',
      size: 0.055,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.sparkPoints = new THREE.Points(this.sparkGeom, this.sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.group.add(this.sparkPoints);

    // 3. Expanding impact shockwave ring
    const ringGeom = new THREE.RingGeometry(0.06, 0.12, 24);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ringMesh = new THREE.Mesh(ringGeom, this.ringMat);
    this.ringMesh.visible = false;
    this.group.add(this.ringMesh);

    // 4. Brief dynamic impact flash light
    this.flashLight = new THREE.PointLight('#38bdf8', 0, 3.2);
    this.group.add(this.flashLight);

    this.scene.add(this.group);
  }

  trigger(
    targetObject: THREE.Object3D,
    geomInfo: PickaxeGeometryInfo,
    swingDurationSec = 0.58
  ): void {
    this.targetObject = targetObject;
    this.geomInfo = geomInfo;
    this.swingDuration = Math.max(0.35, swingDurationSec);
    this.elapsed = 0;
    this.impactElapsed = 0;
    this.impactTriggered = false;
    this.active = true;
    this.samples.length = 0;
    this.sparks.length = 0;

    this.sparkMat.color.copy(geomInfo.secondaryColor);
    this.ringMat.color.copy(geomInfo.primaryColor);
    this.flashLight.color.copy(geomInfo.primaryColor);
    this.flashLight.intensity = 0;
    this.ringMesh.visible = false;
    this.trailGeom.setDrawRange(0, 0);
    this.group.visible = true;
  }

  stop(): void {
    this.active = false;
    this.group.visible = false;
    this.samples.length = 0;
    this.sparks.length = 0;
    this.flashLight.intensity = 0;
    this.ringMesh.visible = false;
    this.trailGeom.setDrawRange(0, 0);
  }

  update(dt: number): void {
    if (!this.active || !this.targetObject || !this.geomInfo) return;

    this.elapsed += dt;
    const p = this.elapsed / this.swingDuration;

    // Sample world-space blade tip & mid-blade during active slash window
    this.targetObject.updateMatrixWorld(true);
    this.tmpTip.copy(this.geomInfo.bladeTipLocal).applyMatrix4(this.targetObject.matrixWorld);
    this.tmpMid.copy(this.geomInfo.bladeMidLocal).applyMatrix4(this.targetObject.matrixWorld);

    if (p >= 0.14 && p <= 0.68) {
      this.samples.unshift({
        tip: this.tmpTip.clone(),
        mid: this.tmpMid.clone(),
        age: 0,
      });
      if (this.samples.length > MAX_TRAIL_SAMPLES) {
        this.samples.pop();
      }
    }

    // Age & prune ribbon samples
    const maxSampleAge = 0.24;
    for (let i = this.samples.length - 1; i >= 0; i--) {
      this.samples[i].age += dt;
      if (this.samples[i].age > maxSampleAge) {
        this.samples.splice(i, 1);
      }
    }

    // Rebuild slash trail ribbon geometry
    const count = this.samples.length;
    if (count >= 2) {
      const c1 = this.geomInfo.primaryColor;
      const c2 = this.geomInfo.secondaryColor;
      for (let i = 0; i < count; i++) {
        const s = this.samples[i];
        const lifeT = Math.max(0, 1 - s.age / maxSampleAge);
        const tailT = Math.max(0, 1 - i / Math.max(1, count - 1));
        const glow = lifeT * lifeT * tailT;

        const baseIdx = i * 6;
        this.trailPositions[baseIdx] = s.tip.x;
        this.trailPositions[baseIdx + 1] = s.tip.y;
        this.trailPositions[baseIdx + 2] = s.tip.z;
        this.trailPositions[baseIdx + 3] = s.mid.x;
        this.trailPositions[baseIdx + 4] = s.mid.y;
        this.trailPositions[baseIdx + 5] = s.mid.z;

        // Bright white-tinted outer cutting edge, rich accent color inner edge
        this.trailColors[baseIdx] = c2.r * glow;
        this.trailColors[baseIdx + 1] = c2.g * glow;
        this.trailColors[baseIdx + 2] = c2.b * glow;
        this.trailColors[baseIdx + 3] = c1.r * glow * 0.45;
        this.trailColors[baseIdx + 4] = c1.g * glow * 0.45;
        this.trailColors[baseIdx + 5] = c1.b * glow * 0.45;
      }
      this.trailGeom.attributes.position.needsUpdate = true;
      this.trailGeom.attributes.color.needsUpdate = true;
      this.trailGeom.setDrawRange(0, (count - 1) * 6);
    } else {
      this.trailGeom.setDrawRange(0, 0);
    }

    // Trigger impact spark burst & shockwave ring right at the strike apex
    if (!this.impactTriggered && p >= 0.42) {
      this.impactTriggered = true;
      this.impactElapsed = 0;
      this.sparks.length = 0;

      for (let i = 0; i < SPARK_COUNT; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi = (Math.random() - 0.35) * Math.PI;
        const speed = 1.1 + Math.random() * 2.4;
        this.sparks.push({
          pos: this.tmpTip.clone(),
          vel: new THREE.Vector3(
            Math.cos(theta) * Math.cos(phi) * speed,
            Math.sin(phi) * speed + 0.65,
            Math.sin(theta) * Math.cos(phi) * speed
          ),
          life: 0,
          maxLife: 0.26 + Math.random() * 0.22,
        });
      }

      this.ringMesh.position.copy(this.tmpTip);
      this.ringMesh.scale.setScalar(0.5);
      this.ringMesh.visible = true;
      this.flashLight.position.copy(this.tmpTip);
      this.flashLight.intensity = 4.2;
    }

    // Update impact sparks, shockwave ring & light flash
    if (this.impactTriggered) {
      this.impactElapsed += dt;
      let maxAlpha = 0;
      for (let i = 0; i < SPARK_COUNT; i++) {
        const sp = this.sparks[i];
        if (!sp) continue;
        sp.life += dt;
        sp.vel.y -= 4.8 * dt;
        sp.pos.addScaledVector(sp.vel, dt);
        const a = Math.max(0, 1 - sp.life / sp.maxLife);
        if (a > maxAlpha) maxAlpha = a;
        this.sparkPositions[i * 3] = sp.pos.x;
        this.sparkPositions[i * 3 + 1] = sp.pos.y;
        this.sparkPositions[i * 3 + 2] = sp.pos.z;
      }
      this.sparkGeom.attributes.position.needsUpdate = true;
      this.sparkMat.opacity = maxAlpha * 0.95;

      const ringT = Math.min(1, this.impactElapsed / 0.28);
      if (ringT < 1) {
        const scale = 0.6 + ringT * 3.1;
        this.ringMesh.scale.setScalar(scale);
        this.ringMat.opacity = (1 - ringT) * 0.72;
        this.ringMesh.rotation.z += dt * 4;
      } else {
        this.ringMesh.visible = false;
      }

      const lightT = Math.min(1, this.impactElapsed / 0.18);
      this.flashLight.intensity = (1 - lightT) * 4.2;
    }

    // Clean stop once both slash trail and impact sparks have finished
    if (this.elapsed > this.swingDuration + 0.42 && this.samples.length === 0) {
      this.stop();
    }
  }

  dispose(): void {
    this.stop();
    this.scene.remove(this.group);
    this.trailGeom.dispose();
    this.trailMat.dispose();
    this.sparkGeom.dispose();
    this.sparkMat.dispose();
    this.ringMesh.geometry.dispose();
    this.ringMat.dispose();
  }
}
