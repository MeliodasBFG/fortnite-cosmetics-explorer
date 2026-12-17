import * as THREE from 'three';
import type { EmoteMetadata } from './emoteEffectsEngine';
import type { SkinFacePosesMap, SkinFacePoseBoneDelta } from './modelLoader';

/**
 * Huesos humanoides canónicos reconocidos por el motor de compatibilidad y retargeting.
 * Soporta convenciones estándar: Mixamo, Unreal Engine (UE4/UE5/Fortnite Mannequin),
 * VRM/GLTF Humanoid y Blender Rigify.
 */
export type CanonicalBone =
  | 'hips'
  | 'spine'
  | 'spine1'
  | 'spine2'
  | 'neck'
  | 'head'
  | 'leftShoulder'
  | 'leftUpperArm'
  | 'leftLowerArm'
  | 'leftHand'
  | 'rightShoulder'
  | 'rightUpperArm'
  | 'rightLowerArm'
  | 'rightHand'
  | 'leftUpperLeg'
  | 'leftLowerLeg'
  | 'leftFoot'
  | 'rightUpperLeg'
  | 'rightLowerLeg'
  | 'rightFoot';

export type SkeletonProfile =
  | 'Mixamo'
  | 'Unreal / UE Mannequin'
  | 'Humanoid Estándar'
  | 'Blender Rigify'
  | 'No humanoide / Personalizado'
  | 'Sin esqueleto (Malla estática)';

export interface SkeletonInspection {
  hasSkeleton: boolean;
  profile: SkeletonProfile;
  totalBones: number;
  boneNames: string[];
  canonicalMap: Partial<Record<CanonicalBone, THREE.Bone>>;
  canonicalNames: Partial<Record<CanonicalBone, string>>;
  restQuaternions: Partial<Record<CanonicalBone, THREE.Quaternion>>;
  hipHeight: number;
}

export interface RetargetCompatibilityReport {
  compatible: boolean;
  compatibilityScore: number; // 0..100
  targetProfile: SkeletonProfile;
  sourceProfile: SkeletonProfile;
  matchedBones: CanonicalBone[];
  missingBones: CanonicalBone[];
  totalSourceTracks: number;
  retargetedTracks: number;
  reason: string;
  warnings: string[];
}

export interface RetargetResult {
  report: RetargetCompatibilityReport;
  clip: THREE.AnimationClip | null;
}

const CORE_REQUIRED_BONES: CanonicalBone[] = [
  'hips',
  'spine',
  'leftUpperArm',
  'rightUpperArm',
  'leftUpperLeg',
  'rightUpperLeg',
];

const BONE_PATTERNS: Array<{ canonical: CanonicalBone; patterns: RegExp[] }> = [
  {
    canonical: 'hips',
    patterns: [/^hips$/i, /^pelvis$/i, /^mixamorig:?hips$/i, /^bip01_pelvis$/i, /^root_hips$/i, /^def-spine$/i],
  },
  {
    canonical: 'spine2',
    patterns: [/^spine_?0?3$/i, /^spine2$/i, /^upperchest$/i, /^upper_chest$/i, /^mixamorig:?spine2$/i, /^def-spine\.003$/i],
  },
  {
    canonical: 'spine1',
    patterns: [/^spine_?0?2$/i, /^spine1$/i, /^chest$/i, /^mixamorig:?spine1$/i, /^def-spine\.002$/i],
  },
  {
    canonical: 'spine',
    patterns: [/^spine_?0?1$/i, /^spine$/i, /^mixamorig:?spine$/i, /^def-spine\.001$/i],
  },
  {
    canonical: 'neck',
    patterns: [/^neck_?0?1?$/i, /^mixamorig:?neck$/i, /^def-spine\.004$/i],
  },
  {
    canonical: 'head',
    patterns: [/^head$/i, /^mixamorig:?head$/i, /^def-spine\.006$/i, /^bip01_head$/i],
  },
  {
    canonical: 'leftShoulder',
    patterns: [/^leftshoulder$/i, /^clavicle_l$/i, /^l_clavicle$/i, /^shoulder\.l$/i, /^mixamorig:?leftshoulder$/i, /^def-shoulder\.l$/i],
  },
  {
    canonical: 'leftUpperArm',
    patterns: [/^left(upper)?arm$/i, /^upperarm_l$/i, /^l_upperarm$/i, /^upper_arm\.l$/i, /^mixamorig:?leftarm$/i, /^def-upper_arm\.l$/i],
  },
  {
    canonical: 'leftLowerArm',
    patterns: [/^leftforearm$/i, /^leftlowerarm$/i, /^lowerarm_l$/i, /^l_forearm$/i, /^forearm\.l$/i, /^mixamorig:?leftforearm$/i, /^def-forearm\.l$/i],
  },
  {
    canonical: 'leftHand',
    patterns: [/^lefthand$/i, /^hand_l$/i, /^l_hand$/i, /^hand\.l$/i, /^mixamorig:?lefthand$/i, /^def-hand\.l$/i],
  },
  {
    canonical: 'rightShoulder',
    patterns: [/^rightshoulder$/i, /^clavicle_r$/i, /^r_clavicle$/i, /^shoulder\.r$/i, /^mixamorig:?rightshoulder$/i, /^def-shoulder\.r$/i],
  },
  {
    canonical: 'rightUpperArm',
    patterns: [/^right(upper)?arm$/i, /^upperarm_r$/i, /^r_upperarm$/i, /^upper_arm\.r$/i, /^mixamorig:?rightarm$/i, /^def-upper_arm\.r$/i],
  },
  {
    canonical: 'rightLowerArm',
    patterns: [/^rightforearm$/i, /^rightlowerarm$/i, /^lowerarm_r$/i, /^r_forearm$/i, /^forearm\.r$/i, /^mixamorig:?rightforearm$/i, /^def-forearm\.r$/i],
  },
  {
    canonical: 'rightHand',
    patterns: [/^righthand$/i, /^hand_r$/i, /^r_hand$/i, /^hand\.r$/i, /^mixamorig:?righthand$/i, /^def-hand\.r$/i],
  },
  {
    canonical: 'leftUpperLeg',
    patterns: [/^leftupleg$/i, /^leftupperleg$/i, /^thigh_l$/i, /^l_thigh$/i, /^thigh\.l$/i, /^mixamorig:?leftupleg$/i, /^def-thigh\.l$/i],
  },
  {
    canonical: 'leftLowerLeg',
    patterns: [/^leftleg$/i, /^leftlowerleg$/i, /^calf_l$/i, /^shin_l$/i, /^shin\.l$/i, /^mixamorig:?leftleg$/i, /^def-shin\.l$/i],
  },
  {
    canonical: 'leftFoot',
    patterns: [/^leftfoot$/i, /^foot_l$/i, /^l_foot$/i, /^foot\.l$/i, /^mixamorig:?leftfoot$/i, /^def-foot\.l$/i],
  },
  {
    canonical: 'rightUpperLeg',
    patterns: [/^rightupleg$/i, /^rightupperleg$/i, /^thigh_r$/i, /^r_thigh$/i, /^thigh\.r$/i, /^mixamorig:?rightupleg$/i, /^def-thigh\.r$/i],
  },
  {
    canonical: 'rightLowerLeg',
    patterns: [/^rightleg$/i, /^rightlowerleg$/i, /^calf_r$/i, /^shin_r$/i, /^shin\.r$/i, /^mixamorig:?rightleg$/i, /^def-shin\.r$/i],
  },
  {
    canonical: 'rightFoot',
    patterns: [/^rightfoot$/i, /^foot_r$/i, /^r_foot$/i, /^foot\.r$/i, /^mixamorig:?rightfoot$/i, /^def-foot\.r$/i],
  },
];

export function canonicalizeBoneName(rawName: string): CanonicalBone | null {
  const cleaned = rawName
    .trim()
    .replace(/^Armature\|/i, '')
    .replace(/^Root\|/i, '')
    .replace(/^.*[:/]/, (prefix) => (prefix.toLowerCase().startsWith('mixamorig') ? prefix : ''));

  for (const entry of BONE_PATTERNS) {
    for (const regex of entry.patterns) {
      if (regex.test(rawName.trim()) || regex.test(cleaned)) {
        return entry.canonical;
      }
    }
  }
  return null;
}

