import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { tauriApi } from '../services/tauriApi';
import { inspectSkeleton, type SkeletonInspection } from './retargeting';
import {
  extractCompanionEmoteMetadata,
  extractCompanionEyeAnim,
  extractEmoteMetadata,
  type CompanionEyeAnimMeta,
  type EmoteMetadata,
} from './emoteEffectsEngine';
import {
  extractGliderEffectsMetadata,
  type GliderEffectsMetadata,
} from './gliderEffects';

export interface SkinFacePoseBoneDelta {
  b: string;
  q?: [number, number, number, number] | null;
  p?: [number, number, number] | null;
}

export type SkinFacePosesMap = Record<string, SkinFacePoseBoneDelta[]>;

function extractSkinFacePoses(root: THREE.Object3D | null | undefined): SkinFacePosesMap | null {
  if (!root) return null;
  if (root.userData?.skinFacePoses && typeof root.userData.skinFacePoses === 'object') {
    return root.userData.skinFacePoses as SkinFacePosesMap;
  }
  for (const child of root.children) {
    if (child.userData?.skinFacePoses && typeof child.userData.skinFacePoses === 'object') {
      return child.userData.skinFacePoses as SkinFacePosesMap;
    }
  }
  return null;
}

export interface DetectedTextureInfo {
  channel: string;
  name: string;
  width?: number;
  height?: number;
}

export interface Loaded3DAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  skeletonInfo: SkeletonInspection;
  format: 'glb' | 'gltf' | 'fbx';
  sourceName: string;
  filePath?: string;
  meshCount: number;
  meshNames: string[];
  materialCount: number;
  hasPbrMaterials: boolean;
  textures: DetectedTextureInfo[];
  textureLabels: string[];
  triangleCount: number;
  emoteMetadata?: EmoteMetadata | null;
  companionEmoteMetadata?: EmoteMetadata | null;
  companionEyeAnim?: CompanionEyeAnimMeta | null;
  skinFacePoses?: SkinFacePosesMap | null;
  gliderEffects?: GliderEffectsMetadata | null;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function detectFormatFromName(name: string): 'glb' | 'gltf' | 'fbx' {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'fbx') return 'fbx';
  if (ext === 'gltf') return 'gltf';
  if (ext === 'glb') return 'glb';
  throw new Error(
    `Formato ".${ext}" no soportado. El visor admite archivos estándar .glb, .gltf y .fbx.`
  );
}

