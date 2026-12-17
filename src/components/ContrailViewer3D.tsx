import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Maximize2, Minimize2, RotateCcw, Sparkles, Video, Wind, Zap } from 'lucide-react';
import type { CosmeticItem } from '../types/cosmetics';
import {
  matchesConfiguredHotkey,
  useViewerFullscreen,
  useViewerHotkeys,
} from '../hooks/useViewerFullscreen';
import { StudioCanvasRecorder } from '../three/captureEngine';

interface ContrailViewer3DProps {
  contrail: CosmeticItem;
  onReplayAudio?: () => void;
}

type ContrailStyle =
  | 'lightning'
  | 'fire'
  | 'ice'
  | 'bubbles'
  | 'feathers'
  | 'rainbow'
  | 'bullets'
  | 'plasma';

interface ContrailPalette {
  primary: THREE.Color;
  secondary: THREE.Color;
  accent: THREE.Color;
  style: ContrailStyle;
}

function inferStyleFromMeta(item: CosmeticItem): ContrailStyle {
  const txt = `${item.id} ${item.name} ${item.nameEn ?? ''} ${item.description ?? ''}`.toLowerCase();
  if (/thunder|lightning|rayo|trueno|bolt|storm|volt|electr|shock/.test(txt)) return 'lightning';
  if (/fire|flame|fuego|llama|lava|magma|ember|inferno|burn|blaze|solar|phoenix/.test(txt)) return 'fire';
  if (/ice|frost|snow|winter|squall|hielo|nieve|invierno|glacial|blizzard|cold|chill/.test(txt)) return 'ice';
  if (/bubble|slime|goo|baba|burbuja|water|aqua|foam|slurp|splash|ooze/.test(txt)) return 'bubbles';
  if (/feather|wing|pluma|ala|vuelo|bird|raven|angel|petal|leaf|blossom|sakura/.test(txt)) return 'feathers';
  if (/rainbow|arcoiris|prism|chroma|brillante|spectrum|unicorn|neon/.test(txt)) return 'rainbow';
  if (/bullet|shell|bala|ammo|coin|gold|treasure|tesoro|money|cash|meteor/.test(txt)) return 'bullets';
  return 'plasma';
}

function defaultColorsForStyle(style: ContrailStyle): [THREE.Color, THREE.Color, THREE.Color] {
  switch (style) {
    case 'lightning':
      return [new THREE.Color('#38bdf8'), new THREE.Color('#e0f2fe'), new THREE.Color('#6366f1')];
    case 'fire':
      return [new THREE.Color('#f97316'), new THREE.Color('#fde047'), new THREE.Color('#ef4444')];
    case 'ice':
      return [new THREE.Color('#67e8f9'), new THREE.Color('#e0f2fe'), new THREE.Color('#3b82f6')];
    case 'bubbles':
      return [new THREE.Color('#e879f9'), new THREE.Color('#38bdf8'), new THREE.Color('#a3e635')];
    case 'feathers':
      return [new THREE.Color('#f43f5e'), new THREE.Color('#fda4af'), new THREE.Color('#fef08a')];
    case 'rainbow':
      return [new THREE.Color('#ec4899'), new THREE.Color('#22d3ee'), new THREE.Color('#facc15')];
    case 'bullets':
      return [new THREE.Color('#f59e0b'), new THREE.Color('#fef08a'), new THREE.Color('#fb923c')];
    default:
      return [new THREE.Color('#22d3ee'), new THREE.Color('#a855f7'), new THREE.Color('#f472b6')];
  }
}

/**
 * Extracts up to 3 vibrant non-black trail colors directly from the contrail's official 2D icon.
 */