export function detectProfileFromBoneNames(boneNames: string[]): SkeletonProfile {
  if (boneNames.length === 0) return 'Sin esqueleto (Malla estática)';
  const joined = boneNames.join(' ').toLowerCase();
  if (joined.includes('mixamorig')) return 'Mixamo';
  if (joined.includes('upperarm_l') || joined.includes('thigh_l') || joined.includes('spine_01') || joined.includes('pelvis')) {
    return 'Unreal / UE Mannequin';
  }
  if (joined.includes('def-upper_arm') || joined.includes('def-thigh')) {
    return 'Blender Rigify';
  }
  let matched = 0;
  for (const name of boneNames) {
    if (canonicalizeBoneName(name)) matched++;
  }
  if (matched >= 5) return 'Humanoid Estándar';
  return 'No humanoide / Personalizado';
}

function toValidQuaternion(val: unknown, fallback: THREE.Quaternion): THREE.Quaternion {
  if (val instanceof THREE.Quaternion) {
    return val.clone();
  }
  if (val && typeof val === 'object') {
    const r = val as Record<string, unknown>;
    const x = typeof r.x === 'number' ? r.x : typeof r._x === 'number' ? r._x : NaN;
    const y = typeof r.y === 'number' ? r.y : typeof r._y === 'number' ? r._y : NaN;
    const z = typeof r.z === 'number' ? r.z : typeof r._z === 'number' ? r._z : NaN;
    const w = typeof r.w === 'number' ? r.w : typeof r._w === 'number' ? r._w : NaN;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(w)) {
      return new THREE.Quaternion(x, y, z, w);
    }
  }
  return fallback.clone();
}

function toValidVector3(val: unknown, fallback: THREE.Vector3): THREE.Vector3 {
  if (val instanceof THREE.Vector3) {
    return val.clone();
  }
  if (val && typeof val === 'object') {
    const r = val as Record<string, unknown>;
    const x = typeof r.x === 'number' ? r.x : NaN;
    const y = typeof r.y === 'number' ? r.y : NaN;
    const z = typeof r.z === 'number' ? r.z : NaN;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return new THREE.Vector3(x, y, z);
    }
  }
  return fallback.clone();
}

export function inspectSkeleton(root: THREE.Object3D): SkeletonInspection {
  const bones: THREE.Bone[] = [];
  const seen = new Set<string>();

  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const b = obj as THREE.Bone;
      if (!seen.has(b.uuid)) {
        seen.add(b.uuid);
        bones.push(b);
      }
    }
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      const sk = (obj as THREE.SkinnedMesh).skeleton;
      if (sk) {
        for (const b of sk.bones) {
          if (!seen.has(b.uuid)) {
            seen.add(b.uuid);
            bones.push(b);
          }
        }
      }
    }
  });

  const boneNames = bones.map((b) => b.name);
  const canonicalMap: Partial<Record<CanonicalBone, THREE.Bone>> = {};
  const canonicalNames: Partial<Record<CanonicalBone, string>> = {};
  const restQuaternions: Partial<Record<CanonicalBone, THREE.Quaternion>> = {};

  for (const bone of bones) {
    // Preserve true bind-pose rest transforms as real THREE.Quaternion / THREE.Vector3 instances
    // (re-hydrating plain objects if Object3D.clone / SkeletonUtils.clone JSON-serialized userData).
    if (!(bone.userData.__initialRestQuaternion instanceof THREE.Quaternion)) {
      bone.userData.__initialRestQuaternion = toValidQuaternion(
        bone.userData.__initialRestQuaternion,
        bone.quaternion
      );
    }
    if (!(bone.userData.__initialRestPosition instanceof THREE.Vector3)) {
      bone.userData.__initialRestPosition = toValidVector3(
        bone.userData.__initialRestPosition,
        bone.position
      );
    }
    const canonical = canonicalizeBoneName(bone.name);
    if (canonical && !canonicalMap[canonical]) {
      canonicalMap[canonical] = bone;
      canonicalNames[canonical] = bone.name;
      restQuaternions[canonical] = (bone.userData.__initialRestQuaternion as THREE.Quaternion).clone();
    }
  }

  let hipHeight = 0.98;
  if (canonicalMap.hips) {
    const wp = new THREE.Vector3();
    canonicalMap.hips.getWorldPosition(wp);
    if (wp.y > 0.1) hipHeight = wp.y;
  }

  return {
    hasSkeleton: bones.length > 0,
    profile: detectProfileFromBoneNames(boneNames),
    totalBones: bones.length,
    boneNames,
    canonicalMap,
    canonicalNames,
    restQuaternions,
    hipHeight,
  };
}

/**
 * Restores every bone in `root` back to its captured initial bind-pose transform
 * so switching from one emote to another never leaves stale rotated limbs.
 */
export function resetSkeletonToRestPose(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj.userData?.__initialRestQuaternion) {
      const q = toValidQuaternion(obj.userData.__initialRestQuaternion, obj.quaternion);
      obj.userData.__initialRestQuaternion = q;
      obj.quaternion.copy(q);
    }
    if (obj.userData?.__initialRestPosition) {
      const p = toValidVector3(obj.userData.__initialRestPosition, obj.position);
      obj.userData.__initialRestPosition = p;
      obj.position.copy(p);
    }
  });
  root.updateMatrixWorld(true);
}

/**
 * Ensures orphan accessory/tail sub-armatures (e.g. `C_Root_Main_Root_Jnt` on Tigress/Tai Lung)
 * are attached to `pelvis` while preserving exact bind-pose world position, and hides any
 * legacy `Hat_Empty` placeholder mesh.
 */
export function prepareSkinHierarchyForAnimation(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  let rootBone: THREE.Object3D | null = null;
  let pelvis: THREE.Object3D | null = null;
  let handR: THREE.Object3D | null = null;
  let handL: THREE.Object3D | null = null;
  const existingNames = new Set<string>();
  const orphanTailRoots: THREE.Object3D[] = [];

  root.traverse((obj) => {
    const lower = (obj.name || '').toLowerCase();
    if (lower) existingNames.add(lower);
    if (lower === 'root' && !rootBone) {
      rootBone = obj;
    }
    if (lower === 'pelvis' && !pelvis) {
      pelvis = obj;
    }
    if (lower === 'hand_r' && !handR) {
      handR = obj;
    }
    if (lower === 'hand_l' && !handL) {
      handL = obj;
    }
    if ((obj as THREE.Mesh).isMesh && lower === 'hat_empty') {
      obj.visible = false;
    }
    if (
      !obj.userData?.__tailReparented &&
      (lower === 'c_root_main_root_jnt' || lower === 'tail_root') &&
      obj.parent &&
      obj.parent.name.toLowerCase() !== 'pelvis'
    ) {
      orphanTailRoots.push(obj);
    }
  });

  // Ensure UE emote prop/VFX attach sockets (`attach_emote_01..03`) exist directly under `root`
  // with identity upright orientation so skins missing these optional bones (e.g. Focus, Hello Neighbor)
  // NEVER fall back to rotated `pelvis` (+90 deg Z) and animate emote props/VFX 1:1 with the emote clip!
  if (rootBone) {
    const rb = rootBone as THREE.Object3D;
    for (const sock of ['attach_emote_01', 'attach_emote_02', 'attach_emote_03']) {
      if (!existingNames.has(sock)) {
        const b = new THREE.Bone();
        b.name = sock;
        b.position.set(0, 0, 0);
        b.quaternion.identity();
        b.userData.__initialRestPosition = b.position.clone();
        b.userData.__initialRestQuaternion = b.quaternion.clone();
        rb.add(b);
        existingNames.add(sock);
      }
    }
  }

  // Ensure `weapon_r` / `weapon_l` sockets exist on skins that only expose `hand_r` / `hand_l`
  if (handR && !existingNames.has('weapon_r')) {
    const wr = new THREE.Bone();
    wr.name = 'weapon_r';
    wr.position.set(0.002, -0.004, 0.034);
    wr.quaternion.identity();
    wr.userData.__initialRestPosition = wr.position.clone();
    wr.userData.__initialRestQuaternion = wr.quaternion.clone();
    (handR as THREE.Object3D).add(wr);
    existingNames.add('weapon_r');
  }
  if (handL && !existingNames.has('weapon_l')) {
    const wl = new THREE.Bone();
    wl.name = 'weapon_l';
    wl.position.set(-0.002, 0.004, -0.034);
    wl.quaternion.identity();
    wl.userData.__initialRestPosition = wl.position.clone();
    wl.userData.__initialRestQuaternion = wl.quaternion.clone();
    (handL as THREE.Object3D).add(wl);
    existingNames.add('weapon_l');
  }

  if (pelvis && orphanTailRoots.length > 0) {
    const p = pelvis as THREE.Object3D;
    for (const tail of orphanTailRoots) {
      p.attach(tail);
      tail.userData.__tailReparented = true;
      tail.userData.__initialRestQuaternion = tail.quaternion.clone();
      tail.userData.__initialRestPosition = tail.position.clone();
    }
  }

  root.updateMatrixWorld(true);
}

