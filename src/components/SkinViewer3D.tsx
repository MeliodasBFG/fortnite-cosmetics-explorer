import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  RotateCcw,
  Bone,
  Grid3X3,
  Upload,
  RefreshCw,
  Sparkles,
  Layers,
  Image as ImageIcon,
  Eye,
  EyeOff,
  Camera,
  Hammer,
  Volume2,
  VolumeX,
  Wind,
  Video,
  Square,
  ExternalLink,
  Maximize2,
  Minimize2,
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
  type ContentStatusSnapshot,
  type CosmeticItem,
  type ExportedAudioTrack,
  type LocalAsset3D,
  type ModelExportProgressEvent,
  type ResolvedModelResult,
  type SkinResourceState,
} from '../types/cosmetics';
import {
  disposeLoaded3DAsset,
  load3DAssetFromFile,
  load3DAssetFromLocalPath,
  type Loaded3DAsset,
} from '../three/modelLoader';
import {
  analyzePickaxeGeometry,
  PickaxeSwingVfxController,
  type PickaxeGeometryInfo,
} from '../three/pickaxeSwingVfx';
import { GliderEffectsController } from '../three/gliderEffects';
import {
  inspectSkeleton,
  prepareSkinHierarchyForAnimation,
  resetSkeletonToRestPose,
  type SkeletonInspection,
} from '../three/retargeting';
import {
  attachStylizedUeMannequinToSkeleton,
  CompanionDynamicEyeController,
  EmoteEffectsController,
} from '../three/emoteEffectsEngine';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';
import {
  captureThreePngDataUrl,
  notifyForegroundAudioStart,
  StudioCanvasRecorder,
} from '../three/captureEngine';
import { ModelOriginBadge, QualityTierBadge, SkinStatusBadge } from './ResourceStatusBadge';
import { CosmeticAudioBar } from './CosmeticAudioBar';

