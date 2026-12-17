import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Play,
  Pause,
  RotateCcw,
  Repeat,
  Bone,
  Upload,
  Gauge,
  AlertTriangle,
  RefreshCw,
  Sparkles,
  Box,
  Volume2,
  VolumeX,
  Camera,
  Video,
  Square,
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
import type {
  CosmeticItem,
  EmoteResourceState,
  ExportedAudioTrack,
  LocalAsset3D,
  ModelExportProgressEvent,
  ResolvedModelResult,
} from '../types/cosmetics';
import { buildHumanoidReferenceRig } from '../three/humanoidRig';
import {
  disposeLoaded3DAsset,
  load3DAssetFromFile,
  load3DAssetFromLocalPath,
  type Loaded3DAsset,
} from '../three/modelLoader';
import {
  resetSkeletonToRestPose,
  retargetAnimationClip,
  type RetargetCompatibilityReport,
} from '../three/retargeting';
import {
  attachStylizedUeMannequinToSkeleton,
  EmoteEffectsController,
} from '../three/emoteEffectsEngine';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';
import {
  captureThreePngDataUrl,
  notifyForegroundAudioStart,
  StudioCanvasRecorder,
} from '../three/captureEngine';
import { EmoteStatusBadge, ModelOriginBadge, QualityTierBadge } from './ResourceStatusBadge';

interface EmoteViewer3DProps {
  emote: CosmeticItem | null;
  onAssetLinked?: () => void;
  onNotify?: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

export const EmoteViewer3D: React.FC<EmoteViewer3DProps> = ({
  emote,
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const floorRef = useRef<THREE.Mesh | null>(null);
  const ringRef = useRef<THREE.Mesh | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const recorderRef = useRef<StudioCanvasRecorder | null>(null);
  const rigRootRef = useRef<THREE.Group | null>(null);
  const stageAnchorRef = useRef<THREE.Group | null>(null);
  const activeSkeletonTargetRef = useRef<THREE.Object3D | null>(null);
  const effectsCtrlRef = useRef<EmoteEffectsController | null>(null);
  const skeletonHelperRef = useRef<THREE.SkeletonHelper | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionRef = useRef<THREE.AnimationAction | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1.0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showSkeleton, setShowSkeleton] = useState(false);

  // Original Fortnite game audio state (synced 1:1 with emote animation playback)
  const [audioTracks, setAudioTracks] = useState<ExportedAudioTrack[]>([]);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState(0);
  const [audioLoading, setAudioLoading] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.75);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [savingVideo, setSavingVideo] = useState(false);

  // Relación estricta 1-a-1: Identificador del baile -> Recurso vinculado en SQLite / Paks
  const [linkedRecord, setLinkedRecord] = useState<LocalAsset3D | null>(null);
  const [resolvedModel, setResolvedModel] = useState<ResolvedModelResult | null>(null);
  const [exportProgress, setExportProgress] = useState<ModelExportProgressEvent | null>(null);
  const [loadedAnimAsset, setLoadedAnimAsset] = useState<Loaded3DAsset | null>(null);
  const [selectedClipIdx, setSelectedClipIdx] = useState(0);
  const [compatReport, setCompatReport] = useState<RetargetCompatibilityReport | null>(null);
  const [loadingAnim, setLoadingAnim] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  const [rendererNonce, setRendererNonce] = useState(0);
  const loadedAnimAssetRef = useRef<Loaded3DAsset | null>(null);

  const replaceLoadedAnimAsset = (next: Loaded3DAsset | null) => {
    const prev = loadedAnimAssetRef.current;
    if (prev && prev !== next) {
      requestAnimationFrame(() => disposeLoaded3DAsset(prev));
    }
    loadedAnimAssetRef.current = next;
    setLoadedAnimAsset(next);
  };

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const isExtractingFromPaks = Boolean(
    resolvedModel?.exportQueued &&
      !loadedAnimAsset &&
      exportProgress?.status !== 'failed' &&
      exportProgress?.status !== 'completed'
  );