function guessMimeFromUri(uri: string): string {
  const ext = uri.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'bin':
      return 'application/octet-stream';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Para archivos `.gltf` con referencias externas (.bin, .png, .jpg, .webp),
 * incrusta de forma segura esos recursos locales en memoria mediante Rust solo lectura
 * para que las texturas PBR y buffers carguen siempre sin errores CORS.
 */
async function inlineGltfCompanionResources(
  buffer: ArrayBuffer,
  filePath: string
): Promise<ArrayBuffer> {
  try {
    const text = new TextDecoder('utf-8').decode(buffer);
    const json = JSON.parse(text) as {
      buffers?: Array<{ uri?: string }>;
      images?: Array<{ uri?: string; mimeType?: string }>;
    };

    if (Array.isArray(json.buffers)) {
      for (const b of json.buffers) {
        if (b.uri && !b.uri.startsWith('data:') && !b.uri.startsWith('http')) {
          try {
            const b64 = await tauriApi.readLocalCompanionFileBase64(filePath, b.uri);
            b.uri = `data:application/octet-stream;base64,${b64}`;
          } catch {
            // Si falta un buffer auxiliar, dejar que GLTFLoader informe el error con detalle
          }
        }
      }
    }

    if (Array.isArray(json.images)) {
      for (const img of json.images) {
        if (img.uri && !img.uri.startsWith('data:') && !img.uri.startsWith('http')) {
          try {
            const b64 = await tauriApi.readLocalCompanionFileBase64(filePath, img.uri);
            const mime = img.mimeType || guessMimeFromUri(img.uri);
            img.uri = `data:${mime};base64,${b64}`;
          } catch {
            // Textura auxiliar ausente: continuar cargando el resto del modelo
          }
        }
      }
    }

    const encoded = new TextEncoder().encode(JSON.stringify(json));
    return encoded.buffer;
  } catch {
    return buffer;
  }
}

function createRealisticUeEyeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.beginPath !== 'function') return null;

  const c = size / 2;
  // 1. Warm lifelike sclera with gentle outer orbital shading (UE5 MetaHuman UV0 centered at 0.5, 0.5)
  const sclera = ctx.createRadialGradient(c, c, size * 0.14, c, c, size * 0.52);
  sclera.addColorStop(0.0, '#f4f0eb');
  sclera.addColorStop(0.55, '#ece5dd');
  sclera.addColorStop(0.85, '#d5c4ba');
  sclera.addColorStop(1.0, '#b59990');
  ctx.fillStyle = sclera;
  ctx.fillRect(0, 0, size, size);

  // 2. Soft dark limbal ring (iris radius = 0.168 in UE5 Char2026 eyeball UV space -> ~11.4mm physical diameter)
  const irisR = size * 0.168;
  const limbal = ctx.createRadialGradient(c, c, irisR * 0.82, c, c, irisR * 1.07);
  limbal.addColorStop(0.0, 'rgba(32, 22, 16, 0.0)');
  limbal.addColorStop(0.55, 'rgba(24, 18, 14, 0.92)');
  limbal.addColorStop(1.0, 'rgba(24, 18, 14, 0.0)');
  ctx.fillStyle = limbal;
  ctx.beginPath();
  ctx.arc(c, c, irisR * 1.07, 0, Math.PI * 2);
  ctx.fill();

  // 3. Detailed warm hazel-amber/brown iris base gradient
  const irisGrad = ctx.createRadialGradient(c, c, size * 0.055, c, c, irisR * 0.96);
  irisGrad.addColorStop(0.0, '#4a311e');
  irisGrad.addColorStop(0.32, '#7d5230');
  irisGrad.addColorStop(0.74, '#5a3b22');
  irisGrad.addColorStop(1.0, '#221710');
  ctx.fillStyle = irisGrad;
  ctx.beginPath();
  ctx.arc(c, c, irisR * 0.96, 0, Math.PI * 2);
  ctx.fill();

  // 4. Subtle radial iris stroma fibers
  ctx.save();
  ctx.translate(c, c);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const inner = size * 0.068;
    const outer = irisR * (0.78 + (i % 3) * 0.05);
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(180, 128, 76, 0.28)' : 'rgba(35, 22, 12, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
    ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
    ctx.stroke();
  }
  ctx.restore();

  // 5. Crisp deep black pupil (radius = 0.064 -> ~4.1mm physical diameter)
  const pupilR = size * 0.064;
  ctx.fillStyle = '#070709';
  ctx.beginPath();
  ctx.arc(c, c, pupilR, 0, Math.PI * 2);
  ctx.fill();

  // 6. Subtle natural catchlight highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.beginPath();
  ctx.arc(c - irisR * 0.34, c - irisR * 0.32, size * 0.018, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Fixes UE5 Character_Parent_2026 eye, cornea (`Eyeshell`), eyelash, and UDIM-merged `EyeTeeth`
 * shaders that glTF exports without alpha/iris maps (which otherwise render solid opaque white eyes!).
 */
function fixUnrealEyeAndLashMaterials(object: THREE.Object3D): void {
  const meshes: THREE.Mesh[] = [];
  object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      meshes.push(child as THREE.Mesh);
    }
  });

  for (const mesh of meshes) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const singleMat = !Array.isArray(mesh.material) ? mesh.material : null;

    for (const mat of mats) {
      if (!mat) continue;
      const lower = (mat.name || '').toLowerCase();
      const std = mat as THREE.MeshStandardMaterial;

      // 1. Transparent eye moisture / cornea dome (`*_Eyeshell`, `*_Cornea`, `*_EyeOcclusion`, `*_Tearline`)
      // Without a diffuse texture, glTF defaults baseColorFactor alpha to 1.0 -> solid white spheres over eyes!
      if (
        /(?:eyeshell|eye_?shell|cornea|eye_?moisture|eye_?wet|eye_?occlusion|tearline)/i.test(
          lower
        ) &&
        !std.map
      ) {
        std.transparent = true;
        std.opacity = 0.06;
        std.depthWrite = false;
        std.roughness = 0.04;
        std.metalness = 0.05;
        std.color?.set('#ffffff');
        std.needsUpdate = true;
        continue;
      }

      // 2. Textureless masked eyelash strips (`*_Eyelashes`) -> dark natural lashes instead of white bars
      if (/(?:eyelash|lashes)/i.test(lower) && !std.map) {
        std.color?.set('#1c1512');
        std.roughness = 0.85;
        std.metalness = 0.0;
        std.transparent = true;
        std.opacity = 0.72;
        std.alphaTest = 0;
        std.needsUpdate = true;
        continue;
      }
    }

    // 3. Fortnite Char2026 UDIM-merged `EyeTeeth` / `EyesTeeth` primitive:
    //    UDIM Tile 0 (U < 1.0) = Eyeballs (center 0.5, 0.5), UDIM Tile 1 (U >= 1.0) = Teeth & Tongue.
    //    Partition triangle indices cleanly so Eyeballs receive a realistic iris+sclera material
    //    while Teeth keep their real baked teeth texture!
    if (singleMat && /(?:eyeteeth|eyesteeth)/i.test(singleMat.name || '')) {
      const geom = mesh.geometry;
      const uvAttr = geom?.getAttribute('uv');
      const indexAttr = geom?.getIndex();
      if (geom && uvAttr && indexAttr && indexAttr.count >= 6) {
        const eyeIndices: number[] = [];
        const teethIndices: number[] = [];
        for (let i = 0; i < indexAttr.count; i += 3) {
          const i0 = indexAttr.getX(i);
          const i1 = indexAttr.getX(i + 1);
          const i2 = indexAttr.getX(i + 2);
          const avgU = (uvAttr.getX(i0) + uvAttr.getX(i1) + uvAttr.getX(i2)) / 3;
          if (avgU < 1.0) {
            eyeIndices.push(i0, i1, i2);
          } else {
            teethIndices.push(i0, i1, i2);
          }
        }

        if (eyeIndices.length > 0 && teethIndices.length > 0) {
          const eyeTex = createRealisticUeEyeTexture();
          const eyeMat = new THREE.MeshStandardMaterial({
            name: `${singleMat.name}_EyeIris`,
            map: eyeTex,
            color: '#ffffff',
            roughness: 0.14,
            metalness: 0.04,
          });
          const merged = new Uint32Array(teethIndices.length + eyeIndices.length);
          merged.set(teethIndices, 0);
          merged.set(eyeIndices, teethIndices.length);
          geom.setIndex(new THREE.BufferAttribute(merged, 1));
          geom.clearGroups();
          geom.addGroup(0, teethIndices.length, 0);
          geom.addGroup(teethIndices.length, eyeIndices.length, 1);
          mesh.material = [singleMat, eyeMat];
        }
      }
    }
  }
}