interface SkinViewer3DProps {
  skin: CosmeticItem | null;
  selectedVariantTag?: string | null;
  selectedVariantTags?: string[];
  companionEmoteTrigger?: number;
  hideAudioBar?: boolean;
  onAssetLinked?: () => void;
  onNotify?: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

export const SkinViewer3D: React.FC<SkinViewer3DProps> = ({
  skin,
  selectedVariantTag = null,
  selectedVariantTags,
  companionEmoteTrigger = 0,
  hideAudioBar = false,
  onAssetLinked,
  onNotify,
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
  const recorderRef = useRef<StudioCanvasRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [savingVideo, setSavingVideo] = useState(false);
  const [contentStatus, setContentStatus] = useState<ContentStatusSnapshot | null>(null);
  const [revalidatingKey, setRevalidatingKey] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelAnchorRef = useRef<THREE.Group | null>(null);
  const skeletonHelperRef = useRef<THREE.SkeletonHelper | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionRef = useRef<THREE.AnimationAction | null>(null);
  const companionEmoteActionRef = useRef<THREE.AnimationAction | null>(null);
  const companionActionsRef = useRef<Record<string, THREE.AnimationAction>>({});
  const activeCompanionClipRef = useRef<string>('LobbyIdle');
  const effectsCtrlRef = useRef<EmoteEffectsController | null>(null);
  const companionEffectsCtrlRef = useRef<EmoteEffectsController | null>(null);
  const companionEyeCtrlRef = useRef<CompanionDynamicEyeController | null>(null);
  const rimLightRef = useRef<THREE.PointLight | null>(null);
  const pedestalRef = useRef<THREE.Mesh | null>(null);
  const pedestalRingRef = useRef<THREE.Mesh | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);

  const [autoRotate, setAutoRotate] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [idleBreathing, setIdleBreathing] = useState(true);
  const [linkedRecord, setLinkedRecord] = useState<LocalAsset3D | null>(null);
  const [resolvedModel, setResolvedModel] = useState<ResolvedModelResult | null>(null);
  const [exportProgress, setExportProgress] = useState<ModelExportProgressEvent | null>(null);
  const [loadedAsset, setLoadedAsset] = useState<Loaded3DAsset | null>(null);
  const [hiddenMeshes, setHiddenMeshes] = useState<Record<string, boolean>>({});
  const [showInspector, setShowInspector] = useState(false);
  const [skeletonInfo, setSkeletonInfo] = useState<SkeletonInspection | null>(null);
  const [loading3D, setLoading3D] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    tauriApi
      .getContentStatus()
      .then((snap) => {
        if (alive) setContentStatus(snap);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [skin?.id, retryNonce]);

  const handleDegradedRevalidateKey = async () => {
    if (!isTauriRuntime()) return;
    setRevalidatingKey(true);
    try {
      await tauriApi.triggerPipelineResolve(true).catch(() => {});
      const snap = await tauriApi.retryContentPak(null, true);
      setContentStatus(snap);
      if (snap.canUse3dViewer) {
        onNotify?.('Clave AES validada', snap.reason, 'success');
        setLoadError(null);
        setRetryNonce((n) => n + 1);
      } else {
        onNotify?.('Modo degradado activo', snap.reason, 'info');
      }
    } catch (err) {
      onNotify?.('Error revalidando clave', String(err), 'error');
    } finally {
      setRevalidatingKey(false);
    }
  };
  const [contextLost, setContextLost] = useState(false);
  const [rendererNonce, setRendererNonce] = useState(0);
  const [hasCompanionEmote, setHasCompanionEmote] = useState(false);
  const [companionEmotePlaying, setCompanionEmotePlaying] = useState(false);
  const [companionClipNames, setCompanionClipNames] = useState<string[]>([]);
  const [activeCompanionClip, setActiveCompanionClip] = useState<string>('LobbyIdle');
  const [activeVoiceLabel, setActiveVoiceLabel] = useState<string | null>(null);
  const voiceLabelTimeoutRef = useRef<number | null>(null);
  const pendingEmoteTriggerRef = useRef<number>(0);
  const loadedAssetRef = useRef<Loaded3DAsset | null>(null);

  const replaceLoadedAsset = (next: Loaded3DAsset | null) => {
    const prev = loadedAssetRef.current;
    if (prev && prev !== next) {
      disposeLoaded3DAsset(prev);
    }
    loadedAssetRef.current = next;
    setLoadedAsset(next);
  };

  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const idleRef = useRef(idleBreathing);
  idleRef.current = idleBreathing;
  const skinTypeRef = useRef<string | undefined>(skin?.typeValue);
  skinTypeRef.current = skin?.typeValue;
  const swingTimerRef = useRef<number>(0);
  const pickaxeVfxRef = useRef<PickaxeSwingVfxController | null>(null);
  const pickaxeGeomRef = useRef<PickaxeGeometryInfo | null>(null);
  const gliderVfxRef = useRef<GliderEffectsController | null>(null);
  const gliderDeployTimerRef = useRef<number>(0);
  const gliderDeployDurRef = useRef<number>(0.95);
  const gliderCloseTimerRef = useRef<number>(0);
  const gliderHasSkeletalDeployRef = useRef<boolean>(false);
  const gliderLoopAudioRef = useRef<HTMLAudioElement | null>(null);
  const gliderLoopTimeoutRef = useRef<number | null>(null);
  const [gliderDeployed, setGliderDeployed] = useState(false);
  const [gliderDeploying, setGliderDeploying] = useState(false);
  const [gliderLoopPlaying, setGliderLoopPlaying] = useState(false);
  const [hasGliderClose, setHasGliderClose] = useState(false);
  const sfxAudioRef = useRef<HTMLAudioElement | null>(null);
  const sfxTracksRef = useRef<{ id: string; tracks: ExportedAudioTrack[] } | null>(null);
  const sfxIdxRef = useRef<number>(0);

  const isExtractingFromPaks = Boolean(
    resolvedModel?.exportQueued &&
      !loadedAsset &&
      exportProgress?.status !== 'failed' &&
      exportProgress?.status !== 'completed'
  );
  const isNonModelable = resolvedModel ? !resolvedModel.modelable : false;

  const skinState: SkinResourceState = useMemo(() => {
    if (loadedAsset) {
      if (
        resolvedModel?.origin === 'game_asset' ||
        resolvedModel?.origin === 'same_build_cache' ||
        resolvedModel?.origin === 'previous_build_outdated' ||
        linkedRecord?.resourceSource === 'game_extracted' ||
        linkedRecord?.resourceSource === 'original_authorized'
      ) {
        return 'original_available';
      }
      return 'imported_available';
    }
    return 'unavailable';
  }, [loadedAsset, linkedRecord?.resourceSource, resolvedModel?.origin]);

  const activeVariantTags = useMemo(() => {
    const raw =
      selectedVariantTags && selectedVariantTags.length > 0
        ? selectedVariantTags
        : selectedVariantTag
          ? [selectedVariantTag]
          : [];
    return Array.from(new Set(raw.map((t) => t.trim()).filter(Boolean))).sort();
  }, [selectedVariantTag, selectedVariantTags]);
  const variantKey = activeVariantTags.join('|');

  // Imagen oficial de la variante seleccionada (cuando no hay modelo 3D disponible)
  const officialPreviewImage = useMemo(() => {
    if (!skin) return null;
    if (activeVariantTags.length > 0) {
      let matchedImg: string | null = null;
      for (const v of skin.variants) {
        const chShort = v.channel.split('.').pop() || v.channel;
        for (const tag of activeVariantTags) {
          const found = v.options.find(
            (o) =>
              o.tag === tag ||
              `${v.channel}:${o.tag}` === tag ||
              `${chShort}:${o.tag}` === tag
          );
          if (found?.image) matchedImg = found.image;
        }
      }
      if (matchedImg) return matchedImg;
    }
    return skin.featuredUrl || skin.iconUrl || skin.smallIconUrl || null;
  }, [skin, variantKey]);

  // Initialize Three.js scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070b15');
    scene.fog = new THREE.FogExp2('#070b15', 0.08);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      40,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50
    );
    camera.position.set(0, 1.38, 3.25);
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
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
    controls.dampingFactor = 0.06;
    controls.minDistance = 1.15;
    controls.maxDistance = 7.5;
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.update();
    controlsRef.current = controls;

    // Studio 3-point lighting
    const hemi = new THREE.HemisphereLight('#b6d4ff', '#0b1020', 0.95);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#ffffff', 2.2);
    keyLight.position.set(3.2, 5.2, 4.0);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight('#60a5fa', 0.9);
    fillLight.position.set(-3.5, 2.5, 2.0);
    scene.add(fillLight);

    const rimLight = new THREE.PointLight('#00e5ff', 4.5, 10);
    rimLight.position.set(0, 2.1, -2.2);
    scene.add(rimLight);
    rimLightRef.current = rimLight;

    // Pedestal & grid
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.82, 0.96, 0.08, 48),
      new THREE.MeshStandardMaterial({ color: '#11192e', metalness: 0.78, roughness: 0.28 })
    );
    pedestal.position.y = -0.04;
    pedestal.receiveShadow = true;
    scene.add(pedestal);
    pedestalRef.current = pedestal;

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.84, 0.015, 12, 64),
      new THREE.MeshStandardMaterial({
        color: '#00e5ff',
        emissive: '#00e5ff',
        emissiveIntensity: 1.8,
        roughness: 0.2,
      })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.003;
    scene.add(ring);
    pedestalRingRef.current = ring;

    const grid = new THREE.GridHelper(12, 24, '#1e3a5f', '#0f172a');
    grid.position.y = -0.079;
    scene.add(grid);
    gridRef.current = grid;

    const anchor = new THREE.Group();
    scene.add(anchor);
    modelAnchorRef.current = anchor;
    const pickaxeVfx = new PickaxeSwingVfxController(scene);
    pickaxeVfxRef.current = pickaxeVfx;
    const gliderVfx = new GliderEffectsController(scene);
    gliderVfxRef.current = gliderVfx;

    const clock = new THREE.Clock();
    let elapsedTotal = 0;
    let rafId = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const delta = Math.min(clock.getDelta(), 0.05);
      elapsedTotal += delta;

      if (
        mixerRef.current &&
        (idleRef.current ||
          companionEmoteActionRef.current?.isRunning() ||
          activeCompanionClipRef.current !== 'LobbyIdle')
      ) {
        mixerRef.current.update(delta);
      }
      if (effectsCtrlRef.current && actionRef.current) {
        effectsCtrlRef.current.update(actionRef.current.time);
      }
      const compEmoteRunning =
        activeCompanionClipRef.current === 'CompanionEmote' &&
        Boolean(companionEmoteActionRef.current?.isRunning());
      if (companionEffectsCtrlRef.current && compEmoteRunning && companionEmoteActionRef.current) {
        companionEffectsCtrlRef.current.update(companionEmoteActionRef.current.time);
      }
      if (companionEyeCtrlRef.current) {
        companionEyeCtrlRef.current.update(
          companionEmoteActionRef.current?.time ?? 0,
          compEmoteRunning
        );
      }
      if (modelAnchorRef.current) {
        if (swingTimerRef.current > 0) {
          // Edge-aware Fortnite Pickaxe / Sword slash animation (0.56s)
          swingTimerRef.current = Math.max(0, swingTimerRef.current - delta);
          const p = 1 - swingTimerRef.current / 0.56;
          const edgeAlongX = pickaxeGeomRef.current?.edgeAlongX ?? false;
          let pitch = 0;
          let roll = 0;
          let yaw = 0;
          if (edgeAlongX) {
            // Blade cutting edge points along ±X (flat face faces ±Z):
            // sweep cleanly edge-first across the X-Y diagonal slash plane!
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
            // Blade cutting edge / pickaxe head points along ±Z:
            // crisp forward-diagonal chop in the Y-Z plane (edge leads!)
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
          modelAnchorRef.current.rotation.set(pitch, yaw, roll);
          modelAnchorRef.current.position.y = 0;
        } else if (skinTypeRef.current === 'glider') {
          if (gliderDeployTimerRef.current > 0) {
            gliderDeployTimerRef.current = Math.max(0, gliderDeployTimerRef.current - delta);
            const dur = Math.max(0.2, gliderDeployDurRef.current);
            const p = 1 - gliderDeployTimerRef.current / dur;
            if (!gliderHasSkeletalDeployRef.current) {
              // Smooth procedural unfold & wing pop for static gliders without a skeletal Deploy clip
              const easeOutBack = (t: number) => {
                const c1 = 1.45;
                const c3 = c1 + 1;
                return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
              };
              const sX = 0.2 + 0.8 * easeOutBack(Math.min(1, p * 1.15));
              const sY = 0.35 + 0.65 * easeOutBack(Math.min(1, p * 1.1));
              const sZ = 0.28 + 0.72 * easeOutBack(Math.min(1, p * 1.12));
              modelAnchorRef.current.scale.set(
                Math.max(0.12, sX),
                Math.max(0.18, sY),
                Math.max(0.15, sZ)
              );
            } else {
              modelAnchorRef.current.scale.set(1, 1, 1);
            }
            // Aerodynamic lift & pitch settle during deploy
            const settle = 1 - Math.pow(1 - p, 3);
            modelAnchorRef.current.rotation.x = -0.34 * (1 - settle) + 0.08 * settle;
            modelAnchorRef.current.rotation.z =
              Math.sin(p * Math.PI * 2.2) * 0.11 * (1 - p) +
              Math.sin(elapsedTotal * 1.1) * 0.045 * settle;
            modelAnchorRef.current.position.y =
              Math.sin(p * Math.PI) * 0.18 + Math.sin(elapsedTotal * 1.6) * 0.05 * settle;
            if (gliderDeployTimerRef.current <= 0) {
              modelAnchorRef.current.scale.set(1, 1, 1);
            }
          } else if (gliderCloseTimerRef.current > 0) {
            gliderCloseTimerRef.current = Math.max(0, gliderCloseTimerRef.current - delta);
            const p = 1 - gliderCloseTimerRef.current / 0.55;
            if (!gliderHasSkeletalDeployRef.current) {
              const s = p < 0.65 ? 1 - (p / 0.65) * 0.72 : 0.28 + ((p - 0.65) / 0.35) * 0.72;
              modelAnchorRef.current.scale.set(s, Math.max(0.4, s), s);
            }
            modelAnchorRef.current.rotation.x = 0.08 + Math.sin(p * Math.PI) * 0.28;
            modelAnchorRef.current.position.y = -Math.sin(p * Math.PI) * 0.12;
            if (gliderCloseTimerRef.current <= 0) {
              modelAnchorRef.current.scale.set(1, 1, 1);
            }
          } else if (idleRef.current) {
            modelAnchorRef.current.scale.set(1, 1, 1);
            modelAnchorRef.current.rotation.x = 0.08;
            modelAnchorRef.current.rotation.z = Math.sin(elapsedTotal * 1.1) * 0.045;
            modelAnchorRef.current.position.y = Math.sin(elapsedTotal * 1.6) * 0.05;
            if (autoRotateRef.current) {
              modelAnchorRef.current.rotation.y += delta * 0.32;
            }
          } else {
            modelAnchorRef.current.scale.set(1, 1, 1);
            modelAnchorRef.current.rotation.x = 0;
            modelAnchorRef.current.rotation.z = 0;
            modelAnchorRef.current.position.y = 0;
            if (autoRotateRef.current) {
              modelAnchorRef.current.rotation.y += delta * 0.35;
            }
          }
        } else {
          modelAnchorRef.current.scale.set(1, 1, 1);
          modelAnchorRef.current.rotation.x = 0;
          modelAnchorRef.current.rotation.z = 0;
          modelAnchorRef.current.position.y = 0;
          if (autoRotateRef.current) {
            modelAnchorRef.current.rotation.y += delta * 0.35;
          }
        }
      }
      pickaxeVfxRef.current?.update(delta);
      gliderVfxRef.current?.update(delta);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resizeObs = new ResizeObserver(() => {
      if (!container) return;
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
      pickaxeVfxRef.current?.dispose();
      pickaxeVfxRef.current = null;
      gliderVfxRef.current?.dispose();
      gliderVfxRef.current = null;
      if (gliderLoopTimeoutRef.current) {
        window.clearTimeout(gliderLoopTimeoutRef.current);
        gliderLoopTimeoutRef.current = null;
      }
      if (gliderLoopAudioRef.current) {
        gliderLoopAudioRef.current.pause();
        gliderLoopAudioRef.current.src = '';
      }
      if (recorderRef.current) {
        recorderRef.current.stop().catch(() => {});
        recorderRef.current = null;
      }
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (sfxAudioRef.current) {
        sfxAudioRef.current.pause();
        sfxAudioRef.current.src = '';
      }
      effectsCtrlRef.current?.dispose();
      effectsCtrlRef.current = null;
      companionEffectsCtrlRef.current?.dispose();
      companionEffectsCtrlRef.current = null;
      companionEyeCtrlRef.current?.dispose();
      companionEyeCtrlRef.current = null;
      companionActionsRef.current = {};
      activeCompanionClipRef.current = 'LobbyIdle';
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      pedestal.geometry.dispose();
      (pedestal.material as THREE.Material).dispose();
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
        // ignore
      }
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [rendererNonce]);

  useEffect(() => {
    return () => {
      if (loadedAssetRef.current) {
        disposeLoaded3DAsset(loadedAssetRef.current);
        loadedAssetRef.current = null;
      }
    };
  }, []);

  // Hard-priority 3D model resolution (Game asset > Same-build cache > Outdated game asset > External)
  useEffect(() => {
    let cancelled = false;
    let unlistenExport: (() => void) | undefined;
    setLoadError(null);
    setHiddenMeshes({});
    replaceLoadedAsset(null);
    setLinkedRecord(null);
    setResolvedModel(null);
    setExportProgress(null);
    setSkeletonInfo(null);

    if (!skin || !isTauriRuntime()) return;

    const loadResolved = async () => {
      setLoading3D(true);
      try {
        const res = await tauriApi.resolveCosmetic3DModel(skin.id, true, activeVariantTags);
        if (cancelled) return;
        setResolvedModel(res);

        if (!res.modelable) {
          replaceLoadedAsset(null);
          return;
        }

        if (res.modelPath) {
          const assetKind = skin.typeValue === 'outfit' ? 'skin_model' : 'prop_model';
          const record = await tauriApi
            .getLocal3DAssetForCosmetic(skin.id, assetKind)
            .catch(() => null);
          if (!cancelled) setLinkedRecord(record);
          const asset = await load3DAssetFromLocalPath(res.modelPath);
          if (cancelled) {
            disposeLoaded3DAsset(asset);
            return;
          }
          replaceLoadedAsset(asset);
          return;
        }

        if (res.exportQueued) {
          // Non-blocking worker extraction in progress; auto-load upon completion
          return;
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(`Error resolviendo modelo 3D: ${String(err)}`);
        }
      } finally {
        if (!cancelled) setLoading3D(false);
      }
    };

    loadResolved();

    tauriApi
      .onModelExportProgress((evt) => {
        if (cancelled || evt.cosmeticId !== skin.id) return;
        setExportProgress(evt);
        if (evt.status === 'completed' && evt.gltfPath) {
          loadResolved();
          onAssetLinked?.();
        } else if (evt.status === 'failed' && evt.reason) {
          setLoadError(`No se pudo extraer el modelo desde los archivos del juego: ${evt.reason}`);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlistenExport = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenExport?.();
    };
  }, [skin?.id, skin?.localAssetPath, variantKey, retryNonce]);

  // Renderizar modelo real o demo explícita en escena 3D (vacío cuando "Modelo 3D no disponible")
  useEffect(() => {
    const anchor = modelAnchorRef.current;
    const scene = sceneRef.current;
    if (!anchor || !scene) return;

    while (anchor.children.length > 0) {
      anchor.remove(anchor.children[0]);
    }
    if (skeletonHelperRef.current) {
      scene.remove(skeletonHelperRef.current);
      skeletonHelperRef.current = null;
    }
    if (mixerRef.current) {
      mixerRef.current.stopAllAction();
      mixerRef.current = null;
      actionRef.current = null;
      companionEmoteActionRef.current = null;
    }
    companionActionsRef.current = {};
    activeCompanionClipRef.current = 'LobbyIdle';
    setHasCompanionEmote(false);
    setCompanionEmotePlaying(false);
    setCompanionClipNames([]);
    setActiveCompanionClip('LobbyIdle');
    if (effectsCtrlRef.current) {
      effectsCtrlRef.current.dispose();
      effectsCtrlRef.current = null;
    }
    if (companionEffectsCtrlRef.current) {
      companionEffectsCtrlRef.current.dispose();
      companionEffectsCtrlRef.current = null;
    }
    if (companionEyeCtrlRef.current) {
      companionEyeCtrlRef.current.dispose();
      companionEyeCtrlRef.current = null;
    }

    const palette = skin
      ? getRarityPalette(skin.rarityValue, skin.seriesColors)
      : { accentHex: '#00e5ff' };
    if (rimLightRef.current) rimLightRef.current.color.set(palette.accentHex);
    if (pedestalRingRef.current) {
      const mat = pedestalRingRef.current.material as THREE.MeshStandardMaterial;
      mat.color.set(palette.accentHex);
      mat.emissive.set(palette.accentHex);
    }

    let activeObject: THREE.Object3D | null = null;

    if (loadedAsset) {
      activeObject = loadedAsset.scene;
      if (skin?.typeValue === 'outfit') {
        prepareSkinHierarchyForAnimation(activeObject);
      }
      activeObject.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (mesh.name && mesh.name in hiddenMeshes) {
            mesh.visible = !hiddenMeshes[mesh.name];
          } else {
            mesh.visible = true;
          }
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if ('wireframe' in m) {
              (m as THREE.MeshStandardMaterial).wireframe = wireframe;
            }
          }
        }
      });
      if (loadedAsset.emoteMetadata) {
        // Animated toy / prop exported with UE skeleton + emote prop + VFX
        let hasBodyMesh = false;
        activeObject.traverse((obj) => {
          if (
            (obj as THREE.Mesh).isMesh &&
            !obj.name.startsWith('EMOTE_PROP_') &&
            !obj.name.startsWith('__Mannequin')
          ) {
            hasBodyMesh = true;
          }
        });
        if (!hasBodyMesh) {
          attachStylizedUeMannequinToSkeleton(activeObject);
        }
      }

      anchor.add(activeObject);
      pickaxeGeomRef.current =
        skin?.typeValue === 'pickaxe'
          ? analyzePickaxeGeometry(anchor, skin?.name)
          : null;
      if (skin?.typeValue === 'glider') {
        gliderVfxRef.current?.attachToGlider(
          activeObject,
          loadedAsset.gliderEffects ?? null,
          skin.name
        );
        gliderVfxRef.current?.setGlidingActive(true);
      } else {
        gliderVfxRef.current?.attachToGlider(null, null);
      }
      gliderHasSkeletalDeployRef.current = false;
      setHasGliderClose(false);
      setGliderDeployed(false);
      setGliderDeploying(false);
      const info = inspectSkeleton(activeObject);
      setSkeletonInfo(info);

      if (loadedAsset.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(activeObject);
        const idleClip =
          loadedAsset.animations.find((c) => c.name === 'LobbyIdle') ?? loadedAsset.animations[0];

        const actionsMap: Record<string, THREE.AnimationAction> = {};
        for (const clip of loadedAsset.animations) {
          const act = mixer.clipAction(clip);
          const isIdle = clip === idleClip || clip.name === 'LobbyIdle';
          act.setLoop(isIdle ? THREE.LoopRepeat : THREE.LoopOnce, isIdle ? Infinity : 1);
          act.clampWhenFinished = false;
          actionsMap[clip.name] = act;
        }
        companionActionsRef.current = actionsMap;

        const action = actionsMap[idleClip.name];
        action.play();
        if (idleRef.current) {
          mixer.update(0);
        }
        mixerRef.current = mixer;
        actionRef.current = action;
        activeCompanionClipRef.current = idleClip.name;
        setActiveCompanionClip(idleClip.name);

        const emoteAct = actionsMap['CompanionEmote'] ?? null;
        companionEmoteActionRef.current = emoteAct;
        setHasCompanionEmote(Boolean(emoteAct));

        // Detect genuine skeletal GliderDeploy / GliderClose animations
        gliderHasSkeletalDeployRef.current = Boolean(actionsMap['GliderDeploy']);
        setHasGliderClose(Boolean(actionsMap['GliderClose']));

        // Ordered list of genuine animations available on this Sidekick/Companion
        const preferredOrder = ['LobbyIdle', 'CompanionEmote', 'Interact', 'ReactHappy', 'ActionExtra'];
        const orderedNames = preferredOrder.filter((name) => Boolean(actionsMap[name]));
        setCompanionClipNames(orderedNames);

        if (loadedAsset.companionEmoteMetadata &&
          (loadedAsset.companionEmoteMetadata.props.length > 0 ||
            loadedAsset.companionEmoteMetadata.vfx.length > 0)) {
          const cfx = new EmoteEffectsController(activeObject, loadedAsset.companionEmoteMetadata);
          cfx.setEnabled(false);
          companionEffectsCtrlRef.current = cfx;
        }
        if (loadedAsset.companionEyeAnim) {
          companionEyeCtrlRef.current = new CompanionDynamicEyeController(
            activeObject,
            loadedAsset.companionEyeAnim
          );
        }

        if (loadedAsset.animations.length > 1) {
          mixer.addEventListener('finished', (ev: { action: THREE.AnimationAction }) => {
            if (ev.action !== actionRef.current) {
              activeCompanionClipRef.current = idleClip.name;
              setActiveCompanionClip(idleClip.name);
              setCompanionEmotePlaying(false);
              setGliderDeploying(false);
              companionEffectsCtrlRef.current?.setEnabled(false);
              companionEyeCtrlRef.current?.reset();
              if (actionRef.current && idleRef.current) {
                actionRef.current.enabled = true;
                actionRef.current.paused = false;
                actionRef.current.reset().setEffectiveWeight(1).fadeIn(0.25).play();
              }
            }
          });
        }

        // If user requested a Companion Emote right before a new variant finished loading, play it now!
        if (emoteAct && pendingEmoteTriggerRef.current > 0) {
          pendingEmoteTriggerRef.current = 0;
          action.fadeOut(0.15);
          emoteAct.reset().setEffectiveWeight(1).fadeIn(0.15).play();
          activeCompanionClipRef.current = 'CompanionEmote';
          setActiveCompanionClip('CompanionEmote');
          setCompanionEmotePlaying(true);
          companionEffectsCtrlRef.current?.setEnabled(true);
          handlePlayCosmeticSfx(['companion_emote', 'emote'], false);
        }

        if (loadedAsset.emoteMetadata) {
          effectsCtrlRef.current = new EmoteEffectsController(
            activeObject,
            loadedAsset.emoteMetadata
          );
        }
      }
    } else {
      setSkeletonInfo(null);
    }

    if (showSkeleton && activeObject) {
      const helper = new THREE.SkeletonHelper(activeObject);
      scene.add(helper);
      skeletonHelperRef.current = helper;
    }

    return () => {
      effectsCtrlRef.current?.dispose();
      effectsCtrlRef.current = null;
      companionEffectsCtrlRef.current?.dispose();
      companionEffectsCtrlRef.current = null;
      companionEyeCtrlRef.current?.dispose();
      companionEyeCtrlRef.current = null;
    };
  }, [skin?.id, loadedAsset, wireframe, showSkeleton, hiddenMeshes, rendererNonce]);

  // Toggle platform pedestal / neon ring / ground grid visibility
  useEffect(() => {
    const anchor = modelAnchorRef.current;
    if (!anchor || !mixerRef.current || !actionRef.current) return;
    if (idleBreathing) {
      actionRef.current.enabled = true;
      actionRef.current.paused = false;
      actionRef.current.play();
      mixerRef.current.update(0);
    } else {
      actionRef.current.paused = true;
      if (anchor.children[0]) {
        resetSkeletonToRestPose(anchor.children[0]);
      }
    }
  }, [idleBreathing]);

  useEffect(() => {
    if (pedestalRef.current) pedestalRef.current.visible = showPlatform;
    if (pedestalRingRef.current) pedestalRingRef.current.visible = showPlatform;
    if (gridRef.current) gridRef.current.visible = showPlatform;
  }, [showPlatform, rendererNonce]);

  const handlePlayCosmeticSfx = async (
    preferredRoles: string[],
    triggerSwingArc: boolean,
    showVoiceFeedback = false
  ): Promise<ExportedAudioTrack | null> => {
    if (triggerSwingArc) {
      swingTimerRef.current = 0.56;
      if (modelAnchorRef.current && pickaxeVfxRef.current) {
        const geom =
          pickaxeGeomRef.current ?? analyzePickaxeGeometry(modelAnchorRef.current, skin?.name);
        pickaxeGeomRef.current = geom;
        pickaxeVfxRef.current.trigger(modelAnchorRef.current, geom, 0.56);
      }
    }
    if (!skin || !isTauriRuntime()) return null;
    try {
      let tracks: ExportedAudioTrack[];
      if (sfxTracksRef.current?.id === skin.id) {
        tracks = sfxTracksRef.current.tracks;
      } else {
        const res = await tauriApi.resolveCosmeticAudio(skin.id);
        tracks = res.tracks || [];
        sfxTracksRef.current = { id: skin.id, tracks };
      }
      if (tracks.length === 0) {
        if (showVoiceFeedback) {
          onNotify?.(
            'Sin líneas de voz en los paks',
            `"${skin.name}" no tiene clips de voz o sonido reproducibles en los archivos actuales del juego.`,
            'info'
          );
        }
        return null;
      }
      const matched = tracks.filter((t) =>
        preferredRoles.some(
          (r) =>
            t.role.toLowerCase().includes(r) ||
            t.label.toLowerCase().includes(r) ||
            t.name.toLowerCase().includes(r)
        )
      );
      const pool = matched.length > 0 ? matched : tracks;
      const chosen = pool[sfxIdxRef.current++ % pool.length];
      const blobUrl = await tauriApi.readLocalAudioBlobUrl(chosen.audioPath, chosen.format);
      if (!sfxAudioRef.current) sfxAudioRef.current = new Audio();
      const audio = sfxAudioRef.current;
      audio.pause();
      audio.src = blobUrl;
      audio.loop = false;
      audio.volume = 0.85;
      audio.currentTime = 0;
      notifyForegroundAudioStart('skin-viewer-sfx');
      await audio.play().catch(() => {});
      if (showVoiceFeedback) {
        setActiveVoiceLabel(chosen.label);
        if (voiceLabelTimeoutRef.current) window.clearTimeout(voiceLabelTimeoutRef.current);
        const clearMs = Math.max(1800, Math.min(5000, Math.round((chosen.duration || 2.2) * 1000)));
        voiceLabelTimeoutRef.current = window.setTimeout(() => setActiveVoiceLabel(null), clearMs);
      }
      return chosen;
    } catch {
      return null;
    }
  };

  const handlePlayCompanionClip = (clipName: string) => {
    const actionsMap = companionActionsRef.current;
    const targetAct = actionsMap[clipName] ?? (clipName === 'LobbyIdle' ? actionRef.current : null);
    if (!targetAct || !mixerRef.current) {
      if (clipName === 'CompanionEmote') {
        pendingEmoteTriggerRef.current++;
      }
      return;
    }
    if (!idleBreathing) setIdleBreathing(true);
    for (const act of Object.values(actionsMap)) {
      if (act !== targetAct && act.isRunning()) {
        act.fadeOut(0.18);
      }
    }
    targetAct.enabled = true;
    targetAct.paused = false;
    targetAct.reset().setEffectiveWeight(1).fadeIn(0.18).play();
    mixerRef.current.update(0);

    const isEmote = clipName === 'CompanionEmote';
    activeCompanionClipRef.current = clipName;
    setActiveCompanionClip(clipName);
    setCompanionEmotePlaying(isEmote);
    companionEffectsCtrlRef.current?.setEnabled(isEmote);
    if (!isEmote) {
      companionEyeCtrlRef.current?.reset();
    }

    if (isEmote) {
      handlePlayCosmeticSfx(['companion_emote', 'emote'], false, false);
    } else if (clipName === 'Interact' || clipName === 'ReactHappy' || clipName === 'ActionExtra') {
      handlePlayCosmeticSfx(['companion_voice', 'pet_sfx', 'voice'], false, false);
    }
  };

  const handlePlayCompanionEmote = () => {
    handlePlayCompanionClip('CompanionEmote');
  };

  const handlePlayCompanionVoice = () => {
    handlePlayCosmeticSfx(['companion_voice', 'pet_sfx', 'voice', 'voz'], false, true);
  };

  const stopGliderLoopAudio = () => {
    if (gliderLoopTimeoutRef.current) {
      window.clearTimeout(gliderLoopTimeoutRef.current);
      gliderLoopTimeoutRef.current = null;
    }
    if (gliderLoopAudioRef.current) {
      gliderLoopAudioRef.current.pause();
      gliderLoopAudioRef.current.currentTime = 0;
    }
    setGliderLoopPlaying(false);
  };

  const startGliderLoopAudio = async () => {
    if (!skin || !isTauriRuntime()) return;
    try {
      let tracks: ExportedAudioTrack[];
      if (sfxTracksRef.current?.id === skin.id) {
        tracks = sfxTracksRef.current.tracks;
      } else {
        const res = await tauriApi.resolveCosmeticAudio(skin.id);
        tracks = res.tracks || [];
        sfxTracksRef.current = { id: skin.id, tracks };
      }
      const loopTrack = tracks.find(
        (t) =>
          t.role.toLowerCase().includes('loop') ||
          t.label.toLowerCase().includes('planeo') ||
          t.name.toLowerCase().includes('loop') ||
          t.name.toLowerCase().includes('_lp')
      );
      if (!loopTrack) return;
      const blobUrl = await tauriApi.readLocalAudioBlobUrl(loopTrack.audioPath, loopTrack.format);
      if (!gliderLoopAudioRef.current) gliderLoopAudioRef.current = new Audio();
      const audio = gliderLoopAudioRef.current;
      audio.pause();
      audio.src = blobUrl;
      audio.loop = true;
      audio.volume = 0.55;
      audio.currentTime = 0;
      notifyForegroundAudioStart('skin-viewer-glider-loop');
      await audio.play().catch(() => {});
      setGliderLoopPlaying(true);
    } catch {
      // ignore audio load failures
    }
  };

  const handleToggleGliderLoopAudio = () => {
    if (gliderLoopPlaying) {
      stopGliderLoopAudio();
    } else {
      gliderVfxRef.current?.setGlidingActive(true);
      void startGliderLoopAudio();
    }
  };

  const handleDeployGlider = async () => {
    if (!skin || skin.typeValue !== 'glider') return;
    if (!idleBreathing) setIdleBreathing(true);
    stopGliderLoopAudio();

    const actionsMap = companionActionsRef.current;
    const deployAct = actionsMap['GliderDeploy'] ?? null;
    let deployDur = 1.05;

    if (deployAct && mixerRef.current) {
      gliderHasSkeletalDeployRef.current = true;
      deployDur = Math.max(0.85, Math.min(4.5, deployAct.getClip().duration || 1.6));
      for (const act of Object.values(actionsMap)) {
        if (act !== deployAct && act.isRunning()) {
          act.fadeOut(0.12);
        }
      }
      deployAct.enabled = true;
      deployAct.paused = false;
      deployAct.setLoop(THREE.LoopOnce, 1);
      deployAct.clampWhenFinished = false;
      deployAct.reset().setEffectiveWeight(1).fadeIn(0.08).play();
      mixerRef.current.update(0);
      activeCompanionClipRef.current = 'GliderDeploy';
      setActiveCompanionClip('GliderDeploy');
    } else {
      gliderHasSkeletalDeployRef.current = false;
      deployDur = 0.95;
    }

    gliderCloseTimerRef.current = 0;
    gliderDeployDurRef.current = deployDur;
    gliderDeployTimerRef.current = deployDur;
    setGliderDeployed(true);
    setGliderDeploying(true);
    gliderVfxRef.current?.triggerDeploy(deployDur);

    if (!deployAct) {
      window.setTimeout(() => setGliderDeploying(false), Math.round(deployDur * 1000));
    }

    const openTrack = await handlePlayCosmeticSfx(['open', 'deploy'], false, false);
    const delayMs = openTrack
      ? Math.max(700, Math.min(2600, Math.round((openTrack.duration || 1.8) * 650)))
      : 1100;
    gliderLoopTimeoutRef.current = window.setTimeout(() => {
      gliderLoopTimeoutRef.current = null;
      void startGliderLoopAudio();
    }, delayMs);
  };

  const handleCloseGlider = async () => {
    if (!skin || skin.typeValue !== 'glider') return;
    stopGliderLoopAudio();
    gliderDeployTimerRef.current = 0;
    gliderVfxRef.current?.triggerClose();
    setGliderDeployed(false);
    setGliderDeploying(false);

    const actionsMap = companionActionsRef.current;
    const closeAct = actionsMap['GliderClose'] ?? null;
    if (closeAct && mixerRef.current) {
      for (const act of Object.values(actionsMap)) {
        if (act !== closeAct && act.isRunning()) {
          act.fadeOut(0.12);
        }
      }
      closeAct.enabled = true;
      closeAct.paused = false;
      closeAct.setLoop(THREE.LoopOnce, 1);
      closeAct.clampWhenFinished = false;
      closeAct.reset().setEffectiveWeight(1).fadeIn(0.08).play();
      mixerRef.current.update(0);
      activeCompanionClipRef.current = 'GliderClose';
      setActiveCompanionClip('GliderClose');
    } else {
      gliderCloseTimerRef.current = 0.55;
    }

    await handlePlayCosmeticSfx(['close', 'retract'], false, false);
  };

  useEffect(() => {
    if (companionEmoteTrigger > 0) {
      handlePlayCompanionEmote();
    }
  }, [companionEmoteTrigger]);

  useEffect(() => {
    setActiveVoiceLabel(null);
    stopGliderLoopAudio();
    gliderDeployTimerRef.current = 0;
    gliderCloseTimerRef.current = 0;
    setGliderDeployed(false);
    setGliderDeploying(false);
    return () => {
      if (voiceLabelTimeoutRef.current) window.clearTimeout(voiceLabelTimeoutRef.current);
      stopGliderLoopAudio();
    };
  }, [skin?.id]);

  const handleToggleRecording = async () => {
    const renderer = rendererRef.current;
    if (!renderer || savingVideo) return;
    if (!recording) {
      try {
        const rec = new StudioCanvasRecorder();
        const activeAudio =
          gliderLoopAudioRef.current && !gliderLoopAudioRef.current.paused
            ? gliderLoopAudioRef.current
            : sfxAudioRef.current;
        rec.start(renderer.domElement, {
          fps: 60,
          audioElement: activeAudio,
          preferMp4: true,
        });
        recorderRef.current = rec;
        setRecording(true);
        onNotify?.(
          'Grabación 3D iniciada (60 FPS)',
          `Grabando el visor 3D. Pulsa "${viewerHotkeyLabels.recordToggle}" o Detener para guardar el vídeo.`,
          'info'
        );
      } catch (err) {
        onNotify?.('Error iniciando grabación', String(err), 'error');
      }
      return;
    }

    setRecording(false);
    setSavingVideo(true);
    try {
      const output = await recorderRef.current?.stop();
      recorderRef.current = null;
      if (!output) return;
      const slug = (skin?.id || 'cosmetico').replace(/[^a-zA-Z0-9_-]/g, '_');
      if (isTauriRuntime()) {
        const dest = await tauriApi.pickExportSavePath(`${slug}_3d.mp4`, 'video');
        if (!dest) return;
        const wantMp4 = dest.toLowerCase().endsWith('.mp4') && output.nativeFormat !== 'mp4';
        const saved = await tauriApi.saveBinaryExportFile(dest, output.base64, wantMp4);
        onNotify?.(
          `Vídeo ${saved.convertedFormat.toUpperCase()} guardado`,
          `${output.durationSec.toFixed(1)}s${output.hasAudio ? ' con audio' : ''} → ${saved.savedPath}${saved.note ? ` (${saved.note})` : ''}`,
          'success'
        );
      } else {
        const a = document.createElement('a');
        a.href = `data:${output.mimeType};base64,${output.base64}`;
        a.download = `${slug}_3d.${output.nativeFormat}`;
        a.click();
      }
    } catch (err) {
      onNotify?.('Error guardando vídeo', String(err), 'error');
    } finally {
      setSavingVideo(false);
    }
  };

  const handleReplayActiveAnimation = () => {
    const isCompanionType =
      skin?.typeValue === 'sidekick' ||
      skin?.typeValue === 'pet' ||
      skin?.typeValue === 'petcarrier';
    if (isCompanionType) {
      const targetClip = hasCompanionEmote
        ? 'CompanionEmote'
        : activeCompanionClipRef.current || 'LobbyIdle';
      handlePlayCompanionClip(targetClip);
      return;
    }
    if (actionRef.current && mixerRef.current) {
      if (!idleBreathing) setIdleBreathing(true);
      actionRef.current.enabled = true;
      actionRef.current.paused = false;
      actionRef.current.reset().play();
      mixerRef.current.update(0);
      effectsCtrlRef.current?.update(0);
      if (sfxAudioRef.current && sfxAudioRef.current.src) {
        sfxAudioRef.current.currentTime = 0;
        sfxAudioRef.current.play().catch(() => {});
      }
    }
  };

  const skinHotkeysHandlersRef = useRef({
    deployGlider: () => {},
    toggleRecording: () => {},
    replayAction: () => {},
    canDeployGlider: false,
    hasLoadedAsset: false,
  });
  skinHotkeysHandlersRef.current = {
    deployGlider: () => {
      void handleDeployGlider();
    },
    toggleRecording: () => {
      void handleToggleRecording();
    },
    replayAction: handleReplayActiveAnimation,
    canDeployGlider: skin?.typeValue === 'glider' && Boolean(loadedAsset),
    hasLoadedAsset: Boolean(loadedAsset),
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableFocus(e.target)) return;
      const h = skinHotkeysHandlersRef.current;
      if (!h.hasLoadedAsset) return;

      if (h.canDeployGlider && matchesConfiguredHotkey(e, viewerHotkeys.gliderRedeploy)) {
        e.preventDefault();
        h.deployGlider();
        return;
      }
      if (matchesConfiguredHotkey(e, viewerHotkeys.recordToggle)) {
        e.preventDefault();
        h.toggleRecording();
        return;
      }
      if (matchesConfiguredHotkey(e, viewerHotkeys.replayAction)) {
        e.preventDefault();
        h.replayAction();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerHotkeys]);

  const handleResetCamera = () => {
    if (cameraRef.current && controlsRef.current) {
      cameraRef.current.position.set(0, 1.38, 3.25);
      controlsRef.current.target.set(0, 0.95, 0);
      controlsRef.current.update();
    }
    if (modelAnchorRef.current) {
      modelAnchorRef.current.rotation.y = 0;
    }
  };

  const handleCapturePng = async (transparent: boolean) => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;
    try {
      const dataUrl = captureThreePngDataUrl(renderer, scene, camera, {
        transparent,
        scale: 2,
        hideObjects: [pedestalRef.current, pedestalRingRef.current, gridRef.current],
      });
      if (!dataUrl) {
        onNotify?.('Error capturando PNG', 'No se pudo generar la imagen desde el lienzo 3D.', 'error');
        return;
      }
      const slug = (skin?.id || 'cosmetico').replace(/[^a-zA-Z0-9_-]/g, '_');
      const defaultName = `${slug}${transparent ? '_transparente' : '_hd'}.png`;
      if (isTauriRuntime()) {
        const dest = await tauriApi.pickExportSavePath(defaultName, 'png');
        if (!dest) return;
        const saved = await tauriApi.saveBinaryExportFile(dest, dataUrl, false);
        onNotify?.(
          transparent ? 'PNG transparente 4K/HD guardado' : 'Captura PNG HD guardada',
          `Guardado en ${saved.savedPath}`,
          'success'
        );
      } else {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = defaultName;
        a.click();
      }
    } catch (err) {
      onNotify?.('Error guardando PNG', String(err), 'error');
    }
  };

  const handleImportModelDialog = async () => {
    try {
      const path = await tauriApi.pick3DModelFile(
        `Importar modelo 3D real autorizado (.glb, .gltf, .fbx)${skin ? ` para ${skin.name}` : ''}`
      );
      if (!path) return;
      setLoading3D(true);
      setLoadError(null);
      const asset = await load3DAssetFromLocalPath(path);
      replaceLoadedAsset(asset);
      setHiddenMeshes({});

      const assetKind = skin && skin.typeValue !== 'outfit' ? 'prop_model' : 'skin_model';
      const record = await tauriApi.registerLocal3DAsset(
        path,
        assetKind,
        skin?.id ?? null,
        skin ? `${skin.name} (${asset.sourceName})` : asset.sourceName,
        {
          resourceSource: 'imported_user',
          skeletonProfile: asset.skeletonInfo.profile,
          textures: asset.textureLabels,
          animationClipsCount: asset.animations.length,
          meshCount: asset.meshCount,
          clipName: asset.animations[0]?.name ?? null,
        }
      );
      setLinkedRecord(record);
      onAssetLinked?.();

      onNotify?.(
        'Modelo 3D importado y vinculado',
        `${asset.sourceName}: ${asset.textures.length} textura(s) PBR, ${asset.materialCount} material(es), esqueleto ${asset.skeletonInfo.profile}.`,
        'success'
      );
    } catch (err) {
      setLoadError(String(err));
      onNotify?.('Error cargando modelo 3D', String(err), 'error');
    } finally {
      setLoading3D(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      setLoading3D(true);
      setLoadError(null);
      const asset = await load3DAssetFromFile(file);
      setLinkedRecord(null);
      replaceLoadedAsset(asset);
      onNotify?.(
        'Modelo 3D cargado temporalmente',
        `${asset.sourceName} (${asset.textures.length} texturas PBR). Usa "Importar GLB/glTF/FBX" para guardarlo vinculado en SQLite.`,
        'success'
      );
    } catch (err) {
      setLoadError(String(err));
      onNotify?.('Archivo incompatible', String(err), 'error');
    } finally {
      setLoading3D(false);
    }
  };

  return (
    <div
      ref={viewerRootRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[80] w-screen h-screen overflow-hidden bg-[#070b15]'
          : `relative w-full h-full min-h-[420px] rounded-2xl overflow-hidden border bg-[#070b15] transition-all ${
              dragOver ? 'border-cyan-400 ring-2 ring-cyan-400/50' : 'border-slate-800'
            }`
      }
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div ref={containerRef} className="w-full h-full" />

      {contextLost && (
        <div className="absolute inset-0 bg-[#070b15]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-30 gap-3">
          <div className="text-xs font-bold text-amber-300">
            El visor 3D reinició su contexto gráfico WebGL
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

      {/* Top Left Explicit 4-State Badge + 6-Tier Quality + PBR/Skeleton Telemetry (hidden when HUD is off) */}
      {!hudHidden && (
        <div className="absolute top-3 left-3 right-3 flex items-start justify-between gap-2 pointer-events-none z-10">
          <div className="pointer-events-auto flex flex-col gap-1.5 min-w-0 max-w-[54%]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <SkinStatusBadge state={skinState} />
              <QualityTierBadge
                tier={
                  skinState === 'unavailable'
                    ? 'pending'
                    : linkedRecord?.qualityTier || 'game_extracted'
                }
              />
              {resolvedModel && (
                <ModelOriginBadge
                  origin={resolvedModel.origin}
                  stale={resolvedModel.stale}
                  reason={resolvedModel.fallbackReason}
                />
              )}
              {(resolvedModel?.exportQueued || exportProgress?.status === 'exporting') && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-cyan-400/50 bg-cyan-950/90 text-cyan-200 text-[11px] font-bold">
                  Extrayendo glTF del juego en segundo plano...
                </span>
              )}
              {activeVariantTags.length > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-violet-400/50 bg-violet-950/90 text-violet-200 text-[11px] font-bold">
                  Estilo: {activeVariantTags.map((t) => t.split(':').pop() || t).join(' + ')}
                </span>
              )}
            </div>

            {linkedRecord && (
              <div className="inline-flex items-center gap-2 flex-wrap px-2.5 py-1 rounded-lg bg-slate-950/85 border border-cyan-500/25 text-[11px] text-slate-300 backdrop-blur-md w-fit">
                <span>
                  Fuente: <strong className="text-white">{linkedRecord.providerName}</strong>
                </span>
                <span className="text-slate-500">•</span>
                <span className="text-emerald-300 font-semibold">{linkedRecord.licenseName}</span>
                {linkedRecord.compatibilityScore > 0 && (
                  <>
                    <span className="text-slate-500">•</span>
                    <span className="text-cyan-300 font-semibold">
                      Compat. {linkedRecord.compatibilityScore}%
                    </span>
                  </>
                )}
              </div>
            )}

            {loadedAsset && (
              <div className="inline-flex items-center gap-2 flex-wrap px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-700/80 text-[11px] text-slate-300 backdrop-blur-md w-fit">
                <span className="font-semibold text-white truncate max-w-[180px]">
                  {loadedAsset.sourceName}
                </span>
                <span className="text-slate-500">•</span>
                <span className="flex items-center gap-1">
                  <Bone className="w-3 h-3 text-cyan-400" />
                  {skeletonInfo?.profile ?? 'Sin esqueleto'}
                </span>
                <span className="text-slate-500">•</span>
                <span className="flex items-center gap-1 text-emerald-300">
                  <ImageIcon className="w-3 h-3" />
                  {loadedAsset.textures.length} texturas PBR
                </span>
                <span className="text-slate-500">•</span>
                <span>{loadedAsset.triangleCount.toLocaleString('es-ES')} tris</span>
              </div>
            )}
          </div>

          {/* Top-right Platform + Hide HUD + Fullscreen controls + Official 2D Thumbnail */}
          <div className="pointer-events-auto flex flex-col items-end gap-2 min-w-0 max-w-[46%]">
            <div className="flex items-center gap-1.5 flex-wrap justify-end max-w-full">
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
            {skinState !== 'unavailable' && officialPreviewImage && (
              <div className="w-20 h-20 rounded-xl bg-slate-950/85 border border-slate-700/80 p-1.5 backdrop-blur-md shadow-xl flex items-center justify-center">
                <img
                  src={officialPreviewImage}
                  alt={skin?.name || 'Skin'}
                  className="w-full h-full object-contain"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* EXTRACTION IN PROGRESS OVERLAY (Game-first CUE4Parse background export) */}
      {isExtractingFromPaks && (
        <div className="absolute inset-0 bg-[#070b15]/90 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
          <div className="max-w-md w-full space-y-4">
            {officialPreviewImage && (
              <div className="w-40 h-40 mx-auto rounded-2xl bg-slate-900/80 border border-cyan-500/40 p-3 shadow-2xl flex items-center justify-center">
                <img
                  src={officialPreviewImage}
                  alt={skin?.name || 'Cosmético'}
                  className="w-full h-full object-contain drop-shadow-xl"
                />
              </div>
            )}
            <div className="flex flex-col items-center gap-2">
              <RefreshCw className="w-7 h-7 text-cyan-400 animate-spin" />
              <div className="text-sm font-black uppercase tracking-wider text-cyan-300">
                EXTRAYENDO MODELO 3D DESDE FORTNITE
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Extrayendo geometría de máximo detalle (LOD0), esqueleto y texturas PBR de{' '}
                <strong>{skin?.name}</strong> directamente desde tus archivos locales del juego...
              </p>
              {exportProgress && (
                <div className="text-[11px] text-cyan-200/80 font-mono">
                  Estado: {exportProgress.status} (intento {exportProgress.attempt}/{exportProgress.maxAttempts})
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* HONEST OVERLAY WHEN NO 3D MODEL IS AVAILABLE (never invents or substitutes fake stock models!) */}
      {skinState === 'unavailable' && !loading3D && !isExtractingFromPaks && (
        <div className="absolute inset-0 bg-[#070b15]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
          <div className="max-w-md w-full space-y-4">
            {officialPreviewImage && (
              <div className="w-44 h-44 mx-auto rounded-2xl bg-slate-900/80 border border-slate-700/80 p-3 shadow-2xl flex items-center justify-center">
                <img
                  src={officialPreviewImage}
                  alt={skin?.name || 'Cosmético'}
                  className="w-full h-full object-contain drop-shadow-xl"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <div
                className="text-sm font-black uppercase tracking-wider text-amber-300"
                title={
                  contentStatus?.mode === 'DEGRADADO'
                    ? 'Visor 3D deshabilitado temporalmente: sin clave AES válida ni caché verificada para esta build. Puedes navegar el catálogo y ver los iconos 2D oficiales.'
                    : undefined
                }
              >
                {isNonModelable
                  ? 'COSMÉTICO 2D (SIN MALLA 3D)'
                  : contentStatus?.mode === 'DEGRADADO'
                    ? 'MODO DEGRADADO — VISOR 3D EN ESPERA DE CLAVE'
                    : 'MODELO 3D DEL JUEGO NO DISPONIBLE'}
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                {!skin ? (
                  'Selecciona un cosmético del catálogo para cargar su modelo 3D desde los archivos de Fortnite.'
                ) : isNonModelable ? (
                  <>
                    <strong>{skin.name}</strong> es un cosmético 2D/audio ({skin.typeDisplay}) y no
                    dispone de malla 3D en los archivos del juego.
                  </>
                ) : contentStatus?.mode === 'DEGRADADO' ? (
                  <>
                    Mostrando el icono 2D oficial de <strong>{skin.name}</strong>.{' '}
                    {contentStatus.reason}
                  </>
                ) : (
                  <>
                    No se pudo extraer todavía la malla 3D de <strong>{skin.name}</strong> (
                    <code className="text-cyan-300">{skin.id}</code>) desde los archivos instalados.
                    Esta aplicación nunca inventa ni sustituye cosméticos con modelos genéricos.
                  </>
                )}
              </p>
              {resolvedModel?.fallbackReason && !isNonModelable && (
                <p className="text-[11px] text-slate-400 break-words">
                  Motivo: {resolvedModel.fallbackReason}
                </p>
              )}
            </div>

            {!isNonModelable && skin && (
              <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                {contentStatus?.mode === 'DEGRADADO' ? (
                  <>
                    <button
                      onClick={() => void handleDegradedRevalidateKey()}
                      disabled={revalidatingKey}
                      className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer disabled:opacity-60"
                      title="Comprobar si ya hay una clave AES válida o caché disponible para activar el visor 3D"
                    >
                      <RefreshCw className={`w-4 h-4 ${revalidatingKey ? 'animate-spin' : ''}`} />
                      <span>{revalidatingKey ? 'Revalidando…' : 'Revalidar clave'}</span>
                    </button>
                    <a
                      href="https://fnlookup.github.io/aes/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      title="Abrir fnlookup.github.io/aes para consultar las claves AES publicadas"
                    >
                      <ExternalLink className="w-4 h-4 text-cyan-400" />
                      <span>Abrir fnlookup</span>
                    </a>
                  </>
                ) : (
                  <button
                    onClick={() => {
                      setLoadError(null);
                      setRetryNonce((n) => n + 1);
                    }}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Extraer modelo desde el juego</span>
                  </button>
                )}
                <button
                  onClick={handleImportModelDialog}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-cyan-400" />
                  <span>Importar GLB / glTF / FBX propio</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Inspector Drawer for PBR Textures & Sub-Meshes / Accessories on Real Imported Models */}
      {!hudHidden && showInspector && loadedAsset && (
        <div className="absolute top-20 right-3 w-72 max-h-[62%] overflow-y-auto rounded-xl bg-slate-950/95 border border-slate-700 p-3 text-xs space-y-3 z-20 shadow-2xl backdrop-blur-md">
          <div>
            <div className="font-bold text-cyan-300 mb-1">
              Materiales PBR y Texturas ({loadedAsset.textures.length})
            </div>
            {loadedAsset.textureLabels.length > 0 ? (
              <ul className="space-y-1 text-[11px] text-slate-300">
                {loadedAsset.textureLabels.map((t, i) => (
                  <li key={i} className="truncate bg-slate-900 px-2 py-1 rounded">
                    {t}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-slate-400">
                {loadedAsset.materialCount} material(es) sin mapas de imagen externos/incrustados.
              </p>
            )}
          </div>

          {loadedAsset.meshNames.length > 0 && (
            <div>
              <div className="font-bold text-violet-300 mb-1">
                Partes / Accesorios de la malla ({loadedAsset.meshNames.length})
              </div>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {loadedAsset.meshNames.map((meshName) => {
                  const isHidden = !!hiddenMeshes[meshName];
                  return (
                    <button
                      key={meshName}
                      onClick={() =>
                        setHiddenMeshes((prev) => ({ ...prev, [meshName]: !prev[meshName] }))
                      }
                      className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <span className="truncate">{meshName}</span>
                      {isHidden ? (
                        <EyeOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      ) : (
                        <Eye className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Loading / Error overlay */}
      {loading3D && (
        <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm flex flex-col items-center justify-center gap-2 z-20">
          <RefreshCw className="w-8 h-8 text-cyan-400 animate-spin" />
          <span className="text-xs font-semibold text-cyan-200">
            Cargando geometría, esqueleto y texturas PBR...
          </span>
        </div>
      )}

      {loadError && (
        <div className="absolute bottom-16 left-3 right-3 p-2.5 rounded-xl bg-rose-950/90 border border-rose-500/40 text-xs text-rose-200 z-20">
          {loadError}
        </div>
      )}

      {/* Bottom Controls Bar (visible when a 3D model is active and HUD is visible) */}
      {!hudHidden && skinState !== 'unavailable' && (
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap z-10">
          <div className="flex items-center gap-1.5 flex-wrap max-w-full bg-slate-950/85 border border-slate-800 rounded-xl p-1.5 backdrop-blur-md">
            <button
              onClick={handleResetCamera}
              className="px-2.5 py-1 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1 cursor-pointer"
              title="Restablecer cámara"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Cámara</span>
            </button>
            <button
              onClick={() => setAutoRotate((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                autoRotate ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Girar</span>
            </button>
            <button
              onClick={() => setIdleBreathing((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                idleBreathing ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Idle</span>
            </button>
            <button
              onClick={() => setShowSkeleton((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                showSkeleton ? 'bg-violet-500/25 text-violet-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Bone className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Huesos</span>
            </button>
            <button
              onClick={() => setWireframe((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                wireframe ? 'bg-amber-500/25 text-amber-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Malla</span>
            </button>
            {loadedAsset && (
              <button
                onClick={() => setShowInspector((v) => !v)}
                className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 cursor-pointer ${
                  showInspector ? 'bg-emerald-500/25 text-emerald-300' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">PBR / Partes</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {skin?.typeValue === 'pickaxe' && loadedAsset && (
              <button
                onClick={() => handlePlayCosmeticSfx(['swing', 'stab', 'impact'], true)}
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer"
                title="Reproducir animación de golpe de pico y sonido original de Fortnite"
              >
                <Hammer className="w-3.5 h-3.5" />
                <span>Picar</span>
              </button>
            )}
            {skin?.typeValue === 'sidekick' && loadedAsset && hasCompanionEmote && (
              <button
                onClick={handlePlayCompanionEmote}
                className={`px-3 py-1.5 rounded-xl text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer transition-all ${
                  companionEmotePlaying
                    ? 'bg-gradient-to-r from-pink-500 to-violet-500 text-white ring-2 ring-pink-300/60'
                    : 'bg-gradient-to-r from-violet-500 to-pink-500 hover:from-violet-400 hover:to-pink-400 text-white'
                }`}
                title="Reproducir el gesto de compañero original con expresiones faciales, efectos y sonido del juego"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{companionEmotePlaying ? 'Repitiendo gesto' : 'Gesto de compañero'}</span>
              </button>
            )}
            {skin?.typeValue === 'sidekick' &&
              loadedAsset &&
              companionClipNames.filter((n) => n !== 'CompanionEmote').length > 1 && (
                <div className="flex items-center gap-1 bg-slate-950/85 border border-violet-500/35 rounded-xl p-1 backdrop-blur-md">
                  {companionClipNames
                    .filter((n) => n !== 'CompanionEmote')
                    .map((clipName) => {
                      const label =
                        clipName === 'LobbyIdle'
                          ? 'Espera'
                          : clipName === 'Interact'
                            ? 'Saludo'
                            : clipName === 'ReactHappy'
                              ? 'Feliz'
                              : 'Acción';
                      const active = activeCompanionClip === clipName;
                      return (
                        <button
                          key={clipName}
                          onClick={() => handlePlayCompanionClip(clipName)}
                          className={`px-2 py-0.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            active
                              ? 'bg-violet-500/30 text-violet-100 border border-violet-400/50'
                              : 'text-slate-300 hover:text-white hover:bg-slate-800'
                          }`}
                          title={`Reproducir animación real "${label}" de esta mascota`}
                        >
                          {label}
                        </button>
                      );
                    })}
                </div>
              )}
            {(skin?.typeValue === 'sidekick' ||
              skin?.typeValue === 'pet' ||
              skin?.typeValue === 'petcarrier') &&
              loadedAsset && (
                <button
                  onClick={handlePlayCompanionVoice}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/50 text-emerald-200 text-xs font-bold flex items-center gap-1.5 shadow-lg cursor-pointer transition-all"
                  title="Reproducir una frase o sonido original de esta mascota desde los archivos de Fortnite"
                >
                  <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                  <span>{activeVoiceLabel ? activeVoiceLabel : 'Voz / Sonido'}</span>
                </button>
              )}
            {skin?.typeValue === 'glider' && loadedAsset && (
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void handleDeployGlider()}
                  className={`px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500/35 to-sky-500/35 hover:from-cyan-500/55 hover:to-sky-500/55 border border-cyan-300/60 text-cyan-50 text-xs font-extrabold flex items-center gap-1.5 shadow-lg shadow-cyan-500/20 cursor-pointer transition-all ${
                    gliderDeploying ? 'ring-2 ring-cyan-300/80 scale-[1.02]' : ''
                  }`}
                  title={`Reproducir animación de despliegue, efectos VFX y sonido original del ala delta (Atajo: ${viewerHotkeyLabels.gliderRedeploy})`}
                >
                  <Wind className={`w-3.5 h-3.5 text-cyan-200 ${gliderDeploying ? 'animate-spin' : ''}`} />
                  <span>{gliderDeploying ? 'Desplegando…' : 'Desplegar ala delta'}</span>
                  <span className="px-1 py-0.5 rounded bg-slate-950/60 text-[10px] font-mono text-cyan-200 border border-cyan-400/30">
                    {viewerHotkeyLabels.gliderRedeploy}
                  </span>
                </button>
                {(gliderDeployed || hasGliderClose) && (
                  <button
                    onClick={() => void handleCloseGlider()}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                    title="Replegar ala delta y reproducir sonido de cierre"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-300" />
                    <span>Replegar</span>
                  </button>
                )}
                <button
                  onClick={handleToggleGliderLoopAudio}
                  className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors ${
                    gliderLoopPlaying
                      ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                      : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                  title={gliderLoopPlaying ? 'Silenciar sonido continuo de planeo' : 'Activar sonido continuo de planeo'}
                >
                  {gliderLoopPlaying ? (
                    <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <span className="hidden sm:inline">Planeo</span>
                </button>
              </div>
            )}
            {!hideAudioBar && <CosmeticAudioBar cosmetic={skin} compact />}
            <button
              onClick={() => void handleToggleRecording()}
              disabled={savingVideo}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60 ${
                recording
                  ? 'bg-rose-500/25 hover:bg-rose-500/35 border-rose-400/70 text-rose-100 animate-pulse'
                  : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
              title={
                recording
                  ? `Detener grabación y guardar vídeo (Atajo: ${viewerHotkeyLabels.recordToggle})`
                  : `Grabar visor 3D en vídeo MP4/WebM (Atajo: ${viewerHotkeyLabels.recordToggle})`
              }
            >
              {recording ? (
                <Square className="w-3.5 h-3.5 text-rose-400 fill-rose-400" />
              ) : (
                <Video className="w-3.5 h-3.5 text-rose-400" />
              )}
              <span>{savingVideo ? 'Guardando…' : recording ? 'Detener' : 'Grabar'}</span>
            </button>
            <button
              onClick={() => handleCapturePng(false)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              title="Guardar captura PNG en alta resolución"
            >
              <Camera className="w-3.5 h-3.5 text-cyan-400" />
              <span>PNG</span>
            </button>
            <button
              onClick={() => handleCapturePng(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-emerald-500/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              title="Guardar render PNG con fondo transparente (sin pedestal)"
            >
              <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">PNG α</span>
            </button>
            <button
              onClick={handleImportModelDialog}
              className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importar GLB / glTF / FBX</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
