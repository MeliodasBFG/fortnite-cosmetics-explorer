import * as THREE from 'three';
import { getRarityPalette, type CosmeticItem } from '../types/cosmetics';

export type RigNamingConvention = 'standard' | 'unreal' | 'mixamo';

export interface BuiltHumanoidRig {
  root: THREE.Group;
  hipsBone: THREE.Bone;
  bones: THREE.Bone[];
  skeleton: THREE.Skeleton;
  hipHeight: number;
  convention: RigNamingConvention;
  materials: THREE.MeshStandardMaterial[];
}

const BONE_NAME_MAP: Record<RigNamingConvention, Record<string, string>> = {
  standard: {
    hips: 'Hips',
    spine: 'Spine',
    spine1: 'Spine1',
    spine2: 'Spine2',
    neck: 'Neck',
    head: 'Head',
    leftShoulder: 'LeftShoulder',
    leftUpperArm: 'LeftArm',
    leftLowerArm: 'LeftForeArm',
    leftHand: 'LeftHand',
    rightShoulder: 'RightShoulder',
    rightUpperArm: 'RightArm',
    rightLowerArm: 'RightForeArm',
    rightHand: 'RightHand',
    leftUpperLeg: 'LeftUpLeg',
    leftLowerLeg: 'LeftLeg',
    leftFoot: 'LeftFoot',
    rightUpperLeg: 'RightUpLeg',
    rightLowerLeg: 'RightLeg',
    rightFoot: 'RightFoot',
  },
  unreal: {
    hips: 'pelvis',
    spine: 'spine_01',
    spine1: 'spine_02',
    spine2: 'spine_03',
    neck: 'neck_01',
    head: 'head',
    leftShoulder: 'clavicle_l',
    leftUpperArm: 'upperarm_l',
    leftLowerArm: 'lowerarm_l',
    leftHand: 'hand_l',
    rightShoulder: 'clavicle_r',
    rightUpperArm: 'upperarm_r',
    rightLowerArm: 'lowerarm_r',
    rightHand: 'hand_r',
    leftUpperLeg: 'thigh_l',
    leftLowerLeg: 'calf_l',
    leftFoot: 'foot_l',
    rightUpperLeg: 'thigh_r',
    rightLowerLeg: 'calf_r',
    rightFoot: 'foot_r',
  },
  mixamo: {
    hips: 'mixamorigHips',
    spine: 'mixamorigSpine',
    spine1: 'mixamorigSpine1',
    spine2: 'mixamorigSpine2',
    neck: 'mixamorigNeck',
    head: 'mixamorigHead',
    leftShoulder: 'mixamorigLeftShoulder',
    leftUpperArm: 'mixamorigLeftArm',
    leftLowerArm: 'mixamorigLeftForeArm',
    leftHand: 'mixamorigLeftHand',
    rightShoulder: 'mixamorigRightShoulder',
    rightUpperArm: 'mixamorigRightArm',
    rightLowerArm: 'mixamorigRightForeArm',
    rightHand: 'mixamorigRightHand',
    leftUpperLeg: 'mixamorigLeftUpLeg',
    leftLowerLeg: 'mixamorigLeftLeg',
    leftFoot: 'mixamorigLeftFoot',
    rightUpperLeg: 'mixamorigRightUpLeg',
    rightLowerLeg: 'mixamorigRightLeg',
    rightFoot: 'mixamorigRightFoot',
  },
};

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function deriveCosmeticColors(
  cosmetic?: CosmeticItem | null,
  variantTag?: string | null
): { primary: THREE.Color; secondary: THREE.Color; accent: THREE.Color; armorDark: THREE.Color } {
  if (!cosmetic) {
    return {
      primary: new THREE.Color('#00d4ff'),
      secondary: new THREE.Color('#6366f1'),
      accent: new THREE.Color('#38bdf8'),
      armorDark: new THREE.Color('#1a2235'),
    };
  }

  const palette = getRarityPalette(cosmetic.rarityValue, cosmetic.seriesColors);
  const primary = new THREE.Color(palette.accentHex);
  const secondary =
    cosmetic.seriesColors && cosmetic.seriesColors.length >= 2
      ? new THREE.Color(`#${cosmetic.seriesColors[1].slice(0, 6)}`)
      : primary.clone().offsetHSL(0.08, -0.05, -0.15);

  // Variar ligeramente tono/brillo al seleccionar un estilo o variante diferente
  if (variantTag && variantTag !== 'default') {
    const shift = ((hashString(variantTag) % 100) / 100) * 0.45 - 0.22;
    primary.offsetHSL(shift, 0.05, 0.04);
    secondary.offsetHSL(-shift * 0.6, 0, -0.04);
  }

  const accent = primary.clone().offsetHSL(0, 0.1, 0.16);
  const armorDark = new THREE.Color('#151c2e').lerp(secondary, 0.18);

  return { primary, secondary, accent, armorDark };
}