function inspectMaterialsAndTextures(object: THREE.Object3D): {
  materialCount: number;
  hasPbrMaterials: boolean;
  textures: DetectedTextureInfo[];
  textureLabels: string[];
  meshNames: string[];
} {
  const seenMaterials = new Set<string>();
  const seenTextures = new Set<string>();
  const textures: DetectedTextureInfo[] = [];
  const meshNames: string[] = [];
  const hasPbrMaterialsInit = false;
  fixUnrealEyeAndLashMaterials(object);
  let hasPbrMaterials = hasPbrMaterialsInit;

  const inspectMap = (
    tex: THREE.Texture | null | undefined,
    channel: string,
    isColorMap: boolean
  ) => {
    if (!tex) return;
    if (isColorMap && tex.colorSpace === THREE.NoColorSpace) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
    }
    const key = `${channel}:${tex.uuid}`;
    if (seenTextures.has(key)) return;
    seenTextures.add(key);

    const img = tex.image as { width?: number; height?: number } | undefined;
    textures.push({
      channel,
      name: tex.name || `${channel}_texture`,
      width: img?.width,
      height: img?.height,
    });
  };

  object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      if (mesh.name && !mesh.name.includes('SkeletonAnchor')) {
        meshNames.push(mesh.name);
      }
      // Evitar que mallas con skinning desaparezcan durante animaciones
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        mesh.frustumCulled = false;
      }

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat || seenMaterials.has(mat.uuid)) continue;
        seenMaterials.add(mat.uuid);

        if (
          mat instanceof THREE.MeshStandardMaterial ||
          mat instanceof THREE.MeshPhysicalMaterial
        ) {
          hasPbrMaterials = true;
          inspectMap(mat.map, 'Albedo/BaseColor', true);
          inspectMap(mat.normalMap, 'Normal', false);
          inspectMap(mat.roughnessMap, 'Roughness', false);
          inspectMap(mat.metalnessMap, 'Metalness', false);
          inspectMap(mat.emissiveMap, 'Emissive', true);
          inspectMap(mat.aoMap, 'AO', false);
        } else if ('map' in mat) {
          const basicMat = mat as THREE.MeshPhongMaterial;
          inspectMap(basicMat.map, 'Diffuse', true);
          inspectMap(basicMat.normalMap, 'Normal', false);
          inspectMap(basicMat.emissiveMap, 'Emissive', true);
        }
      }
    }
  });

  const textureLabels = textures.map((t) =>
    t.width && t.height
      ? `${t.channel}: ${t.name} (${t.width}x${t.height})`
      : `${t.channel}: ${t.name}`
  );

  return {
    materialCount: seenMaterials.size,
    hasPbrMaterials,
    textures,
    textureLabels,
    meshNames,
  };
}

