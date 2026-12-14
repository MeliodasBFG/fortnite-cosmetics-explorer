import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import {
  buildHumanoidReferenceRig,
  buildIncompatibleStaticProp,
  type RigNamingConvention,
} from './humanoidRig';
import { PROCEDURAL_EMOTE_LIBRARY } from './emoteAnimations';

/**
 * Crea una textura PBR procedimental real (CanvasTexture / DataTexture) para incrustar
 * en modelos .glb de prueba y verificar que el cargador lee texturas reales correctamente.
 */
function createProceduralPbrTexture(name: string, accentHex: string): THREE.Texture {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#111827';
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = accentHex;
      for (let y = 0; y < 128; y += 16) {
        for (let x = 0; x < 128; x += 16) {
          if (((x + y) / 16) % 2 === 0) {
            ctx.fillRect(x + 2, y + 2, 12, 12);
          }
        }
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.name = name;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    }
  }

  // Fallback para entornos Node/Vitest sin canvas DOM: DataTexture RGBA real
  const data = new Uint8Array(16 * 16 * 4);
  const c = new THREE.Color(accentHex);
  for (let i = 0; i < 16 * 16; i++) {
    data[i * 4] = Math.round(c.r * 255);
    data[i * 4 + 1] = Math.round(c.g * 255);
    data[i * 4 + 2] = Math.round(c.b * 255);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, 16, 16, THREE.RGBAFormat);
  tex.name = name;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Genera archivos `.glb` estándar reales en memoria para probar:
 * 1) Carga real de modelos GLB con esqueleto Unreal Mannequin y texturas PBR incrustadas.
 * 2) Retargeting real entre esqueletos distintos (Mixamo → Unreal).
 * 3) Dos bailes completamente distintos (Mixamo A vs Mixamo B).
 * 4) Detección de modelos incompatibles (sin esqueleto) en el Estudio de Combinaciones.
 */
export async function exportStandardGlbBuffer(
  kind: 'ue_humanoid' | 'mixamo_dance' | 'mixamo_dance_b' | 'static_incompatible'
): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const exporter = new GLTFExporter();

  let sceneObj: THREE.Object3D;
  let animations: THREE.AnimationClip[] = [];
  let fileName = 'sample.glb';

  if (kind === 'ue_humanoid') {
    const convention: RigNamingConvention = 'unreal';
    const rig = buildHumanoidReferenceRig({ convention, scale: 1.05 });
    const pbrTex = createProceduralPbrTexture('Armor_Albedo_PBR', '#06b6d4');
    if (rig.materials[1]) {
      rig.materials[1].map = pbrTex;
      rig.materials[1].needsUpdate = true;
    }
    sceneObj = rig.root;
    fileName = 'Personaje_UE_PBR_Demo.glb';
  } else if (kind === 'mixamo_dance') {
    const rig = buildHumanoidReferenceRig({ convention: 'mixamo', scale: 0.96 });
    sceneObj = rig.root;
    animations = [PROCEDURAL_EMOTE_LIBRARY[0].buildClip('mixamo')];
    fileName = 'Baile_A_Mixamo_Demo.glb';
  } else if (kind === 'mixamo_dance_b') {
    const rig = buildHumanoidReferenceRig({ convention: 'mixamo', scale: 0.96 });
    sceneObj = rig.root;
    animations = [PROCEDURAL_EMOTE_LIBRARY[2].buildClip('mixamo')];
    fileName = 'Baile_B_Robot_Mixamo_Demo.glb';
  } else {
    sceneObj = buildIncompatibleStaticProp('Totem_Estatico_Sin_Esqueleto');
    fileName = 'Totem_Sin_Esqueleto_Incompatible.glb';
  }

  const result = await exporter.parseAsync(sceneObj, {
    binary: true,
    animations,
  });

  if (!(result instanceof ArrayBuffer)) {
    throw new Error('No se pudo serializar el archivo GLB binario.');
  }
  return { buffer: result, fileName };
}