function sampleIconPalette(iconUrl: string | null | undefined, style: ContrailStyle): Promise<ContrailPalette> {
  const [d1, d2, d3] = defaultColorsForStyle(style);
  const fallback: ContrailPalette = { primary: d1, secondary: d2, accent: d3, style };
  if (!iconUrl) return Promise.resolve(fallback);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 40;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(fallback);
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const buckets = new Map<string, { r: number; g: number; b: number; count: number; sat: number }>();
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 110) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          // Skip dark skydiver silhouette pixels and pure neutral gray
          if (max < 75) continue;
          const sat = max > 0 ? (max - min) / max : 0;
          if (sat < 0.18 && max < 210) continue;
          const key = `${Math.round(r / 32)},${Math.round(g / 32)},${Math.round(b / 32)}`;
          const prev = buckets.get(key);
          if (prev) {
            prev.r += r;
            prev.g += g;
            prev.b += b;
            prev.count += 1;
          } else {
            buckets.set(key, { r, g, b, count: 1, sat });
          }
        }

        const sorted = Array.from(buckets.values()).sort(
          (a, b) => b.count * (0.6 + b.sat) - a.count * (0.6 + a.sat)
        );
        if (sorted.length === 0) return resolve(fallback);

        const toColor = (b: { r: number; g: number; b: number; count: number }) =>
          new THREE.Color(b.r / b.count / 255, b.g / b.count / 255, b.b / b.count / 255);

        const primary = toColor(sorted[0]);
        let secondary = d2.clone();
        for (let i = 1; i < sorted.length; i++) {
          const cand = toColor(sorted[i]);
          const dist = Math.hypot(cand.r - primary.r, cand.g - primary.g, cand.b - primary.b);
          if (dist > 0.22) {
            secondary = cand;
            break;
          }
        }
        let accent = d3.clone();
        for (let i = 2; i < sorted.length; i++) {
          const cand = toColor(sorted[i]);
          const dist1 = Math.hypot(cand.r - primary.r, cand.g - primary.g, cand.b - primary.b);
          const dist2 = Math.hypot(cand.r - secondary.r, cand.g - secondary.g, cand.b - secondary.b);
          if (dist1 > 0.22 && dist2 > 0.22) {
            accent = cand;
            break;
          }
        }
        resolve({ primary, secondary, accent, style });
      } catch {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = iconUrl;
  });
}

function createGlowSpriteTexture(style: ContrailStyle): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  if (style === 'bubbles') {
    const g = ctx.createRadialGradient(54, 48, 4, 64, 64, 56);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.35)');
    g.addColorStop(0.78, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.92, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(64, 64, 56, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'lightning' || style === 'bullets') {
    const g = ctx.createLinearGradient(64, 8, 64, 120);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.65, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(64, 64, style === 'lightning' ? 14 : 20, 56, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'ice' || style === 'feathers') {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 58);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.65)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(64, 6);
    ctx.lineTo(84, 48);
    ctx.lineTo(122, 64);
    ctx.lineTo(84, 80);
    ctx.lineTo(64, 122);
    ctx.lineTo(44, 80);
    ctx.lineTo(6, 64);
    ctx.lineTo(44, 48);
    ctx.closePath();
    ctx.fill();
  } else {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 60);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

interface SkydiverRig {
  root: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  emitters: THREE.Object3D[];
}

function buildSkydiverSilhouette(accentColor: THREE.Color): SkydiverRig {
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0f172a'),
    emissive: accentColor.clone().multiplyScalar(0.18),
    roughness: 0.42,
    metalness: 0.35,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1e293b'),
    emissive: accentColor.clone().multiplyScalar(0.35),
    roughness: 0.3,
    metalness: 0.5,
  });

  // Torso (arched horizontally in classic Fortnite skydiving pose)
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.44, 8, 16), bodyMat);
  torso.rotation.x = Math.PI * 0.46;
  root.add(torso);

  // Head
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 16), rimMat);
  head.position.set(0, 0.08, 0.44);
  root.add(head);

  // Left Arm + Hand emitter
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.22, 0.04, 0.22);
  const lUpper = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.42, 6, 12), bodyMat);
  lUpper.rotation.z = Math.PI * 0.42;
  lUpper.rotation.y = -0.35;
  lUpper.position.set(-0.22, 0.06, -0.05);
  leftArm.add(lUpper);
  const lHand = new THREE.Object3D();
  lHand.position.set(-0.46, 0.14, -0.14);
  leftArm.add(lHand);
  root.add(leftArm);

  // Right Arm + Hand emitter
  const rightArm = new THREE.Group();
  rightArm.position.set(0.22, 0.04, 0.22);
  const rUpper = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.42, 6, 12), bodyMat);
  rUpper.rotation.z = -Math.PI * 0.42;
  rUpper.rotation.y = 0.35;
  rUpper.position.set(0.22, 0.06, -0.05);
  rightArm.add(rUpper);
  const rHand = new THREE.Object3D();
  rHand.position.set(0.46, 0.14, -0.14);
  rightArm.add(rHand);
  root.add(rightArm);

  // Left Leg + Foot emitter
  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.12, -0.03, -0.32);
  const lLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.078, 0.54, 6, 12), bodyMat);
  lLegMesh.rotation.x = Math.PI * 0.56;
  lLegMesh.rotation.z = 0.14;
  lLegMesh.position.set(-0.08, 0.09, -0.30);
  leftLeg.add(lLegMesh);
  const lFoot = new THREE.Object3D();
  lFoot.position.set(-0.15, 0.20, -0.62);
  leftLeg.add(lFoot);
  root.add(leftLeg);

  // Right Leg + Foot emitter
  const rightLeg = new THREE.Group();
  rightLeg.position.set(0.12, -0.03, -0.32);
  const rLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.078, 0.54, 6, 12), bodyMat);
  rLegMesh.rotation.x = Math.PI * 0.56;
  rLegMesh.rotation.z = -0.14;
  rLegMesh.position.set(0.08, 0.09, -0.30);
  rightLeg.add(rLegMesh);
  const rFoot = new THREE.Object3D();
  rFoot.position.set(0.15, 0.20, -0.62);
  rightLeg.add(rFoot);
  root.add(rightLeg);

  return {
    root,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    emitters: [lHand, rHand, lFoot, rFoot],
  };
}