function normalizeLoadedScene(
  object: THREE.Object3D,
  preserveRealScale = false
): {
  group: THREE.Group;
  meshCount: number;
  triangleCount: number;
} {
  const wrapper = new THREE.Group();
  wrapper.name = 'LoadedAuthorizedAsset';
  wrapper.add(object);

  let meshCount = 0;
  let triangleCount = 0;

  object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      meshCount++;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        mesh.frustumCulled = false;
      }
      if (mesh.geometry) {
        const index = mesh.geometry.getIndex();
        const pos = mesh.geometry.getAttribute('position');
        if (index) {
          triangleCount += Math.floor(index.count / 3);
        } else if (pos) {
          triangleCount += Math.floor(pos.count / 3);
        }
      }
    }
  });

  if (preserveRealScale) {
    // Emote GLBs from CUE4Parse are already authored in exact real-world meters (y = 0 floor).
    // Skipping bounding-box rescaling prevents emote props (stilts, swords, chairs) from distorting the character scale!
    wrapper.updateMatrixWorld(true);
    return { group: wrapper, meshCount, triangleCount };
  }

  // Fit model cleanly on the pedestal (handles tall skins AND wide gliders/pickaxes/shoes gracefully)
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z);

  if (maxDim > 0.001 && Number.isFinite(maxDim)) {
    const isTallCharacter = size.y >= maxDim * 0.65;
    const scaleFactor = isTallCharacter ? 1.8 / size.y : 1.65 / maxDim;
    object.scale.multiplyScalar(scaleFactor);
    wrapper.updateMatrixWorld(true);

    const scaledBox = new THREE.Box3().setFromObject(object);
    const scaledCenter = new THREE.Vector3();
    scaledBox.getCenter(scaledCenter);
    object.position.x -= scaledCenter.x;
    object.position.z -= scaledCenter.z;
    object.position.y -= scaledBox.min.y;
    // Lift small horizontal props (shoes/pickaxes/gliders) slightly above pedestal rim
    if (!isTallCharacter && scaledBox.max.y - scaledBox.min.y < 0.85) {
      object.position.y += 0.25;
    }
  }

  wrapper.updateMatrixWorld(true);
  return { group: wrapper, meshCount, triangleCount };
}

export async function parse3DBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  filePath?: string,
  options?: { preserveRealScale?: boolean }
): Promise<Loaded3DAsset> {
  const format = detectFormatFromName(fileName);

  if (format === 'glb' || format === 'gltf') {
    const preparedBuffer =
      format === 'gltf' && filePath
        ? await inlineGltfCompanionResources(buffer, filePath)
        : buffer;
    const loader = new GLTFLoader();
    const gltf = await loader.parseAsync(preparedBuffer, '');
    const emoteMetadata = extractEmoteMetadata(gltf.scene);
    const companionEmoteMetadata = extractCompanionEmoteMetadata(gltf.scene);
    const companionEyeAnim = extractCompanionEyeAnim(gltf.scene);
    const skinFacePoses = extractSkinFacePoses(gltf.scene);
    const gliderEffects = extractGliderEffectsMetadata(gltf.scene);
    const { group, meshCount, triangleCount } = normalizeLoadedScene(
      gltf.scene,
      Boolean(emoteMetadata) || Boolean(options?.preserveRealScale)
    );
    if (emoteMetadata) {
      group.userData.emoteMetadata = emoteMetadata;
    }
    if (companionEmoteMetadata) {
      group.userData.companionEmoteMetadata = companionEmoteMetadata;
    }
    if (companionEyeAnim) {
      group.userData.companionEyeAnim = companionEyeAnim;
    }
    if (skinFacePoses) {
      group.userData.skinFacePoses = skinFacePoses;
    }
    if (gliderEffects) {
      group.userData.gliderEffects = gliderEffects;
    }
    const skeletonInfo = inspectSkeleton(group);
    const matInfo = inspectMaterialsAndTextures(group);
    return {
      scene: group,
      animations: gltf.animations ?? [],
      skeletonInfo,
      format,
      sourceName: fileName,
      filePath,
      meshCount,
      meshNames: matInfo.meshNames,
      materialCount: matInfo.materialCount,
      hasPbrMaterials: matInfo.hasPbrMaterials,
      textures: matInfo.textures,
      textureLabels: matInfo.textureLabels,
      triangleCount,
      emoteMetadata,
      companionEmoteMetadata,
      companionEyeAnim,
      skinFacePoses,
      gliderEffects,
    };
  }

  // FBX
  const fbxLoader = new FBXLoader();
  const fbxGroup = fbxLoader.parse(buffer, '');
  const animations = (fbxGroup.animations ?? []) as THREE.AnimationClip[];
  const { group, meshCount, triangleCount } = normalizeLoadedScene(fbxGroup);
  const skeletonInfo = inspectSkeleton(group);
  const matInfo = inspectMaterialsAndTextures(group);

  return {
    scene: group,
    animations,
    skeletonInfo,
    format: 'fbx',
    sourceName: fileName,
    filePath,
    meshCount,
    meshNames: matInfo.meshNames,
    materialCount: matInfo.materialCount,
    hasPbrMaterials: matInfo.hasPbrMaterials,
    textures: matInfo.textures,
    textureLabels: matInfo.textureLabels,
    triangleCount,
  };
}

