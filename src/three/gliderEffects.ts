import * as THREE from 'three';

export type GliderVfxArchetype =
  | 'fire'
  | 'lightning'
  | 'ice'
  | 'water'
  | 'magic'
  | 'hologram'
  | 'confetti'
  | 'smoke'
  | 'energy'
  | 'wind';

export interface GliderEffectEntry {
  socket?: string;
  socketExists?: boolean;
  effectName?: string;
  activation?: 'deploy' | 'glide' | 'always' | string;
  archetype?: GliderVfxArchetype | string;
  color?: string | null;
  offset?: [number, number, number];
  scale?: number;
}

export interface GliderEffectsMetadata {
  version: number;
  gliderType?: string;
  archetype?: GliderVfxArchetype | string;
  effects: GliderEffectEntry[];
}

export function extractGliderEffectsMetadata(
  root: THREE.Object3D | null | undefined
): GliderEffectsMetadata | null {
  if (!root) return null;
  if (root.userData?.gliderEffects && typeof root.userData.gliderEffects === 'object') {
    return root.userData.gliderEffects as GliderEffectsMetadata;
  }
  for (const child of root.children) {
    if (child.userData?.gliderEffects && typeof child.userData.gliderEffects === 'object') {
      return child.userData.gliderEffects as GliderEffectsMetadata;
    }
  }
  return null;
}

const ARCHETYPE_PALETTES: Record<GliderVfxArchetype, [string, string]> = {
  fire: ['#ff6b1a', '#ffd166'],
  lightning: ['#4cc9f0', '#e0f7ff'],
  ice: ['#72efdd', '#e0fbfc'],
  water: ['#00bbf9', '#90e0ef'],
  magic: ['#c77dff', '#ff99c8'],
  hologram: ['#00f5d4', '#ff2a85'],
  confetti: ['#ff70a6', '#ffd670'],
  smoke: ['#94a3b8', '#e2e8f0'],
  energy: ['#38bdf8', '#a855f7'],
  wind: ['#bae6fd', '#f0f9ff'],
};

function createSoftGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.32, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function extractDominantGliderColors(
  root: THREE.Object3D,
  meta: GliderEffectsMetadata | null,
  archetype: GliderVfxArchetype
): { primary: THREE.Color; secondary: THREE.Color } {
  // 1. Prefer genuine Niagara/Cascade extracted color from TrailEffectDefinitions
  if (meta?.effects) {
    for (const ef of meta.effects) {
      if (ef.color && /^#[0-9a-f]{6}$/i.test(ef.color)) {
        const primary = new THREE.Color(ef.color);
        const secondary = primary.clone().lerp(new THREE.Color('#ffffff'), 0.45);
        return { primary, secondary };
      }
    }
  }

  // 2. Next inspect glider's own emissive materials (e.g. glowing engines, wings, runes)
  const bestColor = new THREE.Color();
  let bestScore = 0;
  const hsl = { h: 0, s: 0, l: 0 };

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      if (std.emissive) {
        std.emissive.getHSL(hsl);
        const score = hsl.s * 2.0 + hsl.l * 1.4;
        if (hsl.l > 0.12 && score > bestScore) {
          bestScore = score;
          bestColor.copy(std.emissive);
        }
      }
    }
  });

  if (bestScore > 0.45) {
    return {
      primary: bestColor.clone(),
      secondary: bestColor.clone().lerp(new THREE.Color('#ffffff'), 0.5),
    };
  }

  // 3. Fallback to authentic archetype palette
  const [pHex, sHex] = ARCHETYPE_PALETTES[archetype] ?? ARCHETYPE_PALETTES.wind;
  return {
    primary: new THREE.Color(pHex),
    secondary: new THREE.Color(sHex),
  };
}

interface BurstParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
}

interface TrailParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  emitterIdx: number;
}

/**
 * Renders genuine Fortnite-style Glider Deploy & Gliding VFX:
 * 1. Expanding deploy shockwave ring + energy flash when the glider opens.
 * 2. Archetype-matched radial burst particles (sparks, embers, lightning, ice, magic, petals, wind).
 * 3. Continuous wingtip / thruster gliding trails attached to TrailEffectDefinitions sockets
 *    (or auto-detected wingtips & rear thrusters from the glider mesh geometry).
 */
