import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Loaded3DAsset } from './modelLoader';
import { analyzePickaxeGeometry, type PickaxeGeometryInfo } from './pickaxeSwingVfx';
import { GliderEffectsController } from './gliderEffects';
import {
  CompanionDynamicEyeController,
  EmoteEffectsController,
} from './emoteEffectsEngine';

export interface LockerAttachmentsInput {
  backpack?: Loaded3DAsset | null;
  pickaxe?: Loaded3DAsset | null;
  pickaxeName?: string;
  shoe?: Loaded3DAsset | null;
  glider?: Loaded3DAsset | null;
  gliderName?: string;
  sidekick?: Loaded3DAsset | null;
  showPickaxe?: boolean;
  showGlider?: boolean;
}

export interface MountedLockerHandle {
  mountedSlots: {
    backpack: boolean;
    pickaxe: boolean;
    shoe: boolean;
    glider: boolean;
    sidekick: boolean;
  };
  pickaxeObject: THREE.Object3D | null;
  pickaxeGeomInfo: PickaxeGeometryInfo | null;
  hasSidekickEmote: boolean;
  sidekickClipNames: string[];
  triggerSidekickEmote: () => boolean;
  playSidekickClip: (clipName: string) => boolean;
  triggerGliderDeploy: () => boolean;
  update: (elapsedSec: number) => void;
  cleanup: () => void;
}

interface SkinBoneLookup {
  bonesByLower: Map<string, THREE.Bone>;
  restQuatByLower: Map<string, THREE.Quaternion>;
  innerRoot: THREE.Object3D;
}

function buildSkinBoneLookup(skinRoot: THREE.Object3D): SkinBoneLookup {
  const bonesByLower = new Map<string, THREE.Bone>();
  const restQuatByLower = new Map<string, THREE.Quaternion>();

  skinRoot.updateMatrixWorld(true);

  skinRoot.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const key = obj.name.toLowerCase();
      if (!bonesByLower.has(key)) {
        bonesByLower.set(key, obj as THREE.Bone);
      }
    }
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      const skel = (obj as THREE.SkinnedMesh).skeleton;
      if (skel) {
        const tmpMat = new THREE.Matrix4();
        const tmpPos = new THREE.Vector3();
        const tmpQuat = new THREE.Quaternion();
        const tmpScale = new THREE.Vector3();
        for (let i = 0; i < skel.bones.length; i++) {
          const bone = skel.bones[i];
          const key = bone.name.toLowerCase();
          if (!bonesByLower.has(key)) {
            bonesByLower.set(key, bone);
          }
          if (!restQuatByLower.has(key) && skel.boneInverses[i]) {
            // Exact bind/rest-pose world orientation of the bone in skin mesh local space
            tmpMat.copy(skel.boneInverses[i]).invert();
            tmpMat.decompose(tmpPos, tmpQuat, tmpScale);
            if (Number.isFinite(tmpQuat.x) && tmpQuat.lengthSq() > 1e-6) {
              restQuatByLower.set(key, tmpQuat.normalize().clone());
            }
          }
        }
      }
    }
  });

  // `LoadedAuthorizedAsset` wraps the actual normalized GLTF scene as children[0]
  const innerRoot = skinRoot.children[0] ?? skinRoot;
  return { bonesByLower, restQuatByLower, innerRoot };
}

function findFirstBone(
  lookup: SkinBoneLookup,
  candidates: string[]
): { bone: THREE.Bone; restQuat: THREE.Quaternion } | null {
  for (const name of candidates) {
    const key = name.toLowerCase();
    const bone = lookup.bonesByLower.get(key);
    if (bone) {
      const restQuat = lookup.restQuatByLower.get(key);
      if (restQuat) {
        return { bone, restQuat: restQuat.clone() };
      }
      const fallbackQ = new THREE.Quaternion();
      bone.getWorldQuaternion(fallbackQ);
      return { bone, restQuat: fallbackQ };
    }
  }
  return null;
}

function enableShadowsAndNoCull(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child.userData) {
      delete child.userData.__initialRestQuaternion;
      delete child.userData.__initialRestPosition;
    }
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
        m.frustumCulled = false;
      }
    }
  });
}