const UE_BODY_BONE_ALLOWLIST = new RegExp(
  '^(?:' +
    'root|pelvis|spine_0[1-5]|neck_0[1-2]|head|' +
    '(?:clavicle|upperarm|lowerarm|hand|thigh|calf|foot|ball)_[lr]|' +
    '(?:upperarm|lowerarm|thigh|calf)_twist_0[1-4]_[lr]|' +
    '(?:thumb|index|middle|ring|pinky)_(?:metacarpal|0[1-3])_[lr]|' +
    'weapon_[lr]|attach_emote_0[1-3]|prop\\d+__.*' +
    ')$',
  'i'
);

const UE_BLOCKED_FACIAL_OR_DYN =
  /(?:_lip_|_brow_|_jaw|_eye|_lid_|_cheek_|_nose_|_mouth|_tongue|_teeth|faceattach|facial_|_ear_|_chin_|moustache|whisker|^dyn_|^deform_|^cloth_|^hair_|^skirt_|^cape|^camera)/i;

function isFacialUeBone(nodeName: string): boolean {
  const lower = nodeName.trim().toLowerCase();
  if (!lower) return false;
  return (
    /^(l_|r_|c_)(lip|brow|eye|eyeball|cheek|lid|nose|mouth|jaw)/.test(lower) ||
    /^(facial_|fac_|jaw$|tongue|teeth|upper_teeth|lower_teeth)/.test(lower) ||
    /_(lip|brow|eyelid)_/.test(lower)
  );
}

/**
 * Bidirectional alias map bridging Classic Fortnite Face Rig, Emote Skeleton facial bones
 * (`r_eyeball`, `r_lid_*`), and UE5 MetaHuman / 3Lateral `FACIAL_*` skins (e.g. Aria).
 */
const UE_FACIAL_BONE_ALIASES: Record<string, string[]> = {
  c_jaw: ['facial_c_jaw', 'jaw'],
  jaw: ['facial_c_jaw', 'c_jaw'],
  facial_c_jaw: ['c_jaw', 'jaw'],
  l_eye: ['facial_l_eye', 'l_eyeball'],
  r_eye: ['facial_r_eye', 'r_eyeball'],
  l_eyeball: ['l_eye', 'facial_l_eye'],
  r_eyeball: ['r_eye', 'facial_r_eye'],
  l_lid_upper_mid: ['l_eye_lid_upper_mid', 'facial_l_eyeliduppera'],
  r_lid_upper_mid: ['r_eye_lid_upper_mid', 'facial_r_eyeliduppera'],
  l_lid_upper_inner: ['l_eye_lid_upper_mid', 'facial_l_eyeliduppera', 'facial_l_eyelidupperb'],
  r_lid_upper_inner: ['r_eye_lid_upper_mid', 'facial_r_eyeliduppera', 'facial_r_eyelidupperb'],
  l_lid_upper_outer: ['l_eye_lid_upper_mid', 'facial_l_eyeliduppera', 'facial_l_eyelidupperb'],
  r_lid_upper_outer: ['r_eye_lid_upper_mid', 'facial_r_eyeliduppera', 'facial_r_eyelidupperb'],
  l_eye_lid_upper_mid: ['l_lid_upper_mid', 'facial_l_eyeliduppera'],
  r_eye_lid_upper_mid: ['r_lid_upper_mid', 'facial_r_eyeliduppera'],
  l_lid_lower_mid: ['l_eye_lid_lower_mid', 'facial_l_eyelidlowera'],
  r_lid_lower_mid: ['r_eye_lid_lower_mid', 'facial_r_eyelidlowera'],
  l_lid_lower_inner: ['l_eye_lid_lower_mid', 'facial_l_eyelidlowera', 'facial_l_eyelidlowerb'],
  r_lid_lower_inner: ['r_eye_lid_lower_mid', 'facial_r_eyelidlowera', 'facial_r_eyelidlowerb'],
  l_lid_lower_outer: ['l_eye_lid_lower_mid', 'facial_l_eyelidlowera', 'facial_l_eyelidlowerb'],
  r_lid_lower_outer: ['r_eye_lid_lower_mid', 'facial_r_eyelidlowera', 'facial_r_eyelidlowerb'],
  l_eye_lid_lower_mid: ['l_lid_lower_mid', 'facial_l_eyelidlowera'],
  r_eye_lid_lower_mid: ['r_lid_lower_mid', 'facial_r_eyelidlowera'],
  l_lip_corner: ['facial_l_lipcorner'],
  r_lip_corner: ['facial_r_lipcorner'],
  l_lip_upper_outer: ['facial_l_lipupperouter'],
  r_lip_upper_outer: ['facial_r_lipupperouter'],
  l_lip_upper_inner: ['facial_l_lipupperouter', 'facial_c_mouthupper'],
  r_lip_upper_inner: ['facial_r_lipupperouter', 'facial_c_mouthupper'],
  l_lip_lower_outer: ['facial_l_liplowerouter'],
  r_lip_lower_outer: ['facial_r_liplowerouter'],
  l_lip_lower_inner: ['facial_l_liplowerouter', 'facial_c_mouthlower'],
  r_lip_lower_inner: ['facial_r_liplowerouter', 'facial_c_mouthlower'],
  l_lip_lower_below: ['facial_l_liplowerouter', 'facial_c_lowerliprotation'],
  r_lip_lower_below: ['facial_r_liplowerouter', 'facial_c_lowerliprotation'],
  c_lip_upper_mid: ['facial_c_mouthupper'],
  c_lip_lower_mid: ['facial_c_mouthlower', 'facial_c_lowerliprotation'],
  l_brow_mid: ['facial_l_foreheadmid', 'facial_l_foreheadin', 'facial_l_browmid'],
  r_brow_mid: ['facial_r_foreheadmid', 'facial_r_foreheadin', 'facial_r_browmid'],
  l_brow_mid_b: ['facial_l_foreheadmid', 'facial_l_browmid', 'l_brow_mid'],
  r_brow_mid_b: ['facial_r_foreheadmid', 'facial_r_browmid', 'r_brow_mid'],
  l_brow_inner: ['facial_l_foreheadin', 'l_brow_mid'],
  r_brow_inner: ['facial_r_foreheadin', 'r_brow_mid'],
  l_brow_outer: ['facial_l_foreheadout', 'facial_l_browouter'],
  r_brow_outer: ['facial_r_foreheadout', 'facial_r_browouter'],
  c_brow_mid: ['facial_c_forehead'],
  l_cheek_inner: ['facial_l_cheekinner'],
  r_cheek_inner: ['facial_r_cheekinner'],
  l_cheek_outer: ['facial_l_cheekouter', 'facial_l_cheekinner'],
  r_cheek_outer: ['facial_r_cheekouter', 'facial_r_cheekinner'],
};