export class GliderEffectsController {
  private readonly scene: THREE.Object3D;
  private readonly group: THREE.Group;
  private readonly spriteTex: THREE.CanvasTexture;

  private gliderRoot: THREE.Object3D | null = null;
  private emitterNodes: Array<{ node: THREE.Object3D; localOffset: THREE.Vector3 }> = [];
  private centerLocal = new THREE.Vector3(0, 0.9, 0);
  private wingSpan = 1.4;
  private primaryColor = new THREE.Color('#38bdf8');
  private secondaryColor = new THREE.Color('#e0f2fe');
  private archetype: GliderVfxArchetype = 'wind';

  // Deploy shockwave ring + core glow
  private readonly ringMesh: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly flashMesh: THREE.Mesh;
  private readonly flashMat: THREE.MeshBasicMaterial;

  // Deploy burst particle system
  private readonly burstCount = 64;
  private readonly burstParticles: BurstParticle[] = [];
  private readonly burstPositions: Float32Array;
  private readonly burstColors: Float32Array;
  private readonly burstGeom: THREE.BufferGeometry;
  private readonly burstMat: THREE.PointsMaterial;
  private readonly burstPoints: THREE.Points;

  // Continuous gliding trail particle system
  private readonly trailCount = 96;
  private readonly trailParticles: TrailParticle[] = [];
  private readonly trailPositions: Float32Array;
  private readonly trailColors: Float32Array;
  private readonly trailGeom: THREE.BufferGeometry;
  private readonly trailMat: THREE.PointsMaterial;
  private readonly trailPoints: THREE.Points;

  private deployTimer = 0;
  private deployDuration = 1.1;
  private glidingActive = false;
  private spawnAccum = 0;

