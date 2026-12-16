import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  analyzeRetargetCompatibility,
  canonicalizeBoneName,
  inspectSkeleton,
  prepareSkinHierarchyForAnimation,
  resetSkeletonToRestPose,
  retargetAnimationClip,
  validateRetargetedPoseSafety,
} from './retargeting';
import { EmoteEffectsController, findBoneByName } from './emoteEffectsEngine';
import { buildHumanoidReferenceRig, buildIncompatibleStaticProp } from './humanoidRig';
import { PROCEDURAL_EMOTE_LIBRARY } from './emoteAnimations';
import { parse3DBuffer } from './modelLoader';

describe('Motor de compatibilidad de esqueletos, texturas PBR y retargeting 3D', () => {
  it('canoniza nombres de huesos de Mixamo, Unreal Mannequin, Standard y Rigify', () => {
    expect(canonicalizeBoneName('mixamorigHips')).toBe('hips');
    expect(canonicalizeBoneName('pelvis')).toBe('hips');
    expect(canonicalizeBoneName('upperarm_l')).toBe('leftUpperArm');
    expect(canonicalizeBoneName('mixamorigRightForeArm')).toBe('rightLowerArm');
    expect(canonicalizeBoneName('thigh_r')).toBe('rightUpperLeg');
    expect(canonicalizeBoneName('DEF-forearm.L')).toBe('leftLowerArm');
    expect(canonicalizeBoneName('RandomCustomPropBone')).toBeNull();
  });

  it('realiza retargeting real Mixamo → Unreal sin deformar el personaje', () => {
    const ueRig = buildHumanoidReferenceRig({ convention: 'unreal', scale: 1.1 });
    const mixamoClip = PROCEDURAL_EMOTE_LIBRARY[0].buildClip('mixamo');
    // Añadir deliberadamente una pista de escala maliciosa que deformaría un personaje si no se filtrara
    mixamoClip.tracks.push(
      new THREE.VectorKeyframeTrack('mixamorigLeftArm.scale', [0, 1], [1, 1, 1, 5, 0.2, 4])
    );

    const inspection = inspectSkeleton(ueRig.root);
    expect(inspection.hasSkeleton).toBe(true);
    expect(inspection.profile).toBe('Unreal / UE Mannequin');
    expect(inspection.totalBones).toBe(20);

    const { report, clip } = retargetAnimationClip(ueRig.root, mixamoClip);
    expect(report.compatible).toBe(true);
    expect(report.compatibilityScore).toBe(100);
    expect(report.sourceProfile).toBe('Mixamo');
    expect(report.targetProfile).toBe('Unreal / UE Mannequin');
    expect(clip).not.toBeNull();

    const trackNames = clip!.tracks.map((t) => t.name);
    expect(trackNames).toContain('pelvis.position');
    expect(trackNames).toContain('upperarm_l.quaternion');
    expect(trackNames).toContain('thigh_r.quaternion');
    // Confirmar que las pistas .scale fueron descartadas para evitar deformación
    expect(trackNames.some((n) => n.endsWith('.scale'))).toBe(false);

    // Verificar matemáticamente en múltiples fotogramas que NO hay deformación ni NaN
    const safety = validateRetargetedPoseSafety(ueRig.root, clip!);
    expect(safety.safe).toBe(true);
    expect(safety.hasNaN).toBe(false);
    expect(safety.maxScaleDeviation).toBeLessThan(1e-3);
    expect(safety.maxQuaternionError).toBeLessThan(1e-3);
  });

  it('cambia realmente el clip de animación al cambiar entre distintos identificadores de baile (1-a-1)', () => {
    const emoteClipRegistry = new Map<string, THREE.AnimationClip>([
      ['EID_VictoryGroove', PROCEDURAL_EMOTE_LIBRARY[0].buildClip('mixamo')],
      ['EID_RobotWave', PROCEDURAL_EMOTE_LIBRARY[2].buildClip('mixamo')],
    ]);

    const resolveEmoteClipById = (emoteId: string): THREE.AnimationClip | null => {
      return emoteClipRegistry.get(emoteId) ?? null;
    };

    const clipA = resolveEmoteClipById('EID_VictoryGroove');
    const clipB = resolveEmoteClipById('EID_RobotWave');
    const clipUnlinked = resolveEmoteClipById('EID_SinRecursoReal');

    expect(clipA).not.toBeNull();
    expect(clipB).not.toBeNull();
    // Un baile sin recurso NO debe recibir nunca un clip compartido de demostración
    expect(clipUnlinked).toBeNull();

    // Confirmar que cambiar de baile cambia realmente el clip, su duración y sus keyframes
    expect(clipA!.name).not.toBe(clipB!.name);
    expect(clipA!.duration).not.toBe(clipB!.duration);
    expect(Array.from(clipA!.tracks[0].values)).not.toEqual(Array.from(clipB!.tracks[0].values));
  });

  it('carga correctamente materiales PBR y texturas incrustadas desde un modelo glTF estándar', async () => {
    // En entorno Node de Vitest (sin DOM/WebView2), proveer shim mínimo de `self` y `createImageBitmap`
    // para que GLTFLoader ejecute su pipeline completo de carga de texturas PBR sobre el PNG incrustado.
    const g = globalThis as unknown as Record<string, unknown>;
    const prevSelf = g.self;
    const prevBitmap = g.createImageBitmap;
    const prevProgress = g.ProgressEvent;
    g.self = globalThis;
    g.ProgressEvent = class ProgressEvent extends Event {
      constructor(type: string) {
        super(type);
      }
    };
    g.createImageBitmap = async (blob: Blob) => {
      expect(blob.type).toBe('image/png');
      expect(blob.size).toBeGreaterThan(20);
      return { width: 1, height: 1, close: () => {} };
    };

    try {
      // 1x1 PNG cian válido incrustado como data URI + geometría triangular mínima con UVs y material PBR
      const pngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      // 3 vertices pos (36 bytes) + 3 UVs (24 bytes) = 60 bytes
      const bin = new ArrayBuffer(60);
      const f32 = new Float32Array(bin);
      f32.set([0, 0, 0, 1, 0, 0, 0.5, 1.8, 0], 0);
      f32.set([0, 0, 1, 0, 0.5, 1], 9);
      const binB64 = btoa(String.fromCharCode(...new Uint8Array(bin)));

      const gltfJson = {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0, name: 'TexturedSkinMesh' }],
        meshes: [
          {
            name: 'ArmorChest',
            primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }],
          },
        ],
        materials: [
          {
            name: 'ArmorPBR',
            pbrMetallicRoughness: {
              baseColorTexture: { index: 0 },
              metallicFactor: 0.6,
              roughnessFactor: 0.3,
            },
          },
        ],
        textures: [{ source: 0, name: 'Skin_Albedo_Tex' }],
        images: [{ uri: `data:image/png;base64,${pngBase64}`, mimeType: 'image/png' }],
        buffers: [{ uri: `data:application/octet-stream;base64,${binB64}`, byteLength: 60 }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 24, target: 34962 },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1.8, 0] },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
        ],
      };

      const buf = new TextEncoder().encode(JSON.stringify(gltfJson)).buffer;
      const loaded = await parse3DBuffer(buf, 'Skin_PBR_Test.gltf');
      expect(loaded.format).toBe('gltf');
      expect(loaded.hasPbrMaterials).toBe(true);
      expect(loaded.materialCount).toBeGreaterThanOrEqual(1);
      expect(loaded.textures.length).toBeGreaterThanOrEqual(1);
      expect(loaded.textures[0].channel).toBe('Albedo/BaseColor');
      expect(loaded.textures[0].width).toBe(1);
      expect(loaded.textures[0].height).toBe(1);
      expect(loaded.meshNames).toContain('TexturedSkinMesh');
    } finally {
      g.self = prevSelf;
      g.createImageBitmap = prevBitmap;
      g.ProgressEvent = prevProgress;
    }
  });

  it('rechaza mallas estáticas sin esqueleto en vez de simular una animación incorrecta', () => {
    const staticProp = buildIncompatibleStaticProp('TotemTest');
    const clip = PROCEDURAL_EMOTE_LIBRARY[1].buildClip('standard');

    const result = retargetAnimationClip(staticProp, clip);
    expect(result.report.compatible).toBe(false);
    expect(result.report.compatibilityScore).toBe(0);
    expect(result.clip).toBeNull();
    expect(result.report.reason).toContain('no contiene un esqueleto articulado');
  });

  it('rechaza esqueletos no humanoides incompatibles', () => {
    const spiderRoot = new THREE.Group();
    const b1 = new THREE.Bone();
    b1.name = 'SpiderAbdomen';
    const b2 = new THREE.Bone();
    b2.name = 'SpiderLegFront1';
    b1.add(b2);
    spiderRoot.add(b1);

    const clip = PROCEDURAL_EMOTE_LIBRARY[0].buildClip('standard');
    const report = analyzeRetargetCompatibility(spiderRoot, clip);
    expect(report.compatible).toBe(false);
    expect(report.compatibilityScore).toBe(0);
  });

  it('preserva huesos de objetos UE (attach_emote_01, prop0__root) y restaura pose de reposo al cambiar baile', () => {
    const ueRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    const pelvis = ueRig.root.getObjectByName('pelvis')!;
    const attachBone = new THREE.Bone();
    attachBone.name = 'attach_emote_01';
    const propBone = new THREE.Bone();
    propBone.name = 'prop0__root';
    attachBone.add(propBone);
    pelvis.add(attachBone);

    // Capture initial bind pose
    inspectSkeleton(ueRig.root);
    const upperArm = ueRig.root.getObjectByName('upperarm_l')!;
    const originalQuat = upperArm.quaternion.clone();

    // Mutate pose as if mid-dance, then reset
    upperArm.quaternion.setFromEuler(new THREE.Euler(1.2, 0.4, -0.7));
    resetSkeletonToRestPose(ueRig.root);
    expect(upperArm.quaternion.angleTo(originalQuat)).toBeLessThan(1e-5);

    // Build a genuine Unreal Engine clip containing canonical UE bones + attach_emote_01 & prop0__root tracks
    const ueClip = new THREE.AnimationClip('UE_Emote_With_Prop', 1.0, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.98, 0, 0, 1.05, 0]),
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
      new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 1], [0, 0, 0, 1, -0.2, 0, 0, 0.98]),
      new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('thigh_r.quaternion', [0, 1], [0, 0, 0, 1, -0.1, 0, 0, 0.995]),
      new THREE.VectorKeyframeTrack('attach_emote_01.position', [0, 1], [0, 0, 0, 0.2, 0.5, 0]),
      new THREE.QuaternionKeyframeTrack('prop0__root.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.7071, 0, 0.7071]),
    ]);

    const { report, clip } = retargetAnimationClip(ueRig.root, ueClip);
    expect(report.compatible).toBe(true);
    expect(clip).not.toBeNull();
    const names = clip!.tracks.map((t) => t.name);
    expect(names).toContain('attach_emote_01.position');
    expect(names).toContain('prop0__root.quaternion');
  });

  it('protege skins con proporciones/rigs especiales (Po pelvis corta, Hello Neighbor upperRetArm, faciales bloqueados)', () => {
    const ueRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    const pelvis = ueRig.root.getObjectByName('pelvis')!;
    const head = ueRig.root.getObjectByName('head')!;
    const spine2 = ueRig.root.getObjectByName('spine_03')!;

    // Simular Po (pelvis baja a 0.55m) + huesos faciales bajo faceAttach con rotación 110° distinta
    pelvis.position.set(0, 0.55, -0.02);
    const faceAttach = new THREE.Bone();
    faceAttach.name = 'faceAttach';
    const lipBone = new THREE.Bone();
    lipBone.name = 'R_lip_upper_outer';
    lipBone.quaternion.setFromEuler(new THREE.Euler(1.6, 0.3, -0.4));
    faceAttach.add(lipBone);
    head.add(faceAttach);

    // Simular Hello Neighbor (brazos paralelos dfrm_clavicle_l -> upperRetArm_l -> lowerRetArm_l)
    const dfrmClav = new THREE.Bone();
    dfrmClav.name = 'dfrm_clavicle_l';
    const upperRet = new THREE.Bone();
    upperRet.name = 'upperRetArm_l';
    const lowerRet = new THREE.Bone();
    lowerRet.name = 'lowerRetArm_l';
    dfrmClav.add(upperRet);
    upperRet.add(lowerRet);
    spine2.add(dfrmClav);

    // Simular cola huérfana de Tigresa/Tai Lung bajo la raíz del armature
    const tailRoot = new THREE.Bone();
    tailRoot.name = 'C_Root_Main_Root_Jnt';
    ueRig.root.add(tailRoot);

    inspectSkeleton(ueRig.root);

    // Source emote skeleton con pelvis estándar 0.931m
    const srcRoot = new THREE.Group();
    const srcPelvis = new THREE.Bone();
    srcPelvis.name = 'pelvis';
    srcPelvis.position.set(0, 0.931, -0.007);
    srcRoot.add(srcPelvis);

    const ueClip = new THREE.AnimationClip('UE_Emote_With_Facial', 1.0, [
      new THREE.VectorKeyframeTrack('pelvis.position', [0, 1], [0, 0.931, -0.007, 0, 1.131, -0.007]),
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('clavicle_l.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 1], [0, 0, 0, 1, 0.3, 0, 0, 0.954]),
      new THREE.QuaternionKeyframeTrack('lowerarm_l.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.4, 0, 0.916]),
      new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 1], [0, 0, 0, 1, -0.2, 0, 0, 0.98]),
      new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('thigh_r.quaternion', [0, 1], [0, 0, 0, 1, -0.1, 0, 0, 0.995]),
      // Pista facial que destrozaba caras si se pasaba cruda
      new THREE.QuaternionKeyframeTrack('R_lip_upper_outer.quaternion', [0, 1], [0, 0, -0.707, 0.707, 0, 0, -0.707, 0.707]),
    ]);

    const { report, clip } = retargetAnimationClip(ueRig.root, ueClip, 0.931, srcRoot);
    expect(report.compatible).toBe(true);
    expect(clip).not.toBeNull();

    const names = clip!.tracks.map((t) => t.name);
    // 1. Hueso facial estrictamente bloqueado
    expect(names).not.toContain('R_lip_upper_outer.quaternion');
    // 2. Brazos paralelos de Hello Neighbor animados automáticamente
    expect(names).toContain('dfrm_clavicle_l.quaternion');
    expect(names).toContain('upperRetArm_l.quaternion');
    expect(names).toContain('lowerRetArm_l.quaternion');
    // 3. Pelvis escalada proporcionalmente a Po (0.55m, NO 0.931m!)
    const pelvisPosTrack = clip!.tracks.find((t) => t.name === 'pelvis.position')!;
    expect(pelvisPosTrack.values[1]).toBeCloseTo(0.55, 2);
    expect(pelvisPosTrack.values[4]).toBeCloseTo(0.55 + 0.2 * (0.55 / 0.931), 2);
    // 4. Cola huérfana reemparentada a pelvis
    expect(tailRoot.parent?.name).toBe('pelvis');
  });

  it('mantiene attach_emote_01..03 y VFX centrados en mundo-ARRIBA (sin rotar +90° por pelvis)', () => {
    const skinRoot = new THREE.Group();
    const rootBone = new THREE.Bone();
    rootBone.name = 'root';
    const pelvis = new THREE.Bone();
    pelvis.name = 'pelvis';
    pelvis.position.set(0, 0.98, 0);
    pelvis.quaternion.set(0, 0, Math.SQRT1_2, Math.SQRT1_2); // +90° Z como UE Mannequin
    rootBone.add(pelvis);
    skinRoot.add(rootBone);

    prepareSkinHierarchyForAnimation(skinRoot);

    const attach3 = findBoneByName(skinRoot, 'attach_emote_03');
    expect(attach3).not.toBeNull();
    expect(attach3!.name).toBe('attach_emote_03');
    expect(attach3!.parent?.name).toBe('root');

    const origDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      createElement: () => ({
        width: 64,
        height: 64,
        getContext: () => ({
          createRadialGradient: () => ({ addColorStop() {} }),
          createLinearGradient: () => ({ addColorStop() {} }),
          fillRect() {},
        }),
      }),
    };

    try {
      const fx = new EmoteEffectsController(skinRoot, {
        version: 2,
        duration: 8.6,
        props: [],
        vfx: [
          {
            name: 'FN_TimedNiagaraNotify_C_1',
            templateName: 'NS_Emote_HotRanchTilt_Lights',
            socketName: 'attach_emote_03',
            locationOffset: [0, 0, 0],
            startTime: 0.8,
            duration: 7.5,
          },
          {
            name: 'FN_TimedNiagaraNotify_C_0',
            templateName: 'NS_Emote_HotRanchTilt_SparksFire',
            socketName: 'root',
            locationOffset: [0, 0, -0.5],
            startTime: 3.2,
            duration: 5.4,
          },
        ],
      });

      fx.update(4.0);
      skinRoot.updateMatrixWorld(true);

      const lightsAnchor = skinRoot.getObjectByName('__EmoteVfx_FN_TimedNiagaraNotify_C_1');
      expect(lightsAnchor).toBeDefined();
      expect(lightsAnchor!.visible).toBe(true);
      expect(lightsAnchor!.parent?.name).toBe('__EmoteVfxWorldRoot');
      const worldPos = new THREE.Vector3();
      const worldQuat = new THREE.Quaternion();
      lightsAnchor!.getWorldPosition(worldPos);
      lightsAnchor!.getWorldQuaternion(worldQuat);
      expect(worldPos.x).toBeCloseTo(0, 3);
      expect(worldPos.y).toBeCloseTo(0, 3);
      expect(Math.abs(worldQuat.w)).toBeCloseTo(1, 3);

      fx.dispose();
    } finally {
      (globalThis as Record<string, unknown>).document = origDoc;
    }
  });

  it('rehidrata userData serializado por Object3D.clone/SkeletonUtils sin romper bailes con props 3D', () => {
    const ueRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    inspectSkeleton(ueRig.root);
    // Simular un hueso de prop clonado cuya userData fue serializada con JSON.parse(JSON.stringify(...))
    const propBone = new THREE.Bone();
    propBone.name = 'prop0__b_AR_Root';
    propBone.userData.__initialRestQuaternion = { _x: 0, _y: 0, _z: 0, _w: 1 };
    propBone.userData.__initialRestPosition = { x: 0, y: 0, z: 0 };
    ueRig.root.getObjectByName('pelvis')!.add(propBone);

    expect(() => resetSkeletonToRestPose(ueRig.root)).not.toThrow();

    const clip = new THREE.AnimationClip('PropEmote_Rip', 1.0, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98]),
      new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 1], [0, 0, 0, 1, -0.2, 0, 0, 0.98]),
      new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('thigh_r.quaternion', [0, 1], [0, 0, 0, 1, -0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('prop0__b_AR_Root.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.707, 0, 0.707]),
    ]);

    const res = retargetAnimationClip(ueRig.root, clip);
    expect(res.report.compatible).toBe(true);
    expect(res.clip).not.toBeNull();
    expect(res.clip!.tracks.map((t) => t.name)).toContain('prop0__b_AR_Root.quaternion');
  });

  it('retargetea expresiones faciales mediante delta seguro (incluye alias FACIAL_C_Jaw y cabezas rotadas 120°)', () => {
    const targetRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    const tgtHead = targetRig.root.getObjectByName('head')!;
    const tgtJaw = new THREE.Bone();
    tgtJaw.name = 'FACIAL_C_Jaw';
    // Simular una cabeza con orientación de reposo rotada 120° respecto al esqueleto fuente
    const tgtJawRest = new THREE.Quaternion().setFromEuler(new THREE.Euler(2.1, 0.2, -0.3)).normalize();
    tgtJaw.quaternion.copy(tgtJawRest);
    tgtHead.add(tgtJaw);
    inspectSkeleton(targetRig.root);

    const srcRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    const srcHead = srcRig.root.getObjectByName('head')!;
    const srcJaw = new THREE.Bone();
    srcJaw.name = 'C_jaw';
    const srcJawRest = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0)).normalize();
    srcJaw.quaternion.copy(srcJawRest);
    srcHead.add(srcJaw);
    inspectSkeleton(srcRig.root);

    // Frame 0 = reposo exacto; Frame 1 = mandíbula abierta 20°
    const openDelta = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 0, 0)).normalize();
    const srcJawOpen = srcJawRest.clone().multiply(openDelta).normalize();

    const clip = new THREE.AnimationClip('FacialEmote', 1.0, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 1], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 1], [0, 0, 0, 1, -0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('thigh_r.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack(
        'C_jaw.quaternion',
        [0, 1],
        [
          srcJawRest.x, srcJawRest.y, srcJawRest.z, srcJawRest.w,
          srcJawOpen.x, srcJawOpen.y, srcJawOpen.z, srcJawOpen.w,
        ]
      ),
    ]);

    const res = retargetAnimationClip(targetRig.root, clip, 0.931, srcRig.root);
    expect(res.report.compatible).toBe(true);
    expect(res.clip).not.toBeNull();
    const jawTrack = res.clip!.tracks.find((t) => t.name === 'FACIAL_C_Jaw.quaternion');
    expect(jawTrack).toBeDefined();

    // En t=0 (reposo), el cuaternión resultante debe coincidir EXACTAMENTE con tgtJawRest (0° distorsión)
    const q0 = new THREE.Quaternion(jawTrack!.values[0], jawTrack!.values[1], jawTrack!.values[2], jawTrack!.values[3]);
    expect(Math.abs(q0.dot(tgtJawRest))).toBeCloseTo(1.0, 4);

    // En t=1 (boca abierta), debe haber rotado ~0.35 rad respecto a tgtJawRest
    const q1 = new THREE.Quaternion(jawTrack!.values[4], jawTrack!.values[5], jawTrack!.values[6], jawTrack!.values[7]);
    const angleDiff = 2 * Math.acos(Math.min(1, Math.abs(q1.dot(tgtJawRest))));
    expect(angleDiff).toBeCloseTo(0.35, 2);
  });

  it('sintetiza expresiones faciales exactas por skin evaluando skinFacePoses × emoteMetadata.faceCurves', () => {
    const skinRig = buildHumanoidReferenceRig({ convention: 'unreal' });
    const head = skinRig.root.getObjectByName('head')!;
    const lidL = new THREE.Bone();
    lidL.name = 'FACIAL_L_EyelidUpperA';
    const lidRestQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, -0.2, 0.05)).normalize();
    lidL.quaternion.copy(lidRestQ);
    lidL.position.set(0.03, 0.05, 0.08);
    head.add(lidL);
    inspectSkeleton(skinRig.root);

    const blinkDeltaQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0, 0)).normalize();

    const emoteClip = new THREE.AnimationClip('PoseDrivenEmote', 0.2, [
      new THREE.QuaternionKeyframeTrack('pelvis.quaternion', [0, 0.2], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('spine_01.quaternion', [0, 0.2], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 0.2], [0, 0, 0, 1, 0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 0.2], [0, 0, 0, 1, -0.1, 0, 0, 0.995]),
      new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 0.2], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('thigh_r.quaternion', [0, 0.2], [0, 0, 0, 1, 0, 0, 0, 1]),
    ]);

    const res = retargetAnimationClip(skinRig.root, emoteClip, 0.931, null, {
      skinFacePoses: {
        l_blink_pose: [
          {
            b: 'FACIAL_L_EyelidUpperA',
            q: [blinkDeltaQ.x, blinkDeltaQ.y, blinkDeltaQ.z, blinkDeltaQ.w],
            p: [0, -0.012, 0],
          },
        ],
      },
      emoteMetadata: {
        version: 2,
        duration: 0.2,
        props: [],
        vfx: [],
        faceCurveFps: 15,
        faceCurves: {
          // MetaHuman CTRL_expressions_eyeBlinkL aliases cleanly to l_blink_pose!
          ctrl_expressions_eyeblinkl: [0, 0.5, 1.0],
        },
      },
    });

    expect(res.report.compatible).toBe(true);
    expect(res.clip).not.toBeNull();
    const rotTrk = res.clip!.tracks.find((t) => t.name === 'FACIAL_L_EyelidUpperA.quaternion');
    const posTrk = res.clip!.tracks.find((t) => t.name === 'FACIAL_L_EyelidUpperA.position');
    expect(rotTrk).toBeDefined();
    expect(posTrk).toBeDefined();

    // Frame 0 (weight 0) == exact rest pose
    const q0 = new THREE.Quaternion(rotTrk!.values[0], rotTrk!.values[1], rotTrk!.values[2], rotTrk!.values[3]);
    expect(Math.abs(q0.dot(lidRestQ))).toBeCloseTo(1.0, 4);
    expect(posTrk!.values[1]).toBeCloseTo(0.05, 4);

    // Frame 2 (weight 1.0) == exact blinkDeltaQ * lidRestQ and Y lowered by 1.2cm
    const q2 = new THREE.Quaternion(rotTrk!.values[8], rotTrk!.values[9], rotTrk!.values[10], rotTrk!.values[11]);
    const expectedQ2 = blinkDeltaQ.clone().multiply(lidRestQ).normalize();
    expect(Math.abs(q2.dot(expectedQ2))).toBeCloseTo(1.0, 3);
    expect(posTrk!.values[7]).toBeCloseTo(0.038, 3);
  });
});
