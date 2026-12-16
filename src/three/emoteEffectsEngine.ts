import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

export interface EmotePropMeta {
  nodeName: string;
  propName: string;
  socketName: string;
  originalSocket?: string;
  startTime: number;
  duration: number;
  hasPropAnim?: boolean;
}

export interface EmoteVfxMeta {
  name: string;
  templateName: string;
  socketName: string;
  locationOffset: [number, number, number];
  startTime: number;
  duration: number;
  sizeMultiplier?: number;
  spawnCountMultiplier?: number;
  colorA?: string | null;
  colorB?: string | null;
  colorC?: string | null;
}

export interface EmoteMetadata {
  version: number;
  duration: number;
  props: EmotePropMeta[];
  vfx: EmoteVfxMeta[];
  faceCurveFps?: number;
  faceCurves?: Record<string, number[]>;
}

export interface CompanionEyeAnimMeta {
  materialName: string;
  clipName: string;
  minVal: number;
  maxVal: number;
  dilatedPngBase64: string;
  keys: Array<[number, number]>;
}

export function extractEmoteMetadata(root: THREE.Object3D | null | undefined): EmoteMetadata | null {
  if (!root) return null;
  if (root.userData?.emoteMetadata) {
    return root.userData.emoteMetadata as EmoteMetadata;
  }
  for (const child of root.children) {
    if (child.userData?.emoteMetadata) {
      return child.userData.emoteMetadata as EmoteMetadata;
    }
  }
  return null;
}

export function extractCompanionEmoteMetadata(
  root: THREE.Object3D | null | undefined
): EmoteMetadata | null {
  if (!root) return null;
  if (root.userData?.companionEmoteMetadata) {
    return root.userData.companionEmoteMetadata as EmoteMetadata;
  }
  for (const child of root.children) {
    if (child.userData?.companionEmoteMetadata) {
      return child.userData.companionEmoteMetadata as EmoteMetadata;
    }
  }
  return null;
}

export function extractCompanionEyeAnim(
  root: THREE.Object3D | null | undefined
): CompanionEyeAnimMeta | null {
  if (!root) return null;
  if (root.userData?.companionEyeAnim) {
    return root.userData.companionEyeAnim as CompanionEyeAnimMeta;
  }
  for (const child of root.children) {
    if (child.userData?.companionEyeAnim) {
      return child.userData.companionEyeAnim as CompanionEyeAnimMeta;
    }
  }
  return null;
}

/**
 * Finds a bone/node inside a Three.js scene hierarchy by exact case-insensitive name,
 * falling back to common UE Mannequin aliases when needed.
 */
export function findBoneByName(root: THREE.Object3D, targetName: string): THREE.Object3D | null {
  const wanted = targetName.trim().toLowerCase();
  let exact: THREE.Object3D | null = null;
  let rootFallback: THREE.Object3D | null = null;

  root.traverse((obj) => {
    if (exact) return;
    const n = obj.name.trim().toLowerCase();
    if (n === wanted) {
      exact = obj;
    } else if (!rootFallback && (n === 'root' || n === 'pelvis')) {
      rootFallback = obj;
    }
  });

  if (exact) return exact;

  // Common Fortnite socket -> bone fallbacks
  // IMPORTANT: `attach_emote_01..03` live at world-aligned `root` (y=0, identity rotation),
  // NEVER under `pelvis` (which is rotated +90 deg around Z in UE Mannequin rigs!).
  const aliases: Record<string, string[]> = {
    attach_emote_01: ['root'],
    attach_emote_02: ['root'],
    attach_emote_03: ['root'],
    weapon_r: ['hand_r', 'lowerarm_r'],
    weapon_l: ['hand_l', 'lowerarm_l'],
    ik_hand_r: ['hand_r'],
    ik_hand_l: ['hand_l'],
    ik_foot_r: ['foot_r'],
    ik_foot_l: ['foot_l'],
  };

  const candidates = aliases[wanted];
  if (candidates) {
    for (const alt of candidates) {
      let match: THREE.Object3D | null = null;
      root.traverse((obj) => {
        if (!match && obj.name.trim().toLowerCase() === alt) {
          match = obj;
        }
      });
      if (match) return match;
    }
  }

  return rootFallback;
}

/**
 * Attaches sleek stylized articulated armor segments directly onto an exported Fortnite
 * UE Mannequin skeleton so emotes play with 100% exact native UE choreography (zero cross-rig
 * distortion) alongside all embedded animated 3D emote props and timed Niagara VFX.
 */