  private readonly tmpWorld = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Object3D) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'GliderEffectsGroup';
    this.scene.add(this.group);

    this.spriteTex = createSoftGlowSpriteTexture();

    // 1. Deploy shockwave ring
    const ringGeom = new THREE.RingGeometry(0.45, 0.56, 48);
    ringGeom.rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: this.primaryColor,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ringMesh = new THREE.Mesh(ringGeom, this.ringMat);
    this.ringMesh.visible = false;
    this.group.add(this.ringMesh);

    // 2. Deploy core energy flash
    const flashGeom = new THREE.SphereGeometry(0.32, 16, 12);
    this.flashMat = new THREE.MeshBasicMaterial({
      color: this.secondaryColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.Mesh(flashGeom, this.flashMat);
    this.flashMesh.visible = false;
    this.group.add(this.flashMesh);

    // 3. Burst particles
    this.burstPositions = new Float32Array(this.burstCount * 3);
    this.burstColors = new Float32Array(this.burstCount * 3);
    for (let i = 0; i < this.burstCount; i++) {
      this.burstParticles.push({
        pos: new THREE.Vector3(0, -100, 0),
        vel: new THREE.Vector3(),
        age: 99,
        life: 1,
      });
      this.burstPositions[i * 3 + 1] = -100;
    }
    this.burstGeom = new THREE.BufferGeometry();
    this.burstGeom.setAttribute('position', new THREE.BufferAttribute(this.burstPositions, 3));
    this.burstGeom.setAttribute('color', new THREE.BufferAttribute(this.burstColors, 3));
    this.burstMat = new THREE.PointsMaterial({
      size: 0.14,
      map: this.spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.burstPoints = new THREE.Points(this.burstGeom, this.burstMat);
    this.burstPoints.frustumCulled = false;
    this.group.add(this.burstPoints);

    // 4. Continuous gliding trail particles
    this.trailPositions = new Float32Array(this.trailCount * 3);
    this.trailColors = new Float32Array(this.trailCount * 3);
    for (let i = 0; i < this.trailCount; i++) {
      this.trailParticles.push({
        pos: new THREE.Vector3(0, -100, 0),
        vel: new THREE.Vector3(),
        age: 99,
        life: 1,
        emitterIdx: 0,
      });
      this.trailPositions[i * 3 + 1] = -100;
    }
    this.trailGeom = new THREE.BufferGeometry();
    this.trailGeom.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailGeom.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    this.trailMat = new THREE.PointsMaterial({
      size: 0.11,
      map: this.spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.trailPoints = new THREE.Points(this.trailGeom, this.trailMat);
    this.trailPoints.frustumCulled = false;
    this.group.add(this.trailPoints);
  }

  public attachToGlider(
    root: THREE.Object3D | null,
    meta: GliderEffectsMetadata | null,
    cosmeticName?: string
  ): void {
    this.gliderRoot = root;
    this.emitterNodes = [];
    this.deployTimer = 0;
    this.glidingActive = false;
    this.ringMesh.visible = false;
    this.flashMesh.visible = false;
    this.clearParticles();

    if (!root) return;

    // Determine archetype
    const rawArch = (meta?.archetype || 'wind').toLowerCase();
    const validArchs = Object.keys(ARCHETYPE_PALETTES) as GliderVfxArchetype[];
    let arch: GliderVfxArchetype = validArchs.includes(rawArch as GliderVfxArchetype)
      ? (rawArch as GliderVfxArchetype)
      : 'wind';
    if (arch === 'wind' && cosmeticName) {
      const nl = cosmeticName.toLowerCase();
      if (/fuego|llama|lava|fénix|phoenix|cohete|moto|jet|drag/i.test(nl)) arch = 'fire';
      else if (/rayo|trueno|asgard|eléctr|volt|tormenta/i.test(nl)) arch = 'lightning';
      else if (/hielo|nieve|cristal|gélid|frost/i.test(nl)) arch = 'ice';
      else if (/infinit|galax|estrell|cósmic|mágic|astral/i.test(nl)) arch = 'magic';
      else if (/holo|ciber|neón|chroma|prisma/i.test(nl)) arch = 'hologram';
      else if (/agua|sorbo|slurp|océano|ola/i.test(nl)) arch = 'water';
      else if (/sombra|oscuro|humo|nube|fantasma/i.test(nl)) arch = 'smoke';
    }
    this.archetype = arch;

    const colors = extractDominantGliderColors(root, meta, arch);
    this.primaryColor.copy(colors.primary);
    this.secondaryColor.copy(colors.secondary);
    this.ringMat.color.copy(this.primaryColor);
    this.flashMat.color.copy(this.secondaryColor);

    // Measure glider bounding box in root-local space
    root.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const pos = mesh.geometry.getAttribute('position');
      if (!pos) return;
      const toLocal = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
      const step = Math.max(1, Math.floor(pos.count / 900));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
        if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          box.expandByPoint(v);
        }
      }
    });

    if (box.isEmpty()) {
      box.set(new THREE.Vector3(-0.7, 0.3, -0.5), new THREE.Vector3(0.7, 1.3, 0.5));
    }
    const size = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(this.centerLocal);
    this.wingSpan = Math.max(0.7, Math.max(size.x, size.z));

    // Match genuine TrailEffectDefinitions sockets to actual bones in the glider skeleton
    const boneByName = new Map<string, THREE.Object3D>();
    root.traverse((obj) => {
      if (obj.name) boneByName.set(obj.name.toLowerCase(), obj);
    });

    if (meta?.effects) {
      for (const ef of meta.effects) {
        if (ef.socket) {
          const found = boneByName.get(ef.socket.toLowerCase());
          if (found) {
            const off = ef.offset
              ? new THREE.Vector3(ef.offset[0], ef.offset[1], ef.offset[2])
              : new THREE.Vector3();
            this.emitterNodes.push({ node: found, localOffset: off });
          }
        }
      }
    }

    // Fallback: attach emitters to wingtips + rear center of the glider canopy!
    if (this.emitterNodes.length === 0) {
      const wideAlongX = size.x >= size.z;
      const halfWide = (wideAlongX ? size.x : size.z) * 0.44;
      const rearOff = (wideAlongX ? size.z : size.x) * 0.32;
      const yWing = box.min.y + size.y * 0.62;
      if (wideAlongX) {
        this.emitterNodes.push(
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x - halfWide, yWing, this.centerLocal.z - rearOff) },
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x + halfWide, yWing, this.centerLocal.z - rearOff) },
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x, yWing - size.y * 0.08, this.centerLocal.z - rearOff * 1.15) }
        );
      } else {
        this.emitterNodes.push(
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x - rearOff, yWing, this.centerLocal.z - halfWide) },
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x - rearOff, yWing, this.centerLocal.z + halfWide) },
          { node: root, localOffset: new THREE.Vector3(this.centerLocal.x - rearOff * 1.15, yWing - size.y * 0.08, this.centerLocal.z) }
        );
      }
    }

    // Subtle idle gliding trails active by default
    this.glidingActive = true;
  }

  public triggerDeploy(durationSec = 1.15): void {
    if (!this.gliderRoot) return;
    this.deployDuration = Math.max(0.65, Math.min(durationSec, 2.2));
    this.deployTimer = this.deployDuration;
    this.glidingActive = true;

    this.gliderRoot.updateMatrixWorld(true);
    const worldCenter = this.centerLocal.clone().applyMatrix4(this.gliderRoot.matrixWorld);

    this.ringMesh.position.copy(worldCenter);
    this.ringMesh.scale.setScalar(0.15);
    this.ringMesh.visible = true;
    this.ringMat.opacity = 0.95;

    this.flashMesh.position.copy(worldCenter);
    this.flashMesh.scale.setScalar(0.25);
    this.flashMesh.visible = true;
    this.flashMat.opacity = 0.85;

    // Launch radial burst particles outward from glider canopy & wingtips
    const speedBase = Math.max(1.1, this.wingSpan * 0.95);
    for (let i = 0; i < this.burstCount; i++) {
      const bp = this.burstParticles[i];
      const theta = (i / this.burstCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const elev = (Math.random() - 0.35) * 0.85;
      const spd = speedBase * (0.55 + Math.random() * 0.95);
      bp.pos.copy(worldCenter).add(
        new THREE.Vector3(
          Math.cos(theta) * 0.18,
          (Math.random() - 0.5) * 0.14,
          Math.sin(theta) * 0.18
        )
      );
      bp.vel.set(Math.cos(theta) * spd, elev * spd * 0.65, Math.sin(theta) * spd);
      bp.age = 0;
      bp.life = 0.45 + Math.random() * 0.55;
    }
  }

  public triggerClose(): void {
    this.glidingActive = false;
    this.deployTimer = 0;
    this.ringMesh.visible = false;
    this.flashMesh.visible = false;
  }

  public setGlidingActive(active: boolean): void {
    this.glidingActive = active;
  }

  public update(delta: number): void {
    const dt = Math.min(delta, 0.05);
    if (!this.gliderRoot) return;

    // 1. Update deploy shockwave ring & flash
    if (this.deployTimer > 0) {
      this.deployTimer = Math.max(0, this.deployTimer - dt);
      const t = 1 - this.deployTimer / this.deployDuration;
      const worldCenter = this.centerLocal.clone().applyMatrix4(this.gliderRoot.matrixWorld);

      const ringScale = 0.2 + Math.pow(t, 0.55) * (this.wingSpan * 1.45);
      this.ringMesh.position.copy(worldCenter);
      this.ringMesh.scale.setScalar(ringScale);
      this.ringMat.opacity = Math.max(0, (1 - t) * (1 - t) * 0.85);
      this.ringMesh.visible = this.ringMat.opacity > 0.01;

      const flashT = Math.min(1, t * 2.4);
      this.flashMesh.position.copy(worldCenter);
      this.flashMesh.scale.setScalar(0.25 + flashT * this.wingSpan * 0.6);
      this.flashMat.opacity = Math.max(0, (1 - flashT) * 0.72);
      this.flashMesh.visible = this.flashMat.opacity > 0.01;
    } else {
      this.ringMesh.visible = false;
      this.flashMesh.visible = false;
    }

    // 2. Update deploy burst particles
    let burstDirty = false;
    for (let i = 0; i < this.burstCount; i++) {
      const bp = this.burstParticles[i];
      if (bp.age < bp.life) {
        bp.age += dt;
        const p = Math.min(1, bp.age / bp.life);
        bp.pos.addScaledVector(bp.vel, dt);
        bp.vel.multiplyScalar(Math.max(0, 1 - dt * 2.6));
        if (this.archetype === 'fire' || this.archetype === 'magic' || this.archetype === 'smoke') {
          bp.vel.y += dt * 0.55;
        } else if (this.archetype === 'confetti' || this.archetype === 'water') {
          bp.vel.y -= dt * 0.9;
        }

        const fade = Math.max(0, 1 - p);
        this.tmpColor.copy(this.primaryColor).lerp(this.secondaryColor, (1 - p) * 0.65);
        this.burstPositions[i * 3 + 0] = bp.pos.x;
        this.burstPositions[i * 3 + 1] = bp.pos.y;
        this.burstPositions[i * 3 + 2] = bp.pos.z;
        this.burstColors[i * 3 + 0] = this.tmpColor.r * fade;
        this.burstColors[i * 3 + 1] = this.tmpColor.g * fade;
        this.burstColors[i * 3 + 2] = this.tmpColor.b * fade;
        burstDirty = true;
      } else if (this.burstPositions[i * 3 + 1] > -90) {
        this.burstPositions[i * 3 + 1] = -100;
        burstDirty = true;
      }
    }
    if (burstDirty) {
      this.burstGeom.attributes.position.needsUpdate = true;
      this.burstGeom.attributes.color.needsUpdate = true;
    }

    // 3. Spawn & update continuous wingtip / thruster gliding trails
    if (this.glidingActive && this.emitterNodes.length > 0) {
      const spawnRate = this.deployTimer > 0 ? 75 : 38;
      this.spawnAccum += dt * spawnRate;
      const toSpawn = Math.min(6, Math.floor(this.spawnAccum));
      if (toSpawn > 0) {
        this.spawnAccum -= toSpawn;
        this.gliderRoot.updateMatrixWorld(true);
        for (let s = 0; s < toSpawn; s++) {
          const slot = this.trailParticles.find((tp) => tp.age >= tp.life);
          if (!slot) break;
          const eIdx = Math.floor(Math.random() * this.emitterNodes.length);
          const em = this.emitterNodes[eIdx];
          this.tmpWorld.copy(em.localOffset).applyMatrix4(em.node.matrixWorld);
          slot.pos.copy(this.tmpWorld).add(
            new THREE.Vector3(
              (Math.random() - 0.5) * 0.06,
              (Math.random() - 0.5) * 0.06,
              (Math.random() - 0.5) * 0.06
            )
          );
          // Drift gently downward & backward to evoke gliding windstream
          slot.vel.set(
            (Math.random() - 0.5) * 0.18,
            -0.38 - Math.random() * 0.25,
            -0.45 - Math.random() * 0.35
          );
          slot.age = 0;
          slot.life = 0.55 + Math.random() * 0.45;
          slot.emitterIdx = eIdx;
        }
      }
    }

    let trailDirty = false;
    for (let i = 0; i < this.trailCount; i++) {
      const tp = this.trailParticles[i];
      if (tp.age < tp.life) {
        tp.age += dt;
        const p = Math.min(1, tp.age / tp.life);
        tp.pos.addScaledVector(tp.vel, dt);
        const fade = Math.sin(p * Math.PI) * (this.deployTimer > 0 ? 1.0 : 0.72);
        this.tmpColor.copy(this.primaryColor).lerp(this.secondaryColor, (1 - p) * 0.45);
        this.trailPositions[i * 3 + 0] = tp.pos.x;
        this.trailPositions[i * 3 + 1] = tp.pos.y;
        this.trailPositions[i * 3 + 2] = tp.pos.z;
        this.trailColors[i * 3 + 0] = this.tmpColor.r * fade;
        this.trailColors[i * 3 + 1] = this.tmpColor.g * fade;
        this.trailColors[i * 3 + 2] = this.tmpColor.b * fade;
        trailDirty = true;
      } else if (this.trailPositions[i * 3 + 1] > -90) {
        this.trailPositions[i * 3 + 1] = -100;
        trailDirty = true;
      }
    }
    if (trailDirty) {
      this.trailGeom.attributes.position.needsUpdate = true;
      this.trailGeom.attributes.color.needsUpdate = true;
    }
  }

  private clearParticles(): void {
    for (let i = 0; i < this.burstCount; i++) {
      this.burstParticles[i].age = 99;
      this.burstPositions[i * 3 + 1] = -100;
    }
    for (let i = 0; i < this.trailCount; i++) {
      this.trailParticles[i].age = 99;
      this.trailPositions[i * 3 + 1] = -100;
    }
    this.burstGeom.attributes.position.needsUpdate = true;
    this.trailGeom.attributes.position.needsUpdate = true;
  }

  public dispose(): void {
    this.scene.remove(this.group);
    this.ringMesh.geometry.dispose();
    this.ringMat.dispose();
    this.flashMesh.geometry.dispose();
    this.flashMat.dispose();
    this.burstGeom.dispose();
    this.burstMat.dispose();
    this.trailGeom.dispose();
    this.trailMat.dispose();
    this.spriteTex.dispose();
  }
}