  // Estado exacto del recurso (nunca inventa ni sustituye por bailes genéricos)
  const emoteState: EmoteResourceState = useMemo(() => {
    if (loadedAnimAsset && loadedAnimAsset.animations.length > 0) {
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
  }, [loadedAnimAsset, linkedRecord?.resourceSource, resolvedModel?.origin]);

  // Extract & cache genuine original Fortnite audio tracks for this emote
  useEffect(() => {
    let cancelled = false;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setAudioTracks([]);
    setSelectedAudioIdx(0);

    if (!emote || !isTauriRuntime()) return;

    setAudioLoading(true);
    tauriApi
      .resolveCosmeticAudio(emote.id)
      .then((res) => {
        if (!cancelled) {
          setAudioTracks(res.tracks || []);
        }
      })
      .catch(() => {
        if (!cancelled) setAudioTracks([]);
      })
      .finally(() => {
        if (!cancelled) setAudioLoading(false);
      });

    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, [emote?.id]);

  // Load selected audio track blob URL & synchronize with 3D emote animation playback
  useEffect(() => {
    let cancelled = false;
    const track = audioTracks[selectedAudioIdx];
    if (!track || !loadedAnimAsset) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      return;
    }

    (async () => {
      try {
        const blobUrl = await tauriApi.readLocalAudioBlobUrl(track.audioPath, track.format);
        if (cancelled) return;
        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const a = audioRef.current;
        a.pause();
        a.src = blobUrl;
        a.loop = loop;
        a.volume = muted ? 0 : volume;
        a.playbackRate = Math.max(0.5, Math.min(2.0, speedRef.current));
        const animTime = actionRef.current?.time ?? 0;
        if (Number.isFinite(animTime) && animTime > 0 && track.duration > 0) {
          a.currentTime = animTime % track.duration;
        } else {
          a.currentTime = 0;
        }
        if (isPlayingRef.current) {
          notifyForegroundAudioStart('emote-viewer');
          await a.play().catch(() => {});
        }
      } catch {
        // Ignore audio autoplay / decode failure silently
      }
    })();

    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, [audioTracks, selectedAudioIdx, loadedAnimAsset]);

  // Sync play/pause, loop, speed, volume & mute with active HTMLAudioElement
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !a.src) return;
    a.loop = loop;
    a.volume = muted ? 0 : volume;
    a.playbackRate = Math.max(0.5, Math.min(2.0, speed));
    if (isPlaying) {
      if (a.paused) {
        notifyForegroundAudioStart('emote-viewer');
        a.play().catch(() => {});
      }
    } else if (!a.paused) {
      a.pause();
    }
  }, [isPlaying, loop, speed, volume, muted]);

  // Hard-priority 3D emote resolution (Game asset first, never substitutes external if game asset exists)
  useEffect(() => {
    let cancelled = false;
    let unlistenExport: (() => void) | undefined;
    replaceLoadedAnimAsset(null);
    setLinkedRecord(null);
    setResolvedModel(null);
    setExportProgress(null);
    setSelectedClipIdx(0);
    setCompatReport(null);
    setLoadError(null);
    setDuration(0);
    setCurrentTime(0);

    if (mixerRef.current) {
      mixerRef.current.stopAllAction();
      mixerRef.current = null;
      actionRef.current = null;
    }

    if (!emote || !isTauriRuntime()) return;

    const loadResolved = async () => {
      setLoadingAnim(true);
      try {
        const resolved = await tauriApi.resolveCosmetic3DModel(emote.id, true);
        if (cancelled) return;
        setResolvedModel(resolved);
        if (!resolved.modelable || !resolved.modelPath) {
          setLinkedRecord(null);
          replaceLoadedAnimAsset(null);
          return;
        }
        const record = await tauriApi
          .getLocal3DAssetForCosmetic(emote.id, 'emote_animation')
          .catch(() => null);
        if (!cancelled) setLinkedRecord(record);

        const asset = await load3DAssetFromLocalPath(resolved.modelPath);
        if (cancelled) {
          disposeLoaded3DAsset(asset);
          return;
        }
        if (asset.animations.length === 0) {
          disposeLoaded3DAsset(asset);
          setLoadError(
            `El archivo "${asset.sourceName}" no contiene pistas de animación válidas.`
          );
          replaceLoadedAnimAsset(null);
          return;
        }
        const matchedClipIndex = record?.clipName
          ? Math.max(
              0,
              asset.animations.findIndex((c) => c.name === record.clipName)
            )
          : 0;
        setSelectedClipIdx(matchedClipIndex);
        replaceLoadedAnimAsset(asset);
      } catch (err) {
        if (!cancelled) {
          replaceLoadedAnimAsset(null);
          setLoadError(`No se pudo cargar la animación: ${String(err)}`);
        }
      } finally {
        if (!cancelled) setLoadingAnim(false);
      }
    };

    loadResolved();
    tauriApi
      .onModelExportProgress((evt) => {
        if (cancelled || evt.cosmeticId !== emote.id) return;
        setExportProgress(evt);
        if (evt.status === 'completed' && evt.gltfPath) {
          loadResolved();
          onAssetLinked?.();
        } else if (evt.status === 'failed' && evt.reason) {
          setLoadError(`No se pudo extraer la animación desde los archivos del juego: ${evt.reason}`);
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
  }, [emote?.id, emote?.localAssetPath, retryNonce]);

  // Setup Three.js stage
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#080b16');
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50
    );
    camera.position.set(0, 1.45, 3.6);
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
    controls.minDistance = 1.4;
    controls.maxDistance = 8.0;
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.update();

    scene.add(new THREE.HemisphereLight('#c4b5fd', '#090d1a', 0.95));
    const key = new THREE.DirectionalLight('#ffffff', 2.2);
    key.position.set(3, 5, 4);
    key.castShadow = true;
    scene.add(key);

    const rim = new THREE.PointLight('#a855f7', 5, 10);
    rim.position.set(-2, 2.2, -2);
    scene.add(rim);

    const rim2 = new THREE.PointLight('#06b6d4', 4, 10);
    rim2.position.set(2, 1.8, -2);
    scene.add(rim2);

    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(1.25, 1.35, 0.08, 48),
      new THREE.MeshStandardMaterial({ color: '#11162a', metalness: 0.75, roughness: 0.3 })
    );
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    scene.add(floor);
    floorRef.current = floor;

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.26, 0.018, 12, 64),
      new THREE.MeshStandardMaterial({
        color: '#a855f7',
        emissive: '#a855f7',
        emissiveIntensity: 1.8,
      })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.004;
    scene.add(ring);
    ringRef.current = ring;

    const grid = new THREE.GridHelper(12, 24, '#312e81', '#0f172a');
    grid.position.y = -0.079;
    scene.add(grid);
    gridRef.current = grid;

    const rig = buildHumanoidReferenceRig({ cosmetic: null, convention: 'standard' });
    scene.add(rig.root);
    rigRootRef.current = rig.root;
    activeSkeletonTargetRef.current = rig.root;

    const stageAnchor = new THREE.Group();
    scene.add(stageAnchor);
    stageAnchorRef.current = stageAnchor;

    const clock = new THREE.Clock();
    let rafId = 0;
    let uiTick = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      if (mixerRef.current && isPlayingRef.current) {
        mixerRef.current.update(dt * speedRef.current);
        // Keep traversal emotes cleanly centered on the circular stage pedestal
        const targetRoot = activeSkeletonTargetRef.current;
        if (targetRoot) {
          const rootBone = targetRoot.getObjectByName('root');
          if (rootBone && (rootBone as THREE.Bone).isBone) {
            if (Math.abs(rootBone.position.x) > 0.45) {
              rootBone.position.x = Math.max(-0.45, Math.min(0.45, rootBone.position.x));
            }
            if (Math.abs(rootBone.position.z) > 0.45) {
              rootBone.position.z = Math.max(-0.45, Math.min(0.45, rootBone.position.z));
            }
          }
        }
      }
      if (effectsCtrlRef.current && actionRef.current) {
        effectsCtrlRef.current.update(actionRef.current.time);
      }
      uiTick += dt;
      if (uiTick > 0.05 && actionRef.current) {
        uiTick = 0;
        setCurrentTime(actionRef.current.time);
      }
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
      effectsCtrlRef.current?.dispose();
      effectsCtrlRef.current = null;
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
        // ignore
      }
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [rendererNonce]);

  useEffect(() => {
    return () => {
      if (loadedAnimAssetRef.current) {
        disposeLoaded3DAsset(loadedAnimAssetRef.current);
        loadedAnimAssetRef.current = null;
      }
    };
  }, []);

  // Toggle SkeletonHelper on whichever skeleton root is currently active
  useEffect(() => {
    const scene = sceneRef.current;
    const target = activeSkeletonTargetRef.current ?? rigRootRef.current;
    if (!scene || !target) return;
    if (skeletonHelperRef.current) {
      scene.remove(skeletonHelperRef.current);
      skeletonHelperRef.current = null;
    }
    if (showSkeleton) {
      const helper = new THREE.SkeletonHelper(target);
      scene.add(helper);
      skeletonHelperRef.current = helper;
    }
  }, [showSkeleton, loadedAnimAsset]);

  // Toggle platform pedestal / neon ring / ground grid visibility
  useEffect(() => {
    if (floorRef.current) floorRef.current.visible = showPlatform;
    if (ringRef.current) ringRef.current.visible = showPlatform;
    if (gridRef.current) gridRef.current.visible = showPlatform;
  }, [showPlatform, rendererNonce]);

  // Aplicar clip únicamente cuando hay animación real del juego o importada por el usuario
  useEffect(() => {
    const rigRoot = rigRootRef.current;
    const stageAnchor = stageAnchorRef.current;
    const scene = sceneRef.current;
    if (!rigRoot || !stageAnchor) return;

    if (mixerRef.current) {
      mixerRef.current.stopAllAction();
      mixerRef.current = null;
      actionRef.current = null;
    }
    if (effectsCtrlRef.current) {
      effectsCtrlRef.current.dispose();
      effectsCtrlRef.current = null;
    }
    while (stageAnchor.children.length > 0) {
      stageAnchor.remove(stageAnchor.children[0]);
    }
    resetSkeletonToRestPose(rigRoot);

    const sourceClip: THREE.AnimationClip | null =
      loadedAnimAsset && loadedAnimAsset.animations.length > 0
        ? (loadedAnimAsset.animations[selectedClipIdx] ?? loadedAnimAsset.animations[0])
        : null;

    if (!sourceClip) {
      rigRoot.visible = true;
      activeSkeletonTargetRef.current = rigRoot;
      setCompatReport(null);
      setDuration(0);
      setCurrentTime(0);
      return;
    }

    // Native UE Fortnite Emote path: plays 100% directly on the real UE skeleton
    // alongside embedded animated 3D emote props (stilts, swords, chairs...) & GPU VFX!
    const isNativeUeEmote = Boolean(
      loadedAnimAsset &&
        (loadedAnimAsset.emoteMetadata ||
          loadedAnimAsset.skeletonInfo.profile === 'Unreal / UE Mannequin')
    );

    if (isNativeUeEmote && loadedAnimAsset) {
      rigRoot.visible = false;
      const emoteRoot = loadedAnimAsset.scene;
      resetSkeletonToRestPose(emoteRoot);

      // Attach articulated cyber-mannequin onto native UE bones when the GLB contains
      // skeleton + emote props only (no character body mesh).
      let hasBodyMesh = false;
      emoteRoot.traverse((obj) => {
        if (
          (obj as THREE.Mesh).isMesh &&
          !obj.name.startsWith('EMOTE_PROP_') &&
          !obj.name.startsWith('__Mannequin')
        ) {
          hasBodyMesh = true;
        }
      });
      if (!hasBodyMesh) {
        attachStylizedUeMannequinToSkeleton(emoteRoot);
      }

      stageAnchor.add(emoteRoot);
      activeSkeletonTargetRef.current = emoteRoot;

      if (showSkeleton && scene) {
        if (skeletonHelperRef.current) scene.remove(skeletonHelperRef.current);
        const helper = new THREE.SkeletonHelper(emoteRoot);
        scene.add(helper);
        skeletonHelperRef.current = helper;
      }

      const mixer = new THREE.AnimationMixer(emoteRoot);
      const action = mixer.clipAction(sourceClip);
      action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      action.clampWhenFinished = !loop;
      action.reset().play();

      if (loadedAnimAsset.emoteMetadata) {
        effectsCtrlRef.current = new EmoteEffectsController(
          emoteRoot,
          loadedAnimAsset.emoteMetadata
        );
      }

      mixerRef.current = mixer;
      actionRef.current = action;
      setCompatReport({
        compatible: true,
        compatibilityScore: 100,
        targetProfile: 'Unreal / UE Mannequin',
        sourceProfile: 'Unreal / UE Mannequin',
        matchedBones: [],
        missingBones: [],
        totalSourceTracks: sourceClip.tracks.length,
        retargetedTracks: sourceClip.tracks.length,
        reason: 'Reproducción nativa en esqueleto oficial Unreal Engine (1:1 con objetos y efectos).',
        warnings: [],
      });
      setDuration(sourceClip.duration);
      setCurrentTime(0);
      setIsPlaying(true);

      return () => {
        effectsCtrlRef.current?.dispose();
        effectsCtrlRef.current = null;
      };
    }

    // Fallback cross-rig retargeting path (for demo clips or external Mixamo/Humanoid imports)
    rigRoot.visible = true;
    activeSkeletonTargetRef.current = rigRoot;

    const { report, clip } = retargetAnimationClip(
      rigRoot,
      sourceClip,
      0.931,
      loadedAnimAsset?.scene
    );
    setCompatReport(report);

    if (!report.compatible || !clip) {
      actionRef.current = null;
      setDuration(0);
      setCurrentTime(0);
      return;
    }

    const mixer = new THREE.AnimationMixer(rigRoot);
    const action = mixer.clipAction(clip);
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    action.reset().play();

    mixerRef.current = mixer;
    actionRef.current = action;
    setDuration(clip.duration);
    setCurrentTime(0);
    setIsPlaying(true);
  }, [loadedAnimAsset, selectedClipIdx, rendererNonce]);

  useEffect(() => {
    if (actionRef.current) {
      actionRef.current.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      actionRef.current.clampWhenFinished = !loop;
    }
  }, [loop]);

  useEffect(() => {
    if (!recording) {
      setRecordingSec(0);
      return;
    }
    const id = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const handleCapturePng = async () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;
    try {
      const dataUrl = captureThreePngDataUrl(renderer, scene, camera, {
        transparent: false,
        scale: 2,
      });
      if (!dataUrl) return;
      const slug = (emote?.id || 'baile').replace(/[^a-zA-Z0-9_-]/g, '_');
      const dest = await tauriApi.pickExportSavePath(`${slug}_hd.png`, 'png');
      if (!dest) return;
      const saved = await tauriApi.saveBinaryExportFile(dest, dataUrl, false);
      onNotify?.('Captura PNG guardada', `Guardada en ${saved.savedPath}`, 'success');
    } catch (err) {
      onNotify?.('Error guardando PNG', String(err), 'error');
    }
  };

  const handleToggleRecording = async () => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (!recording) {
      try {
        const rec = new StudioCanvasRecorder();
        rec.start(renderer.domElement, {
          fps: 60,
          audioElement: audioRef.current,
          preferMp4: true,
        });
        recorderRef.current = rec;
        setRecording(true);
        onNotify?.(
          'Grabación iniciada (60 FPS)',
          `Grabando baile 3D con audio original. Pulsa "${viewerHotkeyLabels.recordToggle}" o Detener para guardar en WebM o MP4.`,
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
      const slug = (emote?.id || 'baile').replace(/[^a-zA-Z0-9_-]/g, '_');
      const defaultExt = output.nativeFormat === 'mp4' ? 'mp4' : 'mp4';
      const dest = await tauriApi.pickExportSavePath(`${slug}_3d.${defaultExt}`, 'video');
      if (!dest) return;
      const wantMp4 = dest.toLowerCase().endsWith('.mp4') && output.nativeFormat !== 'mp4';
      const saved = await tauriApi.saveBinaryExportFile(dest, output.base64, wantMp4);
      onNotify?.(
        `Vídeo ${saved.convertedFormat.toUpperCase()} guardado`,
        `${output.durationSec.toFixed(1)}s${output.hasAudio ? ' con audio original' : ''} → ${saved.savedPath}${saved.note ? ` (${saved.note})` : ''}`,
        'success'
      );
    } catch (err) {
      onNotify?.('Error guardando vídeo', String(err), 'error');
    } finally {
      setSavingVideo(false);
    }
  };

  const handleRestart = () => {
    if (actionRef.current) {
      actionRef.current.reset();
      actionRef.current.play();
      effectsCtrlRef.current?.update(0);
      if (audioRef.current && audioRef.current.src) {
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
      }
      setCurrentTime(0);
      setIsPlaying(true);
    }
  };

  const emoteHotkeysRef = useRef({
    toggleRecording: () => {},
    restart: () => {},
  });
  emoteHotkeysRef.current = {
    toggleRecording: () => {
      void handleToggleRecording();
    },
    restart: handleRestart,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableFocus(e.target)) return;
      if (matchesConfiguredHotkey(e, viewerHotkeys.recordToggle)) {
        e.preventDefault();
        emoteHotkeysRef.current.toggleRecording();
        return;
      }
      if (matchesConfiguredHotkey(e, viewerHotkeys.replayAction)) {
        e.preventDefault();
        emoteHotkeysRef.current.restart();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerHotkeys]);

  const handleScrub = (newTime: number) => {
    if (actionRef.current && mixerRef.current) {
      actionRef.current.time = newTime;
      mixerRef.current.update(0);
      effectsCtrlRef.current?.update(newTime);
      if (audioRef.current && audioRef.current.src && Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
        audioRef.current.currentTime = newTime % audioRef.current.duration;
      }
      setCurrentTime(newTime);
    }
  };

  const handleImportAnimation = async () => {
    try {
      const path = await tauriApi.pick3DModelFile(
        `Importar animación 3D (.glb, .gltf, .fbx)${emote ? ` para ${emote.name}` : ''}`
      );
      if (!path) return;
      setLoadingAnim(true);
      setLoadError(null);
      const asset = await load3DAssetFromLocalPath(path);
      if (asset.animations.length === 0) {
        onNotify?.(
          'Archivo sin pistas de animación',
          'El archivo 3D seleccionado no contiene ningún AnimationClip válido.',
          'warning'
        );
        return;
      }

      setSelectedClipIdx(0);
      setLoadedAnimAsset(asset);

      const record = await tauriApi.registerLocal3DAsset(
        path,
        'emote_animation',
        emote?.id ?? null,
        emote ? `${emote.name} (${asset.animations[0].name || asset.sourceName})` : asset.sourceName,
        {
          resourceSource: 'imported_user',
          skeletonProfile: asset.skeletonInfo.profile,
          textures: asset.textureLabels,
          animationClipsCount: asset.animations.length,
          meshCount: asset.meshCount,
          clipName: asset.animations[0].name || null,
        }
      );
      setLinkedRecord(record);
      onAssetLinked?.();

      if (record.validationStatus === 'duplicate') {
        onNotify?.(
          'Advertencia: animación duplicada detectada',
          record.validationMessage,
          'warning'
        );
      } else {
        onNotify?.(
          'Animación vinculada al baile',
          `"${asset.animations[0].name || asset.sourceName}" (${asset.animations[0].duration.toFixed(2)}s) asociada a ${emote?.id || 'la biblioteca'}.`,
          'success'
        );
      }
    } catch (err) {
      setLoadError(String(err));
      onNotify?.('Error importando animación', String(err), 'error');
    } finally {
      setLoadingAnim(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      const asset = await load3DAssetFromFile(file);
      if (asset.animations.length === 0) {
        onNotify?.('Sin animación', 'El archivo no contiene clips de animación.', 'warning');
        return;
      }
      setLinkedRecord(null);
      setSelectedClipIdx(0);
      setLoadedAnimAsset(asset);
    } catch (err) {
      onNotify?.('Error de archivo', String(err), 'error');
    }
  };

  const activeClipName =
    loadedAnimAsset?.animations[selectedClipIdx]?.name || loadedAnimAsset?.sourceName;

  return (
    <div
      ref={viewerRootRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[80] w-screen h-screen flex flex-col bg-[#080b16] overflow-hidden'
          : 'flex flex-col h-full rounded-2xl border border-slate-800 bg-[#080b16] overflow-hidden'
      }
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* 3D Canvas Stage */}
      <div className="relative flex-1 min-h-[340px]">
        <div ref={containerRef} className="w-full h-full" />

      {contextLost && (
        <div className="absolute inset-0 bg-[#080b16]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-30 gap-3">
          <div className="text-xs font-bold text-amber-300">
            El visor 3D de bailes reinició su contexto gráfico WebGL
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

        {/* Top 4-State Badge + 6-Tier Quality (completely hidden when HUD is off) */}
        {!hudHidden && (
          <div className="absolute top-3 left-3 right-3 flex items-start justify-between gap-2 pointer-events-none z-10">
            <div className="pointer-events-auto flex flex-col gap-1.5 min-w-0 max-w-[54%]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <EmoteStatusBadge state={emoteState} />
                <QualityTierBadge
                  tier={
                    emoteState === 'unavailable'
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
              </div>

              {linkedRecord && (
                <div className="inline-flex items-center gap-2 flex-wrap px-2.5 py-1 rounded-lg bg-slate-950/85 border border-violet-500/25 text-[11px] text-slate-300 backdrop-blur-md w-fit">
                  <span>
                    Fuente: <strong className="text-white">{linkedRecord.providerName}</strong>
                  </span>
                  <span className="text-slate-500">•</span>
                  <span className="text-emerald-300 font-semibold">{linkedRecord.licenseName}</span>
                </div>
              )}

              {emoteState !== 'unavailable' && activeClipName && (
                <div className="inline-flex items-center gap-2 flex-wrap px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-700/80 text-[11px] text-slate-300 backdrop-blur-md w-fit">
                  <span>
                    Clip: <strong className="text-white">{activeClipName}</strong>
                  </span>
                  {emote && (
                    <>
                      <span className="text-slate-500">•</span>
                      <code className="text-cyan-300 text-[10px]">{emote.id}</code>
                    </>
                  )}
                </div>
              )}

              {emoteState !== 'unavailable' &&
                (loadedAnimAsset?.emoteMetadata?.props.length ||
                  loadedAnimAsset?.emoteMetadata?.vfx.length ||
                  audioTracks.length > 0 ||
                  audioLoading) && (
                  <div className="inline-flex items-center gap-2 flex-wrap px-2.5 py-1 rounded-lg bg-violet-950/80 border border-violet-400/40 text-[11px] text-violet-100 backdrop-blur-md w-fit">
                    {(loadedAnimAsset?.emoteMetadata?.props.length ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 text-cyan-200 font-semibold">
                        <Box className="w-3 h-3 text-cyan-400" />
                        {loadedAnimAsset!.emoteMetadata!.props.length} objeto
                        {loadedAnimAsset!.emoteMetadata!.props.length === 1 ? '' : 's'} 3D
                      </span>
                    )}
                    {(loadedAnimAsset?.emoteMetadata?.vfx.length ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 text-emerald-200 font-semibold">
                        <Sparkles className="w-3 h-3 text-emerald-400" />
                        {loadedAnimAsset!.emoteMetadata!.vfx.length} efecto
                        {loadedAnimAsset!.emoteMetadata!.vfx.length === 1 ? '' : 's'} VFX
                      </span>
                    )}
                    {audioTracks.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-amber-200 font-semibold">
                        <Volume2 className="w-3 h-3 text-amber-400" />
                        Audio original ({audioTracks.length})
                      </span>
                    ) : audioLoading ? (
                      <span className="text-slate-300">Cargando audio original...</span>
                    ) : null}
                  </div>
                )}

              {linkedRecord?.validationStatus === 'duplicate' && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-950/90 border border-amber-500/40 text-amber-200 text-[11px]">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{linkedRecord.validationMessage}</span>
                </div>
              )}

              {compatReport && !compatReport.compatible && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-950/95 border border-rose-500/50 text-rose-200 text-xs max-w-md">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{compatReport.reason}</span>
                </div>
              )}
            </div>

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
              {emoteState !== 'unavailable' && emote?.iconUrl && (
                <div className="w-16 h-16 rounded-xl bg-slate-950/85 border border-slate-700 p-1 shadow-lg">
                  <img src={emote.iconUrl} alt={emote.name} className="w-full h-full object-contain" />
                </div>
              )}
            </div>
          </div>
        )}

        {/* EXTRACTION IN PROGRESS OVERLAY */}
        {isExtractingFromPaks && (
          <div className="absolute inset-0 bg-[#080b16]/90 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
            <div className="max-w-md w-full space-y-4">
              {emote && (emote.featuredUrl || emote.iconUrl) && (
                <div className="w-36 h-36 mx-auto rounded-2xl bg-slate-900/80 border border-violet-500/40 p-3 shadow-2xl flex items-center justify-center">
                  <img
                    src={emote.featuredUrl || emote.iconUrl || ''}
                    alt={emote.name}
                    className="w-full h-full object-contain"
                  />
                </div>
              )}
              <div className="flex flex-col items-center gap-2">
                <RefreshCw className="w-7 h-7 text-violet-400 animate-spin" />
                <div className="text-sm font-black uppercase tracking-wider text-violet-300">
                  EXTRAYENDO ANIMACIÓN DESDE FORTNITE
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Extrayendo los keyframes oficiales de <strong>{emote?.name}</strong> directamente
                  desde tus archivos del juego...
                </p>
              </div>
            </div>
          </div>
        )}

        {/* HONEST OVERLAY WHEN EMOTE HAS NO REAL LINKED ANIMATION */}
        {emoteState === 'unavailable' && !loadingAnim && !isExtractingFromPaks && (
          <div className="absolute inset-0 bg-[#080b16]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
            <div className="max-w-md w-full space-y-4">
              {emote && (emote.featuredUrl || emote.iconUrl) && (
                <div className="w-36 h-36 mx-auto rounded-2xl bg-slate-900/80 border border-slate-700/80 p-3 shadow-2xl flex items-center justify-center">
                  <img
                    src={emote.featuredUrl || emote.iconUrl || ''}
                    alt={emote.name}
                    className="w-full h-full object-contain"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-sm font-black uppercase tracking-wider text-amber-300">
                  ANIMACIÓN DEL JUEGO NO DISPONIBLE
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {emote ? (
                    <>
                      No se pudo extraer todavía la animación de <strong>{emote.name}</strong> (
                      <code className="text-cyan-300">{emote.id}</code>) desde los archivos
                      instalados. Nunca se reproduce una animación inventada o genérica.
                    </>
                  ) : (
                    'Selecciona un baile del catálogo.'
                  )}
                </p>
                {loadError && (
                  <p className="text-xs text-rose-300 bg-rose-950/60 border border-rose-500/40 rounded-lg px-3 py-1.5">
                    {loadError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                {emote && (
                  <button
                    onClick={() => {
                      setLoadError(null);
                      setRetryNonce((n) => n + 1);
                    }}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-violet-500 to-cyan-500 hover:from-violet-400 hover:to-cyan-400 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Extraer animación desde el juego</span>
                  </button>
                )}
                <button
                  onClick={handleImportAnimation}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-violet-400" />
                  <span>Importar GLB / FBX propio</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {loadingAnim && (
          <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm flex flex-col items-center justify-center gap-2 z-20">
            <RefreshCw className="w-7 h-7 text-violet-400 animate-spin" />
            <span className="text-xs font-semibold text-violet-200">
              Cargando animación vinculada...
            </span>
          </div>
        )}
      </div>

      {/* Animation Playback Controls Panel (hidden when HUD is hidden) */}
      {!hudHidden && (
      <div className="p-3.5 border-t border-slate-800 bg-slate-950/95 space-y-3">
        {/* Timeline Scrubber */}
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-mono text-cyan-300 w-10 text-right">
            {currentTime.toFixed(2)}s
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0.01, duration)}
            step={0.01}
            disabled={emoteState === 'unavailable'}
            value={Math.min(currentTime, duration)}
            onChange={(e) => handleScrub(parseFloat(e.target.value))}
            className="flex-1 accent-cyan-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer disabled:opacity-35"
          />
          <span className="text-[11px] font-mono text-slate-400 w-10">
            {duration.toFixed(2)}s
          </span>
        </div>

        {/* Transport + Speed + Clip selector */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setIsPlaying((p) => !p)}
              disabled={emoteState === 'unavailable'}
              className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-35 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isPlaying ? 'Pausar' : 'Reproducir'}</span>
            </button>

            <button
              onClick={handleRestart}
              disabled={emoteState === 'unavailable'}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200 text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reiniciar</span>
            </button>

            <button
              onClick={() => setLoop((l) => !l)}
              disabled={emoteState === 'unavailable'}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1 disabled:opacity-35 cursor-pointer ${
                loop
                  ? 'bg-violet-500/20 border-violet-400/50 text-violet-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Bucle</span>
            </button>

            <button
              onClick={() => setShowSkeleton((s) => !s)}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1 cursor-pointer ${
                showSkeleton
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              <Bone className="w-3.5 h-3.5" />
              <span>Huesos</span>
            </button>
          </div>

          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1">
            <Gauge className="w-3.5 h-3.5 text-cyan-400" />
            <input
              type="range"
              min={0.25}
              max={2.0}
              step={0.05}
              value={speed}
              onChange={(e) => setSpeed(parseFloat(e.target.value))}
              className="w-20 accent-violet-400 cursor-pointer"
            />
            <span className="text-xs font-mono font-bold text-white w-9 text-right">
              {speed.toFixed(2)}x
            </span>
          </div>

          {/* Original Game Audio Volume + Track Switcher */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {audioTracks.length > 0 && (
              <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl px-2 py-1">
                <button
                  onClick={() => setMuted((m) => !m)}
                  className="text-slate-300 hover:text-white cursor-pointer"
                  title={muted ? 'Activar audio original' : 'Silenciar audio'}
                >
                  {muted ? (
                    <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    setVolume(v);
                    if (v > 0 && muted) setMuted(false);
                  }}
                  className="w-16 accent-emerald-400 cursor-pointer"
                  title="Volumen del audio original del baile"
                />
                {audioTracks.length > 1 && (
                  <select
                    value={selectedAudioIdx}
                    onChange={(e) => setSelectedAudioIdx(parseInt(e.target.value, 10))}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-1.5 py-0.5 text-[11px] text-slate-200 max-w-[140px]"
                    title="Elegir pista original del juego"
                  >
                    {audioTracks.map((tr, i) => (
                      <option key={`${tr.name}-${i}`} value={i}>
                        {tr.label} ({tr.duration.toFixed(1)}s)
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {loadedAnimAsset && loadedAnimAsset.animations.length > 1 && (
              <select
                value={selectedClipIdx}
                onChange={(e) => setSelectedClipIdx(parseInt(e.target.value, 10))}
                className="px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-200"
              >
                {loadedAnimAsset.animations.map((clip, i) => (
                  <option key={i} value={i}>
                    Clip {i + 1}: {clip.name || 'Sin nombre'}
                  </option>
                ))}
              </select>
            )}

            <button
              onClick={handleCapturePng}
              disabled={emoteState === 'unavailable'}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 disabled:opacity-35 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              title="Capturar PNG HD del baile"
            >
              <Camera className="w-3.5 h-3.5 text-cyan-400" />
              <span>PNG</span>
            </button>

            <button
              onClick={handleToggleRecording}
              disabled={emoteState === 'unavailable' || savingVideo}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 disabled:opacity-35 cursor-pointer ${
                recording
                  ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white animate-pulse'
                  : 'bg-slate-900 hover:bg-slate-800 border-rose-500/40 text-rose-200'
              }`}
              title="Grabar vídeo 60fps WebM/MP4 con audio original del juego"
            >
              {recording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Video className="w-3.5 h-3.5 text-rose-400" />}
              <span>
                {savingVideo
                  ? 'Guardando...'
                  : recording
                    ? `REC ${String(Math.floor(recordingSec / 60)).padStart(2, '0')}:${String(recordingSec % 60).padStart(2, '0')}`
                    : 'Grabar Vídeo'}
              </span>
            </button>

            <button
              onClick={handleImportAnimation}
              className="px-2.5 py-1.5 rounded-xl bg-violet-600/25 hover:bg-violet-600/40 border border-violet-500/40 text-violet-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Vincular GLB/FBX</span>
            </button>
          </div>
        </div>
      </div>
      )}
    </div>
  );
};