export function attachStylizedUeMannequinToSkeleton(root: THREE.Object3D): THREE.Object3D[] {
  if (root.userData.__ueMannequinAttached) {
    return [];
  }
  root.userData.__ueMannequinAttached = true;
  const created: THREE.Object3D[] = [];
  root.updateMatrixWorld(true);

  const boneMap = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name && !obj.name.toLowerCase().startsWith('prop')) {
      const key = obj.name.toLowerCase();
      if (!boneMap.has(key)) {
        boneMap.set(key, obj);
      }
    }
  });

  const suitMat = new THREE.MeshStandardMaterial({
    color: '#1b2438',
    metalness: 0.45,
    roughness: 0.38,
  });
  const armorMat = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    metalness: 0.68,
    roughness: 0.25,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#818cf8',
    metalness: 0.55,
    roughness: 0.3,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: '#22d3ee',
    emissive: '#06b6d4',
    emissiveIntensity: 1.5,
    metalness: 0.2,
    roughness: 0.15,
  });

  const upAxis = new THREE.Vector3(0, 1, 0);

  const addLimbSegment = (
    fromBoneName: string,
    toBoneName: string,
    radiusTop: number,
    radiusBot: number,
    mat: THREE.Material
  ) => {
    const fromBone = boneMap.get(fromBoneName);
    const toBone = boneMap.get(toBoneName);
    if (!fromBone || !toBone) return;

    const pFrom = new THREE.Vector3();
    const pTo = new THREE.Vector3();
    fromBone.getWorldPosition(pFrom);
    toBone.getWorldPosition(pTo);

    const worldDir = pTo.clone().sub(pFrom);
    const len = worldDir.length();
    if (!Number.isFinite(len) || len < 0.02 || len > 1.2) return;

    // Transform target point into fromBone's local space
    const localTo = fromBone.worldToLocal(pTo.clone());
    const localLen = localTo.length();
    if (!Number.isFinite(localLen) || localLen < 0.02) return;

    const geom = new THREE.CapsuleGeometry(
      (radiusTop + radiusBot) * 0.5,
      Math.max(0.01, localLen - (radiusTop + radiusBot)),
      6,
      12
    );
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = `__MannequinLimb_${fromBoneName}_${toBoneName}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.copy(localTo).multiplyScalar(0.5);
    const dirNorm = localTo.clone().normalize();
    mesh.quaternion.setFromUnitVectors(upAxis, dirNorm);
    fromBone.add(mesh);
    created.push(mesh);
  };

  const addJointNode = (
    boneName: string,
    geometry: THREE.BufferGeometry,
    mat: THREE.Material,
    offset?: [number, number, number]
  ) => {
    const bone = boneMap.get(boneName);
    if (!bone) return;
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = `__MannequinNode_${boneName}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (offset) mesh.position.set(offset[0], offset[1], offset[2]);
    bone.add(mesh);
    created.push(mesh);
  };

  // Torso & Spine
  addLimbSegment('pelvis', 'spine_02', 0.135, 0.125, suitMat);
  addLimbSegment('spine_02', 'neck_01', 0.155, 0.135, armorMat);
  addLimbSegment('neck_01', 'head', 0.055, 0.055, suitMat);

  // Shoulders & Arms
  addLimbSegment('clavicle_l', 'upperarm_l', 0.068, 0.06, armorMat);
  addLimbSegment('clavicle_r', 'upperarm_r', 0.068, 0.06, armorMat);
  addLimbSegment('upperarm_l', 'lowerarm_l', 0.056, 0.048, suitMat);
  addLimbSegment('upperarm_r', 'lowerarm_r', 0.056, 0.048, suitMat);
  addLimbSegment('lowerarm_l', 'hand_l', 0.046, 0.038, trimMat);
  addLimbSegment('lowerarm_r', 'hand_r', 0.046, 0.038, trimMat);

  // Legs
  addLimbSegment('thigh_l', 'calf_l', 0.078, 0.06, suitMat);
  addLimbSegment('thigh_r', 'calf_r', 0.078, 0.06, suitMat);
  addLimbSegment('calf_l', 'foot_l', 0.058, 0.044, armorMat);
  addLimbSegment('calf_r', 'foot_r', 0.058, 0.044, armorMat);

  // Head + Visor + Joints + Hands + Feet
  const headBone = boneMap.get('head');
  if (headBone) {
    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 16), armorMat);
    headMesh.name = '__MannequinHead';
    headMesh.castShadow = true;
    // Offset slightly upward along neck->head axis in head local space
    const neckBone = boneMap.get('neck_01');
    if (neckBone) {
      const pHead = new THREE.Vector3();
      const pNeck = new THREE.Vector3();
      headBone.getWorldPosition(pHead);
      neckBone.getWorldPosition(pNeck);
      const upWorld = pHead.clone().sub(pNeck).normalize();
      const headTopWorld = pHead.clone().addScaledVector(upWorld, 0.085);
      headMesh.position.copy(headBone.worldToLocal(headTopWorld));

      // Detect true character forward vector from foot -> ball_l/r (fallback +Z)
      const forwardWorld = new THREE.Vector3(0, 0, 1);
      const footL = boneMap.get('foot_l');
      const ballL = boneMap.get('ball_l');
      if (footL && ballL) {
        const pf = new THREE.Vector3();
        const pb = new THREE.Vector3();
        footL.getWorldPosition(pf);
        ballL.getWorldPosition(pb);
        const dir = pb.sub(pf);
        dir.y = 0;
        if (dir.lengthSq() > 1e-4) {
          forwardWorld.copy(dir.normalize());
        }
      }
      const visorWorld = headTopWorld
        .clone()
        .addScaledVector(forwardWorld, 0.095)
        .add(new THREE.Vector3(0, 0.01, 0));
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.042, 0.035), visorMat);
      visor.name = '__MannequinVisor';
      visor.position.copy(headBone.worldToLocal(visorWorld));
      headBone.add(visor);
      created.push(visor);
    }
    headBone.add(headMesh);
    created.push(headMesh);
  }

  addJointNode('pelvis', new THREE.SphereGeometry(0.125, 14, 12), trimMat);
  addJointNode('hand_l', new THREE.SphereGeometry(0.044, 10, 10), armorMat);
  addJointNode('hand_r', new THREE.SphereGeometry(0.044, 10, 10), armorMat);
  addJointNode('foot_l', new THREE.BoxGeometry(0.09, 0.07, 0.18), trimMat);
  addJointNode('foot_r', new THREE.BoxGeometry(0.09, 0.07, 0.18), trimMat);

  return created;
}

