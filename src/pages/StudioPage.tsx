import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  Play,
  Pause,
  RotateCcw,
  Repeat,
  Bone,
  Columns2,
  BookmarkPlus,
  Upload,
  AlertTriangle,
  CheckCircle2,
  Gauge,
  Trash2,
  Layers,
  Volume2,
  VolumeX,
  Camera,
  Image as ImageIcon,
  Video,
  Square,
  Backpack,
  Hammer,
  Footprints,
  Wind,
  X,
  Palette,
  User,
  Music,
  PawPrint,
  Sparkles,
} from 'lucide-react';
import type {
  CosmeticItem,
  CosmeticVariant,
  ExportedAudioTrack,
  LocalAsset3D,
  StudioPreset,
} from '../types/cosmetics';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';
import {
  disposeLoaded3DAsset,
  load3DAssetFromLocalPath,
  type Loaded3DAsset,
} from '../three/modelLoader';
import type { RetargetCompatibilityReport } from '../three/retargeting';
import {
  notifyForegroundAudioStart,
  StudioCanvasRecorder,
  type StudioCaptureHandle,
} from '../three/captureEngine';
import {
  isEditableFocus,
  matchesConfiguredHotkey,
  useViewerHotkeys,
} from '../hooks/useViewerFullscreen';
import {
  StudioViewer3D,
  type StudioBackdropTheme,
  type StudioEmoteSource,
  type StudioLockerSources,
  type StudioPickaxeSwingRequest,
  type StudioSkinSource,
} from '../components/StudioViewer3D';

type LockerAttachmentSlot = 'backpack' | 'pickaxe' | 'shoe' | 'glider' | 'sidekick';
type StudioPickerTab = 'skin' | 'emote' | LockerAttachmentSlot;

interface StudioLockerSlotState {
  backpack: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  pickaxe: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  shoe: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  glider: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  sidekick: { cosmetic: CosmeticItem; asset: Loaded3DAsset } | null;
  pending: Partial<Record<LockerAttachmentSlot, CosmeticItem>>;
}

const EMPTY_LOCKER_STATE: StudioLockerSlotState = {
  backpack: null,
  pickaxe: null,
  shoe: null,
  glider: null,
  sidekick: null,
  pending: {},
};

interface StudioPageProps {
  incomingSkin: CosmeticItem | null;
  incomingEmote: CosmeticItem | null;
  incomingLockerItem?: CosmeticItem | null;
  incomingPreset: StudioPreset | null;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

export const StudioPage: React.FC<StudioPageProps> = ({
  incomingSkin,
  incomingEmote,
  incomingLockerItem = null,
  incomingPreset,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<StudioPickerTab>('skin');
  const [skinQuery, setSkinQuery] = useState('');
  const [emoteQuery, setEmoteQuery] = useState('');
  const [lockerQuery, setLockerQuery] = useState('');
  const [skinsList, setSkinsList] = useState<CosmeticItem[]>([]);
  const [emotesList, setEmotesList] = useState<CosmeticItem[]>([]);
  const [lockerItemsList, setLockerItemsList] = useState<CosmeticItem[]>([]);
  const [presets, setPresets] = useState<StudioPreset[]>([]);
  const [localSkinAssets, setLocalSkinAssets] = useState<LocalAsset3D[]>([]);
  const [localEmoteAssets, setLocalEmoteAssets] = useState<LocalAsset3D[]>([]);

  const [compareMode, setCompareMode] = useState(false);
  const [editingSlot, setEditingSlot] = useState<'A' | 'B'>('A');

  const [isPlaying, setIsPlaying] = useState(true);
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1.0);
  const [restartNonce, setRestartNonce] = useState(0);
  const { hotkeys: viewerHotkeys, labels: viewerHotkeyLabels } = useViewerHotkeys();
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showPickaxe, setShowPickaxe] = useState(true);
  const [showGlider, setShowGlider] = useState(true);
  const [backdropTheme, setBackdropTheme] = useState<StudioBackdropTheme>('dark');

  // Capture & 60fps Video Recording with Audio
  const captureHandleARef = useRef<StudioCaptureHandle | null>(null);
  const captureHandleBRef = useRef<StudioCaptureHandle | null>(null);
  const recorderRef = useRef<StudioCanvasRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [savingVideo, setSavingVideo] = useState(false);

  // Full 3D Locker Attachments for Combo A & B
  const [lockerA, setLockerA] = useState<StudioLockerSlotState>(EMPTY_LOCKER_STATE);
  const [lockerB, setLockerB] = useState<StudioLockerSlotState>(EMPTY_LOCKER_STATE);

  // Original Fortnite Emote Audio synced with Studio playback
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sfxAudioRef = useRef<HTMLAudioElement | null>(null);
  const sfxTracksCacheRef = useRef<Map<string, ExportedAudioTrack[]>>(new Map());
  const swingAnimCacheRef = useRef<Map<string, Loaded3DAsset>>(new Map());
  const swingTrackIdxRef = useRef<number>(0);
  const pendingSwingSlotRef = useRef<{ slot: 'A' | 'B'; cosmeticId: string } | null>(null);
  const [pickaxeSwingA, setPickaxeSwingA] = useState<StudioPickaxeSwingRequest | null>(null);
  const [pickaxeSwingB, setPickaxeSwingB] = useState<StudioPickaxeSwingRequest | null>(null);
  const [sidekickEmoteNonceA, setSidekickEmoteNonceA] = useState(0);
  const [sidekickEmoteNonceB, setSidekickEmoteNonceB] = useState(0);
  const [sidekickAnimReqA, setSidekickAnimReqA] = useState<{ clipName: string; nonce: number } | null>(null);
  const [sidekickAnimReqB, setSidekickAnimReqB] = useState<{ clipName: string; nonce: number } | null>(null);
  const [sidekickVoiceLabel, setSidekickVoiceLabel] = useState<string | null>(null);
  const sidekickVoiceTimerRef = useRef<number | null>(null);
  const [swingLoading, setSwingLoading] = useState(false);
  const [studioAudioTracks, setStudioAudioTracks] = useState<ExportedAudioTrack[]>([]);
  const [studioMuted, setStudioMuted] = useState(false);
  const [studioVolume, setStudioVolume] = useState(0.75);

  // Combo A: empieza honestamente sin fingir un cosmético original (el usuario carga real o elige demo explícita)
  const [skinA, setSkinA] = useState<StudioSkinSource>({
    mode: 'unavailable',
    resourceState: 'unavailable',
    cosmetic: null,
    variantTag: null,
    label: 'Ninguna skin 3D cargada',
  });
  const [emoteA, setEmoteA] = useState<StudioEmoteSource>({
    mode: 'unavailable',
    resourceState: 'unavailable',
    cosmetic: null,
    clip: null,
    label: 'Ninguna animación cargada',
  });
  const [reportA, setReportA] = useState<RetargetCompatibilityReport | null>(null);

  // Combo B (Comparación)
  const [skinB, setSkinB] = useState<StudioSkinSource>({
    mode: 'unavailable',
    resourceState: 'unavailable',
    cosmetic: null,
    variantTag: null,
    label: 'Ninguna skin 3D cargada (B)',
  });
  const [emoteB, setEmoteB] = useState<StudioEmoteSource>({
    mode: 'unavailable',
    resourceState: 'unavailable',
    cosmetic: null,
    clip: null,
    label: 'Ninguna animación cargada (B)',
  });
  const [reportB, setReportB] = useState<RetargetCompatibilityReport | null>(null);
  const [skinVariantsA, setSkinVariantsA] = useState<Record<string, string>>({});
  const [skinVariantsB, setSkinVariantsB] = useState<Record<string, string>>({});
  const [availableSkinVariants, setAvailableSkinVariants] = useState<CosmeticVariant[]>([]);

  useEffect(() => {
    tauriApi
      .searchCosmetics({
        query: skinQuery.trim() || undefined,
        cosmeticType: 'outfit',
        sortBy: skinQuery.trim() ? 'relevance' : 'newest',
        limit: 24,
      })
      .then((res) => setSkinsList(res.items))
      .catch(() => {});
  }, [skinQuery]);

  useEffect(() => {
    tauriApi
      .searchCosmetics({
        query: emoteQuery.trim() || undefined,
        cosmeticType: 'emote',
        sortBy: emoteQuery.trim() ? 'relevance' : 'newest',
        limit: 24,
      })
      .then((res) => setEmotesList(res.items))
      .catch(() => {});
  }, [emoteQuery]);

  // Search Locker Attachment slot (Backpack, Pickaxe, Shoes, Glider)
  useEffect(() => {
    if (activeTab === 'skin' || activeTab === 'emote') return;
    tauriApi
      .searchCosmetics({
        query: lockerQuery.trim() || undefined,
        cosmeticType: activeTab,
        sortBy: lockerQuery.trim() ? 'relevance' : 'newest',
        limit: 24,
      })
      .then((res) => setLockerItemsList(res.items))
      .catch(() => {});
  }, [activeTab, lockerQuery]);

