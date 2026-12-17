import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  AlertTriangle,
  CheckCircle2,
  Bone,
  Ban,
  Box,
  Sparkles,
  Backpack,
  Hammer,
  Footprints,
  Wind,
  PawPrint,
  Maximize2,
  Minimize2,
  EyeOff,
  Disc,
} from 'lucide-react';
import {
  isEditableFocus,
  matchesConfiguredHotkey,
  useViewerFullscreen,
  useViewerHotkeys,
} from '../hooks/useViewerFullscreen';
import {
  getRarityPalette,
  type CosmeticItem,
  type EmoteResourceState,
  type SkinResourceState,
} from '../types/cosmetics';
import { type Loaded3DAsset } from '../three/modelLoader';
import {
  prepareSkinHierarchyForAnimation,
  resetSkeletonToRestPose,
  retargetAnimationClip,
  validateRetargetedPoseSafety,
  type PoseSafetyCheck,
  type RetargetCompatibilityReport,
} from '../three/retargeting';
import {
  CompanionDynamicEyeController,
  EmoteEffectsController,
  mountEmotePropsOnSkin,
  type MountedPropsHandle,
} from '../three/emoteEffectsEngine';
import {
  mountLockerItemsOnSkin,
  type LockerAttachmentsInput,
  type MountedLockerHandle,
} from '../three/lockerAttachments';
import {
  analyzePickaxeGeometry,
  PickaxeSwingVfxController,
  type PickaxeGeometryInfo,
} from '../three/pickaxeSwingVfx';
import { GliderEffectsController } from '../three/gliderEffects';
import {
  captureThreePngDataUrl,
  notifyForegroundAudioStart,
  type PngCaptureOptions,
  type StudioCaptureHandle,
} from '../three/captureEngine';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';
import { EmoteStatusBadge, SkinStatusBadge } from './ResourceStatusBadge';

export type StudioBackdropTheme = 'dark' | 'neon' | 'light' | 'transparent';

export interface StudioLockerSources {
  backpack?: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  pickaxe?: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  shoe?: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  glider?: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  sidekick?: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  showPickaxe?: boolean;
  showGlider?: boolean;
}

export interface StudioSkinSource {
  mode: 'unavailable' | 'loaded_asset';
  resourceState: SkinResourceState;
  cosmetic?: CosmeticItem | null;
  variantTag?: string | null;
  variantTags?: string[];
  loadedAsset?: Loaded3DAsset | null;
  label: string;
}

export interface StudioEmoteSource {
  mode: 'unavailable' | 'loaded_asset';
  resourceState: EmoteResourceState;
  cosmetic?: CosmeticItem | null;
  clip: THREE.AnimationClip | null;
  emoteAsset?: Loaded3DAsset | null;
  label: string;
}

export interface StudioPickaxeSwingRequest {
  clip: THREE.AnimationClip | null;
  asset?: Loaded3DAsset | null;
  nonce: number;
}

interface StudioViewer3DProps {
  title?: string;
  skinSource: StudioSkinSource;
  emoteSource: StudioEmoteSource;
  lockerSources?: StudioLockerSources;
  pickaxeSwing?: StudioPickaxeSwingRequest | null;
  sidekickEmoteNonce?: number;
  sidekickAnimRequest?: { clipName: string; nonce: number } | null;
  preferredStandaloneSlot?: 'backpack' | 'pickaxe' | 'shoe' | 'glider' | 'sidekick' | null;
  backdropTheme?: StudioBackdropTheme;
  isPlaying: boolean;
  loop: boolean;
  speed: number;
  restartNonce: number;
  showSkeleton: boolean;
  captureHandleRef?: React.MutableRefObject<StudioCaptureHandle | null>;
  onReportChange?: (report: RetargetCompatibilityReport | null) => void;
}