export interface MountedPropsHandle {
  cleanup: () => void;
}

/**
 * Mounts exported 3D emote props (`EMOTE_PROP_*` subtrees + their SkinnedMeshes) from an
 * emote GLB directly onto a real Fortnite Skin's matching UE skeleton bones inside Studio,
 * so skins hold bamboo stilts, swords, guitars, and props while dancing!
 */
export function mountEmotePropsOnSkin(
  skinRoot: THREE.Object3D,
  emoteRoot: THREE.Object3D,
  meta: EmoteMetadata | null
): MountedPropsHandle {
  const mountedRemovers: Array<() => void> = [];
  if (!meta || meta.props.length === 0) {
    return { cleanup: () => {} };
  }

  // Clone emoteRoot non-destructively so switching skins, replaying emotes, or toggling gliders
  // never orphans or corrupts the cached emote scene!
  const clonedEmote = cloneSkinned(emoteRoot);
  // Three.js Object3D.clone() JSON-serializes userData, turning THREE.Quaternion/Vector3 into plain objects.
  // Clear stale serialized rest fields on cloned prop nodes so retargeting always captures real THREE instances.
  clonedEmote.traverse((obj) => {
    if (obj.userData) {
      delete obj.userData.__initialRestQuaternion;
      delete obj.userData.__initialRestPosition;
    }
  });
  const skinChild = skinRoot.children[0] ?? skinRoot;

  for (const prop of meta.props) {
    let mountNode: THREE.Object3D | null = null;
    const linkedMeshes: THREE.Object3D[] = [];

    clonedEmote.traverse((obj) => {
      if (obj.name === prop.nodeName) {
        mountNode = obj;
      } else if (obj.name.startsWith(`${prop.nodeName}_`) && (obj as THREE.Mesh).isMesh) {
        linkedMeshes.push(obj);
      }
    });

    // Ensure `attach_emote_01..03` exists as a real animated bone under `root` on `skinRoot`
    // (most Fortnite character meshes omit `attach_emote_*`, which previously caused retargeting
    // to drop `attach_emote_01`'s animated Y=+1.0m offset and desync hoverboards/thermos/props!).
    let targetBone: THREE.Object3D | null = null;
    const sockLower = prop.socketName.trim().toLowerCase();
    if (sockLower.startsWith('attach_emote')) {
      let existingAttach: THREE.Object3D | null = null;
      skinRoot.traverse((obj) => {
        if (!existingAttach && obj.name.trim().toLowerCase() === sockLower) {
          existingAttach = obj;
        }
      });
      if (existingAttach) {
        targetBone = existingAttach;
      } else {
        const rootBone = findBoneByName(skinRoot, 'root');
        if (rootBone) {
          const synthAttach = new THREE.Bone();
          synthAttach.name = prop.socketName;
          // Copy rest transform from emoteRoot's matching attach_emote bone if present
          let srcAttach: THREE.Object3D | null = null;
          emoteRoot.traverse((obj) => {
            if (!srcAttach && obj.name.trim().toLowerCase() === sockLower) {
              srcAttach = obj;
            }
          });
          if (srcAttach) {
            const sa = srcAttach as THREE.Object3D;
            synthAttach.position.copy(sa.position);
            synthAttach.quaternion.copy(sa.quaternion);
            synthAttach.scale.copy(sa.scale);
          }
          rootBone.add(synthAttach);
          targetBone = synthAttach;
          mountedRemovers.push(() => {
            rootBone.remove(synthAttach);
          });
        }
      }
    }
    if (!targetBone) {
      targetBone = findBoneByName(skinRoot, prop.socketName);
    }

    if (mountNode && targetBone) {
      const m = mountNode as THREE.Object3D;
      m.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          child.frustumCulled = false;
        }
      });
      targetBone.add(m);
      mountedRemovers.push(() => {
        targetBone.remove(m);
      });
    }

    for (const meshObj of linkedMeshes) {
      meshObj.frustumCulled = false;
      if (meshObj.parent !== mountNode) {
        skinChild.add(meshObj);
        mountedRemovers.push(() => {
          skinChild.remove(meshObj);
        });
      }
    }
  }

  return {
    cleanup: () => {
      for (const removeFn of mountedRemovers) {
        try {
          removeFn();
        } catch {
          // ignore cleanup edge cases
        }
      }
    },
  };
}

function createSoftGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0.5, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
    grad.addColorStop(0.22, 'rgba(255,255,255,0.92)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createStarSparkleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size / 2;
    const core = ctx.createRadialGradient(c, c, 0.5, c, c, c * 0.45);
    core.addColorStop(0.0, 'rgba(255,255,255,1.0)');
    core.addColorStop(0.4, 'rgba(255,255,255,0.75)');
    core.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, size, size);

    // Crisp 4-point star flare rays
    const drawRay = (vertical: boolean) => {
      const grad = vertical
        ? ctx.createLinearGradient(c, 2, c, size - 2)
        : ctx.createLinearGradient(2, c, size - 2, c);
      grad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
      grad.addColorStop(0.45, 'rgba(255,255,255,0.85)');
      grad.addColorStop(0.5, 'rgba(255,255,255,1.0)');
      grad.addColorStop(0.55, 'rgba(255,255,255,0.85)');
      grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
      ctx.fillStyle = grad;
      if (vertical) ctx.fillRect(c - 1.8, 2, 3.6, size - 4);
      else ctx.fillRect(2, c - 1.8, size - 4, 3.6);
    };
    drawRay(true);
    drawRay(false);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createBeamGradientTexture(): THREE.CanvasTexture {
  const w = 32;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, 'rgba(255,255,255,0.42)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.18)');
    grad.addColorStop(0.8, 'rgba(255,255,255,0.04)');
    grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

type VfxBehavior =
  | 'prop_spawn'
  | 'fire_sparks'
  | 'lights'
  | 'sparkle_rain'
  | 'ground_fx'
  | 'swirl'
  | 'burst';

function classifyVfxBehavior(templateName: string): {
  behavior: VfxBehavior;
  defaultColors: [string, string, string];
} {
  const t = templateName.toLowerCase();
  if (t.includes('propspawn') || t.includes('prop_spawn')) {
    return { behavior: 'prop_spawn', defaultColors: ['#c4ff60', '#38bdf8', '#ffffff'] };
  }
  if (t.includes('sparklerain') || t.includes('rain') || t.includes('confetti') || t.includes('snow')) {
    return { behavior: 'sparkle_rain', defaultColors: ['#fef08a', '#e0f2fe', '#f9a8d4'] };
  }
  if (t.includes('ground') || t.includes('floor') || t.includes('shockwave') || t.includes('ring')) {
    return { behavior: 'ground_fx', defaultColors: ['#38bdf8', '#a855f7', '#e0f2fe'] };
  }
  if (t.includes('fire') || t.includes('spark') || t.includes('flame') || t.includes('ember') || t.includes('pyro')) {
    return { behavior: 'fire_sparks', defaultColors: ['#fff7cc', '#ff9b26', '#ff471a'] };
  }
  if (t.includes('light') || t.includes('beam') || t.includes('glow') || t.includes('spotlight') || t.includes('stage')) {
    return { behavior: 'lights', defaultColors: ['#fef3c7', '#38bdf8', '#c084fc'] };
  }
  if (t.includes('swirl') || t.includes('vortex') || t.includes('magic') || t.includes('equip') || t.includes('unequip')) {
    return { behavior: 'swirl', defaultColors: ['#a855f7', '#22d3ee', '#f472b6'] };
  }
  return { behavior: 'burst', defaultColors: ['#22d3ee', '#818cf8', '#f8fafc'] };
}

interface ActiveVfxEmitter {
  meta: EmoteVfxMeta;
  behavior: VfxBehavior;
  /** Optional skeleton bone whose LIVE world position is tracked while keeping VFX strictly world-UP! */
  trackBone: THREE.Object3D | null;
  baseOffset: THREE.Vector3;
  anchor: THREE.Group;
  points: THREE.Points;
  light: THREE.PointLight;
  extraMeshes: THREE.Mesh[];
  beamPivots: THREE.Group[];
  ringMesh: THREE.Mesh | null;
  count: number;
  seeds: Float32Array;
  basePositions: Float32Array;
  baseOpacity: number;
}

/**
 * Drives real-time timed 3D prop visibility + world-aligned GPU Niagara-style particle effects
 * synchronized with the emote timeline (play, pause, speed, loop, and timeline scrubbing).
 *
 * CRITICAL: All VFX emitters live in a world-UP container attached to `root` (never inside
 * rotated skeletal bones like `pelvis` which has a +90 deg Z rest twist in UE Mannequin!)
 * and dynamically track live bone world positions so flames, lights, and sparks stay upright
 * and perfectly centered on the dancing character.
 */
export class EmoteEffectsController {
  private readonly root: THREE.Object3D;
  private readonly meta: EmoteMetadata;
  private readonly vfxRoot: THREE.Group;
  private readonly propTargets: Array<{ meta: EmotePropMeta; objects: THREE.Object3D[] }> = [];
  private readonly emitters: ActiveVfxEmitter[] = [];
  private readonly glowTex: THREE.CanvasTexture;
  private readonly starTex: THREE.CanvasTexture;
  private readonly beamTex: THREE.CanvasTexture;
  private readonly tmpWorldPos = new THREE.Vector3();

