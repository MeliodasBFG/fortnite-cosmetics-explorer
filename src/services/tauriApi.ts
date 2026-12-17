import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import type {
  AppSettings,
  AppUpdateInfo,
  AppUpdateProgressEvent,
  BinaryExportResult,
  BuildDiffResult,
  BuildSnapshotSummary,
  ContentStatusSnapshot,
  CosmeticItem,
  CosmeticVariant,
  CycleOutcome,
  DashboardStats,
  KeyValidationReport,
  ExportWorkerStatus,
  ExternalCandidate,
  ExternalSearchResult,
  FilterFacets,
  FortniteInstallation,
  IndexedFileInfo,
  LocalAsset3D,
  ModelExportProgressEvent,
  PatchHighlightsResult,
  PipelineStatus,
  ResolvedAudioResult,
  ResolvedModelResult,
  ResourceLibraryAudit,
  ScanProgressEvent,
  ScanResult,
  SearchCosmeticsParams,
  SearchCosmeticsResult,
  StarterExperienceResult,
  StorageInfo,
  StudioPreset,
  UpdateCheckResult,
} from '../types/cosmetics';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const audioBlobUrlCache = new Map<string, string>();

export const tauriApi = {
  detectFortniteInstallation: (): Promise<FortniteInstallation> =>
    invoke('detect_fortnite_installation'),

  setManualFortniteFolder: (folderPath: string): Promise<FortniteInstallation> =>
    invoke('set_manual_fortnite_folder', { folderPath }),

  clearManualFortniteFolder: (): Promise<FortniteInstallation> =>
    invoke('clear_manual_fortnite_folder'),

  checkForUpdates: (): Promise<UpdateCheckResult> => invoke('check_for_updates'),

  startSmartScan: (syncApi = true, triggerType = 'manual'): Promise<ScanResult> =>
    invoke('start_smart_scan', { syncApi, triggerType }),

  cancelActiveScan: (): Promise<boolean> => invoke('cancel_active_scan'),

  isScanRunning: (): Promise<boolean> => invoke('is_scan_running'),

  syncCosmeticsApi: (): Promise<ScanResult> => invoke('sync_cosmetics_api'),

  searchCosmetics: (params: SearchCosmeticsParams): Promise<SearchCosmeticsResult> =>
    invoke('search_cosmetics', { params }),

  getCosmeticById: (id: string): Promise<CosmeticItem | null> =>
    invoke('get_cosmetic_by_id', { id }),

  toggleFavorite: (cosmeticId: string): Promise<boolean> =>
    invoke('toggle_favorite', { cosmeticId }),

  getDashboardStats: (): Promise<DashboardStats> => invoke('get_dashboard_stats'),

  getScanHistory: (limit = 25): Promise<ScanResult[]> =>
    invoke('get_scan_history', { limit }),

  getIndexedFiles: (limit = 100): Promise<IndexedFileInfo[]> =>
    invoke('get_indexed_files', { limit }),

  getSettings: (): Promise<AppSettings> => invoke('get_settings'),

  saveSettings: (settings: AppSettings): Promise<AppSettings> =>
    invoke('save_settings', { settings }),

  registerLocal3DAsset: (
    filePath: string,
    assetKind: 'skin_model' | 'emote_animation' | 'prop_model',
    linkedCosmeticId?: string | null,
    displayName?: string | null,
    options?: {
      resourceSource?: 'original_authorized' | 'imported_user' | 'demo_sandbox';
      skeletonProfile?: string;
      textures?: string[];
      animationClipsCount?: number;
      meshCount?: number;
      clipName?: string | null;
    }
  ): Promise<LocalAsset3D> =>
    invoke('register_local_3d_asset', {
      filePath,
      assetKind,
      linkedCosmeticId: linkedCosmeticId ?? null,
      displayName: displayName ?? null,
      resourceSource: options?.resourceSource ?? 'imported_user',
      skeletonProfile: options?.skeletonProfile ?? null,
      textures: options?.textures ?? null,
      animationClipsCount: options?.animationClipsCount ?? null,
      meshCount: options?.meshCount ?? null,
      clipName: options?.clipName ?? null,
    }),

  updateLocal3DAssetInspection: (
    filePath: string,
    skeletonProfile: string,
    textures: string[],
    animationClipsCount: number,
    meshCount: number,
    clipName?: string | null
  ): Promise<LocalAsset3D | null> =>
    invoke('update_local_3d_asset_inspection', {
      filePath,
      skeletonProfile,
      textures,
      animationClipsCount,
      meshCount,
      clipName: clipName ?? null,
    }),

  linkLocal3DAssetToCosmetic: (
    assetId: string,
    cosmeticId?: string | null,
    resourceSource?: 'original_authorized' | 'imported_user' | 'demo_sandbox' | null
  ): Promise<LocalAsset3D> =>
    invoke('link_local_3d_asset_to_cosmetic', {
      assetId,
      cosmeticId: cosmeticId ?? null,
      resourceSource: resourceSource ?? null,
    }),

  getLocal3DAssetForCosmetic: (
    cosmeticId: string,
    assetKind?: 'skin_model' | 'emote_animation' | 'prop_model' | null
  ): Promise<LocalAsset3D | null> =>
    invoke('get_local_3d_asset_for_cosmetic', {
      cosmeticId,
      assetKind: assetKind ?? null,
    }),

  validateLocal3DLibrary: (): Promise<ResourceLibraryAudit> =>
    invoke('validate_local_3d_library'),

  listLocal3DAssets: (assetKind?: string): Promise<LocalAsset3D[]> =>
    invoke('list_local_3d_assets', { assetKind: assetKind ?? null }),

  removeLocal3DAsset: (id: string): Promise<void> =>
    invoke('remove_local_3d_asset', { id }),

  readLocalFileBase64: (filePath: string): Promise<string> =>
    invoke('read_local_file_base64', { filePath }),

  readLocalModelBytes: (filePath: string): Promise<ArrayBuffer> =>
    invoke('read_local_model_bytes', { filePath }),

  readLocalCompanionFileBase64: (
    baseModelPath: string,
    relativeUri: string
  ): Promise<string> =>
    invoke('read_local_companion_file_base64', { baseModelPath, relativeUri }),

  searchExternalResources: (cosmeticId: string): Promise<ExternalSearchResult> =>
    invoke('search_external_resources', { cosmeticId }),

  listExternalCandidates: (
    cosmeticId?: string | null,
    statusFilter?: string | null,
    limit = 80
  ): Promise<ExternalCandidate[]> =>
    invoke('list_external_candidates', {
      cosmeticId: cosmeticId ?? null,
      statusFilter: statusFilter ?? null,
      limit,
    }),

  approveExternalCandidate: (
    candidateId: string
  ): Promise<[ExternalCandidate, LocalAsset3D | null]> =>
    invoke('approve_external_candidate', { candidateId }),

  rejectExternalCandidate: (candidateId: string): Promise<void> =>
    invoke('reject_external_candidate', { candidateId }),

  installStarterVerifiedExperience: (): Promise<StarterExperienceResult> =>
    invoke('install_starter_verified_experience'),

  runAutoDiscoveryNewCosmetics: (maxItems = 6): Promise<number> =>
    invoke('run_auto_discovery_new_cosmetics', { maxItems }),

  saveStudioPreset: (preset: StudioPreset): Promise<StudioPreset> =>
    invoke('save_studio_preset', { preset }),

  listStudioPresets: (): Promise<StudioPreset[]> => invoke('list_studio_presets'),

  deleteStudioPreset: (id: string): Promise<void> =>
    invoke('delete_studio_preset', { id }),

  getStorageInfo: (): Promise<StorageInfo> => invoke('get_storage_info'),

  getPipelineStatus: (): Promise<PipelineStatus> => invoke('get_pipeline_status'),

  triggerPipelineResolve: (force = true): Promise<CycleOutcome> =>
    invoke('trigger_pipeline_resolve', { force }),

  applyManualAesKey: (mainKey: string): Promise<PipelineStatus> =>
    invoke('apply_manual_aes_key', { mainKey }),

  validateAesKeyDiagnostics: (
    mainKey?: string | null,
    keyBuild?: string | null
  ): Promise<KeyValidationReport> =>
    invoke('validate_aes_key_diagnostics', {
      mainKey: mainKey ?? null,
      keyBuild: keyBuild ?? null,
    }),

  getContentStatus: (
    buildOverride?: string | null,
    cacheWarnLimitMb?: number | null
  ): Promise<ContentStatusSnapshot> =>
    invoke('get_content_status', {
      buildOverride: buildOverride ?? null,
      cacheWarnLimitMb: cacheWarnLimitMb ?? null,
    }),

  retryContentPak: (
    pakName?: string | null,
    fetchRemoteDynamicKeys = true,
    buildOverride?: string | null,
    cacheWarnLimitMb?: number | null
  ): Promise<ContentStatusSnapshot> =>
    invoke('retry_content_pak', {
      pakName: pakName ?? null,
      fetchRemoteDynamicKeys,
      buildOverride: buildOverride ?? null,
      cacheWarnLimitMb: cacheWarnLimitMb ?? null,
    }),

  clearBuildCacheManual: (
    build?: string | null,
    cacheWarnLimitMb?: number | null
  ): Promise<ContentStatusSnapshot> =>
    invoke('clear_build_cache_manual', {
      build: build ?? null,
      cacheWarnLimitMb: cacheWarnLimitMb ?? null,
    }),

  resolveCosmetic3DModel: (
    cosmeticId: string,
    queueIfMissing = true,
    variantTags?: string[]
  ): Promise<ResolvedModelResult> =>
    invoke('resolve_cosmetic_3d_model', {
      cosmeticId,
      queueIfMissing,
      variantTags: variantTags && variantTags.length > 0 ? variantTags : null,
    }),

  getCosmeticVariants: (cosmeticId: string): Promise<CosmeticVariant[]> =>
    invoke('get_cosmetic_variants', { cosmeticId }),

  resolveCosmeticAudio: (cosmeticId: string): Promise<ResolvedAudioResult> =>
    invoke('resolve_cosmetic_audio', { cosmeticId }),

  readLocalAudioBlobUrl: async (filePath: string, format = 'wav'): Promise<string> => {
    const cached = audioBlobUrlCache.get(filePath);
    if (cached) return cached;
    const raw = await invoke<ArrayBuffer>('read_local_audio_bytes', { filePath });
    const mime =
      format === 'ogg' ? 'audio/ogg' : format === 'mp3' ? 'audio/mpeg' : 'audio/wav';
    const blob = new Blob([raw], { type: mime });
    const url = URL.createObjectURL(blob);
    // Keep cache bounded so memory stays tidy over long sessions
    if (audioBlobUrlCache.size >= 40) {
      const oldestKey = audioBlobUrlCache.keys().next().value;
      if (oldestKey) {
        const oldUrl = audioBlobUrlCache.get(oldestKey);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        audioBlobUrlCache.delete(oldestKey);
      }
    }
    audioBlobUrlCache.set(filePath, url);
    return url;
  },

  getModelExportStatus: (): Promise<ExportWorkerStatus> =>
    invoke('get_model_export_status'),

  getFilterFacets: (): Promise<FilterFacets> => invoke('get_filter_facets'),

  listBuildSnapshots: (): Promise<BuildSnapshotSummary[]> =>
    invoke('list_build_snapshots'),

  captureCurrentBuildSnapshot: (buildLabel?: string | null): Promise<BuildSnapshotSummary> =>
    invoke('capture_current_build_snapshot', { buildLabel: buildLabel ?? null }),

  compareBuildSnapshots: (
    fromBuild: string,
    toBuild: string,
    limit = 150
  ): Promise<BuildDiffResult> =>
    invoke('compare_build_snapshots', { fromBuild, toBuild, limit }),

  getCurrentPatchHighlights: (
    categoryFilter?: string | null,
    limit = 120
  ): Promise<PatchHighlightsResult> =>
    invoke('get_current_patch_highlights', {
      categoryFilter: categoryFilter ?? null,
      limit,
    }),

  saveBinaryExportFile: (
    filePath: string,
    dataBase64: string,
    transcodeToMp4 = false
  ): Promise<BinaryExportResult> =>
    invoke('save_binary_export_file', {
      filePath,
      dataBase64,
      transcodeToMp4,
    }),

  pickExportSavePath: async (
    defaultName: string,
    kind: 'png' | 'video'
  ): Promise<string | null> => {
    const selected = await save({
      title: kind === 'png' ? 'Guardar captura PNG 3D' : 'Guardar grabación 3D (WebM / MP4)',
      defaultPath: defaultName,
      filters:
        kind === 'png'
          ? [{ name: 'Imagen PNG (Alta resolución)', extensions: ['png'] }]
          : [
              { name: 'Vídeo MP4 (H.264)', extensions: ['mp4'] },
              { name: 'Vídeo WebM (VP9 + Audio)', extensions: ['webm'] },
            ],
    });
    return typeof selected === 'string' ? selected : null;
  },

  onModelExportProgress: (
    cb: (event: ModelExportProgressEvent) => void
  ): Promise<UnlistenFn> =>
    listen<ModelExportProgressEvent>('model-export-progress', (e) => cb(e.payload)),

  onPipelineWarning: (cb: (outcome: CycleOutcome) => void): Promise<UnlistenFn> =>
    listen<CycleOutcome>('pipeline-warning', (e) => cb(e.payload)),

  onPipelineResolved: (cb: (outcome: CycleOutcome) => void): Promise<UnlistenFn> =>
    listen<CycleOutcome>('pipeline-resolved', (e) => cb(e.payload)),

  onScanProgress: (cb: (event: ScanProgressEvent) => void): Promise<UnlistenFn> =>
    listen<ScanProgressEvent>('scan-progress', (e) => cb(e.payload)),

  onScanFinished: (cb: (result: ScanResult) => void): Promise<UnlistenFn> =>
    listen<ScanResult>('scan-finished', (e) => cb(e.payload)),

  onUpdateDetected: (cb: (result: ScanResult) => void): Promise<UnlistenFn> =>
    listen<ScanResult>('update-detected', (e) => cb(e.payload)),

  getGithubUpdateRepo: (): Promise<string> => invoke('get_github_update_repo'),

  setGithubUpdateRepo: (repo: string): Promise<string> =>
    invoke('set_github_update_repo', { repo }),

  checkAppGithubUpdate: (): Promise<AppUpdateInfo> =>
    invoke('check_app_github_update'),

  installAppGithubUpdate: (): Promise<string> =>
    invoke('install_app_github_update'),

  onAppUpdateAvailable: (cb: (info: AppUpdateInfo) => void): Promise<UnlistenFn> =>
    listen<AppUpdateInfo>('app-update-available', (e) => cb(e.payload)),

  onAppUpdateProgress: (cb: (event: AppUpdateProgressEvent) => void): Promise<UnlistenFn> =>
    listen<AppUpdateProgressEvent>('app-update-progress', (e) => cb(e.payload)),

  pickFolder: async (title: string): Promise<string | null> => {
    const selected = await open({
      directory: true,
      multiple: false,
      title,
    });
    return typeof selected === 'string' ? selected : null;
  },

  pick3DModelFile: async (title: string): Promise<string | null> => {
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      filters: [
        {
          name: 'Modelos y animaciones 3D estándar',
          extensions: ['glb', 'gltf', 'fbx'],
        },
      ],
    });
    return typeof selected === 'string' ? selected : null;
  },

  sendDesktopNotification: async (title: string, body: string): Promise<void> => {
    try {
      if (!isTauriRuntime()) return;
      let granted = await isPermissionGranted();
      if (!granted) {
        const perm = await requestPermission();
        granted = perm === 'granted';
      }
      if (granted) {
        sendNotification({ title, body });
      }
    } catch {
      // Silenciar si el sistema bloquea notificaciones nativas; se muestra toast in-app
    }
  },
};