const FACE_CURVE_ALIASES: Record<string, string[]> = {
  look_left_pose: ['l_eye_look_left_pose', 'r_eye_look_left_pose'],
  look_right_pose: ['l_eye_look_right_pose', 'r_eye_look_right_pose'],
  look_up_pose: ['l_eye_look_up_pose', 'r_eye_look_up_pose'],
  look_down_pose: ['l_eye_look_down_pose', 'r_eye_look_down_pose'],
  l_brow_down_pose: ['l_brow_in_dn_pose', 'l_brow_ot_dn_pose'],
  r_brow_down_pose: ['r_brow_in_dn_pose', 'r_brow_ot_dn_pose'],
  l_brow_up_pose: ['l_brow_in_up_pose', 'l_brow_ot_up_pose'],
  r_brow_up_pose: ['r_brow_in_up_pose', 'r_brow_ot_up_pose'],
  l_squint_inner_pose: ['l_lower_lid_up_pose'],
  r_squint_inner_pose: ['r_lower_lid_up_pose'],
  ctrl_expressions_eyeblinkl: ['l_blink_pose'],
  ctrl_expressions_eyeblinkr: ['r_blink_pose'],
  ctrl_expressions_eyewidenl: ['l_wide_pose'],
  ctrl_expressions_eyewidenr: ['r_wide_pose'],
  ctrl_expressions_eyelookleftl: ['look_left_pose', 'l_eye_look_left_pose'],
  ctrl_expressions_eyelookleftr: ['look_left_pose', 'r_eye_look_left_pose'],
  ctrl_expressions_eyelookrightl: ['look_right_pose', 'l_eye_look_right_pose'],
  ctrl_expressions_eyelookrightr: ['look_right_pose', 'r_eye_look_right_pose'],
  ctrl_expressions_eyelookupl: ['look_up_pose', 'l_eye_look_up_pose'],
  ctrl_expressions_eyelookupr: ['look_up_pose', 'r_eye_look_up_pose'],
  ctrl_expressions_eyelookdownl: ['look_down_pose', 'l_eye_look_down_pose'],
  ctrl_expressions_eyelookdownr: ['look_down_pose', 'r_eye_look_down_pose'],
  ctrl_expressions_browdownl: ['l_brow_down_pose', 'l_brow_in_dn_pose'],
  ctrl_expressions_browdownr: ['r_brow_down_pose', 'r_brow_in_dn_pose'],
  ctrl_expressions_browraiseinl: ['l_brow_up_pose', 'l_brow_in_up_pose'],
  ctrl_expressions_browraiseinr: ['r_brow_up_pose', 'r_brow_in_up_pose'],
  ctrl_expressions_browraiseouterl: ['l_brow_outer_up_pose', 'l_brow_up_pose'],
  ctrl_expressions_browraiseouterr: ['r_brow_outer_up_pose', 'r_brow_up_pose'],
  ctrl_expressions_mouthcornerpulll: ['l_smile_pose'],
  ctrl_expressions_mouthcornerpullr: ['r_smile_pose'],
  ctrl_expressions_mouthcornerdepressl: ['l_frown_pose'],
  ctrl_expressions_mouthcornerdepressr: ['r_frown_pose'],
  ctrl_expressions_jawopen: ['jaw_open_pose'],
  ctrl_expressions_eyecheekraisel: ['l_squint_inner_pose'],
  ctrl_expressions_eyecheekraiser: ['r_squint_inner_pose'],
  ctrl_expressions_mouthlipsnarrowl: ['l_mouth_narrow_pose'],
  ctrl_expressions_mouthlipsnarrowr: ['r_mouth_narrow_pose'],
};

function scalePoseDeltaQuat(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  weight: number,
  out: THREE.Quaternion
): void {
  let w = Math.max(-1.25, Math.min(1.25, weight));
  if (Math.abs(w) < 1e-4) {
    out.identity();
    return;
  }
  let x = qx;
  let y = qy;
  let z = qz;
  let rw = qw;
  const len = Math.hypot(x, y, z, rw);
  if (len < 1e-6) {
    out.identity();
    return;
  }
  x /= len;
  y /= len;
  z /= len;
  rw /= len;
  if (rw < 0) {
    x = -x;
    y = -y;
    z = -z;
    rw = -rw;
  }
  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }
  const halfAngle = Math.acos(Math.max(-1, Math.min(1, rw)));
  if (halfAngle < 1e-5) {
    out.identity();
    return;
  }
  const sinHalf = Math.sin(halfAngle);
  if (sinHalf < 1e-5) {
    out.identity();
    return;
  }
  const scaledHalf = Math.min(halfAngle * w, Math.PI * 0.42);
  const s = Math.sin(scaledHalf) / sinHalf;
  out.set(x * s, y * s, z * s, Math.cos(scaledHalf)).normalize();
}

function clampQuatAngle(q: THREE.Quaternion, maxRadians: number): THREE.Quaternion {
  const out = q.clone().normalize();
  if (out.w < 0) out.set(-out.x, -out.y, -out.z, -out.w);
  const w = Math.max(-1, Math.min(1, out.w));
  const halfAngle = Math.acos(w);
  if (halfAngle * 2 <= maxRadians || halfAngle < 1e-5) return out;
  const sinHalf = Math.sin(halfAngle);
  if (sinHalf < 1e-5) return new THREE.Quaternion();
  const targetHalf = maxRadians * 0.5;
  const scale = Math.sin(targetHalf) / sinHalf;
  return new THREE.Quaternion(
    out.x * scale,
    out.y * scale,
    out.z * scale,
    Math.cos(targetHalf)
  ).normalize();
}

function getWorldRestQuaternion(
  obj: THREE.Object3D,
  restQuatMap: Map<string, THREE.Quaternion>
): THREE.Quaternion {
  const chain: THREE.Object3D[] = [];
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    chain.push(cur);
    cur = cur.parent;
  }
  const acc = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i];
    const key = n.name ? n.name.toLowerCase() : '';
    const q = (key && restQuatMap.get(key)) || toValidQuaternion(n.userData?.__initialRestQuaternion, n.quaternion);
    acc.multiply(q);
  }
  return acc.normalize();
}

function isAllowedUeAnimationBone(nodeName: string): boolean {
  const n = nodeName.trim();
  if (!n) return false;
  if (n.toLowerCase().startsWith('prop')) return true;
  if (UE_BLOCKED_FACIAL_OR_DYN.test(n)) return false;
  return UE_BODY_BONE_ALLOWLIST.test(n);
}

/**
 * Parallel UE5 PostProcess AnimBP mirror bones used by stylized/large skins
 * (e.g. Theodore Peterson / Hello Neighbor's `dfrm_clavicle_* -> upperRetArm_* -> lowerRetArm_* -> handRet_*`).
 * Each entry maps `[sourceBodyBoneLower] -> list of sibling/parallel helper bone names`.
 */
const UE_PARALLEL_MIRROR_BONES: Record<string, string[]> = {
  clavicle_l: ['dfrm_clavicle_l'],
  clavicle_r: ['dfrm_clavicle_r'],
  upperarm_l: ['upperretarm_l'],
  upperarm_r: ['upperretarm_r'],
  lowerarm_l: ['lowerretarm_l'],
  lowerarm_r: ['lowerretarm_r'],
  hand_l: ['handret_l'],
  hand_r: ['handret_r'],
  thigh_l: ['upperretleg_l'],
  thigh_r: ['upperretleg_r'],
  calf_l: ['lowerretleg_l'],
  calf_r: ['lowerretleg_r'],
};

function normalizeQuatArrayWithContinuity(src: ArrayLike<number>): Float32Array {
  const out = new Float32Array(src.length);
  const q = new THREE.Quaternion();
  let prevX = 0;
  let prevY = 0;
  let prevZ = 0;
  let prevW = 1;
  let hasPrev = false;

  for (let i = 0; i < src.length; i += 4) {
    q.set(
      Number.isFinite(src[i]) ? src[i] : 0,
      Number.isFinite(src[i + 1]) ? src[i + 1] : 0,
      Number.isFinite(src[i + 2]) ? src[i + 2] : 0,
      Number.isFinite(src[i + 3]) ? src[i + 3] : 1
    );
    if (q.lengthSq() < 1e-8) q.identity();
    else q.normalize();

    if (hasPrev) {
      const dot = prevX * q.x + prevY * q.y + prevZ * q.z + prevW * q.w;
      if (dot < 0) {
        q.x = -q.x;
        q.y = -q.y;
        q.z = -q.z;
        q.w = -q.w;
      }
    }
    prevX = q.x;
    prevY = q.y;
    prevZ = q.z;
    prevW = q.w;
    hasPrev = true;

    out[i] = q.x;
    out[i + 1] = q.y;
    out[i + 2] = q.z;
    out[i + 3] = q.w;
  }
  return out;
}

function buildRestLookup(root: THREE.Object3D | null | undefined): {
  restPos: Map<string, THREE.Vector3>;
  restQuat: Map<string, THREE.Quaternion>;
  nodes: Map<string, THREE.Object3D>;
} {
  const restPos = new Map<string, THREE.Vector3>();
  const restQuat = new Map<string, THREE.Quaternion>();
  const nodes = new Map<string, THREE.Object3D>();
  if (!root) return { restPos, restQuat, nodes };

  root.traverse((obj) => {
    if (!obj.name) return;
    const key = obj.name.toLowerCase();
    if (!nodes.has(key)) {
      nodes.set(key, obj);
      const q = toValidQuaternion(obj.userData?.__initialRestQuaternion, obj.quaternion);
      const p = toValidVector3(obj.userData?.__initialRestPosition, obj.position);
      restQuat.set(key, q.normalize());
      restPos.set(key, p);
    }
  });
  return { restPos, restQuat, nodes };
}

function parseTrackName(trackName: string): { nodeName: string; property: string } {
  const lastDot = trackName.lastIndexOf('.');
  if (lastDot < 0) return { nodeName: trackName, property: '' };
  return {
    nodeName: trackName.slice(0, lastDot),
    property: trackName.slice(lastDot + 1),
  };
}