  constructor(root: THREE.Object3D, meta: EmoteMetadata) {
    this.root = root;
    this.meta = meta;
    this.glowTex = createSoftGlowTexture();
    this.starTex = createStarSparkleTexture();
    this.beamTex = createBeamGradientTexture();

    this.vfxRoot = new THREE.Group();
    this.vfxRoot.name = '__EmoteVfxWorldRoot';
    this.root.add(this.vfxRoot);

    // 1. Index timed prop mount nodes & skinned prop meshes
    for (const p of meta.props) {
      const objects: THREE.Object3D[] = [];
      root.traverse((obj) => {
        if (obj.name === p.nodeName || obj.name.startsWith(`${p.nodeName}_`)) {
          if ((obj as THREE.Mesh).isMesh) {
            obj.frustumCulled = false;
          }
          objects.push(obj);
        }
      });
      this.propTargets.push({ meta: p, objects });
    }

    // 2. Spawn world-UP 3D GPU particle emitters & stage beams for every Niagara notify
    for (const vfx of meta.vfx) {
      const sockLower = (vfx.socketName || 'root').trim().toLowerCase();
      const isStageRootSocket =
        sockLower === 'root' ||
        sockLower === 'none' ||
        sockLower === '' ||
        sockLower.startsWith('attach_emote');
      const trackBone = isStageRootSocket ? null : findBoneByName(root, vfx.socketName);

      const { behavior, defaultColors } = classifyVfxBehavior(vfx.templateName);

      const cA = new THREE.Color(vfx.colorA || defaultColors[0]);
      const cB = new THREE.Color(vfx.colorB || defaultColors[1]);
      const cC = new THREE.Color(vfx.colorC || defaultColors[2]);

      const mult = Math.max(0.5, Math.min(2.2, vfx.spawnCountMultiplier ?? 1));
      const baseCount =
        behavior === 'lights'
          ? 56
          : behavior === 'fire_sparks'
            ? 120
            : behavior === 'sparkle_rain'
              ? 80
              : behavior === 'ground_fx'
                ? 48
                : 72;
      const count = Math.round(baseCount * mult);

      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      const seeds = new Float32Array(count * 4);

      for (let i = 0; i < count; i++) {
        seeds[i * 4 + 0] = Math.random(); // phase
        seeds[i * 4 + 1] = Math.random() * Math.PI * 2; // angle
        seeds[i * 4 + 2] = 0.25 + Math.random() * 0.75; // radius/speed factor
        seeds[i * 4 + 3] = Math.random(); // height / fountain side factor

        const pick = i % 3 === 0 ? cA : i % 3 === 1 ? cB : cC;
        colors[i * 3 + 0] = pick.r;
        colors[i * 3 + 1] = pick.g;
        colors[i * 3 + 2] = pick.b;
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const sizeScale = Math.max(0.5, Math.min(1.6, vfx.sizeMultiplier ?? 1));
      const particleSize =
        behavior === 'lights'
          ? 0.048
          : behavior === 'fire_sparks'
            ? 0.056
            : behavior === 'sparkle_rain'
              ? 0.058
              : behavior === 'ground_fx'
                ? 0.045
                : 0.054;
      const useStarTex =
        behavior === 'sparkle_rain' || behavior === 'prop_spawn' || behavior === 'burst';
      const baseOpacity = behavior === 'lights' ? 0.65 : 0.88;

      const mat = new THREE.PointsMaterial({
        size: particleSize * sizeScale,
        map: useStarTex ? this.starTex : this.glowTex,
        vertexColors: true,
        transparent: true,
        opacity: baseOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
      });

      const points = new THREE.Points(geom, mat);
      points.frustumCulled = false;

      const light = new THREE.PointLight(cA, 0, 4.2);
      light.position.set(0, behavior === 'lights' ? 2.4 : 0.9, 0.35);

      const anchor = new THREE.Group();
      anchor.name = `__EmoteVfx_${vfx.name}`;
      const [ox, oy, oz] = vfx.locationOffset ?? [0, 0, 0];
      const baseOffset = new THREE.Vector3(
        Number.isFinite(ox) ? Math.max(-1.2, Math.min(1.2, ox)) : 0,
        Number.isFinite(oy) ? Math.max(-0.5, Math.min(2.2, oy)) : 0,
        Number.isFinite(oz) ? Math.max(-1.2, Math.min(1.2, oz)) : 0
      );
      anchor.position.copy(baseOffset);
      anchor.add(points);
      anchor.add(light);

      const extraMeshes: THREE.Mesh[] = [];
      const beamPivots: THREE.Group[] = [];
      let ringMesh: THREE.Mesh | null = null;

      // Concert / stage spotlight beams for `lights` emotes (e.g. Congratulations / HotRanchTilt)
      if (behavior === 'lights') {
        const beamConfigs = [
          { x: -1.15, z: -0.55, color: cB },
          { x: 0.0, z: -0.75, color: cA },
          { x: 1.15, z: -0.55, color: cC },
        ];
        for (const cfg of beamConfigs) {
          const pivot = new THREE.Group();
          pivot.position.set(cfg.x, 3.05, cfg.z);
          const coneGeo = new THREE.ConeGeometry(0.62, 3.15, 20, 1, true);
          // Shift cone apex to pivot origin so rotating pivot sweeps the beam cleanly!
          coneGeo.translate(0, -1.575, 0);
          const coneMat = new THREE.MeshBasicMaterial({
            color: cfg.color,
            map: this.beamTex,
            transparent: true,
            opacity: 0.24,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const cone = new THREE.Mesh(coneGeo, coneMat);
          cone.frustumCulled = false;
          pivot.add(cone);
          anchor.add(pivot);
          beamPivots.push(pivot);
          extraMeshes.push(cone);
        }
      }

      // Soft pulsing floor energy ring for `ground_fx`
      if (behavior === 'ground_fx') {
        const ringGeo = new THREE.RingGeometry(0.32, 0.92, 40);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: cA,
          transparent: true,
          opacity: 0.35,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        ringMesh = new THREE.Mesh(ringGeo, ringMat);
        ringMesh.position.y = 0.025;
        ringMesh.frustumCulled = false;
        anchor.add(ringMesh);
        extraMeshes.push(ringMesh);
      }

      anchor.visible = false;
      this.vfxRoot.add(anchor);

      this.emitters.push({
        meta: vfx,
        behavior,
        trackBone,
        baseOffset,
        anchor,
        points,
        light,
        extraMeshes,
        beamPivots,
        ringMesh,
        count,
        seeds,
        basePositions: positions,
        baseOpacity,
      });
    }

    // Apply initial frame at t = 0
    this.update(0);
  }

  public setEnabled(enabled: boolean): void {
    this.vfxRoot.visible = enabled;
    if (!enabled) {
      for (const pt of this.propTargets) {
        for (const obj of pt.objects) {
          obj.visible = false;
        }
      }
      for (const em of this.emitters) {
        em.anchor.visible = false;
        em.light.intensity = 0;
      }
    }
  }

  public update(currentTime: number): void {
    const totalDur = Math.max(0.05, this.meta.duration || 1);
    const t = ((currentTime % totalDur) + totalDur) % totalDur;

    // 1. Update timed prop visibility
    for (const pt of this.propTargets) {
      const fullSpan = pt.meta.startTime <= 0.08 && pt.meta.duration >= totalDur - 0.15;
      const visible =
        fullSpan ||
        (t >= pt.meta.startTime - 0.05 && t <= pt.meta.startTime + pt.meta.duration + 0.05);
      for (const obj of pt.objects) {
        obj.visible = visible;
      }
    }

    // 2. Deterministically evaluate world-UP particle & beam visuals from `t` (scrub-friendly!)
    for (const em of this.emitters) {
      const start = em.meta.startTime;
      const dur = Math.max(0.25, em.meta.duration);
      const localT = t - start;
      const active = localT >= 0 && localT <= dur;

      em.anchor.visible = active;
      if (!active) {
        em.light.intensity = 0;
        continue;
      }

      // Track live bone world position (e.g. hand/weapon sparks) while keeping anchor rotation strictly world-UP!
      if (em.trackBone) {
        em.trackBone.getWorldPosition(this.tmpWorldPos);
        this.root.worldToLocal(this.tmpWorldPos);
        em.anchor.position.copy(this.tmpWorldPos).add(em.baseOffset);
      } else {
        em.anchor.position.copy(em.baseOffset);
      }

      const normProgress = Math.min(1, Math.max(0, localT / dur));
      const envelope =
        normProgress < 0.1
          ? normProgress / 0.1
          : normProgress > 0.84
            ? (1 - normProgress) / 0.16
            : 1.0;

      const mat = em.points.material as THREE.PointsMaterial;
      mat.opacity = em.baseOpacity * envelope;

      if (em.behavior === 'lights') {
        em.light.intensity = (2.1 + Math.sin(localT * 4.2) * 0.45) * envelope;
        // Sweep the 3 concert spotlight cones smoothly across the dancer on stage
        for (let b = 0; b < em.beamPivots.length; b++) {
          const piv = em.beamPivots[b];
          const phase = b * 2.1;
          const baseTiltZ = b === 0 ? 0.34 : b === 2 ? -0.34 : 0;
          piv.rotation.z = baseTiltZ + Math.sin(localT * 1.45 + phase) * 0.22;
          piv.rotation.x = 0.2 + Math.cos(localT * 1.1 + phase) * 0.12;
          const beamMesh = em.extraMeshes[b];
          if (beamMesh) {
            const bm = beamMesh.material as THREE.MeshBasicMaterial;
            bm.opacity = (0.18 + 0.1 * Math.sin(localT * 3.0 + phase)) * envelope;
          }
        }
      } else if (em.behavior === 'fire_sparks') {
        em.light.intensity = (2.6 + Math.sin(localT * 18.0) * 0.65) * envelope;
      } else if (em.behavior === 'ground_fx') {
        em.light.intensity = 1.6 * envelope;
        if (em.ringMesh) {
          const pulse = 0.85 + 0.22 * Math.sin(localT * 3.2);
          em.ringMesh.scale.set(pulse, 1, pulse);
          em.ringMesh.rotation.y = localT * 0.8;
          (em.ringMesh.material as THREE.MeshBasicMaterial).opacity = 0.34 * envelope;
        }
      } else {
        em.light.intensity = 1.5 * envelope;
      }

      const posAttr = em.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;

      // For stage pyro behind the character (`z < -0.15`), split cleanly into balanced twin
      // flanking stage spark fountains so flames frame the dancer symmetrically!
      const twinPyro = em.behavior === 'fire_sparks' && !em.trackBone && em.baseOffset.z < -0.15;

      for (let i = 0; i < em.count; i++) {
        const phase = em.seeds[i * 4 + 0];
        const angle = em.seeds[i * 4 + 1];
        const factor = em.seeds[i * 4 + 2];
        const hFact = em.seeds[i * 4 + 3];

        // Local particle lifetime cycle [0..1)
        const life = (localT * (0.78 + factor * 0.62) + phase) % 1.0;

        let x = 0;
        let y = 0;
        let z = 0;

        if (em.behavior === 'prop_spawn') {
          const r = (0.06 + life * 0.42) * factor;
          x = Math.cos(angle + life * 1.8) * r;
          y = (hFact - 0.5) * 0.65 + life * 0.25;
          z = Math.sin(angle + life * 1.8) * r;
        } else if (em.behavior === 'fire_sparks') {
          // Ballistic parabolic spark fountain (fast launch upward + radial spread + gravity pull!)
          const originX = twinPyro ? (hFact < 0.5 ? -0.58 : 0.58) : 0;
          const vUp = 2.6 + factor * 1.55;
          const gravity = 3.2;
          const spreadR = (0.04 + life * (0.58 + factor * 0.35));
          x = originX + Math.cos(angle) * spreadR;
          y = Math.max(0.02, vUp * life - 0.5 * gravity * life * life);
          z = Math.sin(angle) * spreadR * 0.72;
        } else if (em.behavior === 'lights') {
          // Delicate floating concert stage dust motes centered cleanly around the dancer
          const r = 0.42 + factor * 0.78;
          const drift = angle + localT * (0.35 + factor * 0.25);
          x = Math.cos(drift) * r;
          y = 0.25 + ((hFact + localT * 0.14 * factor) % 1.0) * 1.95;
          z = Math.sin(drift) * r;
        } else if (em.behavior === 'sparkle_rain') {
          // Graceful downward shimmering sparkle shower around the dancer
          const r = 0.25 + factor * 0.85;
          const fallY = 2.35 - ((hFact + localT * (0.32 + factor * 0.22)) % 1.0) * 2.25;
          const sway = angle + Math.sin(localT * 2.2 + phase * 6.28) * 0.18;
          x = Math.cos(sway) * r;
          y = Math.max(0.04, fallY);
          z = Math.sin(sway) * r;
        } else if (em.behavior === 'ground_fx') {
          // Rising floor aura wisps circling the pedestal
          const r = 0.38 + factor * 0.55;
          const swirl = angle + localT * 1.4;
          x = Math.cos(swirl) * r;
          y = 0.04 + life * 0.62 * hFact;
          z = Math.sin(swirl) * r;
        } else if (em.behavior === 'swirl') {
          const r = (0.24 + (1 - life * 0.45) * 0.52) * factor;
          const swirl = angle + localT * 2.6 + life * 3.4;
          x = Math.cos(swirl) * r;
          y = 0.08 + life * 1.65;
          z = Math.sin(swirl) * r;
        } else {
          const r = (0.08 + life * 0.55) * factor;
          x = Math.cos(angle) * r;
          y = 0.25 + Math.sin(life * Math.PI) * 0.85 * hFact;
          z = Math.sin(angle) * r;
        }

        arr[i * 3 + 0] = x;
        arr[i * 3 + 1] = y;
        arr[i * 3 + 2] = z;
      }

      posAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const em of this.emitters) {
      if (em.anchor.parent) {
        em.anchor.parent.remove(em.anchor);
      }
      em.points.geometry.dispose();
      (em.points.material as THREE.Material).dispose();
      for (const mesh of em.extraMeshes) {
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m.dispose());
      }
    }
    this.emitters.length = 0;
    if (this.vfxRoot.parent) {
      this.vfxRoot.parent.remove(this.vfxRoot);
    }
    this.glowTex.dispose();
    this.starTex.dispose();
    this.beamTex.dispose();
  }
}

interface EyeMaterialBinding {
  mat: THREE.MeshStandardMaterial;
  originalMap: THREE.Texture | null;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  blendTexture: THREE.CanvasTexture;
  usingBlend: boolean;
}

/**
 * Drives dynamic pupil dilation on Sidekick / Companion eye materials (such as Puss in Boots's
 * iconic giant glossy puppy-eye dilation during his `CompanionEmote`) from the genuine
 * `pupil_size` animation float curve extracted from Fortnite's paks.
 */
export class CompanionDynamicEyeController {
  private readonly meta: CompanionEyeAnimMeta;
  private readonly bindings: EyeMaterialBinding[] = [];
  private dilatedImg: HTMLImageElement | null = null;
  private dilatedReady = false;
  private lastWeight = -1;
  private disposed = false;

  constructor(root: THREE.Object3D, meta: CompanionEyeAnimMeta) {
    this.meta = meta;
    if (typeof document === 'undefined' || !meta.dilatedPngBase64 || !meta.keys?.length) {
      return;
    }

    const wantedLower = (meta.materialName || '').trim().toLowerCase();
    const seen = new Set<THREE.Material>();
    const exactMatches: THREE.MeshStandardMaterial[] = [];
    const fallbackEyeMatches: THREE.MeshStandardMaterial[] = [];

    root.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        const std = m as THREE.MeshStandardMaterial;
        if (!std || !('map' in std)) continue;
        const nameLower = (std.name || '').trim().toLowerCase();
        if (wantedLower && (nameLower === wantedLower || nameLower.includes(wantedLower))) {
          exactMatches.push(std);
        } else if (
          std.map &&
          /(?:^|_)eyes?(?:$|_)/i.test(nameLower) &&
          !/(?:shell|cornea|lash|brow|occlusion|wet|tear)/i.test(nameLower)
        ) {
          fallbackEyeMatches.push(std);
        }
      }
    });