const TEXTURE_MATERIAL_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'displacementMap',
  'envMap',
] as const;

/**
 * Releases all WebGL GPU resources (BufferGeometries, Materials, Textures, ImageBitmaps,
 * and Skeleton bone-matrix textures) owned by a Three.js hierarchy so switching Fortnite
 * skins/emotes never leaks VRAM or crashes WebView2 on OOM.
 */
export function disposeObject3DResources(root: THREE.Object3D | null | undefined): void {
  if (!root) return;
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();
  const disposedSkeletons = new Set<THREE.Skeleton>();

  root.traverse((obj) => {
    const skinned = obj as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton && !disposedSkeletons.has(skinned.skeleton)) {
      disposedSkeletons.add(skinned.skeleton);
      try {
        skinned.skeleton.dispose();
      } catch {
        // ignore
      }
    }

    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !disposedGeometries.has(mesh.geometry)) {
      disposedGeometries.add(mesh.geometry);
      try {
        mesh.geometry.dispose();
      } catch {
        // ignore
      }
    }

    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat || disposedMaterials.has(mat)) continue;
        disposedMaterials.add(mat);
        const rec = mat as unknown as Record<string, unknown>;
        for (const key of TEXTURE_MATERIAL_KEYS) {
          const tex = rec[key];
          if (tex && tex instanceof THREE.Texture && !disposedTextures.has(tex)) {
            disposedTextures.add(tex);
            try {
              const img = tex.image as { close?: () => void } | undefined;
              if (img && typeof img.close === 'function') {
                img.close();
              }
              tex.dispose();
            } catch {
              // ignore
            }
          }
        }
        try {
          mat.dispose();
        } catch {
          // ignore
        }
      }
    }
  });
}

export function disposeLoaded3DAsset(asset: Loaded3DAsset | null | undefined): void {
  if (!asset) return;
  disposeObject3DResources(asset.scene);
}

export async function load3DAssetFromLocalPath(
  filePath: string,
  options?: { preserveRealScale?: boolean }
): Promise<Loaded3DAsset> {
  let buffer: ArrayBuffer;
  try {
    const raw = await tauriApi.readLocalModelBytes(filePath);
    if (raw instanceof ArrayBuffer) {
      buffer = raw;
    } else if (ArrayBuffer.isView(raw)) {
      const view = raw as Uint8Array;
      const copy = new Uint8Array(view.byteLength);
      copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
      buffer = copy.buffer;
    } else {
      buffer = new Uint8Array(raw as ArrayLike<number>).buffer;
    }
  } catch {
    // Fallback to base64 command if running against an older backend
    const b64 = await tauriApi.readLocalFileBase64(filePath);
    buffer = base64ToArrayBuffer(b64);
  }
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath;
  const parsed = await parse3DBuffer(buffer, fileName, filePath, options);

  // Actualizar automáticamente metadatos reales inspeccionados (esqueleto, texturas, clips) en SQLite
  try {
    await tauriApi.updateLocal3DAssetInspection(
      filePath,
      parsed.skeletonInfo.profile,
      parsed.textureLabels,
      parsed.animations.length,
      parsed.meshCount,
      parsed.animations[0]?.name ?? null
    );
  } catch {
    // No bloquear visualización si la fila aún no estaba registrada
  }

  return parsed;
}

export async function load3DAssetFromFile(file: File): Promise<Loaded3DAsset> {
  const buffer = await file.arrayBuffer();
  return parse3DBuffer(buffer, file.name);
}