/**
 * Mounts Backpack, Pickaxe, Shoes/Kicks, and Glider simultaneously onto a loaded Fortnite
 * character skin using exact UE Mannequin skeleton bones & 1:1 Fortnite proportions.
 */
export function mountLockerItemsOnSkin(
  skinRoot: THREE.Object3D,
  sceneRoot: THREE.Object3D,
  attachments: LockerAttachmentsInput
): MountedLockerHandle {
  const addedCleanups: Array<() => void> = [];
  const mountedSlots = {
    backpack: false,
    pickaxe: false,
    shoe: false,
    glider: false,
    sidekick: false,
  };
  let pickaxeObject: THREE.Object3D | null = null;
  let pickaxeGeomInfo: PickaxeGeometryInfo | null = null;

  const lookup = buildSkinBoneLookup(skinRoot);
  const skinBox = new THREE.Box3().setFromObject(skinRoot);

  // 1. Back Bling / Pet Carrier -> spine_05 (fallback spine_04 / spine_03 / spine_02 / chest)
  if (attachments.backpack) {
    const target = findFirstBone(lookup, [
      'spine_05',
      'spine_04',
      'spine_03',
      'spine_02',
      'upperchest',
      'chest',
      'mixamorigspine2',
    ]);
    if (target) {
      const cloned = cloneSkinned(attachments.backpack.scene);
      enableShadowsAndNoCull(cloned);

      // Counter-rotate UE spine bone twist so backpack sits upright facing backward (-Z)
      const pivot = new THREE.Group();
      pivot.name = 'LockerSlot_Backpack';
      pivot.quaternion.copy(target.restQuat).invert();

      // Adapt Z depth for broad/round skins (e.g. Po) so back blings & pets never sink into torso
      const spineWorld = new THREE.Vector3();
      target.bone.getWorldPosition(spineWorld);
      const backDepth = Number.isFinite(skinBox.min.z)
        ? Math.min(-0.055, Math.max(-0.22, (skinBox.min.z - spineWorld.z) * 0.72))
        : -0.055;

      const offsetGroup = new THREE.Group();
      offsetGroup.position.set(0, 0.02, backDepth);
      offsetGroup.add(cloned);
      pivot.add(offsetGroup);

      target.bone.add(pivot);
      mountedSlots.backpack = true;
      addedCleanups.push(() => {
        target.bone.remove(pivot);
      });
    }
  }

  // 2. Pickaxe -> weapon_r (fallback hand_r / RightHand) + optional Dual-Wield offhand on weapon_l
  if (attachments.pickaxe && attachments.showPickaxe !== false) {
    const rightTarget = findFirstBone(lookup, [
      'weapon_r',
      'hand_r',
      'righthand',
      'mixamorigrighthand',
      'r_hand',
    ]);
    if (rightTarget) {
      const cloned = cloneSkinned(attachments.pickaxe.scene);
      enableShadowsAndNoCull(cloned);

      // Detect dual-wield pickaxes that export two distinct weapon meshes (main + offhand)
      const leftTarget = findFirstBone(lookup, [
        'weapon_l',
        'hand_l',
        'lefthand',
        'mixamoriglefthand',
        'l_hand',
      ]);
      const meshChildren: THREE.Mesh[] = [];
      cloned.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          meshChildren.push(obj as THREE.Mesh);
        }
      });
      const offhandMesh =
        leftTarget && meshChildren.length >= 2
          ? meshChildren.find((m) =>
              /offhand|_l$|_left|left_|dual_l/i.test(m.name)
            ) ?? null
          : null;

      // Analyze blade/head geometry so swords & axes ALWAYS lead with their sharp cutting edge
      // rather than slapping with the flat face during forward/diagonal swings!
      const geomInfo = analyzePickaxeGeometry(cloned, attachments.pickaxeName);
      const edgeYawOffset = geomInfo.edgeAlongX ? Math.PI * 0.5 : 0;

      if (offhandMesh && leftTarget) {
        // Detach offhand mesh from right-hand clone and mount cleanly onto left hand
        const leftClone = cloneSkinned(attachments.pickaxe.scene);
        enableShadowsAndNoCull(leftClone);
        const offhandName = offhandMesh.name;
        cloned.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh && obj.name === offhandName) {
            obj.visible = false;
          }
        });
        leftClone.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh && obj.name !== offhandName) {
            obj.visible = false;
          }
        });

        const pivotL = new THREE.Group();
        pivotL.name = 'LockerSlot_PickaxeLeft';
        pivotL.quaternion.copy(leftTarget.restQuat).invert();

        const gripL = new THREE.Group();
        gripL.rotation.set(Math.PI * 0.34, -0.1 - edgeYawOffset, -0.18);
        gripL.position.set(0.02, 0.02, 0.04);
        gripL.add(leftClone);
        pivotL.add(gripL);

        leftTarget.bone.add(pivotL);
        addedCleanups.push(() => {
          leftTarget.bone.remove(pivotL);
        });
      }

      const pivot = new THREE.Group();
      pivot.name = 'LockerSlot_Pickaxe';
      pivot.quaternion.copy(rightTarget.restQuat).invert();

      // Natural Fortnite right-hand grip angle: positive X tilts +Y blade FORWARD (+Z) & UP (+Y),
      // positive Z tilts slightly outward (-X) away from wide torsos (e.g. Po),
      // and edgeYawOffset rotates blades whose cutting edge is along ±X by 90° so the edge leads!
      const grip = new THREE.Group();
      grip.rotation.set(Math.PI * 0.34, 0.1 + edgeYawOffset, 0.18);
      grip.position.set(-0.02, 0.02, 0.04);
      grip.add(cloned);
      pivot.add(grip);

      rightTarget.bone.add(pivot);
      pickaxeObject = cloned;
      pickaxeGeomInfo = geomInfo;
      mountedSlots.pickaxe = true;
      addedCleanups.push(() => {
        rightTarget.bone.remove(pivot);
      });
    }
  }

  // 3. Shoes / Kicks -> Fortnite CosmeticShoes share the exact UE Mannequin skeleton
  //    (root, pelvis, thigh_l/r, calf_l/r, foot_l/r, ball_l/r). Rebinding the Shoe
  //    SkinnedMesh directly onto the Skin's matching bones makes both shoes track
  //    every jump, kick, and toe bend in real time!
  if (attachments.shoe) {
    const cloned = cloneSkinned(attachments.shoe.scene);
    enableShadowsAndNoCull(cloned);

    let boundSkinnedCount = 0;
    cloned.traverse((child) => {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = child as THREE.SkinnedMesh;
        const origSkel = sm.skeleton;
        if (origSkel && origSkel.bones.length > 0) {
          let matched = 0;
          const mappedBones = origSkel.bones.map((sb) => {
            const skinBone = lookup.bonesByLower.get(sb.name.toLowerCase());
            if (skinBone) {
              matched++;
              return skinBone;
            }
            return sb;
          });
          if (matched >= 2) {
            const inverses = origSkel.boneInverses.map((m) => m.clone());
            const sharedSkeleton = new THREE.Skeleton(mappedBones, inverses);
            sm.bind(sharedSkeleton, sm.bindMatrix.clone());
            boundSkinnedCount++;
          }
        }
      }
    });

    if (boundSkinnedCount > 0) {
      const shoeWrapper = new THREE.Group();
      shoeWrapper.name = 'LockerSlot_Shoes';
      // Slight scale boost (1.03) avoids z-fighting against base skin sneakers
      shoeWrapper.scale.setScalar(1.025);
      shoeWrapper.add(cloned);
      lookup.innerRoot.add(shoeWrapper);
      mountedSlots.shoe = true;
      addedCleanups.push(() => {
        lookup.innerRoot.remove(shoeWrapper);
      });
    } else {
      // Static fallback: place at floor level aligned with feet
      const shoeFallback = new THREE.Group();
      shoeFallback.name = 'LockerSlot_ShoesStatic';
      shoeFallback.add(cloned);
      lookup.innerRoot.add(shoeFallback);
      mountedSlots.shoe = true;
      addedCleanups.push(() => {
        lookup.innerRoot.remove(shoeFallback);
      });
    }
  }

  // 4. Glider -> hovering showcase canopy cleanly framed right above the character
  //    with genuine GliderDeploy + LobbyIdle skeletal animation + GliderEffectsController VFX!
  let gliderPivot: THREE.Group | null = null;
  let gliderBaseY = 1.92;
  let gliderMixer: THREE.AnimationMixer | null = null;
  let gliderIdleAction: THREE.AnimationAction | null = null;
  let gliderDeployAction: THREE.AnimationAction | null = null;
  let gliderVfx: GliderEffectsController | null = null;
  let gliderDeployTimer = 0;
  let gliderDeployDur = 0.95;
  let lastGliderElapsed = 0;

  const triggerGliderDeploy = (): boolean => {
    if (!gliderPivot) return false;
    let dur = 0.95;
    if (gliderDeployAction && gliderMixer) {
      dur = Math.max(0.85, Math.min(4.5, gliderDeployAction.getClip().duration || 1.6));
      if (gliderIdleAction && gliderIdleAction.isRunning()) {
        gliderIdleAction.fadeOut(0.12);
      }
      gliderDeployAction.enabled = true;
      gliderDeployAction.paused = false;
      gliderDeployAction.setLoop(THREE.LoopOnce, 1);
      gliderDeployAction.clampWhenFinished = false;
      gliderDeployAction.reset().setEffectiveWeight(1).fadeIn(0.08).play();
      gliderMixer.update(0);
    }
    gliderDeployDur = dur;
    gliderDeployTimer = dur;
    gliderVfx?.triggerDeploy(dur);
    return true;
  };

  if (attachments.glider && attachments.showGlider !== false) {
    const cloned = cloneSkinned(attachments.glider.scene);
    enableShadowsAndNoCull(cloned);

    const gBox = new THREE.Box3().setFromObject(cloned);
    const gSize = new THREE.Vector3();
    const gCenter = new THREE.Vector3();
    gBox.getSize(gSize);
    gBox.getCenter(gCenter);
    const maxDim = Math.max(gSize.x, gSize.y, gSize.z);
    if (maxDim > 0.001) {
      const targetSpan = 1.85;
      const scale = Math.min(1.22, targetSpan / maxDim);
      cloned.scale.multiplyScalar(scale);
      cloned.position.set(-gCenter.x * scale, -gBox.min.y * scale, -gCenter.z * scale);
    }

    const skinTopY = Number.isFinite(skinBox.max.y) ? Math.min(2.0, Math.max(1.3, skinBox.max.y)) : 1.78;
    gliderBaseY = Math.max(1.78, skinTopY + 0.15);

    gliderPivot = new THREE.Group();
    gliderPivot.name = 'LockerSlot_Glider';
    gliderPivot.position.set(0, gliderBaseY, -0.14);
    gliderPivot.rotation.set(0.09, 0, 0);
    gliderPivot.add(cloned);
    sceneRoot.add(gliderPivot);
    mountedSlots.glider = true;

    if (attachments.glider.animations.length > 0) {
      gliderMixer = new THREE.AnimationMixer(cloned);
      const idleClip =
        attachments.glider.animations.find((c) => c.name === 'LobbyIdle') ??
        attachments.glider.animations[0];
      const deployClip = attachments.glider.animations.find((c) => c.name === 'GliderDeploy') ?? null;

      gliderIdleAction = gliderMixer.clipAction(idleClip);
      gliderIdleAction.setLoop(THREE.LoopRepeat, Infinity);
      gliderIdleAction.play();

      if (deployClip) {
        gliderDeployAction = gliderMixer.clipAction(deployClip);
        gliderDeployAction.setLoop(THREE.LoopOnce, 1);
        gliderDeployAction.clampWhenFinished = false;
        gliderMixer.addEventListener('finished', (ev: { action: THREE.AnimationAction }) => {
          if (ev.action === gliderDeployAction && gliderIdleAction) {
            gliderIdleAction.enabled = true;
            gliderIdleAction.paused = false;
            gliderIdleAction.reset().setEffectiveWeight(1).fadeIn(0.25).play();
          }
        });
      }
      gliderMixer.update(0);
    }

    gliderVfx = new GliderEffectsController(sceneRoot);
    gliderVfx.attachToGlider(cloned, attachments.glider.gliderEffects ?? null, attachments.gliderName);
    triggerGliderDeploy();

    const pivotRef = gliderPivot;
    const gMixerRef = gliderMixer;
    const gVfxRef = gliderVfx;
    addedCleanups.push(() => {
      gMixerRef?.stopAllAction();
      gVfxRef?.dispose();
      sceneRoot.remove(pivotRef);
    });
  }

  // 5. Sidekick / Companion -> stands right beside the skin on the pedestal with its own real idle,
  //    CompanionEmote (+ Niagara VFX + dilating puppy eyes!), and extra clips (Interact / ReactHappy / ActionExtra)!
  let sidekickMixer: THREE.AnimationMixer | null = null;
  let sidekickIdleAction: THREE.AnimationAction | null = null;
  let sidekickEmoteAction: THREE.AnimationAction | null = null;
  const sidekickActionsByName = new Map<string, THREE.AnimationAction>();
  let activeSidekickClip = 'LobbyIdle';
  let sidekickEffectsCtrl: EmoteEffectsController | null = null;
  let sidekickEyeCtrl: CompanionDynamicEyeController | null = null;
  let lastSidekickElapsed = 0;

  if (attachments.sidekick) {
    const cloned = cloneSkinned(attachments.sidekick.scene);
    enableShadowsAndNoCull(cloned);

    const sBox = new THREE.Box3().setFromObject(cloned);
    const sSize = new THREE.Vector3();
    const sCenter = new THREE.Vector3();
    sBox.getSize(sSize);
    sBox.getCenter(sCenter);
    const maxDim = Math.max(sSize.x, sSize.y, sSize.z);
    let scale = 1.0;
    if (maxDim > 0.001) {
      // Keep companions naturally companion-sized next to a ~1.75m Fortnite character
      if (maxDim > 1.15) scale = 0.85 / maxDim;
      else if (maxDim < 0.25) scale = 0.55 / maxDim;
    }
    cloned.scale.multiplyScalar(scale);
    cloned.position.set(-sCenter.x * scale, -sBox.min.y * scale, -sCenter.z * scale);

    const sidekickPivot = new THREE.Group();
    sidekickPivot.name = 'LockerSlot_Sidekick';
    sidekickPivot.position.set(0.72, 0, 0.16);
    sidekickPivot.rotation.set(0, -0.22, 0);
    sidekickPivot.add(cloned);
    sceneRoot.add(sidekickPivot);
    mountedSlots.sidekick = true;

    const anims = attachments.sidekick.animations ?? [];
    const idleClip = anims.find((c) => c.name === 'LobbyIdle') ?? anims[0] ?? null;

    if (anims.length > 0) {
      sidekickMixer = new THREE.AnimationMixer(cloned);
      for (const clip of anims) {
        const act = sidekickMixer.clipAction(clip);
        const isIdle = clip === idleClip || clip.name === 'LobbyIdle';
        act.setLoop(isIdle ? THREE.LoopRepeat : THREE.LoopOnce, isIdle ? Infinity : 1);
        act.clampWhenFinished = false;
        sidekickActionsByName.set(clip.name, act);
        if (isIdle && !sidekickIdleAction) sidekickIdleAction = act;
        if (clip.name === 'CompanionEmote') sidekickEmoteAction = act;
      }

      if (sidekickIdleAction) {
        sidekickIdleAction.play();
      }

      sidekickMixer.addEventListener('finished', (ev: { action: THREE.AnimationAction }) => {
        if (ev.action !== sidekickIdleAction) {
          activeSidekickClip = 'LobbyIdle';
          sidekickEffectsCtrl?.setEnabled(false);
          sidekickEyeCtrl?.reset();
          if (sidekickIdleAction) {
            sidekickIdleAction.enabled = true;
            sidekickIdleAction.paused = false;
            sidekickIdleAction.reset().setEffectiveWeight(1).fadeIn(0.25).play();
          }
        }
      });
      sidekickMixer.update(0);
    }

    const compMeta = attachments.sidekick.companionEmoteMetadata;
    if (compMeta && (compMeta.props.length > 0 || compMeta.vfx.length > 0)) {
      sidekickEffectsCtrl = new EmoteEffectsController(cloned, compMeta);
      sidekickEffectsCtrl.setEnabled(false);
    }
    const eyeMeta = attachments.sidekick.companionEyeAnim;
    if (eyeMeta) {
      sidekickEyeCtrl = new CompanionDynamicEyeController(cloned, eyeMeta);
    }

    const mixerRef = sidekickMixer;
    const fxRef = sidekickEffectsCtrl;
    const eyeRef = sidekickEyeCtrl;
    addedCleanups.push(() => {
      fxRef?.dispose();
      eyeRef?.dispose();
      mixerRef?.stopAllAction();
      sceneRoot.remove(sidekickPivot);
    });
  }

  const playSidekickClip = (clipName: string): boolean => {
    if (!sidekickMixer) return false;
    const targetAct =
      sidekickActionsByName.get(clipName) ??
      (clipName === 'LobbyIdle' ? sidekickIdleAction : null);
    if (!targetAct) return false;

    for (const act of sidekickActionsByName.values()) {
      if (act !== targetAct && act.isRunning()) {
        act.fadeOut(0.18);
      }
    }
    activeSidekickClip = clipName;
    targetAct.enabled = true;
    targetAct.paused = false;
    targetAct.reset().setEffectiveWeight(1).fadeIn(0.18).play();
    sidekickMixer.update(0);

    const isEmote = clipName === 'CompanionEmote';
    sidekickEffectsCtrl?.setEnabled(isEmote);
    if (!isEmote) {
      sidekickEyeCtrl?.reset();
    }
    return true;
  };

  return {
    mountedSlots,
    pickaxeObject,
    pickaxeGeomInfo,
    hasSidekickEmote: Boolean(sidekickEmoteAction),
    sidekickClipNames: Array.from(sidekickActionsByName.keys()),
    triggerSidekickEmote: () => playSidekickClip('CompanionEmote'),
    playSidekickClip,
    triggerGliderDeploy,
    update: (elapsedSec: number) => {
      if (gliderPivot) {
        const dtG = Math.max(0, Math.min(0.05, elapsedSec - lastGliderElapsed));
        lastGliderElapsed = elapsedSec;
        if (gliderMixer && dtG > 0) gliderMixer.update(dtG);
        if (gliderDeployTimer > 0) {
          gliderDeployTimer = Math.max(0, gliderDeployTimer - dtG);
          const p = 1 - gliderDeployTimer / Math.max(0.2, gliderDeployDur);
          if (!gliderDeployAction) {
            const c1 = 1.45;
            const c3 = c1 + 1;
            const e = 1 + c3 * Math.pow(Math.min(1, p * 1.15) - 1, 3) + c1 * Math.pow(Math.min(1, p * 1.15) - 1, 2);
            const s = Math.max(0.2, 0.22 + 0.78 * e);
            gliderPivot.scale.set(s, Math.max(0.32, s), s);
          } else {
            gliderPivot.scale.set(1, 1, 1);
          }
          const settle = 1 - Math.pow(1 - p, 3);
          gliderPivot.rotation.x = -0.28 * (1 - settle) + 0.09 * settle;
          gliderPivot.position.y = gliderBaseY + Math.sin(p * Math.PI) * 0.15 + Math.sin(elapsedSec * 1.6) * 0.055 * settle;
          gliderPivot.rotation.z = Math.sin(elapsedSec * 1.1) * 0.045;
          if (gliderDeployTimer <= 0) gliderPivot.scale.set(1, 1, 1);
        } else {
          gliderPivot.scale.set(1, 1, 1);
          gliderPivot.rotation.x = 0.09;
          gliderPivot.position.y = gliderBaseY + Math.sin(elapsedSec * 1.6) * 0.055;
          gliderPivot.rotation.z = Math.sin(elapsedSec * 1.1) * 0.045;
        }
        gliderVfx?.update(dtG);
      }
      if (sidekickMixer) {
        const dt = Math.max(0, Math.min(0.05, elapsedSec - lastSidekickElapsed));
        lastSidekickElapsed = elapsedSec;
        if (dt > 0) sidekickMixer.update(dt);
        const emoteRunning =
          activeSidekickClip === 'CompanionEmote' && Boolean(sidekickEmoteAction?.isRunning());
        if (sidekickEffectsCtrl && emoteRunning && sidekickEmoteAction) {
          sidekickEffectsCtrl.update(sidekickEmoteAction.time);
        }
        if (sidekickEyeCtrl) {
          sidekickEyeCtrl.update(sidekickEmoteAction?.time ?? 0, emoteRunning);
        }
      }
    },
    cleanup: () => {
      for (const fn of addedCleanups) {
        try {
          fn();
        } catch {
          // ignore cleanup edge cases
        }
      }
    },
  };
}