    const targets = exactMatches.length > 0 ? exactMatches : fallbackEyeMatches;
    for (const mat of targets) {
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      const origMap = mat.map ?? null;
      const blendTexture = new THREE.CanvasTexture(canvas);
      blendTexture.colorSpace = origMap?.colorSpace ?? THREE.SRGBColorSpace;
      blendTexture.flipY = origMap ? origMap.flipY : false;
      blendTexture.wrapS = origMap?.wrapS ?? THREE.ClampToEdgeWrapping;
      blendTexture.wrapT = origMap?.wrapT ?? THREE.ClampToEdgeWrapping;
      blendTexture.anisotropy = origMap?.anisotropy ?? 4;

      this.bindings.push({
        mat,
        originalMap: origMap,
        canvas,
        ctx,
        blendTexture,
        usingBlend: false,
      });
    }

    if (this.bindings.length > 0) {
      const img = new Image();
      img.onload = () => {
        if (this.disposed) return;
        this.dilatedReady = true;
        if (this.lastWeight > 0.02) {
          const w = this.lastWeight;
          this.lastWeight = -1;
          this.applyWeight(w);
        }
      };
      img.src = `data:image/png;base64,${meta.dilatedPngBase64}`;
      this.dilatedImg = img;
    }
  }

  private sampleCurve(timeSec: number): number {
    const keys = this.meta.keys;
    if (!keys || keys.length === 0) return 0;
    if (keys.length === 1) return keys[0][1];
    if (timeSec <= keys[0][0]) return keys[0][1];
    if (timeSec >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];

    let lo = 0;
    let hi = keys.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid][0] <= timeSec) lo = mid;
      else hi = mid;
    }
    const dt = keys[hi][0] - keys[lo][0];
    if (dt <= 1e-5) return keys[lo][1];
    const alpha = (timeSec - keys[lo][0]) / dt;
    return keys[lo][1] + (keys[hi][1] - keys[lo][1]) * alpha;
  }

  private applyWeight(weight: number): void {
    const w = Math.max(0, Math.min(1, weight));
    if (Math.abs(w - this.lastWeight) < 0.025 && (w > 0.02 || this.lastWeight <= 0.02)) {
      return;
    }
    this.lastWeight = w;

    if (w <= 0.02) {
      for (const b of this.bindings) {
        if (b.usingBlend) {
          b.mat.map = b.originalMap;
          b.mat.needsUpdate = true;
          b.usingBlend = false;
        }
      }
      return;
    }

    if (!this.dilatedReady || !this.dilatedImg) return;
    // Smoothstep S-curve for buttery DreamWorks-style pupil expansion
    const smoothW = w * w * (3 - 2 * w);

    for (const b of this.bindings) {
      const { ctx, canvas } = b;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const origImg = b.originalMap?.image as CanvasImageSource | undefined;
      if (origImg) {
        try {
          ctx.globalAlpha = 1.0;
          ctx.drawImage(origImg, 0, 0, canvas.width, canvas.height);
        } catch {
          ctx.fillStyle = '#e8e4dc';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
      ctx.globalAlpha = smoothW;
      ctx.drawImage(this.dilatedImg, 0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1.0;
      b.blendTexture.needsUpdate = true;

      if (!b.usingBlend) {
        b.mat.map = b.blendTexture;
        b.mat.needsUpdate = true;
        b.usingBlend = true;
      }
    }
  }

  public update(timeSec: number, active: boolean): void {
    if (this.disposed || this.bindings.length === 0) return;
    if (!active) {
      this.applyWeight(0);
      return;
    }
    const raw = this.sampleCurve(timeSec);
    const minV = Number.isFinite(this.meta.minVal) ? this.meta.minVal : 0;
    const maxV = Number.isFinite(this.meta.maxVal) ? this.meta.maxVal : 1;
    const span = Math.max(0.05, maxV - minV);
    const norm = Math.max(0, Math.min(1, (raw - minV) / span));
    this.applyWeight(norm);
  }

  public reset(): void {
    if (this.disposed) return;
    this.applyWeight(0);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const b of this.bindings) {
      if (b.usingBlend) {
        b.mat.map = b.originalMap;
        b.mat.needsUpdate = true;
        b.usingBlend = false;
      }
      b.blendTexture.dispose();
    }
    this.bindings.length = 0;
    this.dilatedImg = null;
  }
}