export function analyzeRetargetCompatibility(
  targetRoot: THREE.Object3D,
  sourceClip: THREE.AnimationClip
): RetargetCompatibilityReport {
  const target = inspectSkeleton(targetRoot);

  const sourceTrackNodes = new Set<string>();
  const sourceCanonicalBones = new Set<CanonicalBone>();

  for (const track of sourceClip.tracks) {
    const { nodeName } = parseTrackName(track.name);
    sourceTrackNodes.add(nodeName);
    const canonical = canonicalizeBoneName(nodeName);
    if (canonical) {
      sourceCanonicalBones.add(canonical);
    }
  }

  const sourceProfile = detectProfileFromBoneNames(Array.from(sourceTrackNodes));
  const warnings: string[] = [];

  if (!target.hasSkeleton) {
    return {
      compatible: false,
      compatibilityScore: 0,
      targetProfile: target.profile,
      sourceProfile,
      matchedBones: [],
      missingBones: Array.from(sourceCanonicalBones),
      totalSourceTracks: sourceClip.tracks.length,
      retargetedTracks: 0,
      reason:
        'El modelo 3D de la skin no contiene un esqueleto articulado (malla estática). No es posible reproducir bailes sin simular una animación incorrecta.',
      warnings: ['Importa un modelo humanoide con rig/esqueleto (GLB/glTF/FBX) o usa un maniquí articulado.'],
    };
  }

  if (sourceClip.tracks.length === 0) {
    return {
      compatible: false,
      compatibilityScore: 0,
      targetProfile: target.profile,
      sourceProfile,
      matchedBones: [],
      missingBones: [],
      totalSourceTracks: 0,
      retargetedTracks: 0,
      reason: 'El clip de animación seleccionado no contiene pistas de keyframes válidas.',
      warnings: [],
    };
  }

  if (sourceCanonicalBones.size === 0) {
    return {
      compatible: false,
      compatibilityScore: 0,
      targetProfile: target.profile,
      sourceProfile,
      matchedBones: [],
      missingBones: [],
      totalSourceTracks: sourceClip.tracks.length,
      retargetedTracks: 0,
      reason:
        'La animación seleccionada no usa un esqueleto humanoide reconocible (Mixamo, Unreal Mannequin, Humanoid estándar o Rigify).',
      warnings: ['Se ha bloqueado la reproducción para evitar deformaciones o movimientos falsos.'],
    };
  }

  const matchedBones: CanonicalBone[] = [];
  const missingBones: CanonicalBone[] = [];

  for (const bone of sourceCanonicalBones) {
    if (target.canonicalMap[bone]) {
      matchedBones.push(bone);
    } else {
      missingBones.push(bone);
    }
  }

  const compatibilityScore = Math.round(
    (matchedBones.length / Math.max(1, sourceCanonicalBones.size)) * 100
  );

  const coreMatchedCount = CORE_REQUIRED_BONES.filter((b) =>
    matchedBones.includes(b)
  ).length;

  let retargetedTracks = 0;
  for (const track of sourceClip.tracks) {
    const { nodeName, property } = parseTrackName(track.name);
    const canonical = canonicalizeBoneName(nodeName);
    if (canonical && target.canonicalMap[canonical] && (property === 'quaternion' || (property === 'position' && canonical === 'hips'))) {
      retargetedTracks++;
    }
  }

  // Regla estricta: si la compatibilidad es inferior al 45% o faltan huesos troncales críticos,
  // rechazar la combinación y avisar claramente en lugar de simular una animación incorrecta.
  if (compatibilityScore < 45 || !matchedBones.includes('hips') || coreMatchedCount < 3) {
    return {
      compatible: false,
      compatibilityScore,
      targetProfile: target.profile,
      sourceProfile,
      matchedBones,
      missingBones,
      totalSourceTracks: sourceClip.tracks.length,
      retargetedTracks: 0,
      reason: `Esqueletos incompatibles (${compatibilityScore}% de coincidencia). El modelo destino (${target.profile}) carece de huesos clave requeridos por la animación (${sourceProfile}).`,
      warnings: [
        missingBones.length > 0
          ? `Huesos faltantes: ${missingBones.slice(0, 6).join(', ')}${missingBones.length > 6 ? '...' : ''}`
          : 'No se pudo mapear la jerarquía principal de cadera y extremidades.',
      ],
    };
  }

  if (missingBones.length > 0) {
    warnings.push(
      `Retargeting parcial (${compatibilityScore}%): ${missingBones.length} hueso(s) secundarios omitidos (${missingBones.slice(0, 4).join(', ')}).`
    );
  }
  if (target.profile !== sourceProfile) {
    warnings.push(
      `Conversión automática de rig aplicada: ${sourceProfile} → ${target.profile}.`
    );
  }

  return {
    compatible: true,
    compatibilityScore,
    targetProfile: target.profile,
    sourceProfile,
    matchedBones,
    missingBones,
    totalSourceTracks: sourceClip.tracks.length,
    retargetedTracks,
    reason: `Compatible (${compatibilityScore}%): ${matchedBones.length}/${sourceCanonicalBones.size} huesos canónicos enlazados entre ${sourceProfile} y ${target.profile}.`,
    warnings,
  };
}

/**
 * Ejecuta el retargeting real de un AnimationClip al esqueleto de `targetRoot`.
 * - Remapea los nombres de pista al nombre exacto de cada hueso destino.
 * - Preserva rotaciones relativas sobre la pose de reposo cuando los perfiles difieren.
 * - Escala el desplazamiento vertical de cadera proporcionalmente a la altura del rig destino.
 */
export interface RetargetOptions {
  skinFacePoses?: SkinFacePosesMap | null;
  emoteMetadata?: EmoteMetadata | null;
}