export const ContrailViewer3D: React.FC<ContrailViewer3DProps> = ({ contrail, onReplayAudio }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const recorderRef = useRef<StudioCanvasRecorder | null>(null);
  const [fastDive, setFastDive] = useState(false);
  const [recording, setRecording] = useState(false);
  const [savingVideo, setSavingVideo] = useState(false);
  const fastDiveRef = useRef(false);
  const burstRef = useRef(1.0);
  const { isFullscreen, toggleFullscreen } = useViewerFullscreen(containerRef);
  const { hotkeys: viewerHotkeys, labels: hotkeyLabels } = useViewerHotkeys();

  const handleToggleRecording = async () => {
    const renderer = rendererRef.current;
    if (!renderer || savingVideo) return;
    if (!recording) {
      try {
        const rec = new StudioCanvasRecorder();
        rec.start(renderer.domElement, { fps: 60 });
        recorderRef.current = rec;
        setRecording(true);
      } catch {
        setRecording(false);
      }
    } else {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecording(false);
      if (!rec) return;
      setSavingVideo(true);
      try {
        const result = await rec.stop();
        const ext = result.mimeType.includes('mp4') ? 'mp4' : 'webm';
        const safeName = (contrail.name || contrail.id || 'estela').replace(/[^a-zA-Z0-9_-]+/g, '_');
        const url = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}_estela.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch {
        // user cancelled or save error
      } finally {
        setSavingVideo(false);
      }
    }
  };

  const toggleRecordingRef = useRef(handleToggleRecording);
  toggleRecordingRef.current = handleToggleRecording;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (matchesConfiguredHotkey(e, viewerHotkeys.recordToggle)) {
        e.preventDefault();
        void toggleRecordingRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerHotkeys]);

  useEffect(() => {
    fastDiveRef.current = fastDive;
  }, [fastDive]);

  const handleRestartDive = () => {
    burstRef.current = 1.8;
    onReplayAudio?.();
  };

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let cancelled = false;
    let animId = 0;

    const width = Math.max(mount.clientWidth, 320);
    const height = Math.max(mount.clientHeight, 320);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#050b18');
    scene.fog = new THREE.FogExp2('#050b18', 0.065);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 60);
    camera.position.set(1.75, 0.85, 2.35);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    rendererRef.current = renderer;
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 0.32, 0);
    controls.minDistance = 1.4;
    controls.maxDistance = 5.5;
    controls.update();

    const style = inferStyleFromMeta(contrail);
    const [d1, d2, d3] = defaultColorsForStyle(style);
    const palette: ContrailPalette = { primary: d1.clone(), secondary: d2.clone(), accent: d3.clone(), style };

    // Lighting
    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 1.0);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
    keyLight.position.set(3, 5, 4);
    scene.add(keyLight);
    const trailGlowLight = new THREE.PointLight(palette.primary, 2.4, 8);
    trailGlowLight.position.set(0, 0.8, -0.3);
    scene.add(trailGlowLight);

    // Skydiver silhouette
    const rig = buildSkydiverSilhouette(palette.primary);
    rig.root.position.set(0, -0.25, 0);
    scene.add(rig.root);

    // 4-emitter contrail particle system
    const PARTICLE_COUNT = 520;
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const colors = new Float32Array(PARTICLE_COUNT * 3);
    const velocities = new Float32Array(PARTICLE_COUNT * 3);
    const ages = new Float32Array(PARTICLE_COUNT);
    const lifetimes = new Float32Array(PARTICLE_COUNT);
    const emitterIndices = new Uint8Array(PARTICLE_COUNT);

    const spriteTex = createGlowSpriteTexture(style);
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    particleGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const particleMat = new THREE.PointsMaterial({
      size: style === 'bubbles' ? 0.24 : style === 'lightning' ? 0.28 : 0.22,
      map: spriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    // Rushing skydiving wind-tunnel speedlines
    const WIND_COUNT = 90;
    const windPos = new Float32Array(WIND_COUNT * 6);
    const windSpeeds = new Float32Array(WIND_COUNT);
    for (let i = 0; i < WIND_COUNT; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 1.1 + Math.random() * 2.8;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const y = (Math.random() - 0.5) * 9;
      windPos[i * 6 + 0] = x;
      windPos[i * 6 + 1] = y;
      windPos[i * 6 + 2] = z;
      windPos[i * 6 + 3] = x;
      windPos[i * 6 + 4] = y + 0.55;
      windPos[i * 6 + 5] = z;
      windSpeeds[i] = 4.5 + Math.random() * 4.5;
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute('position', new THREE.BufferAttribute(windPos, 3));
    const windMat = new THREE.LineBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.24,
    });
    const windLines = new THREE.LineSegments(windGeo, windMat);
    scene.add(windLines);

    const tmpWorld = new THREE.Vector3();
    const tmpCol = new THREE.Color();

    const respawnParticle = (i: number, initialPhase = false) => {
      const eIdx = i % 4;
      emitterIndices[i] = eIdx;
      rig.emitters[eIdx].getWorldPosition(tmpWorld);

      const life = 0.75 + Math.random() * 0.95;
      lifetimes[i] = life;
      ages[i] = initialPhase ? Math.random() * life : 0;

      const spread = style === 'bubbles' ? 0.09 : 0.045;
      positions[i * 3 + 0] = tmpWorld.x + (Math.random() - 0.5) * spread;
      positions[i * 3 + 1] = tmpWorld.y + (Math.random() - 0.5) * spread;
      positions[i * 3 + 2] = tmpWorld.z + (Math.random() - 0.5) * spread;

      const speedMul = fastDiveRef.current ? 1.55 : 1.0;
      velocities[i * 3 + 0] = (Math.random() - 0.5) * (style === 'lightning' ? 0.65 : 0.34);
      velocities[i * 3 + 1] = (2.15 + Math.random() * 1.45) * speedMul;
      velocities[i * 3 + 2] = (Math.random() - 0.5) * 0.38 - 0.28;

      if (initialPhase) {
        const dt = ages[i];
        positions[i * 3 + 0] += velocities[i * 3 + 0] * dt;
        positions[i * 3 + 1] += velocities[i * 3 + 1] * dt;
        positions[i * 3 + 2] += velocities[i * 3 + 2] * dt;
      }

      if (style === 'rainbow') {
        tmpCol.setHSL((i / PARTICLE_COUNT + eIdx * 0.25) % 1, 0.95, 0.62);
      } else {
        const pick = i % 3;
        tmpCol.copy(pick === 0 ? palette.primary : pick === 1 ? palette.secondary : palette.accent);
      }
      colors[i * 3 + 0] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    };

    rig.root.updateMatrixWorld(true);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      respawnParticle(i, true);
    }

    // Refine colors asynchronously from the contrail's real 2D icon
    sampleIconPalette(contrail.iconUrl || contrail.smallIconUrl, style).then((sampled) => {
      if (cancelled) return;
      palette.primary.copy(sampled.primary);
      palette.secondary.copy(sampled.secondary);
      palette.accent.copy(sampled.accent);
      trailGlowLight.color.copy(sampled.primary);
    });

    const clock = new THREE.Clock();
    const animate = () => {
      if (cancelled) return;
      animId = requestAnimationFrame(animate);

      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.getElapsedTime();
      const diveFactor = fastDiveRef.current ? 1.55 : 1.0;
      burstRef.current = Math.max(1.0, burstRef.current - dt * 1.1);
      const velScale = diveFactor * burstRef.current;

      // Animate skydiver freefall pose (banking, bobbing, fluttering limbs)
      rig.root.position.y = -0.25 + Math.sin(t * 2.4) * 0.07;
      rig.root.rotation.z = Math.sin(t * 1.35) * 0.16;
      rig.root.rotation.x = (fastDiveRef.current ? 0.38 : 0.08) + Math.cos(t * 1.9) * 0.06;
      rig.leftArm.rotation.z = Math.sin(t * 4.2) * 0.14;
      rig.rightArm.rotation.z = -Math.sin(t * 4.2 + 0.4) * 0.14;
      rig.leftLeg.rotation.x = Math.sin(t * 3.6) * 0.12;
      rig.rightLeg.rotation.x = -Math.sin(t * 3.6 + 0.5) * 0.12;
      rig.root.updateMatrixWorld(true);

      // Update 4-emitter contrail particles
      const posAttr = particleGeo.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = particleGeo.getAttribute('color') as THREE.BufferAttribute;
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        ages[i] += dt * velScale;
        if (ages[i] >= lifetimes[i]) {
          respawnParticle(i, false);
          continue;
        }
        const frac = ages[i] / lifetimes[i];
        const swirl = style === 'lightning' ? Math.sin(t * 24 + i) * 0.9 : Math.sin(t * 5 + i * 0.3) * 0.25;
        positions[i * 3 + 0] += (velocities[i * 3 + 0] + swirl) * dt;
        positions[i * 3 + 1] += velocities[i * 3 + 1] * dt * velScale;
        positions[i * 3 + 2] += velocities[i * 3 + 2] * dt;

        // Smooth fade out toward tail tip
        const fade = Math.max(0, 1 - frac * frac);
        if (style === 'rainbow') {
          tmpCol.setHSL((t * 0.25 + i / PARTICLE_COUNT) % 1, 0.95, 0.62);
        } else {
          const pick = i % 3;
          tmpCol.copy(pick === 0 ? palette.primary : pick === 1 ? palette.secondary : palette.accent);
        }
        colors[i * 3 + 0] = tmpCol.r * fade;
        colors[i * 3 + 1] = tmpCol.g * fade;
        colors[i * 3 + 2] = tmpCol.b * fade;
      }
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;

      // Update wind-tunnel speedlines rushing upward
      const wAttr = windGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < WIND_COUNT; i++) {
        const dy = windSpeeds[i] * dt * velScale;
        windPos[i * 6 + 1] += dy;
        windPos[i * 6 + 4] += dy;
        if (windPos[i * 6 + 1] > 4.6) {
          const resetY = -4.6 - Math.random() * 1.5;
          windPos[i * 6 + 1] = resetY;
          windPos[i * 6 + 4] = resetY + (fastDiveRef.current ? 0.9 : 0.55);
        }
      }
      wAttr.needsUpdate = true;

      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!mount || cancelled) return;
      const w = Math.max(mount.clientWidth, 160);
      const h = Math.max(mount.clientHeight, 160);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(mount);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
      ro.disconnect();
      controls.dispose();
      spriteTex.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      windGeo.dispose();
      windMat.dispose();
      rendererRef.current = null;
      renderer.dispose();
    };
  }, [contrail.id, contrail.iconUrl, contrail.smallIconUrl, contrail.name]);

  return (
    <div
      ref={containerRef}
      className={`relative w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 ${
        isFullscreen ? 'h-screen rounded-none border-0' : 'h-[430px]'
      }`}
    >
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Top badge */}
      <div className="absolute top-3 left-3 flex items-center gap-2 pointer-events-none">
        <span className="px-2.5 py-1 rounded-lg bg-slate-950/80 border border-cyan-500/40 text-[11px] font-bold text-cyan-200 flex items-center gap-1.5 backdrop-blur-sm">
          <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
          <span>Estela 3D en caída libre</span>
        </span>
      </div>

      {/* Controls bar */}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setFastDive((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer backdrop-blur-sm transition-all ${
              fastDive
                ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                : 'bg-slate-950/80 border-slate-700 text-slate-200 hover:border-cyan-400'
            }`}
            title="Alternar entre planeo normal y caída rápida"
          >
            {fastDive ? <Zap className="w-3.5 h-3.5 text-amber-300" /> : <Wind className="w-3.5 h-3.5 text-cyan-300" />}
            <span>{fastDive ? 'Caída rápida' : 'Planeo normal'}</span>
          </button>

          <button
            onClick={handleRestartDive}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950/80 hover:bg-slate-800/90 border border-slate-700 hover:border-cyan-400 text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer backdrop-blur-sm"
            title="Reiniciar impulso de caída libre"
          >
            <RotateCcw className="w-3.5 h-3.5 text-cyan-300" />
            <span>Reiniciar caída</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handleToggleRecording()}
            disabled={savingVideo}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer backdrop-blur-sm transition-all disabled:opacity-60 ${
              recording
                ? 'bg-rose-500/30 border-rose-400 text-rose-100 animate-pulse'
                : 'bg-slate-950/80 border-slate-700 text-slate-200 hover:border-cyan-400'
            }`}
            title={`Grabar visor 3D (${hotkeyLabels.recordToggle})`}
          >
            <Video className="w-3.5 h-3.5 text-rose-400" />
            <span>{recording ? 'Detener' : 'Grabar'}</span>
          </button>

          <button
            onClick={toggleFullscreen}
            className="p-2 rounded-xl bg-slate-950/80 hover:bg-slate-800/90 border border-slate-700 hover:border-cyan-400 text-slate-200 cursor-pointer backdrop-blur-sm"
            title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