/**
 * Construye un maniquí humanoide 3D con esqueleto articulado real (20 huesos)
 * y materiales PBR estilizados según el cosmético y la variante seleccionada.
 */
export function buildHumanoidReferenceRig(options?: {
  cosmetic?: CosmeticItem | null;
  variantTag?: string | null;
  convention?: RigNamingConvention;
  scale?: number;
  wireframe?: boolean;
}): BuiltHumanoidRig {
  const convention = options?.convention ?? 'standard';
  const names = BONE_NAME_MAP[convention];
  const scale = options?.scale ?? 1.0;
  const wireframe = options?.wireframe ?? false;
  const { primary, secondary, accent, armorDark } = deriveCosmeticColors(
    options?.cosmetic,
    options?.variantTag
  );

  const root = new THREE.Group();
  root.name = options?.cosmetic
    ? `ReferenceRig_${options.cosmetic.id}`
    : 'ReferenceRig_Humanoid';

  const suitMat = new THREE.MeshStandardMaterial({
    color: armorDark,
    metalness: 0.45,
    roughness: 0.42,
    wireframe,
  });

  const armorMat = new THREE.MeshStandardMaterial({
    color: primary,
    metalness: 0.68,
    roughness: 0.26,
    wireframe,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    color: secondary,
    metalness: 0.55,
    roughness: 0.32,
    wireframe,
  });

  const glowMat = new THREE.MeshStandardMaterial({
    color: accent,
    emissive: accent,
    emissiveIntensity: 1.4,
    metalness: 0.2,
    roughness: 0.15,
    wireframe,
  });

  const jointMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    metalness: 0.75,
    roughness: 0.35,
    wireframe,
  });

  const materials = [suitMat, armorMat, trimMat, glowMat, jointMat];

  const makeBone = (key: string, x: number, y: number, z: number): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = names[key];
    b.position.set(x, y, z);
    return b;
  };

  const addMesh = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number],
    rot?: [number, number, number]
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  const hipHeight = 0.98 * scale;

  // --- Jerarquía real de 20 huesos ---
  const hips = makeBone('hips', 0, hipHeight, 0);
  const spine = makeBone('spine', 0, 0.13 * scale, 0);
  const spine1 = makeBone('spine1', 0, 0.15 * scale, 0);
  const spine2 = makeBone('spine2', 0, 0.16 * scale, 0);
  const neck = makeBone('neck', 0, 0.15 * scale, 0);
  const head = makeBone('head', 0, 0.09 * scale, 0);

  hips.add(spine);
  spine.add(spine1);
  spine1.add(spine2);
  spine2.add(neck);
  neck.add(head);

  // Brazos
  const leftShoulder = makeBone('leftShoulder', 0.08 * scale, 0.1 * scale, 0);
  const leftUpperArm = makeBone('leftUpperArm', 0.15 * scale, -0.02 * scale, 0);
  const leftLowerArm = makeBone('leftLowerArm', 0, -0.27 * scale, 0);
  const leftHand = makeBone('leftHand', 0, -0.25 * scale, 0);

  spine2.add(leftShoulder);
  leftShoulder.add(leftUpperArm);
  leftUpperArm.add(leftLowerArm);
  leftLowerArm.add(leftHand);

  const rightShoulder = makeBone('rightShoulder', -0.08 * scale, 0.1 * scale, 0);
  const rightUpperArm = makeBone('rightUpperArm', -0.15 * scale, -0.02 * scale, 0);
  const rightLowerArm = makeBone('rightLowerArm', 0, -0.27 * scale, 0);
  const rightHand = makeBone('rightHand', 0, -0.25 * scale, 0);

  spine2.add(rightShoulder);
  rightShoulder.add(rightUpperArm);
  rightUpperArm.add(rightLowerArm);
  rightLowerArm.add(rightHand);

  // Piernas
  const leftUpperLeg = makeBone('leftUpperLeg', 0.11 * scale, -0.04 * scale, 0);
  const leftLowerLeg = makeBone('leftLowerLeg', 0, -0.44 * scale, 0);
  const leftFoot = makeBone('leftFoot', 0, -0.43 * scale, 0);

  hips.add(leftUpperLeg);
  leftUpperLeg.add(leftLowerLeg);
  leftLowerLeg.add(leftFoot);

  const rightUpperLeg = makeBone('rightUpperLeg', -0.11 * scale, -0.04 * scale, 0);
  const rightLowerLeg = makeBone('rightLowerLeg', 0, -0.44 * scale, 0);
  const rightFoot = makeBone('rightFoot', 0, -0.43 * scale, 0);

  hips.add(rightUpperLeg);
  rightUpperLeg.add(rightLowerLeg);
  rightLowerLeg.add(rightFoot);

  root.add(hips);

  // --- Geometría estilizada táctica acoplada a cada hueso ---
  // Pelvis / cinturón táctico
  addMesh(hips, new THREE.BoxGeometry(0.32 * scale, 0.15 * scale, 0.2 * scale), suitMat, [0, 0, 0]);
  addMesh(hips, new THREE.BoxGeometry(0.34 * scale, 0.045 * scale, 0.22 * scale), trimMat, [0, 0.04 * scale, 0]);
  addMesh(hips, new THREE.BoxGeometry(0.08 * scale, 0.05 * scale, 0.03 * scale), glowMat, [0, 0.04 * scale, 0.11 * scale]);

  // Abdomen y pecho blindado
  addMesh(spine, new THREE.CylinderGeometry(0.145 * scale, 0.135 * scale, 0.18 * scale, 12), suitMat, [0, 0.06 * scale, 0]);
  addMesh(spine1, new THREE.BoxGeometry(0.34 * scale, 0.22 * scale, 0.22 * scale), suitMat, [0, 0.06 * scale, 0]);
  addMesh(spine2, new THREE.BoxGeometry(0.38 * scale, 0.2 * scale, 0.24 * scale), armorMat, [0, 0.02 * scale, 0.01 * scale]);
  // Núcleo energético en el pecho
  addMesh(spine2, new THREE.OctahedronGeometry(0.055 * scale, 0), glowMat, [0, 0.03 * scale, 0.13 * scale]);
  // Placa dorsal
  addMesh(spine2, new THREE.BoxGeometry(0.24 * scale, 0.18 * scale, 0.06 * scale), trimMat, [0, 0.02 * scale, -0.13 * scale]);

  // Cuello y casco con visor luminoso
  addMesh(neck, new THREE.CylinderGeometry(0.055 * scale, 0.065 * scale, 0.1 * scale, 10), jointMat, [0, 0.04 * scale, 0]);
  addMesh(head, new THREE.SphereGeometry(0.125 * scale, 20, 16), armorMat, [0, 0.11 * scale, 0]);
  addMesh(head, new THREE.BoxGeometry(0.19 * scale, 0.062 * scale, 0.08 * scale), glowMat, [0, 0.12 * scale, 0.092 * scale]);
  addMesh(head, new THREE.BoxGeometry(0.06 * scale, 0.07 * scale, 0.21 * scale), trimMat, [0, 0.21 * scale, -0.01 * scale]);

  // Hombreras y brazos
  const buildArm = (upper: THREE.Bone, lower: THREE.Bone, hand: THREE.Bone, side: number) => {
    addMesh(upper, new THREE.SphereGeometry(0.078 * scale, 14, 12), armorMat, [side * 0.02 * scale, 0.01 * scale, 0]);
    addMesh(upper, new THREE.CapsuleGeometry(0.052 * scale, 0.18 * scale, 8, 12), suitMat, [0, -0.14 * scale, 0]);
    addMesh(lower, new THREE.SphereGeometry(0.048 * scale, 12, 10), jointMat, [0, 0, 0]);
    addMesh(lower, new THREE.CapsuleGeometry(0.045 * scale, 0.17 * scale, 8, 12), armorMat, [0, -0.13 * scale, 0]);
    addMesh(lower, new THREE.TorusGeometry(0.048 * scale, 0.01 * scale, 8, 16), glowMat, [0, -0.21 * scale, 0], [Math.PI / 2, 0, 0]);
    addMesh(hand, new THREE.BoxGeometry(0.065 * scale, 0.095 * scale, 0.045 * scale), trimMat, [0, -0.04 * scale, 0]);
  };

  buildArm(leftUpperArm, leftLowerArm, leftHand, 1);
  buildArm(rightUpperArm, rightLowerArm, rightHand, -1);

  // Piernas y botas
  const buildLeg = (upper: THREE.Bone, lower: THREE.Bone, foot: THREE.Bone) => {
    addMesh(upper, new THREE.SphereGeometry(0.072 * scale, 12, 10), jointMat, [0, 0, 0]);
    addMesh(upper, new THREE.CapsuleGeometry(0.068 * scale, 0.31 * scale, 8, 12), suitMat, [0, -0.22 * scale, 0]);
    addMesh(upper, new THREE.BoxGeometry(0.11 * scale, 0.16 * scale, 0.06 * scale), trimMat, [0, -0.18 * scale, 0.055 * scale]);
    addMesh(lower, new THREE.SphereGeometry(0.056 * scale, 12, 10), armorMat, [0, 0, 0.015 * scale]);
    addMesh(lower, new THREE.CapsuleGeometry(0.055 * scale, 0.3 * scale, 8, 12), armorMat, [0, -0.21 * scale, 0]);
    addMesh(lower, new THREE.TorusGeometry(0.056 * scale, 0.009 * scale, 8, 16), glowMat, [0, -0.36 * scale, 0], [Math.PI / 2, 0, 0]);
    addMesh(foot, new THREE.BoxGeometry(0.1 * scale, 0.075 * scale, 0.22 * scale), trimMat, [0, -0.035 * scale, 0.055 * scale]);
  };

  buildLeg(leftUpperLeg, leftLowerLeg, leftFoot);
  buildLeg(rightUpperLeg, rightLowerLeg, rightFoot);

  const bones = [
    hips,
    spine,
    spine1,
    spine2,
    neck,
    head,
    leftShoulder,
    leftUpperArm,
    leftLowerArm,
    leftHand,
    rightShoulder,
    rightUpperArm,
    rightLowerArm,
    rightHand,
    leftUpperLeg,
    leftLowerLeg,
    leftFoot,
    rightUpperLeg,
    rightLowerLeg,
    rightFoot,
  ];

  // Crear un SkinnedMesh ligero invisible vinculado al esqueleto para que THREE.Skeleton
  // y las herramientas estándar de exportación GLTF/inspección reconozcan un rig completo.
  const dummyGeo = new THREE.BufferGeometry();
  dummyGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], 3));
  dummyGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
  dummyGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const skeleton = new THREE.Skeleton(bones);
  const skinnedAnchor = new THREE.SkinnedMesh(
    dummyGeo,
    new THREE.MeshBasicMaterial({ visible: false })
  );
  skinnedAnchor.name = 'HumanoidSkeletonAnchor';
  skinnedAnchor.bind(skeleton);
  root.add(skinnedAnchor);

  root.updateMatrixWorld(true);

  return {
    root,
    hipsBone: hips,
    bones,
    skeleton,
    hipHeight,
    convention,
    materials,
  };
}

/**
 * Construye una malla estática SIN esqueleto (por ejemplo un cubo/tótem decorativo)
 * para comprobar y demostrar que el Estudio detecta modelos incompatibles en vez de simular bailes rotos.
 */
export function buildIncompatibleStaticProp(name = 'Objeto Estático Sin Esqueleto'): THREE.Group {
  const group = new THREE.Group();
  group.name = name;

  const baseMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    metalness: 0.7,
    roughness: 0.25,
  });
  const crystalMat = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#f59e0b',
    emissiveIntensity: 0.8,
    metalness: 0.3,
    roughness: 0.15,
  });

  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 0.22, 8), baseMat);
  pedestal.position.y = 0.11;
  pedestal.castShadow = true;
  pedestal.receiveShadow = true;
  group.add(pedestal);

  const monolith = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), crystalMat);
  monolith.position.y = 0.95;
  monolith.castShadow = true;
  group.add(monolith);

  return group;
}