export const StudioViewer3D: React.FC<StudioViewer3DProps> = ({
  title,
  skinSource,
  emoteSource,
  lockerSources,
  pickaxeSwing = null,
  sidekickEmoteNonce = 0,
  sidekickAnimRequest = null,
  preferredStandaloneSlot = null,
  backdropTheme = 'dark',
  isPlaying,
  loop,
  speed,
  restartNonce,
  showSkeleton,
  captureHandleRef,
  onReportChange,
}) => {
  const viewerRootRef = useRef<HTMLDivElement | null>(null);
  const {
    isFullscreen,
    hudHidden,
    showPlatform,
    exitHotkeyLabel,
    toggleFullscreen,
    hideHud,
    togglePlatform,
  } = useViewerFullscreen(viewerRootRef);
  const { hotkeys: viewerHotkeys, labels: viewerHotkeyLabels } = useViewerHotkeys();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const floorRef = useRef<THREE.Mesh | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const anchorRef = useRef<THREE.Group | null>(null);
  const standaloneAnchorRef = useRef<THREE.Group | null>(null);
  const standaloneSwingTimerRef = useRef<number>(0);
  const standalonePickaxeGeomRef = useRef<PickaxeGeometryInfo | null>(null);
  const pickaxeVfxRef = useRef<PickaxeSwingVfxController | null>(null);
  const standaloneGliderVfxRef = useRef<GliderEffectsController | null>(null);
  const standaloneGliderDeployTimerRef = useRef<number>(0);
  const standaloneGliderDeployDurRef = useRef<number>(0.95);
  const studioGliderAudioRef = useRef<HTMLAudioElement | null>(null);
  const standaloneKindRef = useRef<'backpack' | 'pickaxe' | 'shoe' | 'glider' | 'sidekick' | null>(null);
  const standaloneMixerRef = useRef<THREE.AnimationMixer | null>(null);
  const standaloneIdleActionRef = useRef<THREE.AnimationAction | null>(null);
  const standaloneEmoteActionRef = useRef<THREE.AnimationAction | null>(null);
  const standaloneActionsRef = useRef<Record<string, THREE.AnimationAction>>({});
  const standaloneActiveClipRef = useRef<string>('LobbyIdle');
  const standaloneEffectsCtrlRef = useRef<EmoteEffectsController | null>(null);
  const standaloneEyeCtrlRef = useRef<CompanionDynamicEyeController | null>(null);
  const skeletonHelperRef = useRef<THREE.SkeletonHelper | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionRef = useRef<THREE.AnimationAction | null>(null);
  const swingMixerRef = useRef<THREE.AnimationMixer | null>(null);
  const effectsCtrlRef = useRef<EmoteEffectsController | null>(null);
  const mountedPropsRef = useRef<MountedPropsHandle | null>(null);
  const mountedLockerRef = useRef<MountedLockerHandle | null>(null);
  const activeRootRef = useRef<THREE.Object3D | null>(null);
  const ringRef = useRef<THREE.Mesh | null>(null);
  const rimLightRef = useRef<THREE.PointLight | null>(null);

  const [report, setReport] = React.useState<RetargetCompatibilityReport | null>(null);
  const [poseSafety, setPoseSafety] = React.useState<PoseSafetyCheck | null>(null);
  const [contextLost, setContextLost] = React.useState(false);
  const [rendererNonce, setRendererNonce] = React.useState(0);

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070b15');
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50
    );
    camera.position.set(0, 1.45, 3.55);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    rendererRef.current = renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.95, 0);
    controls.enableDamping = true;
    controls.minDistance = 1.3;
    controls.maxDistance = 9.0;
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.update();
    controlsRef.current = controls;

    scene.add(new THREE.HemisphereLight('#c7d2fe', '#090d1a', 0.95));
    const key = new THREE.DirectionalLight('#ffffff', 2.2);
    key.position.set(3, 5, 4);
    key.castShadow = true;
    scene.add(key);

    const rim = new THREE.PointLight('#00e5ff', 4.5, 10);
    rim.position.set(0, 2.2, -2.3);
    scene.add(rim);
    rimLightRef.current = rim;

    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.25, 0.08, 48),
      new THREE.MeshStandardMaterial({ color: '#11182c', metalness: 0.78, roughness: 0.28 })
    );
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    scene.add(floor);
    floorRef.current = floor;

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.17, 0.016, 12, 64),
      new THREE.MeshStandardMaterial({
        color: '#00e5ff',
        emissive: '#00e5ff',
        emissiveIntensity: 1.7,
      })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.004;
    scene.add(ring);
    ringRef.current = ring;

    const grid = new THREE.GridHelper(12, 24, '#1e293b', '#0b1020');
    grid.position.y = -0.079;
    scene.add(grid);
    gridRef.current = grid;

    const anchor = new THREE.Group();
    scene.add(anchor);
    anchorRef.current = anchor;

    const standaloneAnchor = new THREE.Group();
    scene.add(standaloneAnchor);
    standaloneAnchorRef.current = standaloneAnchor;
    const pickaxeVfx = new PickaxeSwingVfxController(scene);
    pickaxeVfxRef.current = pickaxeVfx;

    if (captureHandleRef) {
      captureHandleRef.current = {
        capturePngDataUrl: (opts?: PngCaptureOptions) =>
          captureThreePngDataUrl(renderer, scene, camera, {
            ...opts,
            hideObjects: [floor, ring, grid, ...(opts?.hideObjects ?? [])],
          }),
        getCanvas: () => renderer.domElement,
      };
    }

    const clock = new THREE.Clock();
    let elapsedTotal = 0;
    let rafId = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      elapsedTotal += dt;
      if (swingMixerRef.current) {
        swingMixerRef.current.update(dt);
      } else if (mixerRef.current && isPlayingRef.current) {
        mixerRef.current.update(dt * speedRef.current);
      }
      if (effectsCtrlRef.current && actionRef.current && !swingMixerRef.current) {
        effectsCtrlRef.current.update(actionRef.current.time);
      }
      if (mountedLockerRef.current) {
        mountedLockerRef.current.update(elapsedTotal);
      }
      if (standaloneMixerRef.current) {
        standaloneMixerRef.current.update(dt);
        const standaloneEmoteRunning =
          standaloneActiveClipRef.current === 'CompanionEmote' &&
          Boolean(standaloneEmoteActionRef.current?.isRunning());
        if (
          standaloneEffectsCtrlRef.current &&
          standaloneEmoteRunning &&
          standaloneEmoteActionRef.current
        ) {
          standaloneEffectsCtrlRef.current.update(standaloneEmoteActionRef.current.time);
        }
        if (standaloneEyeCtrlRef.current) {
          standaloneEyeCtrlRef.current.update(
            standaloneEmoteActionRef.current?.time ?? 0,
            standaloneEmoteRunning
          );
        }
      }
      // Standalone accessory gentle showcase or Pickaxe swing arc (when no skin is equipped)
      if (standaloneAnchorRef.current && standaloneAnchorRef.current.children.length > 0) {
        const sa = standaloneAnchorRef.current;
        if (standaloneSwingTimerRef.current > 0) {
          standaloneSwingTimerRef.current = Math.max(0, standaloneSwingTimerRef.current - dt);
          const totalDur = 0.56;
          const p = 1 - standaloneSwingTimerRef.current / totalDur;
          const edgeAlongX = standalonePickaxeGeomRef.current?.edgeAlongX ?? false;
          // Edge-aware Fortnite pickaxe / sword swing: blade cutting edge ALWAYS leads!
          let pitch = 0;
          let roll = 0;
          let yaw = 0;
          if (edgeAlongX) {
            if (p < 0.24) {
              const t = p / 0.24;
              const e = 1 - Math.pow(1 - t, 2);
              roll = 0.62 * e;
              yaw = -0.28 * e;
              pitch = -0.18 * e;
            } else if (p < 0.55) {
              const t = (p - 0.24) / 0.31;
              const e = t * t * (3 - 2 * t);
              roll = 0.62 - 1.82 * e;
              yaw = -0.28 + 0.68 * e;
              pitch = -0.18 + 0.44 * e;
            } else {
              const t = (p - 0.55) / 0.45;
              const e = 1 - Math.pow(1 - t, 3);
              roll = -1.2 * (1 - e);
              yaw = 0.4 * (1 - e);
              pitch = 0.26 * (1 - e);
            }
          } else {
            if (p < 0.24) {
              const t = p / 0.24;
              const e = 1 - Math.pow(1 - t, 2);
              pitch = -0.58 * e;
              roll = 0.35 * e;
              yaw = -0.35 * e;
            } else if (p < 0.55) {
              const t = (p - 0.24) / 0.31;
              const e = t * t * (3 - 2 * t);
              pitch = -0.58 + 1.85 * e;
              roll = 0.35 - 0.92 * e;
              yaw = -0.35 + 0.85 * e;
            } else {
              const t = (p - 0.55) / 0.45;
              const e = 1 - Math.pow(1 - t, 3);
              pitch = 1.27 * (1 - e);
              roll = -0.57 * (1 - e);
              yaw = 0.5 * (1 - e);
            }
          }
          sa.rotation.set(pitch, yaw, roll);
        } else if (standaloneKindRef.current === 'glider') {
          if (standaloneGliderDeployTimerRef.current > 0) {
            standaloneGliderDeployTimerRef.current = Math.max(0, standaloneGliderDeployTimerRef.current - dt);
            const p = 1 - standaloneGliderDeployTimerRef.current / Math.max(0.2, standaloneGliderDeployDurRef.current);
            const hasSkelDeploy = Boolean(standaloneActionsRef.current['GliderDeploy']);
            if (!hasSkelDeploy) {
              const c1 = 1.45;
              const c3 = c1 + 1;
              const e = 1 + c3 * Math.pow(Math.min(1, p * 1.15) - 1, 3) + c1 * Math.pow(Math.min(1, p * 1.15) - 1, 2);
              const s = Math.max(0.2, 0.22 + 0.78 * e);
              sa.scale.set(s, Math.max(0.32, s), s);
            } else {
              sa.scale.set(1, 1, 1);
            }
            const settle = 1 - Math.pow(1 - p, 3);
            sa.rotation.set(
              -0.3 * (1 - settle) + 0.08 * settle,
              Math.sin(elapsedTotal * 0.45) * 0.22 * settle,
              Math.sin(elapsedTotal * 1.1) * 0.05
            );
            sa.position.y = Math.sin(p * Math.PI) * 0.16 + Math.sin(elapsedTotal * 1.6) * 0.055 * settle;
            if (standaloneGliderDeployTimerRef.current <= 0) sa.scale.set(1, 1, 1);
          } else {
            sa.scale.set(1, 1, 1);
            sa.rotation.set(0.08, Math.sin(elapsedTotal * 0.45) * 0.22, Math.sin(elapsedTotal * 1.1) * 0.05);
            sa.position.y = Math.sin(elapsedTotal * 1.6) * 0.055;
          }
        } else {
          sa.scale.set(1, 1, 1);
          sa.rotation.set(0, sa.rotation.y + dt * 0.38, 0);
          sa.position.y = 0;
        }
      }
      pickaxeVfxRef.current?.update(dt);
      standaloneGliderVfxRef.current?.update(dt);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resizeObs = new ResizeObserver(() => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObs.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (captureHandleRef) captureHandleRef.current = null;
      effectsCtrlRef.current?.dispose();
      effectsCtrlRef.current = null;
      standaloneEffectsCtrlRef.current?.dispose();
      standaloneEffectsCtrlRef.current = null;
      standaloneEyeCtrlRef.current?.dispose();
      standaloneEyeCtrlRef.current = null;
      standaloneActionsRef.current = {};
      standaloneActiveClipRef.current = 'LobbyIdle';
      pickaxeVfxRef.current?.dispose();
      pickaxeVfxRef.current = null;
      standaloneGliderVfxRef.current?.dispose();
      standaloneGliderVfxRef.current = null;
      if (studioGliderAudioRef.current) {
        studioGliderAudioRef.current.pause();
        studioGliderAudioRef.current.src = '';
      }
      mountedPropsRef.current?.cleanup();
      mountedPropsRef.current = null;
      mountedLockerRef.current?.cleanup();
      mountedLockerRef.current = null;
      swingMixerRef.current?.stopAllAction();
      swingMixerRef.current = null;
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
      grid.geometry.dispose();
      (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((m) => m.dispose());
      controls.dispose();
      envTex.dispose();
      renderer.renderLists?.dispose();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // ignore if context was already released
      }
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [rendererNonce]);

  // Build Skin object independently of Emote
  useEffect(() => {
    const anchor = anchorRef.current;
    const scene = sceneRef.current;
    if (!anchor || !scene) return;

    while (anchor.children.length > 0) {
      anchor.remove(anchor.children[0]);
    }
    if (skeletonHelperRef.current) {
      scene.remove(skeletonHelperRef.current);
      skeletonHelperRef.current = null;
    }

    const palette = skinSource.cosmetic
      ? getRarityPalette(skinSource.cosmetic.rarityValue, skinSource.cosmetic.seriesColors)
      : { accentHex: '#00e5ff' };
    if (rimLightRef.current) rimLightRef.current.color.set(palette.accentHex);
    if (ringRef.current) {
      const m = ringRef.current.material as THREE.MeshStandardMaterial;
      m.color.set(palette.accentHex);
      m.emissive.set(palette.accentHex);
    }

    if (skinSource.mode !== 'loaded_asset' || !skinSource.loadedAsset) {
      activeRootRef.current = null;
      return;
    }

    const obj: THREE.Object3D = skinSource.loadedAsset.scene;
    prepareSkinHierarchyForAnimation(obj);

    anchor.add(obj);
    activeRootRef.current = obj;

    if (showSkeleton) {
      const helper = new THREE.SkeletonHelper(obj);
      scene.add(helper);
      skeletonHelperRef.current = helper;
    }
  }, [skinSource, showSkeleton, rendererNonce]);

  // Apply Studio backdrop theme (Dark / Neon Lobby / Studio Light / Transparent Checkerboard)
  useEffect(() => {
    const scene = sceneRef.current;
    const renderer = rendererRef.current;
    const floor = floorRef.current;
    const ring = ringRef.current;
    const grid = gridRef.current;
    if (!scene || !renderer) return;

    if (backdropTheme === 'transparent') {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      if (floor) floor.visible = false;
      if (ring) ring.visible = false;
      if (grid) grid.visible = false;
    } else if (backdropTheme === 'light') {
      scene.background = new THREE.Color('#dce6f5');
      renderer.setClearColor(0xdce6f5, 1);
      if (floor) {
        floor.visible = showPlatform;
        (floor.material as THREE.MeshStandardMaterial).color.set('#cbd5e1');
      }
      if (ring) ring.visible = showPlatform;
      if (grid) grid.visible = false;
    } else if (backdropTheme === 'neon') {
      scene.background = new THREE.Color('#13072e');
      renderer.setClearColor(0x13072e, 1);
      if (floor) {
        floor.visible = showPlatform;
        (floor.material as THREE.MeshStandardMaterial).color.set('#1e1042');
      }
      if (ring) ring.visible = showPlatform;
      if (grid) grid.visible = showPlatform;
    } else {
      scene.background = new THREE.Color('#070b15');
      renderer.setClearColor(0x070b15, 1);
      if (floor) {
        floor.visible = showPlatform;
        (floor.material as THREE.MeshStandardMaterial).color.set('#11182c');
      }
      if (ring) ring.visible = showPlatform;
      if (grid) grid.visible = showPlatform;
    }
  }, [backdropTheme, showPlatform, rendererNonce]);

  // Mount full 3D Locker Combo attachments (Back Bling + Pickaxe + Shoes/Kicks + Glider)
  useEffect(() => {
    mountedLockerRef.current?.cleanup();
    mountedLockerRef.current = null;

    const activeRoot = activeRootRef.current;
    const scene = sceneRef.current;
    const standaloneAnchor = standaloneAnchorRef.current;
    if (!scene) return;

    if (standaloneMixerRef.current) {
      standaloneMixerRef.current.stopAllAction();
      standaloneMixerRef.current = null;
      standaloneIdleActionRef.current = null;
      standaloneEmoteActionRef.current = null;
    }
    standaloneEffectsCtrlRef.current?.dispose();
    standaloneEffectsCtrlRef.current = null;
    standaloneEyeCtrlRef.current?.dispose();
    standaloneEyeCtrlRef.current = null;
    standaloneActionsRef.current = {};
    standaloneActiveClipRef.current = 'LobbyIdle';
    if (standaloneAnchor) {
      while (standaloneAnchor.children.length > 0) {
        standaloneAnchor.remove(standaloneAnchor.children[0]);
      }
      standaloneAnchor.rotation.set(0, 0, 0);
      standaloneAnchor.position.set(0, 0, 0);
      standaloneKindRef.current = null;
    }

    if (!lockerSources) return;

    // Standalone accessory showcase when NO Skin is loaded (e.g. viewing Pickaxe or Glider alone!)
    if (!activeRoot) {
      const slotOrder: Array<'backpack' | 'pickaxe' | 'shoe' | 'glider' | 'sidekick'> = [];
      if (preferredStandaloneSlot) slotOrder.push(preferredStandaloneSlot);
      if (lockerSources.showGlider !== false && lockerSources.glider) slotOrder.push('glider');
      if (lockerSources.showPickaxe !== false && lockerSources.pickaxe) slotOrder.push('pickaxe');
      slotOrder.push('sidekick', 'backpack', 'shoe', 'pickaxe', 'glider');

      let chosenSlot: 'backpack' | 'pickaxe' | 'shoe' | 'glider' | 'sidekick' | null = null;
      let chosenEntry: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null = null;
      for (const s of slotOrder) {
        if (s === 'glider' && lockerSources.showGlider === false) continue;
        if (s === 'pickaxe' && lockerSources.showPickaxe === false) continue;
        const entry = lockerSources[s];
        if (entry) {
          chosenSlot = s;
          chosenEntry = entry;
          break;
        }
      }

      if (chosenSlot && chosenEntry && standaloneAnchor) {
        const cloned = cloneSkinned(chosenEntry.asset.scene);
        cloned.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const m = child as THREE.Mesh;
            m.castShadow = true;
            m.receiveShadow = true;
            if ((m as THREE.SkinnedMesh).isSkinnedMesh) m.frustumCulled = false;
          }
        });
        const box = new THREE.Box3().setFromObject(cloned);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z);
        const targetSize = chosenSlot === 'glider' ? 2.15 : chosenSlot === 'pickaxe' ? 1.55 : 1.15;
        if (maxDim > 0.001) {
          const s = targetSize / maxDim;
          cloned.scale.multiplyScalar(s);
          cloned.position.set(
            -center.x * s,
            (chosenSlot === 'glider' ? 0.85 : 0.24) - box.min.y * s,
            -center.z * s
          );
        }
        standaloneAnchor.add(cloned);
        standaloneKindRef.current = chosenSlot;
        standalonePickaxeGeomRef.current =
          chosenSlot === 'pickaxe'
            ? analyzePickaxeGeometry(standaloneAnchor, chosenEntry.cosmetic.name)
            : null;

        // Play genuine LobbyIdle + enable CompanionEmote / GliderDeploy / extra clips + VFX!
        if ((chosenSlot === 'sidekick' || chosenSlot === 'glider') && chosenEntry.asset.animations.length > 0) {
          const sAnims = chosenEntry.asset.animations;
          const idleClip = sAnims.find((c) => c.name === 'LobbyIdle') ?? sAnims[0] ?? null;
          const sMixer = new THREE.AnimationMixer(cloned);
          standaloneMixerRef.current = sMixer;

          const sMap: Record<string, THREE.AnimationAction> = {};
          for (const clip of sAnims) {
            const act = sMixer.clipAction(clip);
            const isIdle = clip === idleClip || clip.name === 'LobbyIdle';
            act.setLoop(isIdle ? THREE.LoopRepeat : THREE.LoopOnce, isIdle ? Infinity : 1);
            act.clampWhenFinished = false;
            sMap[clip.name] = act;
            if (isIdle && !standaloneIdleActionRef.current) standaloneIdleActionRef.current = act;
            if (clip.name === 'CompanionEmote') standaloneEmoteActionRef.current = act;
          }
          standaloneActionsRef.current = sMap;
          standaloneActiveClipRef.current = idleClip?.name ?? 'LobbyIdle';

          if (standaloneIdleActionRef.current) {
            standaloneIdleActionRef.current.play();
          }

          if (sAnims.length > 1) {
            sMixer.addEventListener('finished', (ev: { action: THREE.AnimationAction }) => {
              if (ev.action !== standaloneIdleActionRef.current) {
                standaloneActiveClipRef.current = idleClip?.name ?? 'LobbyIdle';
                standaloneEffectsCtrlRef.current?.setEnabled(false);
                standaloneEyeCtrlRef.current?.reset();
                if (standaloneIdleActionRef.current) {
                  standaloneIdleActionRef.current.enabled = true;
                  standaloneIdleActionRef.current.paused = false;
                  standaloneIdleActionRef.current.reset().setEffectiveWeight(1).fadeIn(0.25).play();
                }
              }
            });
          }

          const cMeta = chosenEntry.asset.companionEmoteMetadata;
          if (cMeta && (cMeta.props.length > 0 || cMeta.vfx.length > 0)) {
            const fx = new EmoteEffectsController(cloned, cMeta);
            fx.setEnabled(false);
            standaloneEffectsCtrlRef.current = fx;
          }
          if (chosenEntry.asset.companionEyeAnim) {
            standaloneEyeCtrlRef.current = new CompanionDynamicEyeController(
              cloned,
              chosenEntry.asset.companionEyeAnim
            );
          }

          sMixer.update(0);
        }

        if (chosenSlot === 'glider') {
          standaloneGliderVfxRef.current?.dispose();
          const gVfx = new GliderEffectsController(scene);
          gVfx.attachToGlider(cloned, chosenEntry.asset.gliderEffects ?? null, chosenEntry.cosmetic.name);
          standaloneGliderVfxRef.current = gVfx;
          const depAct = standaloneActionsRef.current['GliderDeploy'];
          let dur = 0.95;
          if (depAct && standaloneMixerRef.current) {
            dur = Math.max(0.85, Math.min(4.5, depAct.getClip().duration || 1.6));
            standaloneIdleActionRef.current?.fadeOut(0.1);
            depAct.reset().setEffectiveWeight(1).fadeIn(0.08).play();
            standaloneMixerRef.current.update(0);
          }
          standaloneGliderDeployDurRef.current = dur;
          standaloneGliderDeployTimerRef.current = dur;
          gVfx.triggerDeploy(dur);
        } else {
          standaloneGliderVfxRef.current?.dispose();
          standaloneGliderVfxRef.current = null;
        }

        const pal = getRarityPalette(chosenEntry.cosmetic.rarityValue, chosenEntry.cosmetic.seriesColors);
        if (rimLightRef.current) rimLightRef.current.color.set(pal.accentHex);
        if (ringRef.current) {
          const m = ringRef.current.material as THREE.MeshStandardMaterial;
          m.color.set(pal.accentHex);
          m.emissive.set(pal.accentHex);
        }
      }
      return;
    }

    const input: LockerAttachmentsInput = {
      backpack: lockerSources.backpack?.asset ?? null,
      pickaxe: lockerSources.pickaxe?.asset ?? null,
      pickaxeName: lockerSources.pickaxe?.cosmetic.name,
      shoe: lockerSources.shoe?.asset ?? null,
      glider: lockerSources.glider?.asset ?? null,
      gliderName: lockerSources.glider?.cosmetic.name,
      sidekick: lockerSources.sidekick?.asset ?? null,
      showPickaxe: lockerSources.showPickaxe !== false,
      showGlider: lockerSources.showGlider !== false,
    };

    if (!input.backpack && !input.pickaxe && !input.shoe && !input.glider && !input.sidekick) return;

    mountedLockerRef.current = mountLockerItemsOnSkin(activeRoot, scene, input);

    return () => {
      mountedLockerRef.current?.cleanup();
      mountedLockerRef.current = null;
    };
  }, [
    skinSource,
    preferredStandaloneSlot,
    lockerSources?.backpack?.asset,
    lockerSources?.pickaxe?.asset,
    lockerSources?.shoe?.asset,
    lockerSources?.glider?.asset,
    lockerSources?.sidekick?.asset,
    lockerSources?.showPickaxe,
    lockerSources?.showGlider,
    rendererNonce,
  ]);

  // Auto-frame camera so overhead Glider canopy + Skin always fit completely in viewport
  const isGliderShowcaseActive = Boolean(
    lockerSources?.glider && lockerSources?.showGlider !== false
  );
  useEffect(() => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    if (isGliderShowcaseActive && skinSource.mode === 'loaded_asset') {
      camera.position.set(0, 1.85, 5.05);
      controls.target.set(0, 1.38, 0);
      controls.update();
    } else {
      camera.position.set(0, 1.45, 3.55);
      controls.target.set(0, 0.95, 0);
      controls.update();
    }
  }, [isGliderShowcaseActive, skinSource.mode]);

  // Trigger Glider Deploy animation + VFX + genuine deploy audio in Studio (works in both normal & fullscreen!)
  const handleStudioDeployGlider = async () => {
    const gliderCosmetic = lockerSources?.glider?.cosmetic;
    if (!gliderCosmetic) return;

    if (mountedLockerRef.current?.mountedSlots.glider) {
      mountedLockerRef.current.triggerGliderDeploy();
    } else if (standaloneKindRef.current === 'glider') {
      const depAct = standaloneActionsRef.current['GliderDeploy'];
      let dur = 0.95;
      if (depAct && standaloneMixerRef.current) {
        dur = Math.max(0.85, Math.min(4.5, depAct.getClip().duration || 1.6));
        standaloneIdleActionRef.current?.fadeOut(0.1);
        depAct.enabled = true;
        depAct.paused = false;
        depAct.setLoop(THREE.LoopOnce, 1);
        depAct.clampWhenFinished = false;
        depAct.reset().setEffectiveWeight(1).fadeIn(0.08).play();
        standaloneMixerRef.current.update(0);
        standaloneActiveClipRef.current = 'GliderDeploy';
      }
      standaloneGliderDeployDurRef.current = dur;
      standaloneGliderDeployTimerRef.current = dur;
      standaloneGliderVfxRef.current?.triggerDeploy(dur);
    }

    if (!isTauriRuntime()) return;
    try {
      const res = await tauriApi.resolveCosmeticAudio(gliderCosmetic.id);
      const tracks = res.tracks || [];
      const openTrack =
        tracks.find(
          (t) =>
            t.role.toLowerCase().includes('open') ||
            t.label.toLowerCase().includes('despliegue') ||
            t.name.toLowerCase().includes('open')
        ) ?? tracks[0];
      if (!openTrack) return;
      const blobUrl = await tauriApi.readLocalAudioBlobUrl(openTrack.audioPath, openTrack.format);
      if (!studioGliderAudioRef.current) studioGliderAudioRef.current = new Audio();
      const audio = studioGliderAudioRef.current;
      audio.pause();
      audio.src = blobUrl;
      audio.loop = false;
      audio.volume = 0.85;
      audio.currentTime = 0;
      notifyForegroundAudioStart('studio-glider-deploy');
      await audio.play().catch(() => {});
    } catch {
      // ignore audio failures
    }
  };

  const studioDeployRef = useRef({ deploy: () => {}, active: false });
  studioDeployRef.current = {
    deploy: () => {
      void handleStudioDeployGlider();
    },
    active: isGliderShowcaseActive,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableFocus(e.target)) return;
      if (
        studioDeployRef.current.active &&
        matchesConfiguredHotkey(e, viewerHotkeys.gliderRedeploy)
      ) {
        e.preventDefault();
        studioDeployRef.current.deploy();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerHotkeys.gliderRedeploy]);

  // Trigger Sidekick CompanionEmote or any extra Companion clip (next to Skin OR standalone!)
  const playStandaloneSidekickClip = (clipName: string) => {
    const sMixer = standaloneMixerRef.current;
    const sMap = standaloneActionsRef.current;
    const targetAct =
      sMap[clipName] ?? (clipName === 'LobbyIdle' ? standaloneIdleActionRef.current : null);
    if (!sMixer || !targetAct) return;
    for (const act of Object.values(sMap)) {
      if (act !== targetAct && act.isRunning()) {
        act.fadeOut(0.18);
      }
    }
    standaloneActiveClipRef.current = clipName;
    targetAct.enabled = true;
    targetAct.paused = false;
    targetAct.reset().setEffectiveWeight(1).fadeIn(0.18).play();
    sMixer.update(0);
    const isEmote = clipName === 'CompanionEmote';
    standaloneEffectsCtrlRef.current?.setEnabled(isEmote);
    if (!isEmote) {
      standaloneEyeCtrlRef.current?.reset();
    }
  };

  useEffect(() => {
    if (!sidekickEmoteNonce || sidekickEmoteNonce <= 0) return;
    if (mountedLockerRef.current?.triggerSidekickEmote()) {
      return;
    }
    playStandaloneSidekickClip('CompanionEmote');
  }, [sidekickEmoteNonce]);

  useEffect(() => {
    if (!sidekickAnimRequest || sidekickAnimRequest.nonce <= 0) return;
    if (mountedLockerRef.current?.playSidekickClip(sidekickAnimRequest.clipName)) {
      return;
    }
    playStandaloneSidekickClip(sidekickAnimRequest.clipName);
  }, [sidekickAnimRequest?.nonce]);

  // Play real Fortnite Pickaxe Swing animation (on Skin OR standalone Pickaxe!)
  useEffect(() => {
    if (!pickaxeSwing || pickaxeSwing.nonce <= 0) return;

    if (swingMixerRef.current) {
      swingMixerRef.current.stopAllAction();
      swingMixerRef.current = null;
    }

    const activeRoot = activeRootRef.current;
    if (!activeRoot) {
      // Standalone pickaxe swing arc + real-time 3D slash VFX when no skin is equipped
      standaloneSwingTimerRef.current = 0.56;
      if (standaloneAnchorRef.current && pickaxeVfxRef.current) {
        const geom =
          standalonePickaxeGeomRef.current ??
          analyzePickaxeGeometry(
            standaloneAnchorRef.current,
            lockerSources?.pickaxe?.cosmetic.name
          );
        standalonePickaxeGeomRef.current = geom;
        pickaxeVfxRef.current.trigger(standaloneAnchorRef.current, geom, 0.56);
      }
      return;
    }

    if (!pickaxeSwing.clip) {
      return;
    }

    resetSkeletonToRestPose(activeRoot);
    const { report: swingReport, clip: retargetedSwing } = retargetAnimationClip(
      activeRoot,
      pickaxeSwing.clip,
      0.931,
      pickaxeSwing.asset?.scene
    );
    if (!swingReport.compatible || !retargetedSwing) {
      return;
    }

    const swingMixer = new THREE.AnimationMixer(activeRoot);
    const swingAction = swingMixer.clipAction(retargetedSwing);
    swingAction.setLoop(THREE.LoopOnce, 1);
    swingAction.clampWhenFinished = false;
    swingAction.reset().play();
    swingMixerRef.current = swingMixer;

    // Trigger real-time 3D pickaxe slash trail + impact spark VFX synced to the swing clip!
    if (
      pickaxeVfxRef.current &&
      mountedLockerRef.current?.pickaxeObject &&
      mountedLockerRef.current?.pickaxeGeomInfo
    ) {
      const clipDur = Math.min(0.95, Math.max(0.45, retargetedSwing.duration || 0.62));
      pickaxeVfxRef.current.trigger(
        mountedLockerRef.current.pickaxeObject,
        mountedLockerRef.current.pickaxeGeomInfo,
        clipDur
      );
    }

    const onFinished = () => {
      swingMixer.removeEventListener('finished', onFinished);
      if (swingMixerRef.current === swingMixer) {
        swingMixerRef.current = null;
      }
      resetSkeletonToRestPose(activeRoot);
    };
    swingMixer.addEventListener('finished', onFinished);

    return () => {
      swingMixer.removeEventListener('finished', onFinished);
      swingMixer.stopAllAction();
      if (swingMixerRef.current === swingMixer) {
        swingMixerRef.current = null;
      }
    };
  }, [pickaxeSwing?.nonce]);

  // Apply Retargeted Emote + 3D Props + Niagara VFX ONLY if both Skin object and Emote clip exist
  const gliderDeployed = Boolean(lockerSources?.glider && lockerSources?.showGlider !== false);

  useEffect(() => {
    const activeRoot = activeRootRef.current;
    if (mixerRef.current) {
      mixerRef.current.stopAllAction();
      mixerRef.current = null;
      actionRef.current = null;
    }
    if (effectsCtrlRef.current) {
      effectsCtrlRef.current.dispose();
      effectsCtrlRef.current = null;
    }
    if (mountedPropsRef.current) {
      mountedPropsRef.current.cleanup();
      mountedPropsRef.current = null;
    }

    if (activeRoot) {
      resetSkeletonToRestPose(activeRoot);
    }

    if (!activeRoot || !emoteSource.clip) {
      setReport(null);
      setPoseSafety(null);
      onReportChange?.(null);

      // Play the skin's genuine Fortnite Lobby Idle clip whenever no dance or glider is active!
      const idleClip = skinSource.loadedAsset?.animations?.[0];
      if (activeRoot && idleClip && !gliderDeployed) {
        const idleMixer = new THREE.AnimationMixer(activeRoot);
        const idleAction = idleMixer.clipAction(idleClip);
        idleAction.setLoop(THREE.LoopRepeat, Infinity);
        idleAction.reset().play();
        idleMixer.update(0);
        mixerRef.current = idleMixer;
        actionRef.current = idleAction;
      }
      return;
    }

    const emoteMeta = emoteSource.emoteAsset?.emoteMetadata ?? null;

    try {
      // Mount emote 3D props onto skin bones BEFORE retargetAnimationClip so prop sub-bone tracks bind cleanly
      if (emoteSource.emoteAsset && emoteMeta && emoteMeta.props.length > 0) {
        mountedPropsRef.current = mountEmotePropsOnSkin(
          activeRoot,
          emoteSource.emoteAsset.scene,
          emoteMeta
        );
      }

      const { report: nextReport, clip } = retargetAnimationClip(
        activeRoot,
        emoteSource.clip,
        0.931,
        emoteSource.emoteAsset?.scene,
        {
          skinFacePoses: skinSource.loadedAsset?.skinFacePoses ?? null,
          emoteMetadata: emoteMeta,
        }
      );
      setReport(nextReport);
      onReportChange?.(nextReport);

      if (!nextReport.compatible || !clip) {
        mountedPropsRef.current?.cleanup();
        mountedPropsRef.current = null;
        setPoseSafety(null);
        return;
      }

      const safety = validateRetargetedPoseSafety(activeRoot, clip);
      setPoseSafety(safety);

      const mixer = new THREE.AnimationMixer(activeRoot);
      const action = mixer.clipAction(clip);
      action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      action.clampWhenFinished = !loop;
      action.reset().play();

      if (emoteMeta && (emoteMeta.props.length > 0 || emoteMeta.vfx.length > 0)) {
        effectsCtrlRef.current = new EmoteEffectsController(activeRoot, emoteMeta);
      }

      mixerRef.current = mixer;
      actionRef.current = action;
    } catch (err) {
      console.error('[StudioViewer3D] Animation retargeting error:', err);
      mountedPropsRef.current?.cleanup();
      mountedPropsRef.current = null;
      resetSkeletonToRestPose(activeRoot);
      setPoseSafety(null);
    }

    return () => {
      effectsCtrlRef.current?.dispose();
      effectsCtrlRef.current = null;
      mountedPropsRef.current?.cleanup();
      mountedPropsRef.current = null;
    };
  }, [skinSource, emoteSource, gliderDeployed, restartNonce, rendererNonce]);

  useEffect(() => {
    if (actionRef.current) {
      actionRef.current.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      actionRef.current.clampWhenFinished = !loop;
    }
  }, [loop]);

  return (
    <div
      ref={viewerRootRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[80] w-screen h-screen bg-[#070b15] overflow-hidden'
          : 'relative w-full h-full min-h-[380px] rounded-2xl border border-slate-800 bg-[#070b15] overflow-hidden'
      }
      style={
        backdropTheme === 'transparent'
          ? {
              backgroundImage:
                'linear-gradient(45deg, #1e293b 25%, transparent 25%), linear-gradient(-45deg, #1e293b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1e293b 75%), linear-gradient(-45deg, transparent 75%, #1e293b 75%)',
              backgroundSize: '20px 20px',
              backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
              backgroundColor: '#0f172a',
            }
          : undefined
      }
    >
      <div ref={containerRef} className="w-full h-full" />

      {contextLost && (
        <div className="absolute inset-0 bg-[#070b15]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-30 gap-3">
          <AlertTriangle className="w-8 h-8 text-amber-400" />
          <div className="text-xs font-bold text-white">
            El contexto gráfico 3D (WebGL) se reinició por límite de memoria GPU
          </div>
          <button
            onClick={() => {
              setContextLost(false);
              setRendererNonce((n) => n + 1);
            }}
            className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black cursor-pointer"
          >
            Restaurar visor 3D
          </button>
        </div>
      )}

      {/* Top HUD with BOTH explicit 4-state badges (completely hidden when HUD is off) */}
      {!hudHidden && (
        <div className="absolute top-3 left-3 right-3 flex items-start justify-between gap-2 pointer-events-none z-10">
          <div className="pointer-events-auto space-y-1.5 min-w-0 max-w-[54%]">
            {title && (
              <div className="inline-block px-2.5 py-0.5 rounded-md bg-violet-600/35 border border-violet-400/50 text-[10px] font-bold uppercase tracking-wider text-violet-200">
                {title}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              <SkinStatusBadge state={skinSource.resourceState} compact />
              <EmoteStatusBadge state={emoteSource.resourceState} compact />
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-slate-950/85 border border-slate-800 backdrop-blur-md text-xs space-y-0.5">
              <div className="font-bold text-white truncate">{skinSource.label}</div>
              <div className="text-[11px] text-cyan-300 truncate">+ {emoteSource.label}</div>
              {(lockerSources?.backpack ||
                lockerSources?.pickaxe ||
                lockerSources?.shoe ||
                lockerSources?.glider ||
                lockerSources?.sidekick) && (
                <div className="flex items-center gap-1.5 flex-wrap pt-1">
                  {lockerSources?.backpack && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-[10px] text-violet-200">
                      <Backpack className="w-2.5 h-2.5" />
                      {lockerSources.backpack.cosmetic.name}
                    </span>
                  )}
                  {lockerSources?.sidekick && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-pink-500/20 border border-pink-400/40 text-[10px] text-pink-200">
                      <PawPrint className="w-2.5 h-2.5" />
                      {lockerSources.sidekick.cosmetic.name}
                    </span>
                  )}
                  {lockerSources?.pickaxe && lockerSources.showPickaxe !== false && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-[10px] text-amber-200">
                      <Hammer className="w-2.5 h-2.5" />
                      {lockerSources.pickaxe.cosmetic.name}
                    </span>
                  )}
                  {lockerSources?.shoe && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] text-emerald-200">
                      <Footprints className="w-2.5 h-2.5" />
                      {lockerSources.shoe.cosmetic.name}
                    </span>
                  )}
                  {lockerSources?.glider && lockerSources.showGlider !== false && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-[10px] text-cyan-200">
                      <Wind className="w-2.5 h-2.5" />
                      {lockerSources.glider.cosmetic.name}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5 flex-wrap justify-end min-w-0 max-w-[52%]">
            {isGliderShowcaseActive && (
              <button
                onClick={() => void handleStudioDeployGlider()}
                className="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500/35 to-sky-500/35 hover:from-cyan-500/55 hover:to-sky-500/55 border border-cyan-300/60 text-cyan-50 text-[11px] font-extrabold backdrop-blur-md flex items-center gap-1.5 shadow-lg shadow-cyan-500/20 cursor-pointer whitespace-nowrap transition-all"
                title={`Reproducir animación de despliegue, efectos VFX y sonido original del ala delta (Atajo: ${viewerHotkeyLabels.gliderRedeploy})`}
              >
                <Wind className="w-3.5 h-3.5 shrink-0 text-cyan-200" />
                <span>Desplegar ala delta</span>
                <span className="px-1 py-0.5 rounded bg-slate-950/60 text-[10px] font-mono text-cyan-200 border border-cyan-400/30">
                  {viewerHotkeyLabels.gliderRedeploy}
                </span>
              </button>
            )}
            {report && (
              <div
                className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold backdrop-blur-md flex items-center gap-1.5 whitespace-nowrap ${
                  report.compatible
                    ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/95 border-rose-500/60 text-rose-200'
                }`}
              >
                {report.compatible ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {report.compatible ? `Compatible ${report.compatibilityScore}%` : 'Incompatible'}
                </span>
              </div>
            )}
            <button
              onClick={togglePlatform}
              className={`px-2 py-1.5 rounded-xl border text-[11px] font-bold backdrop-blur-md flex items-center gap-1.5 shadow-lg cursor-pointer transition-colors whitespace-nowrap ${
                showPlatform
                  ? 'bg-slate-950/85 hover:bg-slate-800 border-slate-700 hover:border-cyan-400/60 text-slate-200 hover:text-white'
                  : 'bg-violet-500/25 hover:bg-violet-500/35 border-violet-400/60 text-violet-100'
              }`}
              title={showPlatform ? 'Quitar plataforma del visor 3D' : 'Mostrar plataforma del visor 3D'}
            >
              <Disc className={`w-3.5 h-3.5 shrink-0 ${showPlatform ? 'text-cyan-400' : 'text-violet-300'}`} />
              <span className="hidden sm:inline">
                {showPlatform ? 'Sin plataforma' : 'Mostrar plataforma'}
              </span>
            </button>
            <button
              onClick={hideHud}
              className="px-2 py-1.5 rounded-xl bg-slate-950/85 hover:bg-slate-800 border border-slate-700 hover:border-cyan-400/60 text-slate-200 hover:text-white text-[11px] font-bold backdrop-blur-md flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
              title={`Ocultar todo el HUD y dejar solo el modelo 3D (pulsa ${exitHotkeyLabel} para volver)`}
            >
              <EyeOff className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
              <span className="hidden sm:inline">Ocultar HUD</span>
            </button>
            <button
              onClick={toggleFullscreen}
              className="px-2 py-1.5 rounded-xl bg-slate-950/85 hover:bg-slate-800 border border-slate-700 hover:border-cyan-400/60 text-slate-200 hover:text-white text-[11px] font-bold backdrop-blur-md flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
              title={
                isFullscreen
                  ? `Salir de pantalla completa (${exitHotkeyLabel})`
                  : 'Ver visor 3D en pantalla completa'
              }
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
                  <span>Salir</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
                  <span className="hidden sm:inline">Pantalla completa</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Honest overlay when NEITHER a Skin NOR a standalone Locker item is loaded */}
      {skinSource.mode === 'unavailable' &&
        !lockerSources?.backpack &&
        !(lockerSources?.pickaxe && lockerSources.showPickaxe !== false) &&
        !lockerSources?.shoe &&
        !lockerSources?.sidekick &&
        !(lockerSources?.glider && lockerSources.showGlider !== false) && (
        <div className="absolute inset-0 bg-[#070b15]/88 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
          <div className="max-w-sm space-y-3">
            {skinSource.cosmetic?.featuredUrl || skinSource.cosmetic?.iconUrl ? (
              <img
                src={skinSource.cosmetic.featuredUrl || skinSource.cosmetic.iconUrl || ''}
                alt={skinSource.cosmetic.name}
                className="w-32 h-32 object-contain mx-auto rounded-xl bg-slate-900/70 p-2 border border-slate-700"
              />
            ) : (
              <Ban className="w-10 h-10 text-rose-400 mx-auto" />
            )}
            <div className="text-xs font-black uppercase tracking-wider text-cyan-300">
              {skinSource.cosmetic
                ? 'EXTRAYENDO O CARGANDO SKIN 3D'
                : 'SELECCIONA UNA SKIN O ACCESORIO 3D'}
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Elige cualquier skin, pico, mochila, mascota o ala delta de Fortnite en el panel
              izquierdo para previsualizarlo con su modelo 3D oficial (con o sin skin).
            </p>
          </div>
        </div>
      )}

      {/* Compact non-blocking hint when Skin IS loaded, no Emote & no Glider showcase */}
      {!hudHidden &&
        skinSource.mode !== 'unavailable' &&
        emoteSource.mode === 'unavailable' &&
        !isGliderShowcaseActive &&
        !pickaxeSwing?.nonce && (
        <div className="absolute left-3 right-3 bottom-3 px-3 py-2 rounded-xl bg-slate-950/85 border border-slate-800 backdrop-blur-md shadow-xl z-10 flex items-center gap-2.5 pointer-events-none">
          {emoteSource.cosmetic?.iconUrl && (
            <img
              src={emoteSource.cosmetic.iconUrl}
              alt={emoteSource.cosmetic.name}
              className="w-8 h-8 rounded-lg object-contain bg-slate-900 p-0.5 border border-slate-700 shrink-0"
            />
          )}
          <div className="text-[11px] text-slate-300">
            <span className="font-bold text-violet-300 mr-1.5">
              {emoteSource.cosmetic
                ? 'Preparando baile...'
                : 'Pose de reposo:'}
            </span>
            Elige un baile, prueba un golpe de pico o despliega tu ala delta desde el panel izquierdo.
          </div>
        </div>
      )}

      {/* Incompatibility diagnostic overlay */}
      {!hudHidden && report && !report.compatible && (
        <div className="absolute inset-x-4 bottom-4 p-4 rounded-xl bg-rose-950/95 border border-rose-500/60 backdrop-blur-md shadow-2xl z-10">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-bold text-rose-100">
                Combinación bloqueada: esqueletos incompatibles
              </div>
              <p className="text-rose-200/90 leading-relaxed">{report.reason}</p>
              <div className="flex flex-wrap gap-2 pt-1 text-[11px] text-rose-300">
                <span className="px-2 py-0.5 rounded bg-rose-900/70">
                  Rig Skin: {report.targetProfile}
                </span>
                <span className="px-2 py-0.5 rounded bg-rose-900/70">
                  Rig Baile: {report.sourceProfile}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Compatible Retargeting + Pose Safety Footer */}
      {!hudHidden && report && report.compatible && (
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap pointer-events-none z-10">
          <div className="px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-800 text-[11px] text-slate-300 flex items-center gap-1.5 backdrop-blur-md">
            <Bone className="w-3.5 h-3.5 text-cyan-400" />
            <span>
              Retargeting: {report.sourceProfile} → {report.targetProfile} ({report.matchedBones.length}{' '}
              huesos)
            </span>
          </div>
          {emoteSource.emoteAsset?.emoteMetadata &&
            (emoteSource.emoteAsset.emoteMetadata.props.length > 0 ||
              emoteSource.emoteAsset.emoteMetadata.vfx.length > 0) && (
              <div className="px-2.5 py-1 rounded-lg bg-violet-950/85 border border-violet-500/40 text-[11px] text-violet-200 flex items-center gap-2 backdrop-blur-md">
                {emoteSource.emoteAsset.emoteMetadata.props.length > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <Box className="w-3 h-3 text-cyan-400" />
                    {emoteSource.emoteAsset.emoteMetadata.props.length} obj. 3D
                  </span>
                )}
                {emoteSource.emoteAsset.emoteMetadata.vfx.length > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-emerald-400" />
                    {emoteSource.emoteAsset.emoteMetadata.vfx.length} VFX
                  </span>
                )}
              </div>
            )}
          {poseSafety && (
            <div
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold backdrop-blur-md ${
                poseSafety.safe
                  ? 'bg-emerald-950/85 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-950/85 border-amber-500/40 text-amber-300'
              }`}
            >
              {poseSafety.safe ? 'Pose verificada (sin deformación)' : 'Revisar pose del rig'}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