  useEffect(() => {
    if (!recording) {
      setRecordingSec(0);
      return;
    }
    const id = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const reloadPresets = () => {
    tauriApi.listStudioPresets().then(setPresets).catch(() => {});
    // Keep only user-imported standalone custom files here; all Fortnite cosmetics load fresh
    // from the catalog grid with up-to-date #fxv2 props, VFX, variants and original game audio.
    tauriApi
      .listLocal3DAssets('skin_model')
      .then((list) =>
        setLocalSkinAssets(list.filter((a) => a.resourceSource === 'imported_user' && !a.linkedCosmeticId))
      )
      .catch(() => {});
    tauriApi
      .listLocal3DAssets('emote_animation')
      .then((list) =>
        setLocalEmoteAssets(list.filter((a) => a.resourceSource === 'imported_user' && !a.linkedCosmeticId))
      )
      .catch(() => {});
  };

  useEffect(() => {
    reloadPresets();
  }, []);

  // Resolve and play original Fortnite game audio for the active Studio emote
  const activeAudioEmote = (editingSlot === 'A' ? emoteA : emoteB).cosmetic ?? emoteA.cosmetic ?? emoteB.cosmetic;
  const activeEmoteLoaded =
    (editingSlot === 'A' ? emoteA : emoteB).mode === 'loaded_asset' ||
    emoteA.mode === 'loaded_asset' ||
    emoteB.mode === 'loaded_asset';

  useEffect(() => {
    let cancelled = false;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setStudioAudioTracks([]);

    if (!activeAudioEmote || !activeEmoteLoaded || !isTauriRuntime()) return;

    tauriApi
      .resolveCosmeticAudio(activeAudioEmote.id)
      .then(async (res) => {
        if (cancelled) return;
        const tracks = res.tracks || [];
        setStudioAudioTracks(tracks);
        if (tracks.length === 0) return;

        const blobUrl = await tauriApi.readLocalAudioBlobUrl(tracks[0].audioPath, tracks[0].format);
        if (cancelled) return;
        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const a = audioRef.current;
        a.pause();
        a.src = blobUrl;
        a.loop = loop;
        a.volume = studioMuted ? 0 : studioVolume;
        a.playbackRate = Math.max(0.5, Math.min(2.0, speed));
        a.currentTime = 0;
        if (isPlaying) {
          notifyForegroundAudioStart('studio');
          await a.play().catch(() => {});
        }
      })
      .catch(() => {
        if (!cancelled) setStudioAudioTracks([]);
      });

    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, [activeAudioEmote?.id, activeEmoteLoaded]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a || !a.src) return;
    a.loop = loop;
    a.volume = studioMuted ? 0 : studioVolume;
    a.playbackRate = Math.max(0.5, Math.min(2.0, speed));
    if (isPlaying) {
      if (a.paused) {
        notifyForegroundAudioStart('studio');
        a.play().catch(() => {});
      }
    } else if (!a.paused) {
      a.pause();
    }
  }, [isPlaying, loop, speed, studioVolume, studioMuted]);

  useEffect(() => {
    if (restartNonce === 0) return;
    const a = audioRef.current;
    if (a && a.src) {
      a.currentTime = 0;
      a.play().catch(() => {});
    }
  }, [restartNonce]);

  useEffect(() => {
    if (!incomingSkin) return;
    applyCatalogSkinToSlot('A', incomingSkin);
  }, [incomingSkin?.id]);

  useEffect(() => {
    if (!incomingEmote) return;
    applyCatalogEmoteToSlot('A', incomingEmote);
  }, [incomingEmote?.id]);

  useEffect(() => {
    if (!incomingLockerItem) return;
    const t = incomingLockerItem.typeValue;
    const slotKey: LockerAttachmentSlot | null =
      t === 'backpack' || t === 'pet' || t === 'petcarrier'
        ? 'backpack'
        : t === 'pickaxe'
          ? 'pickaxe'
          : t === 'shoe'
            ? 'shoe'
            : t === 'glider'
              ? 'glider'
              : t === 'sidekick'
                ? 'sidekick'
                : null;
    if (slotKey) {
      setActiveTab(slotKey);
      applyLockerItemToSlot('A', slotKey, incomingLockerItem);
    }
  }, [incomingLockerItem?.id]);

  useEffect(() => {
    if (!incomingPreset) return;
    setSpeed(incomingPreset.speed || 1.0);
    if (incomingPreset.skinId) {
      const presetTags = incomingPreset.variantTag
        ? incomingPreset.variantTag.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      tauriApi.getCosmeticById(incomingPreset.skinId).then((item) => {
        if (item) applyCatalogSkinToSlot('A', item, presetTags);
      });
    }
    if (incomingPreset.emoteId) {
      tauriApi.getCosmeticById(incomingPreset.emoteId).then((item) => {
        if (item) applyCatalogEmoteToSlot('A', item);
      });
    }
    if (incomingPreset.backpackId) {
      tauriApi.getCosmeticById(incomingPreset.backpackId).then((item) => {
        if (item) applyLockerItemToSlot('A', 'backpack', item);
      });
    }
    if (incomingPreset.pickaxeId) {
      tauriApi.getCosmeticById(incomingPreset.pickaxeId).then((item) => {
        if (item) applyLockerItemToSlot('A', 'pickaxe', item);
      });
    }
    if (incomingPreset.shoeId) {
      tauriApi.getCosmeticById(incomingPreset.shoeId).then((item) => {
        if (item) applyLockerItemToSlot('A', 'shoe', item);
      });
    }
    if (incomingPreset.gliderId) {
      tauriApi.getCosmeticById(incomingPreset.gliderId).then((item) => {
        if (item) applyLockerItemToSlot('A', 'glider', item);
      });
    }
  }, [incomingPreset?.id]);

  // Resolve available style/phase variants for the active Studio skin
  const activeSlotCosmetic = (editingSlot === 'A' ? skinA : skinB).cosmetic;
  useEffect(() => {
    let cancelled = false;
    if (!activeSlotCosmetic) {
      setAvailableSkinVariants([]);
      return;
    }
    if (activeSlotCosmetic.variants && activeSlotCosmetic.variants.length > 0) {
      setAvailableSkinVariants(activeSlotCosmetic.variants);
      return;
    }
    tauriApi
      .getCosmeticVariants(activeSlotCosmetic.id)
      .then((vars) => {
        if (!cancelled) setAvailableSkinVariants(vars || []);
      })
      .catch(() => {
        if (!cancelled) setAvailableSkinVariants([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlotCosmetic?.id]);

  const setSlotSkin = (slot: 'A' | 'B', src: StudioSkinSource) => {
    const updater = (prev: StudioSkinSource) => {
      if (prev.loadedAsset && prev.loadedAsset !== src.loadedAsset) {
        const old = prev.loadedAsset;
        requestAnimationFrame(() => disposeLoaded3DAsset(old));
      }
      return src;
    };
    if (slot === 'A') setSkinA(updater);
    else setSkinB(updater);
  };

  const setSlotEmote = (slot: 'A' | 'B', src: StudioEmoteSource) => {
    const updater = (prev: StudioEmoteSource) => {
      if (prev.emoteAsset && prev.emoteAsset !== src.emoteAsset) {
        const old = prev.emoteAsset;
        requestAnimationFrame(() => disposeLoaded3DAsset(old));
      }
      return src;
    };
    if (slot === 'A') setEmoteA(updater);
    else setEmoteB(updater);
  };

  // Free all GPU assets & audio handles cleanly when leaving Studio
  const studioAssetsCleanupRef = useRef<{
    skinA: Loaded3DAsset | null;
    skinB: Loaded3DAsset | null;
    emoteA: Loaded3DAsset | null;
    emoteB: Loaded3DAsset | null;
    lockerA: StudioLockerSlotState;
    lockerB: StudioLockerSlotState;
  }>({
    skinA: null,
    skinB: null,
    emoteA: null,
    emoteB: null,
    lockerA: EMPTY_LOCKER_STATE,
    lockerB: EMPTY_LOCKER_STATE,
  });
  studioAssetsCleanupRef.current = {
    skinA: skinA.loadedAsset ?? null,
    skinB: skinB.loadedAsset ?? null,
    emoteA: emoteA.emoteAsset ?? null,
    emoteB: emoteB.emoteAsset ?? null,
    lockerA,
    lockerB,
  };

  useEffect(() => {
    return () => {
      const snap = studioAssetsCleanupRef.current;
      disposeLoaded3DAsset(snap.skinA);
      disposeLoaded3DAsset(snap.skinB);
      disposeLoaded3DAsset(snap.emoteA);
      disposeLoaded3DAsset(snap.emoteB);
      (['backpack', 'pickaxe', 'shoe', 'glider', 'sidekick'] as const).forEach((k) => {
        disposeLoaded3DAsset(snap.lockerA[k]?.asset);
        disposeLoaded3DAsset(snap.lockerB[k]?.asset);
      });
      swingAnimCacheRef.current.forEach((a) => disposeLoaded3DAsset(a));
      swingAnimCacheRef.current.clear();
      if (sfxAudioRef.current) {
        sfxAudioRef.current.pause();
        sfxAudioRef.current.src = '';
      }
    };
  }, []);

  const clearSkinSlot = (slot: 'A' | 'B') => {
    setSlotSkin(slot, {
      mode: 'unavailable',
      resourceState: 'unavailable',
      cosmetic: null,
      variantTag: null,
      variantTags: [],
      loadedAsset: null,
      label: slot === 'A' ? 'Sin skin (vista individual)' : 'Sin skin (B)',
    });
    if (slot === 'A') setSkinVariantsA({});
    else setSkinVariantsB({});
  };

  const clearEmoteSlot = (slot: 'A' | 'B') => {
    setSlotEmote(slot, {
      mode: 'unavailable',
      resourceState: 'unavailable',
      cosmetic: null,
      clip: null,
      emoteAsset: null,
      label: slot === 'A' ? 'Ninguna animación cargada' : 'Ninguna animación cargada (B)',
    });
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setStudioAudioTracks([]);
  };

  const playCosmeticSfx = async (
    cosmeticId: string,
    preferredRoles: string[],
    cycleVariations = false
  ) => {
    if (!isTauriRuntime() || studioMuted) return;
    try {
      let tracks = sfxTracksCacheRef.current.get(cosmeticId);
      if (!tracks) {
        const res = await tauriApi.resolveCosmeticAudio(cosmeticId);
        tracks = res.tracks || [];
        sfxTracksCacheRef.current.set(cosmeticId, tracks);
      }
      if (!tracks || tracks.length === 0) return;

      const byRole = tracks.filter((t) =>
        preferredRoles.some(
          (r) =>
            t.role.toLowerCase().includes(r) ||
            t.label.toLowerCase().includes(r) ||
            t.name.toLowerCase().includes(r)
        )
      );
      const pool = byRole.length > 0 ? byRole : tracks;
      const idx = cycleVariations ? swingTrackIdxRef.current++ % pool.length : 0;
      const chosen = pool[idx];

      const blobUrl = await tauriApi.readLocalAudioBlobUrl(chosen.audioPath, chosen.format);
      if (!sfxAudioRef.current) {
        sfxAudioRef.current = new Audio();
      }
      const sfx = sfxAudioRef.current;
      sfx.pause();
      sfx.src = blobUrl;
      sfx.loop = false;
      sfx.volume = studioMuted ? 0 : studioVolume;
      sfx.currentTime = 0;
      notifyForegroundAudioStart('studio-sfx');
      await sfx.play().catch(() => {});
      return chosen;
    } catch {
      return null;
    }
  };

  const triggerSidekickEmote = (slot: 'A' | 'B') => {
    const locker = slot === 'A' ? lockerA : lockerB;
    const sidekick = locker.sidekick?.cosmetic;
    if (!sidekick) return;
    if (slot === 'A') setSidekickEmoteNonceA((n) => n + 1);
    else setSidekickEmoteNonceB((n) => n + 1);
    void playCosmeticSfx(sidekick.id, ['companion_emote', 'emote'], false);
  };

  const triggerSidekickClip = (slot: 'A' | 'B', clipName: string) => {
    const locker = slot === 'A' ? lockerA : lockerB;
    const sidekick = locker.sidekick?.cosmetic;
    if (!sidekick) return;
    if (slot === 'A') {
      setSidekickAnimReqA((prev) => ({ clipName, nonce: (prev?.nonce ?? 0) + 1 }));
    } else {
      setSidekickAnimReqB((prev) => ({ clipName, nonce: (prev?.nonce ?? 0) + 1 }));
    }
    if (clipName === 'CompanionEmote') {
      void playCosmeticSfx(sidekick.id, ['companion_emote', 'emote'], false);
    } else if (clipName !== 'LobbyIdle') {
      void playCosmeticSfx(sidekick.id, ['companion_voice', 'pet_sfx', 'voice'], false);
    }
  };

  const triggerSidekickVoice = async (slot: 'A' | 'B') => {
    const locker = slot === 'A' ? lockerA : lockerB;
    const sidekick = locker.sidekick?.cosmetic;
    if (!sidekick) return;
    const played = await playCosmeticSfx(
      sidekick.id,
      ['companion_voice', 'pet_sfx', 'voice', 'voz'],
      true
    );
    if (played) {
      setSidekickVoiceLabel(played.label);
      if (sidekickVoiceTimerRef.current) window.clearTimeout(sidekickVoiceTimerRef.current);
      const ms = Math.max(1800, Math.min(4500, Math.round((played.duration || 2.2) * 1000)));
      sidekickVoiceTimerRef.current = window.setTimeout(() => setSidekickVoiceLabel(null), ms);
    } else {
      onNotify(
        'Sin líneas de voz disponibles',
        `"${sidekick.name}" no tiene frases o sonidos reproducibles en los paks actuales.`,
        'info'
      );
    }
  };

  const triggerPickaxeSwing = async (slot: 'A' | 'B') => {
    const locker = slot === 'A' ? lockerA : lockerB;
    const skin = slot === 'A' ? skinA : skinB;
    const pickaxe = locker.pickaxe?.cosmetic;
    if (!pickaxe) return;

    setShowPickaxe(true);
    setShowGlider(false);
    // Fire real Fortnite Pickaxe swing audio immediately (cycling swing variations!)
    void playCosmeticSfx(pickaxe.id, ['swing', 'stab', 'impact'], true);

    const setSwing = slot === 'A' ? setPickaxeSwingA : setPickaxeSwingB;

    // Standalone Pickaxe (no skin equipped): play crisp 3D swing arc immediately!
    if (skin.mode !== 'loaded_asset') {
      setSwing((prev) => ({ clip: null, asset: null, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }

    // With Skin equipped: play genuine Fortnite Pickaxe swing montage from mounted paks!
    const cached = swingAnimCacheRef.current.get(pickaxe.id);
    if (cached && cached.animations.length > 0) {
      setSwing((prev) => ({
        clip: cached.animations[0],
        asset: cached,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      return;
    }

    setSwingLoading(true);
    try {
      const resolved = await tauriApi.resolveCosmetic3DModel(pickaxe.id, true, [
        'action:pickaxe_swing',
      ]);
      if (resolved.modelPath) {
        const animAsset = await load3DAssetFromLocalPath(resolved.modelPath);
        if (animAsset.animations.length > 0) {
          if (swingAnimCacheRef.current.size >= 6) {
            const oldestKey = swingAnimCacheRef.current.keys().next().value;
            if (oldestKey) {
              const oldAnim = swingAnimCacheRef.current.get(oldestKey);
              if (oldAnim) requestAnimationFrame(() => disposeLoaded3DAsset(oldAnim));
              swingAnimCacheRef.current.delete(oldestKey);
            }
          }
          swingAnimCacheRef.current.set(pickaxe.id, animAsset);
          setSwing((prev) => ({
            clip: animAsset.animations[0],
            asset: animAsset,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
          return;
        }
      }
      if (resolved.exportQueued) {
        pendingSwingSlotRef.current = { slot, cosmeticId: pickaxe.id };
        onNotify(
          'Preparando animación de pico',
          `Extrayendo animación oficial de golpe para "${pickaxe.name}"... Se reproducirá automáticamente.`,
          'info'
        );
      }
    } catch (err) {
      onNotify('Error al cargar animación de pico', String(err), 'warning');
    } finally {
      setSwingLoading(false);
    }
  };

  // Auto-load skins and emotes into Studio as soon as background CUE4Parse extraction finishes
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    tauriApi
      .onModelExportProgress((evt) => {
        if (evt.status !== 'completed' || !evt.gltfPath) return;
        if (skinA.cosmetic?.id === evt.cosmeticId && skinA.mode !== 'loaded_asset') {
          applyCatalogSkinToSlot('A', skinA.cosmetic, skinA.variantTags);
        }
        if (skinB.cosmetic?.id === evt.cosmeticId && skinB.mode !== 'loaded_asset') {
          applyCatalogSkinToSlot('B', skinB.cosmetic, skinB.variantTags);
        }
        if (emoteA.cosmetic?.id === evt.cosmeticId && emoteA.mode !== 'loaded_asset') {
          applyCatalogEmoteToSlot('A', emoteA.cosmetic);
        }
        if (emoteB.cosmetic?.id === evt.cosmeticId && emoteB.mode !== 'loaded_asset') {
          applyCatalogEmoteToSlot('B', emoteB.cosmetic);
        }
        // Auto-play pending Pickaxe swing animation as soon as background extraction completes
        const pendSwing = pendingSwingSlotRef.current;
        if (pendSwing && pendSwing.cosmeticId === evt.cosmeticId) {
          pendingSwingSlotRef.current = null;
          void triggerPickaxeSwing(pendSwing.slot);
        }
        // Auto-mount pending Locker Combo items once background CUE4Parse export completes
        (['backpack', 'pickaxe', 'shoe', 'glider', 'sidekick'] as LockerAttachmentSlot[]).forEach((slotKey) => {
          const pendA = lockerA.pending[slotKey];
          if (pendA?.id === evt.cosmeticId) {
            applyLockerItemToSlot('A', slotKey, pendA);
          }
          const pendB = lockerB.pending[slotKey];
          if (pendB?.id === evt.cosmeticId) {
            applyLockerItemToSlot('B', slotKey, pendB);
          }
        });
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [
    skinA.cosmetic?.id,
    skinA.mode,
    skinA.variantTag,
    skinB.cosmetic?.id,
    skinB.mode,
    skinB.variantTag,
    emoteA.cosmetic?.id,
    emoteA.mode,
    emoteB.cosmetic?.id,
    emoteB.mode,
    lockerA.pending,
    lockerB.pending,
  ]);

  const applyLockerItemToSlot = async (
    comboSlot: 'A' | 'B',
    slotKey: LockerAttachmentSlot,
    item: CosmeticItem
  ) => {
    const setLocker = comboSlot === 'A' ? setLockerA : setLockerB;
    // Glider mode and Emote mode are mutually exclusive: equipping a Glider stops any active dance
    // so the character cleanly showcases the overhead Glider with its original deploy sound!
    if (slotKey === 'glider') {
      clearEmoteSlot(comboSlot);
      setShowGlider(true);
    } else if (slotKey === 'pickaxe') {
      setShowPickaxe(true);
    }
    try {
      const resolved = await tauriApi.resolveCosmetic3DModel(item.id, true);
      if (resolved.modelPath) {
        // Load at true 1:1 Unreal Engine meters so it mounts with exact Fortnite proportions
        const asset = await load3DAssetFromLocalPath(resolved.modelPath, {
          preserveRealScale: true,
        });
        setLocker((prev) => {
          const prevSlot = prev[slotKey];
          if (prevSlot?.asset && prevSlot.asset !== asset) {
            const old = prevSlot.asset;
            requestAnimationFrame(() => disposeLoaded3DAsset(old));
          }
          const nextPending = { ...prev.pending };
          delete nextPending[slotKey];
          return {
            ...prev,
            [slotKey]: { cosmetic: item, asset },
            pending: nextPending,
          };
        });
        if (slotKey === 'glider') {
          void playCosmeticSfx(item.id, ['open', 'loop'], false);
        } else if (slotKey === 'pickaxe') {
          void playCosmeticSfx(item.id, ['equip', 'swing'], false);
        }
        return;
      }
      if (resolved.exportQueued) {
        setLocker((prev) => ({
          ...prev,
          pending: { ...prev.pending, [slotKey]: item },
        }));
        onNotify(
          'Extrayendo cosmético de Taquilla',
          `Exportando modelo 3D oficial para "${item.name}"... Se equipará automáticamente al terminar.`,
          'info'
        );
        return;
      }
      onNotify(
        'Modelo 3D no disponible',
        `No se encontró malla 3D extraíble para "${item.name}".`,
        'warning'
      );
    } catch (err) {
      onNotify('Error equipando accesorio 3D', String(err), 'error');
    }
  };

  const clearLockerSlot = (comboSlot: 'A' | 'B', slotKey: LockerAttachmentSlot) => {
    const setLocker = comboSlot === 'A' ? setLockerA : setLockerB;
    setLocker((prev) => {
      const prevSlot = prev[slotKey];
      if (prevSlot?.asset) {
        const old = prevSlot.asset;
        requestAnimationFrame(() => disposeLoaded3DAsset(old));
      }
      const nextPending = { ...prev.pending };
      delete nextPending[slotKey];
      return {
        ...prev,
        [slotKey]: null,
        pending: nextPending,
      };
    });
  };

  // Hard-priority 1-to-1 Skin loading (Game asset primary, with optional multi-channel variantTags)
  const applyCatalogSkinToSlot = async (
    slot: 'A' | 'B',
    item: CosmeticItem,
    variantTags?: string[]
  ) => {
    const cleanTags = (variantTags ?? []).map((t) => t.trim()).filter(Boolean);
    const variantKey = cleanTags.length > 0 ? cleanTags.join(',') : null;
    if (!variantTags) {
      if (slot === 'A') setSkinVariantsA({});
      else setSkinVariantsB({});
    }
    try {
      const resolved = await tauriApi.resolveCosmetic3DModel(item.id, true, cleanTags);
      if (resolved.modelPath) {
        const asset = await load3DAssetFromLocalPath(resolved.modelPath);
        const isGamePrimary =
          resolved.origin === 'game_asset' ||
          resolved.origin === 'same_build_cache' ||
          resolved.origin === 'previous_build_outdated';
        setSlotSkin(slot, {
          mode: 'loaded_asset',
          resourceState: isGamePrimary ? 'original_available' : 'imported_available',
          cosmetic: item,
          variantTag: variantKey,
          variantTags: cleanTags,
          loadedAsset: asset,
          label: `${item.name}${cleanTags.length > 0 ? ` [${cleanTags.join(' + ')}]` : ''} (${resolved.stale ? 'desactualizado • ' : ''}${asset.sourceName})`,
        });
        return;
      }
      if (resolved.exportQueued) {
        onNotify(
          'Extracción en segundo plano',
          `Exportando modelo glTF del juego para "${item.name}"${cleanTags.length > 0 ? ` (${cleanTags.join(', ')})` : ''}...`,
          'info'
        );
        setSlotSkin(slot, {
          mode: 'unavailable',
          resourceState: 'unavailable',
          cosmetic: item,
          variantTag: variantKey,
          variantTags: cleanTags,
          loadedAsset: null,
          label: `${item.name} (Extrayendo 3D desde Fortnite...)`,
        });
        return;
      }
    } catch (err) {
      onNotify('Error cargando modelo de skin', String(err), 'error');
    }

    setSlotSkin(slot, {
      mode: 'unavailable',
      resourceState: 'unavailable',
      cosmetic: item,
      variantTag: variantKey,
      variantTags: cleanTags,
      loadedAsset: null,
      label: `${item.name} (Sin modelo 3D disponible)`,
    });
  };

  // Hard-priority 1-to-1 Emote loading (Game asset primary, with full 3D props & VFX metadata)
  const applyCatalogEmoteToSlot = async (slot: 'A' | 'B', item: CosmeticItem) => {
    // Emote and Glider are mutually exclusive: starting a dance puts away the overhead glider
    setShowGlider(false);
    if (sfxAudioRef.current) {
      sfxAudioRef.current.pause();
    }
    try {
      const resolved = await tauriApi.resolveCosmetic3DModel(item.id, true);
      if (resolved.modelPath) {
        const asset = await load3DAssetFromLocalPath(resolved.modelPath);
        if (asset.animations.length > 0) {
          const clip = asset.animations[0];
          const isGamePrimary =
            resolved.origin === 'game_asset' ||
            resolved.origin === 'same_build_cache' ||
            resolved.origin === 'previous_build_outdated';
          setSlotEmote(slot, {
            mode: 'loaded_asset',
            resourceState: isGamePrimary ? 'original_available' : 'imported_available',
            cosmetic: item,
            clip,
            emoteAsset: asset,
            label: `${item.name} (${clip.name || asset.sourceName})`,
          });
          return;
        }
      }
      if (resolved.exportQueued) {
        onNotify(
          'Extracción de baile en curso',
          `Exportando animación oficial con objetos y efectos para "${item.name}"...`,
          'info'
        );
        setSlotEmote(slot, {
          mode: 'unavailable',
          resourceState: 'unavailable',
          cosmetic: item,
          clip: null,
          emoteAsset: null,
          label: `${item.name} (Extrayendo animación desde Fortnite...)`,
        });
        return;
      }
    } catch (err) {
      onNotify('Error cargando animación de baile', String(err), 'error');
    }

    setSlotEmote(slot, {
      mode: 'unavailable',
      resourceState: 'unavailable',
      cosmetic: item,
      clip: null,
      emoteAsset: null,
      label: `${item.name} — ANIMACIÓN ORIGINAL NO DISPONIBLE`,
    });
  };

  const handleLoadSkinFile = async () => {
    try {
      const activeSkinCosmetic = (editingSlot === 'A' ? skinA : skinB).cosmetic;
      const path = await tauriApi.pick3DModelFile(
        `Importar modelo 3D de Skin (.glb, .gltf, .fbx)${activeSkinCosmetic ? ` para ${activeSkinCosmetic.name}` : ''}`
      );
      if (!path) return;
      const asset = await load3DAssetFromLocalPath(path);

      if (activeSkinCosmetic) {
        await tauriApi.registerLocal3DAsset(
          path,
          'skin_model',
          activeSkinCosmetic.id,
          `${activeSkinCosmetic.name} (${asset.sourceName})`,
          {
            resourceSource: 'imported_user',
            skeletonProfile: asset.skeletonInfo.profile,
            textures: asset.textureLabels,
            animationClipsCount: asset.animations.length,
            meshCount: asset.meshCount,
          }
        );
      }

      setSlotSkin(editingSlot, {
        mode: 'loaded_asset',
        resourceState: 'imported_available',
        cosmetic: activeSkinCosmetic ?? null,
        loadedAsset: asset,
        label: activeSkinCosmetic
          ? `${activeSkinCosmetic.name} (${asset.sourceName})`
          : `${asset.sourceName} (${asset.skeletonInfo.profile})`,
      });
      onNotify(
        'Skin 3D importada en Estudio',
        `${asset.sourceName} (${asset.textures.length} texturas PBR) cargada manteniendo el baile activo.`,
        'success'
      );
    } catch (err) {
      onNotify('Error cargando Skin 3D', String(err), 'error');
    }
  };

  const handleLoadEmoteFile = async () => {
    try {
      const activeEmoteCosmetic = (editingSlot === 'A' ? emoteA : emoteB).cosmetic;
      const path = await tauriApi.pick3DModelFile(
        `Importar animación de Baile (.glb, .gltf, .fbx)${activeEmoteCosmetic ? ` para ${activeEmoteCosmetic.name}` : ''}`
      );
      if (!path) return;
      const asset = await load3DAssetFromLocalPath(path);
      if (asset.animations.length === 0) {
        onNotify(
          'Sin pistas de animación',
          'El archivo seleccionado no contiene clips de animación 3D.',
          'warning'
        );
        return;
      }

      if (activeEmoteCosmetic) {
        await tauriApi.registerLocal3DAsset(
          path,
          'emote_animation',
          activeEmoteCosmetic.id,
          `${activeEmoteCosmetic.name} (${asset.animations[0].name || asset.sourceName})`,
          {
            resourceSource: 'imported_user',
            skeletonProfile: asset.skeletonInfo.profile,
            textures: asset.textureLabels,
            animationClipsCount: asset.animations.length,
            meshCount: asset.meshCount,
            clipName: asset.animations[0].name || null,
          }
        );
      }

      setShowGlider(false);
      if (sfxAudioRef.current) sfxAudioRef.current.pause();
      setSlotEmote(editingSlot, {
        mode: 'loaded_asset',
        resourceState: 'imported_available',
        cosmetic: activeEmoteCosmetic ?? null,
        clip: asset.animations[0],
        emoteAsset: asset,
        label: activeEmoteCosmetic
          ? `${activeEmoteCosmetic.name} (${asset.animations[0].name || asset.sourceName})`
          : `${asset.sourceName} (${asset.animations[0].name || 'Clip 1'})`,
      });
      onNotify(
        'Baile 3D importado en Estudio',
        `Animación cargada en Combinación ${editingSlot} conservando el personaje activo.`,
        'success'
      );
    } catch (err) {
      onNotify('Error cargando Baile 3D', String(err), 'error');
    }
  };

  const handleSavePreset = async () => {
    const activeSkin = editingSlot === 'A' ? skinA : skinB;
    const activeEmote = editingSlot === 'A' ? emoteA : emoteB;
    const activeLocker = editingSlot === 'A' ? lockerA : lockerB;
    try {
      const lockerParts = [
        activeLocker.backpack?.cosmetic.name,
        activeLocker.pickaxe?.cosmetic.name,
        activeLocker.shoe?.cosmetic.name,
        activeLocker.glider?.cosmetic.name,
      ].filter(Boolean);
      const baseName = `${activeSkin.cosmetic?.name || activeSkin.label} + ${activeEmote.cosmetic?.name || activeEmote.label}`;
      await tauriApi.saveStudioPreset({
        id: '',
        name: lockerParts.length > 0 ? `${baseName} [${lockerParts.join(', ')}]` : baseName,
        skinId: activeSkin.cosmetic?.id ?? null,
        skinName: activeSkin.cosmetic?.name || activeSkin.label,
        emoteId: activeEmote.cosmetic?.id ?? null,
        emoteName: activeEmote.cosmetic?.name || activeEmote.label,
        skinAssetPath: activeSkin.loadedAsset?.filePath ?? activeSkin.cosmetic?.localAssetPath ?? null,
        emoteAssetPath: activeEmote.cosmetic?.localAssetPath ?? null,
        variantTag: activeSkin.variantTag ?? null,
        speed,
        createdAt: '',
        backpackId: activeLocker.backpack?.cosmetic.id ?? null,
        backpackName: activeLocker.backpack?.cosmetic.name ?? null,
        pickaxeId: activeLocker.pickaxe?.cosmetic.id ?? null,
        pickaxeName: activeLocker.pickaxe?.cosmetic.name ?? null,
        gliderId: activeLocker.glider?.cosmetic.id ?? null,
        gliderName: activeLocker.glider?.cosmetic.name ?? null,
        shoeId: activeLocker.shoe?.cosmetic.id ?? null,
        shoeName: activeLocker.shoe?.cosmetic.name ?? null,
      });
      reloadPresets();
      onNotify(
        'Taquilla 3D guardada',
        'Preset de taquilla completa guardado en SQLite.',
        'success'
      );
    } catch (err) {
      onNotify('Error guardando preset', String(err), 'error');
    }
  };

  const handleCaptureStudioPng = async (transparent: boolean) => {
    const handle = editingSlot === 'A' ? captureHandleARef.current : captureHandleBRef.current;
    if (!handle) return;
    try {
      const dataUrl = handle.capturePngDataUrl({ transparent, scale: 2 });
      if (!dataUrl) {
        onNotify('Error de captura', 'No se pudo capturar el lienzo 3D del Estudio.', 'error');
        return;
      }
      const skinSlug = ((editingSlot === 'A' ? skinA : skinB).cosmetic?.id || 'taquilla').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const defaultName = `${skinSlug}${transparent ? '_alpha_4k' : '_studio_hd'}.png`;
      if (isTauriRuntime()) {
        const dest = await tauriApi.pickExportSavePath(defaultName, 'png');
        if (!dest) return;
        const saved = await tauriApi.saveBinaryExportFile(dest, dataUrl, false);
        onNotify(
          transparent ? 'Render PNG transparente guardado' : 'Captura PNG HD guardada',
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
      onNotify('Error guardando PNG', String(err), 'error');
    }
  };

  const handleToggleStudioRecording = async () => {
    const handle = editingSlot === 'A' ? captureHandleARef.current : captureHandleBRef.current;
    const canvas = handle?.getCanvas();
    if (!canvas) return;
    if (!recording) {
      try {
        const rec = new StudioCanvasRecorder();
        rec.start(canvas, {
          fps: 60,
          audioElement: audioRef.current,
          preferMp4: true,
        });
        recorderRef.current = rec;
        setRecording(true);
        onNotify(
          'Grabación 3D en curso (60 FPS)',
          `Capturando tu Taquilla 3D con audio original. Pulsa "${viewerHotkeyLabels.recordToggle}" o Detener para exportar a MP4 o WebM.`,
          'info'
        );
      } catch (err) {
        onNotify('Error iniciando grabación', String(err), 'error');
      }
      return;
    }

    setRecording(false);
    setSavingVideo(true);
    try {
      const output = await recorderRef.current?.stop();
      recorderRef.current = null;
      if (!output) return;
      const skinSlug = ((editingSlot === 'A' ? skinA : skinB).cosmetic?.id || 'taquilla').replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      const dest = await tauriApi.pickExportSavePath(`${skinSlug}_combo.mp4`, 'video');
      if (!dest) return;
      const wantMp4 = dest.toLowerCase().endsWith('.mp4') && output.nativeFormat !== 'mp4';
      const saved = await tauriApi.saveBinaryExportFile(dest, output.base64, wantMp4);
      onNotify(
        `Vídeo ${saved.convertedFormat.toUpperCase()} exportado`,
        `${output.durationSec.toFixed(1)}s${output.hasAudio ? ' + audio original' : ''} → ${saved.savedPath}${saved.note ? ` (${saved.note})` : ''}`,
        'success'
      );
    } catch (err) {
      onNotify('Error exportando vídeo', String(err), 'error');
    } finally {
      setSavingVideo(false);
    }
  };

  const activeSkin = editingSlot === 'A' ? skinA : skinB;
  const activeEmote = editingSlot === 'A' ? emoteA : emoteB;
  const activeLocker = editingSlot === 'A' ? lockerA : lockerB;
  const activeReport = editingSlot === 'A' ? reportA : reportB;

  const handleStudioReplayAction = () => {
    const hasDance = activeEmote.mode === 'loaded_asset';
    const hasSidekick = Boolean(activeLocker.sidekick);
    if (hasDance) {
      setRestartNonce((n) => n + 1);
      setIsPlaying(true);
      if (audioRef.current && audioRef.current.src) {
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
      }
    }
    if (hasSidekick) {
      triggerSidekickEmote(editingSlot);
    }
  };

  const studioHotkeysRef = useRef({
    toggleRecording: () => {},
    replayAction: () => {},
  });
  studioHotkeysRef.current = {
    toggleRecording: () => {
      void handleToggleStudioRecording();
    },
    replayAction: handleStudioReplayAction,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableFocus(e.target)) return;
      if (matchesConfiguredHotkey(e, viewerHotkeys.recordToggle)) {
        e.preventDefault();
        studioHotkeysRef.current.toggleRecording();
        return;
      }
      if (matchesConfiguredHotkey(e, viewerHotkeys.replayAction)) {
        e.preventDefault();
        studioHotkeysRef.current.replayAction();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerHotkeys]);

  const lockerSourcesA: StudioLockerSources = {
    backpack: lockerA.backpack,
    pickaxe: lockerA.pickaxe,
    shoe: lockerA.shoe,
    glider: lockerA.glider,
    sidekick: lockerA.sidekick,
    showPickaxe,
    showGlider,
  };
  const lockerSourcesB: StudioLockerSources = {
    backpack: lockerB.backpack,
    pickaxe: lockerB.pickaxe,
    shoe: lockerB.shoe,
    glider: lockerB.glider,
    sidekick: lockerB.sidekick,
    showPickaxe,
    showGlider,
  };

  return (
    <div className="h-full flex flex-col gap-3 min-h-0">
      {/* Studio Top Toolbar */}
      <div className="rounded-2xl gaming-panel p-3.5 flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setIsPlaying((p) => !p)}
            className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Pausar' : 'Reproducir'}</span>
          </button>

          <button
            onClick={handleStudioReplayAction}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            title={`Repetir baile, gesto o gesto de compañero desde el principio (Atajo: ${viewerHotkeyLabels.replayAction})`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Repetir</span>
          </button>

          <button
            onClick={() => setLoop((l) => !l)}
            className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              loop
                ? 'bg-violet-500/20 border-violet-400/50 text-violet-200'
                : 'bg-slate-900 border-slate-700 text-slate-400'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>Bucle</span>
          </button>

          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5">
            <Gauge className="w-3.5 h-3.5 text-cyan-400" />
            <input
              type="range"
              min={0.25}
              max={2.0}
              step={0.05}
              value={speed}
              onChange={(e) => setSpeed(parseFloat(e.target.value))}
              className="w-20 accent-cyan-400 cursor-pointer"
            />
            <span className="text-xs font-mono font-bold text-white w-9">{speed.toFixed(2)}x</span>
          </div>

          <button
            onClick={() => setShowSkeleton((s) => !s)}
            className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              showSkeleton
                ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                : 'bg-slate-900 border-slate-700 text-slate-400'
            }`}
          >
            <Bone className="w-3.5 h-3.5" />
            <span>Esqueleto</span>
          </button>

          {activeLocker.pickaxe && (
            <button
              onClick={() => triggerPickaxeSwing(editingSlot)}
              disabled={swingLoading}
              className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-lg cursor-pointer"
              title="Reproducir animación oficial de golpe de pico y su sonido original de Fortnite"
            >
              <Hammer className="w-3.5 h-3.5" />
              <span>{swingLoading ? 'Cargando golpe...' : 'Picar'}</span>
            </button>
          )}

          {activeLocker.sidekick && (
            <>
              <button
                onClick={() => triggerSidekickEmote(editingSlot)}
                className="px-3 py-2 rounded-xl bg-gradient-to-r from-violet-500 to-pink-500 hover:from-violet-400 hover:to-pink-400 text-white font-black text-xs flex items-center gap-1.5 shadow-lg cursor-pointer"
                title="Hacer el gesto de compañero oficial con su audio original de Fortnite"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Gesto compañero</span>
              </button>
              <button
                onClick={() => triggerSidekickVoice(editingSlot)}
                className="px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/50 text-emerald-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                title="Reproducir una frase o sonido original de esta mascota desde los archivos del juego"
              >
                <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                <span>{sidekickVoiceLabel ?? 'Voz mascota'}</span>
              </button>
            </>
          )}

          {studioAudioTracks.length > 0 && (
            <div className="flex items-center gap-2 bg-slate-900 border border-emerald-500/35 rounded-xl px-2.5 py-1.5">
              <button
                onClick={() => setStudioMuted((m) => !m)}
                className="text-slate-200 hover:text-white cursor-pointer"
                title={studioMuted ? 'Activar audio del baile' : 'Silenciar audio'}
              >
                {studioMuted ? (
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
                value={studioMuted ? 0 : studioVolume}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  setStudioVolume(v);
                  if (v > 0 && studioMuted) setStudioMuted(false);
                }}
                className="w-16 accent-emerald-400 cursor-pointer"
                title="Volumen del audio original del baile"
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-xl p-1" title="Fondo del escenario 3D">
            <Palette className="w-3.5 h-3.5 text-slate-400 ml-1" />
            {(
              [
                { id: 'dark', label: 'Oscuro' },
                { id: 'neon', label: 'Neón' },
                { id: 'light', label: 'Claro' },
                { id: 'transparent', label: 'α' },
              ] as const
            ).map((bg) => (
              <button
                key={bg.id}
                onClick={() => setBackdropTheme(bg.id)}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                  backdropTheme === bg.id
                    ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {bg.label}
              </button>
            ))}
          </div>

          <button
            onClick={() => handleCaptureStudioPng(false)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Capturar imagen PNG en alta resolución"
          >
            <Camera className="w-3.5 h-3.5 text-cyan-400" />
            <span>PNG</span>
          </button>

          <button
            onClick={() => handleCaptureStudioPng(true)}
            className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Capturar PNG 4K/HD con fondo transparente (sin pedestal)"
          >
            <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
            <span>PNG α</span>
          </button>

          <button
            onClick={handleToggleStudioRecording}
            disabled={savingVideo}
            className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              recording
                ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white animate-pulse'
                : 'bg-slate-900 hover:bg-slate-800 border-rose-500/40 text-rose-200'
            }`}
            title="Grabar vídeo WebM/MP4 a 60 FPS con audio original sincronizado"
          >
            {recording ? (
              <Square className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Video className="w-3.5 h-3.5 text-rose-400" />
            )}
            <span>
              {savingVideo
                ? 'Exportando...'
                : recording
                  ? `REC ${String(Math.floor(recordingSec / 60)).padStart(2, '0')}:${String(recordingSec % 60).padStart(2, '0')}`
                  : 'Grabar MP4/WebM'}
            </span>
          </button>

          <button
            onClick={() => setCompareMode((c) => !c)}
            className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              compareMode
                ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            <span>{compareMode ? 'A vs B' : 'Comparar'}</span>
          </button>

          <button
            onClick={handleSavePreset}
            className="px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            <span>Guardar taquilla</span>
          </button>
        </div>
      </div>

      {/* Main Studio Grid */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3.5 min-h-0">
        {/* Left: Independent Selectors */}
        <div className="lg:col-span-4 flex flex-col gap-3 min-h-0 overflow-y-auto pr-1">
          {compareMode && (
            <div className="rounded-xl bg-slate-900/90 border border-amber-500/30 p-2 flex items-center gap-2">
              <span className="text-[11px] font-semibold text-amber-200 px-2">Editando:</span>
              <button
                onClick={() => setEditingSlot('A')}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  editingSlot === 'A' ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-300'
                }`}
              >
                Combinación A
              </button>
              <button
                onClick={() => setEditingSlot('B')}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  editingSlot === 'B' ? 'bg-violet-500 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                Combinación B
              </button>
            </div>
          )}

          {/* FULL 3D LOCKER COMBO SLOT STRIP & TABS */}
          <div className="rounded-2xl gaming-panel p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-black uppercase tracking-wider text-cyan-300">
                Constructor de Taquilla Completa 3D
              </h3>
              <div className="flex items-center gap-1.5 text-[10px]">
                <label className="flex items-center gap-1 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showPickaxe}
                    onChange={(e) => setShowPickaxe(e.target.checked)}
                    className="accent-amber-400"
                  />
                  <span>Pico</span>
                </label>
                <label className="flex items-center gap-1 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showGlider}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShowGlider(next);
                      if (next) {
                        clearEmoteSlot(editingSlot);
                        const gl = activeLocker.glider?.cosmetic;
                        if (gl) {
                          void playCosmeticSfx(gl.id, ['open', 'loop'], false);
                        }
                      }
                    }}
                    className="accent-cyan-400"
                  />
                  <span>Ala delta</span>
                </label>
              </div>
            </div>

            {/* 6 Locker Tabs */}
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'skin', label: 'Skin', icon: User, active: Boolean(activeSkin.cosmetic) },
                  {
                    id: 'backpack',
                    label: 'Mochila',
                    icon: Backpack,
                    active: Boolean(activeLocker.backpack || activeLocker.pending.backpack),
                  },
                  {
                    id: 'pickaxe',
                    label: 'Pico',
                    icon: Hammer,
                    active: Boolean(activeLocker.pickaxe || activeLocker.pending.pickaxe),
                  },
                  {
                    id: 'shoe',
                    label: 'Zapatillas',
                    icon: Footprints,
                    active: Boolean(activeLocker.shoe || activeLocker.pending.shoe),
                  },
                  {
                    id: 'glider',
                    label: 'Ala delta',
                    icon: Wind,
                    active: Boolean(activeLocker.glider || activeLocker.pending.glider),
                  },
                  {
                    id: 'sidekick',
                    label: 'Compañero',
                    icon: PawPrint,
                    active: Boolean(activeLocker.sidekick || activeLocker.pending.sidekick),
                  },
                  { id: 'emote', label: 'Baile', icon: Music, active: Boolean(activeEmote.cosmetic) },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => {
                      setActiveTab(tab.id);
                      setLockerQuery('');
                    }}
                    className={`relative px-2 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-cyan-500/25 border-cyan-400 text-white'
                        : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{tab.label}</span>
                    {tab.active && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Equipped Locker Accessories Quick Remove Chips */}
            {(activeLocker.backpack ||
              activeLocker.pickaxe ||
              activeLocker.shoe ||
              activeLocker.glider ||
              activeLocker.sidekick ||
              Object.keys(activeLocker.pending).length > 0) && (
              <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-800/80">
                {(
                  [
                    { key: 'backpack', label: 'Mochila', item: activeLocker.backpack?.cosmetic ?? activeLocker.pending.backpack, loading: Boolean(activeLocker.pending.backpack && !activeLocker.backpack) },
                    { key: 'pickaxe', label: 'Pico', item: activeLocker.pickaxe?.cosmetic ?? activeLocker.pending.pickaxe, loading: Boolean(activeLocker.pending.pickaxe && !activeLocker.pickaxe) },
                    { key: 'shoe', label: 'Zapas', item: activeLocker.shoe?.cosmetic ?? activeLocker.pending.shoe, loading: Boolean(activeLocker.pending.shoe && !activeLocker.shoe) },
                    { key: 'glider', label: 'Ala', item: activeLocker.glider?.cosmetic ?? activeLocker.pending.glider, loading: Boolean(activeLocker.pending.glider && !activeLocker.glider) },
                    { key: 'sidekick', label: 'Compañero', item: activeLocker.sidekick?.cosmetic ?? activeLocker.pending.sidekick, loading: Boolean(activeLocker.pending.sidekick && !activeLocker.sidekick) },
                  ] as const
                )
                  .filter((x) => x.item)
                  .map((slot) => (
                    <span
                      key={slot.key}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-700 text-[10px] text-slate-200"
                    >
                      <span className="text-cyan-400 font-bold">{slot.label}:</span>
                      <span className="truncate max-w-[110px]">
                        {slot.item!.name}
                        {slot.loading ? ' (3D...)' : ''}
                      </span>
                      <button
                        onClick={() => clearLockerSlot(editingSlot, slot.key)}
                        className="text-slate-400 hover:text-rose-400 cursor-pointer"
                        title={`Quitar ${slot.label}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
              </div>
            )}
          </div>

          {/* DYNAMIC LOCKER SLOT PICKER (Backpack / Pickaxe / Shoe / Glider) */}
          {activeTab !== 'skin' && activeTab !== 'emote' && (
            <div className="rounded-2xl gaming-panel p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                  Equipar{' '}
                  {activeTab === 'backpack'
                    ? 'Mochila 3D'
                    : activeTab === 'pickaxe'
                      ? 'Pico 3D'
                      : activeTab === 'shoe'
                        ? 'Zapatillas / Calzado 3D'
                        : activeTab === 'sidekick'
                          ? 'Compañero / Sidekick 3D'
                          : 'Ala delta 3D'}
                </h3>
                {activeLocker[activeTab] && (
                  <button
                    onClick={() => clearLockerSlot(editingSlot, activeTab)}
                    className="text-[11px] px-2 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-200 hover:bg-rose-500/30 cursor-pointer"
                  >
                    Desequipar
                  </button>
                )}
              </div>

              {activeTab === 'pickaxe' && activeLocker.pickaxe && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    onClick={() => triggerPickaxeSwing(editingSlot)}
                    disabled={swingLoading}
                    className="flex-1 py-1.5 px-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Hammer className="w-3.5 h-3.5" />
                    <span>{swingLoading ? 'Cargando golpe...' : 'Picar (Animación + Sonido)'}</span>
                  </button>
                  {activeSkin.mode === 'loaded_asset' && (
                    <button
                      onClick={() => clearSkinSlot(editingSlot)}
                      className="py-1.5 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                      title="Ocultar la skin para inspeccionar y picar solo con el pico 3D"
                    >
                      Ver solo pico
                    </button>
                  )}
                </div>
              )}

              {activeTab === 'sidekick' && activeLocker.sidekick && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      onClick={() => triggerSidekickEmote(editingSlot)}
                      className="flex-1 py-1.5 px-2.5 rounded-xl bg-gradient-to-r from-violet-500 to-pink-500 hover:from-violet-400 hover:to-pink-400 text-white font-black text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Gesto de compañero</span>
                    </button>
                    <button
                      onClick={() => triggerSidekickVoice(editingSlot)}
                      className="flex-1 py-1.5 px-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/50 text-emerald-200 font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                      <span>{sidekickVoiceLabel ?? 'Voz / Sonido'}</span>
                    </button>
                  </div>
                  {(() => {
                    const available = ['LobbyIdle', 'Interact', 'ReactHappy', 'ActionExtra'].filter(
                      (name) =>
                        activeLocker.sidekick?.asset.animations.some((c) => c.name === name)
                    );
                    if (available.length <= 1) return null;
                    return (
                      <div className="flex items-center gap-1 flex-wrap">
                        {available.map((clipName) => {
                          const label =
                            clipName === 'LobbyIdle'
                              ? 'Espera'
                              : clipName === 'Interact'
                                ? 'Saludo'
                                : clipName === 'ReactHappy'
                                  ? 'Feliz'
                                  : 'Acción';
                          return (
                            <button
                              key={clipName}
                              onClick={() => triggerSidekickClip(editingSlot, clipName)}
                              className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-violet-500/30 text-violet-200 hover:text-white text-[10px] font-bold cursor-pointer"
                              title={`Reproducir animación real "${label}" de la mascota`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              )}

              {activeTab === 'glider' && activeLocker.glider && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    onClick={() => {
                      clearEmoteSlot(editingSlot);
                      setShowGlider(true);
                      void playCosmeticSfx(activeLocker.glider!.cosmetic.id, ['open', 'loop'], false);
                    }}
                    className="flex-1 py-1.5 px-2.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-200 font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Sonido despliegue</span>
                  </button>
                  {activeSkin.mode === 'loaded_asset' && (
                    <button
                      onClick={() => clearSkinSlot(editingSlot)}
                      className="py-1.5 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                    >
                      Ver solo ala delta
                    </button>
                  )}
                </div>
              )}

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={lockerQuery}
                  onChange={(e) => setLockerQuery(e.target.value)}
                  placeholder="Buscar por nombre real o ID..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-400"
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5 max-h-64 overflow-y-auto pr-1">
                {lockerItemsList.map((it) => {
                  const isEquipped = activeLocker[activeTab]?.cosmetic.id === it.id;
                  return (
                    <button
                      key={it.id}
                      onClick={() => applyLockerItemToSlot(editingSlot, activeTab, it)}
                      className={`relative p-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                        isEquipped
                          ? 'bg-emerald-500/20 border-emerald-400'
                          : 'bg-slate-950/70 border-slate-800 hover:border-emerald-400/60'
                      }`}
                    >
                      <div className="h-14 flex items-center justify-center">
                        {it.smallIconUrl || it.iconUrl ? (
                          <img
                            src={it.smallIconUrl || it.iconUrl || ''}
                            alt={it.name}
                            loading="lazy"
                            className="h-full object-contain"
                          />
                        ) : null}
                      </div>
                      <div className="text-[10px] font-semibold text-slate-200 truncate mt-1">
                        {it.name}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 1. SKIN SELECTOR */}
          {activeTab === 'skin' && (
          <div className="rounded-2xl gaming-panel p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                1. Skin 3D (conserva el baile)
              </h3>
              <div className="flex items-center gap-1.5">
                {activeSkin.mode === 'loaded_asset' && (
                  <button
                    onClick={() => clearSkinSlot(editingSlot)}
                    className="text-[11px] px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-semibold cursor-pointer"
                    title="Quitar skin para ver picos, mochilas o alas delta solos"
                  >
                    Quitar skin
                  </button>
                )}
                <button
                  onClick={handleLoadSkinFile}
                  className="text-[11px] px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>Importar GLB/FBX</span>
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={skinQuery}
                onChange={(e) => setSkinQuery(e.target.value)}
                placeholder="Buscar skin por nombre real..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-cyan-400"
              />
            </div>

            {localSkinAssets.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-emerald-300 font-bold">
                  Modelos 3D reales en tu biblioteca ({localSkinAssets.length})
                </div>
                <div className="flex flex-wrap gap-1">
                  {localSkinAssets.map((la) => (
                    <button
                      key={la.id}
                      onClick={async () => {
                        try {
                          const parsed = await load3DAssetFromLocalPath(la.filePath);
                          setSlotSkin(editingSlot, {
                            mode: 'loaded_asset',
                            resourceState:
                              la.resourceSource === 'original_authorized'
                                ? 'original_available'
                                : 'imported_available',
                            cosmetic: null,
                            loadedAsset: parsed,
                            label: `${la.displayName} (${la.licenseName})`,
                          });
                        } catch (err) {
                          onNotify('Error cargando modelo', String(err), 'error');
                        }
                      }}
                      className="px-2 py-1 rounded-lg bg-emerald-950/50 hover:bg-emerald-500/25 border border-emerald-500/35 text-[10px] font-semibold text-emerald-200 cursor-pointer truncate max-w-full"
                    >
                      {la.displayName}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5 max-h-40 overflow-y-auto pr-1">
              {skinsList.map((s) => {
                const isSelected = activeSkin.cosmetic?.id === s.id;
                return (
                  <button
                    key={s.id}
                    onClick={() => applyCatalogSkinToSlot(editingSlot, s)}
                    className={`relative p-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-cyan-500/20 border-cyan-400'
                        : 'bg-slate-950/70 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    {s.localAssetPath && (
                      <span className="absolute top-1 right-1 px-1 rounded bg-cyan-500 text-slate-950 text-[9px] font-black">
                        3D
                      </span>
                    )}
                    <div className="h-14 flex items-center justify-center">
                      {s.smallIconUrl || s.iconUrl ? (
                        <img
                          src={s.smallIconUrl || s.iconUrl || ''}
                          alt={s.name}
                          loading="lazy"
                          className="h-full object-contain"
                        />
                      ) : null}
                    </div>
                    <div className="text-[10px] font-semibold text-slate-200 truncate mt-1">
                      {s.name}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Skin Variants / Phases Picker */}
            {activeSkin.cosmetic && availableSkinVariants.length > 0 && (
              <div className="pt-2 border-t border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10px] uppercase tracking-wider text-cyan-300 font-bold flex items-center gap-1">
                    <Layers className="w-3 h-3" />
                    <span>Estilos de {activeSkin.cosmetic.name}</span>
                  </div>
                  {Object.keys(editingSlot === 'A' ? skinVariantsA : skinVariantsB).length > 0 && (
                    <button
                      onClick={() => {
                        if (editingSlot === 'A') setSkinVariantsA({});
                        else setSkinVariantsB({});
                        if (activeSkin.cosmetic) {
                          applyCatalogSkinToSlot(editingSlot, activeSkin.cosmetic, []);
                        }
                      }}
                      className="text-[10px] text-slate-400 hover:text-cyan-300 cursor-pointer"
                    >
                      Restablecer base
                    </button>
                  )}
                </div>
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {availableSkinVariants.map((v, idx) => {
                    const currentMap = editingSlot === 'A' ? skinVariantsA : skinVariantsB;
                    const activeTag = currentMap[v.channel];
                    return (
                      <div key={`${v.channel}-${idx}`} className="space-y-1">
                        <div className="text-[10px] text-slate-400 font-semibold">
                          {v.type || v.channel}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {v.options.map((opt) => {
                            const selected = activeTag === opt.tag;
                            return (
                              <button
                                key={opt.tag}
                                onClick={() => {
                                  const nextMap = { ...currentMap };
                                  if (selected) delete nextMap[v.channel];
                                  else nextMap[v.channel] = opt.tag;
                                  if (editingSlot === 'A') setSkinVariantsA(nextMap);
                                  else setSkinVariantsB(nextMap);
                                  if (activeSkin.cosmetic) {
                                    applyCatalogSkinToSlot(
                                      editingSlot,
                                      activeSkin.cosmetic,
                                      Object.entries(nextMap).map(([ch, tg]) => `${ch.split('.').pop() || ch}:${tg}`)
                                    );
                                  }
                                }}
                                className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] cursor-pointer ${
                                  selected
                                    ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100 font-bold'
                                    : 'bg-slate-950/70 border-slate-700 text-slate-300 hover:border-slate-500'
                                }`}
                              >
                                {opt.image && (
                                  <img
                                    src={opt.image}
                                    alt={opt.name || opt.tag}
                                    className="w-3.5 h-3.5 rounded object-cover"
                                  />
                                )}
                                <span>{opt.name || opt.tag}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

          </div>
          )}

          {/* 2. EMOTE SELECTOR */}
          {activeTab === 'emote' && (
          <div className="rounded-2xl gaming-panel p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-violet-300">
                2. Baile 3D (conserva la skin)
              </h3>
              <div className="flex items-center gap-1.5">
                {activeEmote.mode === 'loaded_asset' && (
                  <button
                    onClick={() => clearEmoteSlot(editingSlot)}
                    className="text-[11px] px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-semibold cursor-pointer"
                  >
                    Quitar baile
                  </button>
                )}
                <button
                  onClick={handleLoadEmoteFile}
                  className="text-[11px] px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/35 border border-violet-400/40 text-violet-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>Importar GLB/FBX</span>
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={emoteQuery}
                onChange={(e) => setEmoteQuery(e.target.value)}
                placeholder="Buscar baile en catálogo..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-violet-400"
              />
            </div>

            {localEmoteAssets.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-violet-300 font-bold">
                  Animaciones reales en tu biblioteca ({localEmoteAssets.length})
                </div>
                <div className="flex flex-wrap gap-1">
                  {localEmoteAssets.map((la) => (
                    <button
                      key={la.id}
                      onClick={async () => {
                        try {
                          const parsed = await load3DAssetFromLocalPath(la.filePath);
                          const clip =
                            (la.clipName &&
                              parsed.animations.find((c) => c.name === la.clipName)) ||
                            parsed.animations[0];
                          if (!clip) {
                            onNotify('Sin animación', 'Este archivo no contiene clips.', 'warning');
                            return;
                          }
                          setShowGlider(false);
                          if (sfxAudioRef.current) sfxAudioRef.current.pause();
                          setSlotEmote(editingSlot, {
                            mode: 'loaded_asset',
                            resourceState:
                              la.resourceSource === 'original_authorized'
                                ? 'original_available'
                                : 'imported_available',
                            cosmetic: null,
                            clip,
                            emoteAsset: parsed,
                            label: `${la.displayName} (${la.licenseName})`,
                          });
                        } catch (err) {
                          onNotify('Error cargando baile', String(err), 'error');
                        }
                      }}
                      className="px-2 py-1 rounded-lg bg-violet-950/50 hover:bg-violet-500/25 border border-violet-500/35 text-[10px] font-semibold text-violet-200 cursor-pointer truncate max-w-full"
                    >
                      {la.displayName}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5 max-h-52 overflow-y-auto pr-1">
              {emotesList.map((em) => (
                <button
                  key={em.id}
                  onClick={() => applyCatalogEmoteToSlot(editingSlot, em)}
                  className="relative p-1.5 rounded-xl border bg-slate-950/70 border-slate-800 hover:border-violet-400/60 text-left cursor-pointer"
                >
                  {em.localAssetPath && (
                    <span className="absolute top-1 right-1 px-1 rounded bg-violet-500 text-white text-[9px] font-black">
                      ANIM
                    </span>
                  )}
                  <div className="h-12 flex items-center justify-center">
                    {em.smallIconUrl || em.iconUrl ? (
                      <img
                        src={em.smallIconUrl || em.iconUrl || ''}
                        alt={em.name}
                        loading="lazy"
                        className="h-full object-contain"
                      />
                    ) : null}
                  </div>
                  <div className="text-[10px] font-semibold text-slate-200 truncate mt-1">
                    {em.name}
                  </div>
                </button>
              ))}
            </div>
          </div>
          )}

          {presets.length > 0 && (
            <div className="rounded-2xl gaming-panel p-3.5 space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Taquillas guardadas ({presets.length})
              </h3>
              <div className="space-y-1.5 max-h-32 overflow-y-auto">
                {presets.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800 text-xs"
                  >
                    <button
                      onClick={async () => {
                        setSpeed(p.speed || 1.0);
                        const presetTags = p.variantTag
                          ? p.variantTag.split(',').map((s) => s.trim()).filter(Boolean)
                          : undefined;
                        if (p.skinId) {
                          const s = await tauriApi.getCosmeticById(p.skinId);
                          if (s) await applyCatalogSkinToSlot(editingSlot, s, presetTags);
                        }
                        if (p.emoteId) {
                          const e = await tauriApi.getCosmeticById(p.emoteId);
                          if (e) await applyCatalogEmoteToSlot(editingSlot, e);
                        }
                        if (p.backpackId) {
                          const b = await tauriApi.getCosmeticById(p.backpackId);
                          if (b) await applyLockerItemToSlot(editingSlot, 'backpack', b);
                        } else {
                          clearLockerSlot(editingSlot, 'backpack');
                        }
                        if (p.pickaxeId) {
                          const pk = await tauriApi.getCosmeticById(p.pickaxeId);
                          if (pk) await applyLockerItemToSlot(editingSlot, 'pickaxe', pk);
                        } else {
                          clearLockerSlot(editingSlot, 'pickaxe');
                        }
                        if (p.shoeId) {
                          const sh = await tauriApi.getCosmeticById(p.shoeId);
                          if (sh) await applyLockerItemToSlot(editingSlot, 'shoe', sh);
                        } else {
                          clearLockerSlot(editingSlot, 'shoe');
                        }
                        if (p.gliderId) {
                          const gl = await tauriApi.getCosmeticById(p.gliderId);
                          if (gl) await applyLockerItemToSlot(editingSlot, 'glider', gl);
                        } else {
                          clearLockerSlot(editingSlot, 'glider');
                        }
                      }}
                      className="text-left flex-1 truncate text-slate-200 hover:text-cyan-300 cursor-pointer"
                    >
                      <span className="font-semibold">{p.skinName}</span>
                      <span className="text-slate-500"> + </span>
                      <span className="text-violet-300">{p.emoteName}</span>
                      {(p.backpackName || p.pickaxeName || p.shoeName || p.gliderName) && (
                        <span className="text-[10px] text-emerald-300 ml-1">
                          [{[p.backpackName, p.pickaxeName, p.shoeName, p.gliderName].filter(Boolean).join(' · ')}]
                        </span>
                      )}
                    </button>
                    <button
                      onClick={async () => {
                        await tauriApi.deleteStudioPreset(p.id);
                        reloadPresets();
                      }}
                      className="text-slate-500 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Single or Side-by-Side 3D Viewports */}
        <div className="lg:col-span-8 flex flex-col gap-3 min-h-0">
          <div
            className={`flex-1 grid gap-3 min-h-[380px] ${
              compareMode ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            <StudioViewer3D
              title={compareMode ? 'Combinación A' : undefined}
              skinSource={skinA}
              emoteSource={emoteA}
              lockerSources={lockerSourcesA}
              pickaxeSwing={pickaxeSwingA}
              sidekickEmoteNonce={sidekickEmoteNonceA}
              sidekickAnimRequest={sidekickAnimReqA}
              preferredStandaloneSlot={
                activeTab !== 'skin' && activeTab !== 'emote' ? activeTab : null
              }
              backdropTheme={backdropTheme}
              isPlaying={isPlaying}
              loop={loop}
              speed={speed}
              restartNonce={restartNonce}
              showSkeleton={showSkeleton}
              captureHandleRef={captureHandleARef}
              onReportChange={setReportA}
            />

            {compareMode && (
              <StudioViewer3D
                title="Combinación B"
                skinSource={skinB}
                emoteSource={emoteB}
                lockerSources={lockerSourcesB}
                pickaxeSwing={pickaxeSwingB}
                sidekickEmoteNonce={sidekickEmoteNonceB}
                sidekickAnimRequest={sidekickAnimReqB}
                preferredStandaloneSlot={
                  activeTab !== 'skin' && activeTab !== 'emote' ? activeTab : null
                }
                backdropTheme={backdropTheme}
                isPlaying={isPlaying}
                loop={loop}
                speed={speed}
                restartNonce={restartNonce}
                showSkeleton={showSkeleton}
                captureHandleRef={captureHandleBRef}
                onReportChange={setReportB}
              />
            )}
          </div>

          {activeReport && (
            <div
              className={`rounded-2xl p-3.5 border text-xs shrink-0 ${
                activeReport.compatible
                  ? 'gaming-panel border-emerald-500/30'
                  : 'bg-rose-950/50 border-rose-500/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 font-bold">
                  {activeReport.compatible ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-400" />
                  )}
                  <span className="text-white">
                    Diagnóstico de Esqueletos y Retargeting {compareMode ? `(Combo ${editingSlot})` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">
                    Baile: {activeReport.sourceProfile}
                  </span>
                  <span className="text-slate-500">→</span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">
                    Skin: {activeReport.targetProfile}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-bold ${
                      activeReport.compatible
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {activeReport.compatibilityScore}% ({activeReport.retargetedTracks}/
                    {activeReport.totalSourceTracks} pistas)
                  </span>
                </div>
              </div>
              <p className="text-slate-300 mt-1.5">{activeReport.reason}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