export function retargetAnimationClip(
  targetRoot: THREE.Object3D,
  sourceClip: THREE.AnimationClip,
  sourceHipHeight = 0.931,
  sourceRoot?: THREE.Object3D | null,
  options?: RetargetOptions
): RetargetResult {
  prepareSkinHierarchyForAnimation(targetRoot);

  const report = analyzeRetargetCompatibility(targetRoot, sourceClip);
  if (!report.compatible) {
    return { report, clip: null };
  }

  const target = inspectSkeleton(targetRoot);
  const targetLookup = buildRestLookup(targetRoot);
  const sourceLookup = buildRestLookup(sourceRoot);

  const targetPelvisRest =
    targetLookup.restPos.get('pelvis') ??
    (target.canonicalMap.hips?.userData?.__initialRestPosition as THREE.Vector3 | undefined) ??
    new THREE.Vector3(0, target.hipHeight, 0);

  const sourcePelvisRest =
    sourceLookup.restPos.get('pelvis') ?? new THREE.Vector3(0, sourceHipHeight, -0.007);

  const rawPelvisRatio =
    sourcePelvisRest.y > 0.1 && targetPelvisRest.y > 0.1
      ? targetPelvisRest.y / sourcePelvisRest.y
      : sourceHipHeight > 0.05
        ? target.hipHeight / sourceHipHeight
        : 1.0;
  const hipScale = Math.max(0.35, Math.min(1.65, rawPelvisRatio));
  const sameProfile = report.sourceProfile === report.targetProfile;

  // Build exact case-insensitive node name lookup so UE-to-UE playback preserves
  // allowed body bones, fingers, attach_emote_01..03, weapon_r/l, AND animated emote prop bones
  // while strictly blocking mismatched facial/dyn bones that would deform custom skins.
  const targetNodesByLower = new Map<string, THREE.Object3D>();
  targetRoot.traverse((obj) => {
    if (obj.name) {
      const key = obj.name.toLowerCase();
      if (!targetNodesByLower.has(key)) {
        targetNodesByLower.set(key, obj);
      }
    }
  });

  const newTracks: THREE.KeyframeTrack[] = [];
  const emittedTrackNames = new Set<string>();

  // 0. Per-skin UPoseAsset facial synthesis: when the Skin provides its own baked `skinFacePoses`
  //    AND the Emote provides its original `emoteMetadata.faceCurves`, evaluate THAT skin's EXACT
  //    head anatomy directly (handling stylized anime eyelids, MetaHuman FACIAL_* rigs, and classic
  //    heads with 100% fidelity and zero cross-skeleton distortion)!
  if (
    sameProfile &&
    report.targetProfile === 'Unreal / UE Mannequin' &&
    options?.skinFacePoses &&
    options?.emoteMetadata?.faceCurves
  ) {
    const skinPoses = options.skinFacePoses;
    const faceCurves = options.emoteMetadata.faceCurves;
    const curveFps = Math.max(5, Math.min(60, options.emoteMetadata.faceCurveFps || 15));

    // Match active emote curves to this skin's PoseAsset bone deltas
    const activeEntries: Array<{ values: number[]; deltas: SkinFacePoseBoneDelta[] }> = [];
    let frameCount = 0;

    for (const [rawCurveName, curveVals] of Object.entries(faceCurves)) {
      if (!Array.isArray(curveVals) || curveVals.length === 0) continue;
      const lowerCurve = rawCurveName.trim().toLowerCase();
      let matchedList: SkinFacePoseBoneDelta[][] = [];
      if (skinPoses[lowerCurve]?.length) {
        matchedList = [skinPoses[lowerCurve]];
      } else {
        const aliases = FACE_CURVE_ALIASES[lowerCurve];
        if (aliases) {
          for (const al of aliases) {
            if (skinPoses[al]?.length) {
              matchedList.push(skinPoses[al]);
            }
          }
        }
      }
      if (matchedList.length === 0) continue;
      if (curveVals.length > frameCount) frameCount = curveVals.length;
      for (const deltas of matchedList) {
        activeEntries.push({ values: curveVals, deltas });
      }
    }

    if (activeEntries.length > 0 && frameCount >= 2) {
      // Collect every bone driven by at least one matched pose
      const boneToEntries = new Map<
        string,
        {
          targetObj: THREE.Object3D;
          hasRot: boolean;
          hasPos: boolean;
          drivers: Array<{ values: number[]; delta: SkinFacePoseBoneDelta }>;
        }
      >();

      for (const entry of activeEntries) {
        for (const d of entry.deltas) {
          if (!d?.b) continue;
          const bLower = d.b.toLowerCase();
          const targetObj = targetNodesByLower.get(bLower);
          if (!targetObj) continue;
          let bucket = boneToEntries.get(bLower);
          if (!bucket) {
            bucket = { targetObj, hasRot: false, hasPos: false, drivers: [] };
            boneToEntries.set(bLower, bucket);
          }
          if (d.q && d.q.length === 4) bucket.hasRot = true;
          if (d.p && d.p.length === 3) bucket.hasPos = true;
          bucket.drivers.push({ values: entry.values, delta: d });
        }
      }

      const times = new Float32Array(frameCount);
      const clipDur = Math.max(0.05, sourceClip.duration || (frameCount - 1) / curveFps);
      for (let fi = 0; fi < frameCount; fi++) {
        times[fi] = Math.min(clipDur, fi / curveFps);
      }

      const stepQ = new THREE.Quaternion();
      const accQ = new THREE.Quaternion();
      const outQ = new THREE.Quaternion();
      const accP = new THREE.Vector3();
      const outP = new THREE.Vector3();

      for (const [bLower, info] of boneToEntries.entries()) {
        const tgtRestQ = (
          targetLookup.restQuat.get(bLower) ?? info.targetObj.quaternion
        ).clone().normalize();
        const tgtRestP = (
          targetLookup.restPos.get(bLower) ?? info.targetObj.position
        ).clone();

        const rotOut = info.hasRot ? new Float32Array(frameCount * 4) : null;
        const posOut = info.hasPos ? new Float32Array(frameCount * 3) : null;
        let maxRotAngle = 0;
        let maxPosDisp = 0;

        for (let fi = 0; fi < frameCount; fi++) {
          accQ.identity();
          accP.set(0, 0, 0);

          for (const drv of info.drivers) {
            const w = fi < drv.values.length ? drv.values[fi] : drv.values[drv.values.length - 1];
            if (!Number.isFinite(w) || Math.abs(w) < 0.003) continue;
            if (drv.delta.q) {
              scalePoseDeltaQuat(
                drv.delta.q[0],
                drv.delta.q[1],
                drv.delta.q[2],
                drv.delta.q[3],
                w,
                stepQ
              );
              // Exact UE UPoseAsset additive composition: stepQ * accQ
              accQ.premultiply(stepQ).normalize();
            }
            if (drv.delta.p) {
              accP.x += drv.delta.p[0] * w;
              accP.y += drv.delta.p[1] * w;
              accP.z += drv.delta.p[2] * w;
            }
          }

          if (rotOut) {
            const clampedAcc = clampQuatAngle(accQ, (42 * Math.PI) / 180);
            const ang = 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(clampedAcc.w))));
            if (ang > maxRotAngle) maxRotAngle = ang;
            outQ.copy(clampedAcc).multiply(tgtRestQ).normalize();
            rotOut[fi * 4 + 0] = outQ.x;
            rotOut[fi * 4 + 1] = outQ.y;
            rotOut[fi * 4 + 2] = outQ.z;
            rotOut[fi * 4 + 3] = outQ.w;
          }

          if (posOut) {
            const len = accP.length();
            if (len > maxPosDisp) maxPosDisp = len;
            if (len > 0.045) accP.multiplyScalar(0.045 / len);
            outP.copy(tgtRestP).add(accP);
            posOut[fi * 3 + 0] = outP.x;
            posOut[fi * 3 + 1] = outP.y;
            posOut[fi * 3 + 2] = outP.z;
          }
        }

        if (rotOut && maxRotAngle > 0.004) {
          const tName = `${info.targetObj.name}.quaternion`;
          emittedTrackNames.add(tName);
          newTracks.push(
            new THREE.QuaternionKeyframeTrack(
              tName,
              times.slice(),
              normalizeQuatArrayWithContinuity(rotOut)
            )
          );
        }
        if (posOut && maxPosDisp > 0.0003) {
          const tName = `${info.targetObj.name}.position`;
          emittedTrackNames.add(tName);
          newTracks.push(new THREE.VectorKeyframeTrack(tName, times.slice(), posOut));
        }
      }
    }
  }

  for (const track of sourceClip.tracks) {
    const { nodeName, property } = parseTrackName(track.name);
    const lowerName = nodeName.toLowerCase();

    // Direct 1-to-1 pass-through for UE-to-UE verified body & prop bones, PLUS safe world-aligned
    // delta retargeting for facial bones (jaws, lips, eyes, eyelids, brows) when source rest pose is known.
    if (sameProfile && report.targetProfile === 'Unreal / UE Mannequin') {
      if (!isAllowedUeAnimationBone(nodeName)) {
        // Safe world-aligned delta retargeting for facial bones (NEVER raw copy, NEVER without source rest pose!)
        if (isFacialUeBone(nodeName) && sourceLookup.nodes.has(lowerName)) {
          let faceTargetObj = targetNodesByLower.get(lowerName);
          if (!faceTargetObj) {
            const aliases = UE_FACIAL_BONE_ALIASES[lowerName];
            if (aliases) {
              for (const al of aliases) {
                const candidate = targetNodesByLower.get(al);
                if (candidate) {
                  faceTargetObj = candidate;
                  break;
                }
              }
            }
          }

          if (faceTargetObj) {
            const srcNode = sourceLookup.nodes.get(lowerName)!;
            const srcRestQ = sourceLookup.restQuat.get(lowerName)!.clone();
            const srcRestQInv = srcRestQ.clone().invert();
            const tgtKey = faceTargetObj.name.toLowerCase();
            const tgtRestQ = (
              targetLookup.restQuat.get(tgtKey) ?? faceTargetObj.quaternion
            ).clone();

            const srcWorldRest = getWorldRestQuaternion(srcNode, sourceLookup.restQuat);
            const tgtWorldRest = getWorldRestQuaternion(faceTargetObj, targetLookup.restQuat);
            const qAlign = tgtWorldRest.clone().invert().multiply(srcWorldRest).normalize();
            const qAlignInv = qAlign.clone().invert();

            if (property === 'quaternion' && track instanceof THREE.QuaternionKeyframeTrack) {
              const tName = `${faceTargetObj.name}.quaternion`;
              if (!emittedTrackNames.has(tName)) {
                const outValues = new Float32Array(track.values.length);
                const qSample = new THREE.Quaternion();
                const qDelta = new THREE.Quaternion();
                const qAligned = new THREE.Quaternion();
                const qOut = new THREE.Quaternion();
                let maxDeltaAngle = 0;

                for (let i = 0; i < track.values.length; i += 4) {
                  qSample
                    .set(track.values[i], track.values[i + 1], track.values[i + 2], track.values[i + 3])
                    .normalize();
                  qDelta.copy(srcRestQInv).multiply(qSample).normalize();
                  if (qDelta.w < 0) qDelta.set(-qDelta.x, -qDelta.y, -qDelta.z, -qDelta.w);
                  const ang = 2 * Math.acos(Math.max(-1, Math.min(1, qDelta.w)));
                  if (ang > maxDeltaAngle) maxDeltaAngle = ang;

                  const clamped = clampQuatAngle(qDelta, (42 * Math.PI) / 180);
                  qAligned.copy(qAlign).multiply(clamped).multiply(qAlignInv).normalize();
                  qOut.copy(tgtRestQ).multiply(qAligned).normalize();
                  outValues[i] = qOut.x;
                  outValues[i + 1] = qOut.y;
                  outValues[i + 2] = qOut.z;
                  outValues[i + 3] = qOut.w;
                }

                // Skip dead constant facial tracks (0 motion) to keep playback lean
                if (maxDeltaAngle > 0.005) {
                  emittedTrackNames.add(tName);
                  newTracks.push(
                    new THREE.QuaternionKeyframeTrack(
                      tName,
                      track.times.slice(),
                      normalizeQuatArrayWithContinuity(outValues)
                    )
                  );
                }
              }
            } else if (property === 'position' && track instanceof THREE.VectorKeyframeTrack) {
              // Only apply facial position deltas when source & target facial rest frames are close (<60°),
              // preventing stretching on stylized non-humanoid faces while preserving lip/brow smiles on human skins!
              const restDiffDot = Math.abs(srcWorldRest.dot(tgtWorldRest));
              if (restDiffDot >= Math.cos((60 * Math.PI) / 360)) {
                const srcRestP = sourceLookup.restPos.get(lowerName);
                const tgtRestP = targetLookup.restPos.get(tgtKey);
                const tName = `${faceTargetObj.name}.position`;
                if (srcRestP && tgtRestP && !emittedTrackNames.has(tName)) {
                  const outValues = new Float32Array(track.values.length);
                  const delta = new THREE.Vector3();
                  const outPos = new THREE.Vector3();
                  let maxDisp = 0;

                  for (let i = 0; i < track.values.length; i += 3) {
                    delta.set(
                      track.values[i] - srcRestP.x,
                      track.values[i + 1] - srcRestP.y,
                      track.values[i + 2] - srcRestP.z
                    );
                    const len = delta.length();
                    if (len > maxDisp) maxDisp = len;
                    if (len > 0.018) {
                      delta.multiplyScalar(0.018 / len);
                    }
                    delta.applyQuaternion(qAlign);
                    outPos.copy(tgtRestP).add(delta);
                    outValues[i] = outPos.x;
                    outValues[i + 1] = outPos.y;
                    outValues[i + 2] = outPos.z;
                  }

                  if (maxDisp > 0.0004) {
                    emittedTrackNames.add(tName);
                    newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), outValues));
                  }
                }
              }
            }
          }
        }
        // Drop dyn / cloth / camera / unknown facial tracks without source rest pose
        continue;
      }

      const exactObj = targetNodesByLower.get(lowerName);
      if (
        exactObj &&
        (property === 'quaternion' || property === 'position' || property === 'scale')
      ) {
        const exactNode = exactObj.name;
        const canonical = canonicalizeBoneName(nodeName);
        const isPropBone = lowerName.startsWith('prop');
        const isRoot = lowerName === 'root';
        const isAttachEmote = lowerName.startsWith('attach_emote');

        if (property === 'scale' && isPropBone && track instanceof THREE.VectorKeyframeTrack) {
          const tName = `${exactNode}.scale`;
          if (!emittedTrackNames.has(tName)) {
            emittedTrackNames.add(tName);
            newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), track.values.slice()));
          }
          continue;
        }

        if (property === 'quaternion' && track instanceof THREE.QuaternionKeyframeTrack) {
          const outValues = normalizeQuatArrayWithContinuity(track.values);
          const tName = `${exactNode}.quaternion`;
          if (!emittedTrackNames.has(tName)) {
            emittedTrackNames.add(tName);
            newTracks.push(new THREE.QuaternionKeyframeTrack(tName, track.times.slice(), outValues));
          }

          // Drive parallel UE5 Retarget/Helper sibling chains (e.g. Hello Neighbor's
          // `dfrm_clavicle_* -> upperRetArm_* -> lowerRetArm_* -> handRet_*`) via exact
          // rest-pose delta retargeting so skinned helper limbs follow every dance cleanly!
          const mirrorNames = UE_PARALLEL_MIRROR_BONES[lowerName];
          if (mirrorNames && mirrorNames.length > 0) {
            const srcMainRest = (
              sourceLookup.restQuat.get(lowerName) ??
              targetLookup.restQuat.get(lowerName) ??
              new THREE.Quaternion()
            ).clone();
            const srcMainRestInv = srcMainRest.clone().invert();
            const qAnim = new THREE.Quaternion();
            const qDelta = new THREE.Quaternion();
            const qMirrorOut = new THREE.Quaternion();

            for (const mLower of mirrorNames) {
              const mirrorObj = targetNodesByLower.get(mLower);
              if (!mirrorObj) continue;
              // Skip if mirror is already a direct child of the main bone (avoid double rotation)
              if (mirrorObj.parent?.name.toLowerCase() === lowerName) continue;

              const mTrackName = `${mirrorObj.name}.quaternion`;
              if (emittedTrackNames.has(mTrackName)) continue;

              const mirrorRest = (
                targetLookup.restQuat.get(mLower) ?? mirrorObj.quaternion
              ).clone().normalize();
              const mValues = new Float32Array(outValues.length);

              for (let i = 0; i < outValues.length; i += 4) {
                qAnim.set(outValues[i], outValues[i + 1], outValues[i + 2], outValues[i + 3]);
                qDelta.copy(srcMainRestInv).multiply(qAnim);
                qMirrorOut.copy(mirrorRest).multiply(qDelta).normalize();
                mValues[i] = qMirrorOut.x;
                mValues[i + 1] = qMirrorOut.y;
                mValues[i + 2] = qMirrorOut.z;
                mValues[i + 3] = qMirrorOut.w;
              }

              emittedTrackNames.add(mTrackName);
              newTracks.push(
                new THREE.QuaternionKeyframeTrack(
                  mTrackName,
                  track.times.slice(),
                  normalizeQuatArrayWithContinuity(mValues)
                )
              );
            }
          }
          continue;
        }

        if (property === 'position' && track instanceof THREE.VectorKeyframeTrack) {
          if (canonical === 'hips') {
            // UE EBoneTranslationRetargetingMode::AnimationScaled — crucial for short/large
            // characters like Po (pelvis y=0.549m vs standard 0.931m) so legs stay grounded!
            const srcVals = track.values;
            const outVals = new Float32Array(srcVals.length);
            for (let i = 0; i < srcVals.length; i += 3) {
              const sx = Number.isFinite(srcVals[i]) ? srcVals[i] : sourcePelvisRest.x;
              const sy = Number.isFinite(srcVals[i + 1]) ? srcVals[i + 1] : sourcePelvisRest.y;
              const sz = Number.isFinite(srcVals[i + 2]) ? srcVals[i + 2] : sourcePelvisRest.z;
              outVals[i] = targetPelvisRest.x + (sx - sourcePelvisRest.x) * hipScale;
              outVals[i + 1] = targetPelvisRest.y + (sy - sourcePelvisRest.y) * hipScale;
              outVals[i + 2] = targetPelvisRest.z + (sz - sourcePelvisRest.z) * hipScale;
            }
            const tName = `${exactNode}.position`;
            if (!emittedTrackNames.has(tName)) {
              emittedTrackNames.add(tName);
              newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), outVals));
            }
            continue;
          }

          if (isPropBone) {
            const tName = `${exactNode}.position`;
            if (!emittedTrackNames.has(tName)) {
              emittedTrackNames.add(tName);
              newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), track.values.slice()));
            }
            continue;
          }

          if (isAttachEmote) {
            const srcVals = track.values;
            const outVals = new Float32Array(srcVals.length);
            for (let i = 0; i < srcVals.length; i += 3) {
              outVals[i] = (Number.isFinite(srcVals[i]) ? srcVals[i] : 0) * hipScale;
              outVals[i + 1] = (Number.isFinite(srcVals[i + 1]) ? srcVals[i + 1] : 0) * hipScale;
              outVals[i + 2] = (Number.isFinite(srcVals[i + 2]) ? srcVals[i + 2] : 0) * hipScale;
            }
            const tName = `${exactNode}.position`;
            if (!emittedTrackNames.has(tName)) {
              emittedTrackNames.add(tName);
              newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), outVals));
            }
            continue;
          }

          if (isRoot) {
            // Keep traversal emotes centered cleanly on the pedestal (preserve vertical jump Y, clamp horizontal drift)
            const srcVals = track.values;
            const outVals = new Float32Array(srcVals.length);
            for (let i = 0; i < srcVals.length; i += 3) {
              const rx = Number.isFinite(srcVals[i]) ? srcVals[i] : 0;
              const ry = Number.isFinite(srcVals[i + 1]) ? srcVals[i + 1] : 0;
              const rz = Number.isFinite(srcVals[i + 2]) ? srcVals[i + 2] : 0;
              outVals[i] = Math.max(-0.85, Math.min(0.85, rx * hipScale));
              outVals[i + 1] = ry * hipScale;
              outVals[i + 2] = Math.max(-0.85, Math.min(0.85, rz * hipScale));
            }
            const tName = `${exactNode}.position`;
            if (!emittedTrackNames.has(tName)) {
              emittedTrackNames.add(tName);
              newTracks.push(new THREE.VectorKeyframeTrack(tName, track.times.slice(), outVals));
            }
            continue;
          }
        }
        // All other body bones keep EBoneTranslationRetargetingMode::Skeleton (rest translations untouched!)
        continue;
      }
    }

    const canonical = canonicalizeBoneName(nodeName);
    if (!canonical) continue;

    const targetBoneName = target.canonicalNames[canonical];
    if (!targetBoneName) continue;

    if (property === 'quaternion' && track instanceof THREE.QuaternionKeyframeTrack) {
      const targetRest = target.restQuaternions[canonical] ?? new THREE.Quaternion();
      const srcValues = track.values;
      const outValues = new Float32Array(srcValues.length);

      if (sameProfile) {
        const qNorm = new THREE.Quaternion();
        for (let i = 0; i < srcValues.length; i += 4) {
          const x = Number.isFinite(srcValues[i]) ? srcValues[i] : 0;
          const y = Number.isFinite(srcValues[i + 1]) ? srcValues[i + 1] : 0;
          const z = Number.isFinite(srcValues[i + 2]) ? srcValues[i + 2] : 0;
          const w = Number.isFinite(srcValues[i + 3]) ? srcValues[i + 3] : 1;
          qNorm.set(x, y, z, w);
          if (qNorm.lengthSq() < 1e-8) qNorm.identity();
          else qNorm.normalize();
          outValues[i] = qNorm.x;
          outValues[i + 1] = qNorm.y;
          outValues[i + 2] = qNorm.z;
          outValues[i + 3] = qNorm.w;
        }
      } else {
        // Calcular variación relativa respecto al primer frame y aplicarla sobre la pose de reposo destino
        // evitando invertir ejes o deformar longitudes de hueso entre rigs distintos
        const q0 = new THREE.Quaternion(
          Number.isFinite(srcValues[0]) ? srcValues[0] : 0,
          Number.isFinite(srcValues[1]) ? srcValues[1] : 0,
          Number.isFinite(srcValues[2]) ? srcValues[2] : 0,
          Number.isFinite(srcValues[3]) ? srcValues[3] : 1
        );
        if (q0.lengthSq() < 1e-8) q0.identity();
        else q0.normalize();
        const q0Inv = q0.clone().invert();
        const qCur = new THREE.Quaternion();
        const qDelta = new THREE.Quaternion();
        const qOut = new THREE.Quaternion();

        for (let i = 0; i < srcValues.length; i += 4) {
          qCur.set(
            Number.isFinite(srcValues[i]) ? srcValues[i] : 0,
            Number.isFinite(srcValues[i + 1]) ? srcValues[i + 1] : 0,
            Number.isFinite(srcValues[i + 2]) ? srcValues[i + 2] : 0,
            Number.isFinite(srcValues[i + 3]) ? srcValues[i + 3] : 1
          );
          if (qCur.lengthSq() < 1e-8) qCur.identity();
          else qCur.normalize();
          qDelta.copy(q0Inv).multiply(qCur);
          qOut.copy(targetRest).multiply(qDelta).normalize();
          outValues[i] = qOut.x;
          outValues[i + 1] = qOut.y;
          outValues[i + 2] = qOut.z;
          outValues[i + 3] = qOut.w;
        }
      }

      newTracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${targetBoneName}.quaternion`,
          track.times.slice(),
          outValues
        )
      );
    } else if (
      property === 'position' &&
      canonical === 'hips' &&
      track instanceof THREE.VectorKeyframeTrack
    ) {
      const srcValues = track.values;
      const outValues = new Float32Array(srcValues.length);
      const targetHipsPos =
        target.canonicalMap.hips?.position ?? new THREE.Vector3(0, target.hipHeight, 0);
      const baseX = srcValues.length >= 1 && Number.isFinite(srcValues[0]) ? srcValues[0] : 0;
      const baseY =
        srcValues.length >= 2 && Number.isFinite(srcValues[1]) ? srcValues[1] : sourceHipHeight;
      const baseZ = srcValues.length >= 3 && Number.isFinite(srcValues[2]) ? srcValues[2] : 0;

      for (let i = 0; i < srcValues.length; i += 3) {
        const dx = (Number.isFinite(srcValues[i]) ? srcValues[i] : baseX) - baseX;
        const dy = (Number.isFinite(srcValues[i + 1]) ? srcValues[i + 1] : baseY) - baseY;
        const dz = (Number.isFinite(srcValues[i + 2]) ? srcValues[i + 2] : baseZ) - baseZ;
        outValues[i] = targetHipsPos.x + dx * hipScale;
        outValues[i + 1] = targetHipsPos.y + dy * hipScale;
        outValues[i + 2] = targetHipsPos.z + dz * hipScale;
      }

      newTracks.push(
        new THREE.VectorKeyframeTrack(
          `${targetBoneName}.position`,
          track.times.slice(),
          outValues
        )
      );
    }
    // Pistas .scale y .position de huesos que no son hips se descartan deliberadamente
    // para impedir estiramientos o deformaciones del personaje al combinar esqueletos.
  }

  const retargetedClip = new THREE.AnimationClip(
    `${sourceClip.name}_retargeted`,
    sourceClip.duration,
    newTracks
  );

  return {
    report: {
      ...report,
      retargetedTracks: newTracks.length,
    },
    clip: retargetedClip,
  };
}

export interface PoseSafetyCheck {
  safe: boolean;
  checkedFrames: number;
  maxQuaternionError: number;
  maxScaleDeviation: number;
  hasNaN: boolean;
}

/**
 * Comprueba matemáticamente a lo largo de varios fotogramas que un clip retargeteado
 * NO deforma el personaje (cuaterniones unitarios, escalas intactas ~1.0, posiciones finitas).
 */
export function validateRetargetedPoseSafety(
  targetRoot: THREE.Object3D,
  clip: THREE.AnimationClip
): PoseSafetyCheck {
  const inspection = inspectSkeleton(targetRoot);
  const mixer = new THREE.AnimationMixer(targetRoot);
  const action = mixer.clipAction(clip);
  action.play();

  const samples = [0, 0.25, 0.5, 0.75, 1.0];
  let maxQuatErr = 0;
  let maxScaleDev = 0;
  let hasNaN = false;
  const wp = new THREE.Vector3();

  for (const frac of samples) {
    mixer.setTime(clip.duration * frac);
    targetRoot.updateMatrixWorld(true);

    for (const bone of Object.values(inspection.canonicalMap)) {
      if (!bone) continue;
      bone.getWorldPosition(wp);
      if (
        !Number.isFinite(wp.x) ||
        !Number.isFinite(wp.y) ||
        !Number.isFinite(wp.z) ||
        Math.abs(wp.x) > 50 ||
        Math.abs(wp.y) > 50 ||
        Math.abs(wp.z) > 50
      ) {
        hasNaN = true;
      }

      const qErr = Math.abs(bone.quaternion.length() - 1.0);
      if (!Number.isFinite(qErr)) hasNaN = true;
      else if (qErr > maxQuatErr) maxQuatErr = qErr;

      const sDev = Math.max(
        Math.abs(bone.scale.x - 1.0),
        Math.abs(bone.scale.y - 1.0),
        Math.abs(bone.scale.z - 1.0)
      );
      if (!Number.isFinite(sDev)) hasNaN = true;
      else if (sDev > maxScaleDev) maxScaleDev = sDev;
    }
  }

  action.stop();
  mixer.stopAllAction();
  resetSkeletonToRestPose(targetRoot);

  return {
    safe: !hasNaN && maxQuatErr < 1e-2 && maxScaleDev < 1e-2,
    checkedFrames: samples.length,
    maxQuaternionError: maxQuatErr,
    maxScaleDeviation: maxScaleDev,
    hasNaN,
  };
}
