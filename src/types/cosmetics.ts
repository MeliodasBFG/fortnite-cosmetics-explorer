export type PakKeyStatus =
  | 'VALID'
  | 'KEY_MISSING'
  | 'KEY_MALFORMED'
  | 'KEY_STALE_BUILD'
  | 'KEY_WRONG'
  | 'DYNAMIC_KEY_MISSING'
  | 'DYNAMIC_KEY_WRONG'
  | 'PAK_NOT_ENCRYPTED'
  | 'PAK_CORRUPT';

export interface PakValidationEntry {
  pakName: string;
  pakPath: string;
  status: PakKeyStatus;
  guid: string;
  encryptedIndex: boolean;
  isWitness: boolean;
  message: string;
}

export interface KeyValidationReport {
  globalStatus: PakKeyStatus;
  globalMessage: string;
  localBuild: string | null;
  keyBuild: string | null;
  keyPrefix: string | null;
  witnessPak: string | null;
  validCount: number;
  unencryptedCount: number;
  failedCount: number;
  totalPaks: number;
  paks: PakValidationEntry[];
  textReport: string;
}

export type AppContentMode = 'OK' | 'DEGRADADO' | 'ERROR';

export interface PakResolutionOutcome {
  pakName: string;
  pakPath: string;
  guid: string;
  status: PakKeyStatus;
  keySource: string | null;
  canMount: boolean;
  isWitness: boolean;
  message: string;
}

export interface BuildCacheSummary {
  build: string;
  manifestValid: boolean;
  validationReason: string | null;
  keyHashShort: string | null;
  updatedAt: string | null;
  okAssets: number;
  failedAssets: number;
  totalSizeBytes: number;
  pakGuids: string[];
  exceedsWarnLimit: boolean;
}

export interface ContentStatusSnapshot {
  mode: AppContentMode;
  reason: string;
  selectedBuild: string | null;
  localBuild: string | null;
  hasValidKey: boolean;
  hasValidCache: boolean;
  canUse3dViewer: boolean;
  totalPaks: number;
  validPaks: number;
  unencryptedPaks: number;
  missingDynamicKeyPaks: number;
  wrongDynamicKeyPaks: number;
  wrongMainKeyPaks: number;
  corruptPaks: number;
  dynamicKeysStored: number;
  cacheWarnLimitBytes: number;
  paks: PakResolutionOutcome[];
  cachedBuilds: BuildCacheSummary[];
}

export type NavSection =
  | 'inicio'
  | 'skins'
  | 'bailes'
  | 'mochilas'
  | 'picos'
  | 'espiritus'
  | 'accesorios'
  | 'estudio'
  | 'mapa'
  | 'favoritos'
  | 'actualizaciones'
  | 'configuracion';

export const SERIES_CATEGORIES = [
  'Series de Marvel',
  'Series de DC',
  'Leyendas de videojuegos',
  'Star Wars',
  'Icon Series',
  'Series de películas y televisión',
  'Originales de Fortnite',
  'Otras colaboraciones',
  'Sin serie identificada',
] as const;

export type SeriesCategory = (typeof SERIES_CATEGORIES)[number];

export interface FortniteInstallation {
  detected: boolean;
  source:
    | 'eglv2_installations_jsonl'
    | 'registry_eglv2'
    | 'epic_manifest'
    | 'manual'
    | 'remembered'
    | 'not_found'
    | string;
  detectionMethodLabel: string;
  displayName: string;
  appName: string;
  appVersion: string;
  installLocation: string;
  installationId?: string | null;
  manifestPath?: string | null;
  catalogNamespace?: string | null;
  catalogItemId?: string | null;
  installSizeBytes?: number | null;
  paksDirExists: boolean;
  paksDirPath?: string | null;
  manifestModifiedAt?: string | null;
  detectedAt: string;
  readOnlyVerified: boolean;
  isCompleteInstall: boolean;
  launcherDetected: boolean;
  launcherPath?: string | null;
  installationsJsonlDetected: boolean;
  installationsJsonlPath?: string | null;
  registryAppDataPath?: string | null;
  note?: string | null;
}

export interface CosmeticVariantOption {
  tag: string;
  name?: string | null;
  image?: string | null;
}

export interface CosmeticVariant {
  channel: string;
  type?: string | null;
  options: CosmeticVariantOption[];
}

export type QualityTier =
  | 'game_extracted'
  | 'original_authorized'
  | 'external_verified_license'
  | 'external_recreation_authorized'
  | 'alternative_animation'
  | 'demo'
  | 'pending';

export type ModelOrigin =
  | 'game_asset'
  | 'same_build_cache'
  | 'previous_build_outdated'
  | 'external_fallback'
  | 'non_modelable'
  | 'unavailable';

export type SkinResourceState =
  | 'original_available'
  | 'imported_available'
  | 'demo'
  | 'unavailable';

export type EmoteResourceState =
  | 'original_available'
  | 'imported_available'
  | 'demo'
  | 'unavailable';

export interface CosmeticItem {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  typeValue: string;
  typeDisplay: string;
  typeBackend: string;
  rarityValue: string;
  rarityDisplay: string;
  seriesBackend?: string | null;
  seriesDisplay?: string | null;
  seriesCategory: string;
  seriesSource: 'api_series' | 'verified_set' | 'unclassified' | string;
  seriesColors: string[];
  setValue?: string | null;
  setBackend?: string | null;
  setText?: string | null;
  introChapter?: string | null;
  introSeason?: string | null;
  introText?: string | null;
  iconUrl?: string | null;
  smallIconUrl?: string | null;
  featuredUrl?: string | null;
  legoUrl?: string | null;
  variants: CosmeticVariant[];
  showcaseVideo?: string | null;
  metaTags: string[];
  addedAt?: string | null;
  isNew: boolean;
  isFavorite: boolean;
  aliasesText: string;
  localAssetPath?: string | null;
  localAssetFormat?: string | null;
  localAssetSource?: 'game_extracted' | 'original_authorized' | 'imported_user' | 'demo_sandbox' | string | null;
  localAssetValidation?: string | null;
  localAssetQuality?: QualityTier | string | null;
  inventorySource?: 'game_paks' | 'legacy' | string;
  metadataSource?: 'game_native' | 'external_enriched' | string;
  gameAssetPath?: string | null;
  meshAssetPath?: string | null;
  modelability?: 'modelable' | 'non_modelable' | string;
  externalPriceVbucks?: number | null;
  modelOrigin?: ModelOrigin | string | null;
  modelStale?: boolean;
  fallbackReason?: string | null;
}

export interface SearchCosmeticsParams {
  query?: string;
  cosmeticType?: string;
  typesFilter?: string[];
  seriesCategory?: string;
  rarity?: string;
  introChapter?: string;
  introSeason?: string;
  setQuery?: string;
  hasVariants?: boolean;
  hasBuiltInEmote?: boolean;
  onlyReactive?: boolean;
  onlyWithAudio?: boolean;
  onlyFavorites?: boolean;
  onlyNew?: boolean;
  onlyWith3d?: boolean;
  sortBy?: 'relevance' | 'newest' | 'name_asc' | 'name_desc' | 'rarity';
  limit?: number;
  offset?: number;
}

export interface SearchCosmeticsResult {
  items: CosmeticItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface SeriesStat {
  category: string;
  count: number;
}

export interface DashboardStats {
  totalCosmetics: number;
  skinsCount: number;
  emotesCount: number;
  backpacksCount: number;
  pickaxesCount: number;
  spritesCount?: number;
  accessoriesCount: number;
  favoritesCount: number;
  newCosmeticsCount: number;
  local3dAssetsCount: number;
  indexedFilesCount: number;
  protectedArchivesCount: number;
  seriesBreakdown: SeriesStat[];
  syncStatus: string;
  lastScanAt?: string | null;
  lastApiSyncAt?: string | null;
  detectedFortniteVersion?: string | null;
  apiBuildVersion?: string | null;
  offlineMode: boolean;
}

export interface ScanProgressEvent {
  scanId: string;
  stepIndex: number;
  stepTotal: number;
  stage: string;
  message: string;
  filesTotal: number;
  filesProcessed: number;
  filesUnchanged: number;
  filesAdded: number;
  filesModified: number;
  filesRemoved: number;
  percent: number;
  running: boolean;
}

export interface ScanResult {
  scanId: string;
  status: 'completed' | 'cancelled' | 'error' | string;
  triggerType: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  fortniteVersionBefore?: string | null;
  fortniteVersionAfter?: string | null;
  apiBuildBefore?: string | null;
  apiBuildAfter?: string | null;
  versionChanged: boolean;
  filesTotal: number;
  filesAdded: number;
  filesModified: number;
  filesRemoved: number;
  filesUnchanged: number;
  protectedArchivesCount: number;
  local3dDiscovered: number;
  cosmeticsSynced: number;
  newCosmeticsDetected: number;
  apiSynced: boolean;
  summary: string;
  errorMessage?: string | null;
}

export interface LocalAsset3D {
  id: string;
  filePath: string;
  fileName: string;
  format: string;
  assetKind: 'skin_model' | 'emote_animation' | 'prop_model' | string;
  linkedCosmeticId?: string | null;
  linkedCosmeticName?: string | null;
  displayName: string;
  fileSize: number;
  fileHash: string;
  skeletonProfile: string;
  textures: string[];
  resourceSource: 'original_authorized' | 'imported_user' | 'demo_sandbox' | string;
  qualityTier: QualityTier | string;
  providerName: string;
  authorName: string;
  licenseName: string;
  licenseUrl?: string | null;
  sourcePageUrl?: string | null;
  compatibilityScore: number;
  validationStatus:
    | 'valid'
    | 'duplicate'
    | 'mislinked'
    | 'missing_file'
    | 'no_animation_tracks'
    | 'no_skeleton'
    | 'pending'
    | string;
  validationMessage: string;
  animationClipsCount: number;
  meshCount: number;
  clipName?: string | null;
  addedAt: string;
}

export interface ResourceAuditIssue {
  assetId: string;
  displayName: string;
  severity: 'warning' | 'error' | string;
  issueKind: string;
  message: string;
}

export interface ResourceLibraryAudit {
  totalAssets: number;
  validCount: number;
  duplicateCount: number;
  mislinkedCount: number;
  missingFileCount: number;
  issues: ResourceAuditIssue[];
}

export interface ExternalCandidate {
  id: string;
  cosmeticId: string;
  cosmeticName: string;
  cosmeticType: string;
  assetKind: 'skin_model' | 'emote_animation' | 'prop_model' | string;
  title: string;
  provider: string;
  author: string;
  licenseName: string;
  licenseVerified: boolean;
  licenseUrl?: string | null;
  sourceUrl: string;
  downloadUrl?: string | null;
  thumbnailUrl?: string | null;
  format: string;
  qualityTier: QualityTier | string;
  visualMatchScore: number;
  skeletonCompatibility: string;
  compatibilityScore: number;
  matchReasons: string[];
  approvalStatus: 'pending_approval' | 'approved' | 'auto_linked' | 'rejected' | string;
  autoLinkEligible: boolean;
  createdAt: string;
}

export interface ExternalSearchResult {
  cosmeticId: string;
  cosmeticName: string;
  candidates: ExternalCandidate[];
  providersQueried: string[];
  checkedAt: string;
}

export interface StarterExperienceResult {
  skinAsset: LocalAsset3D;
  emoteAsset: LocalAsset3D;
  bonusRobotAsset?: LocalAsset3D | null;
  linkedSkinCosmeticId?: string | null;
  linkedSkinCosmeticName?: string | null;
  linkedEmoteCosmeticId?: string | null;
  linkedEmoteCosmeticName?: string | null;
  summary: string;
}

export interface StudioPreset {
  id: string;
  name: string;
  skinId?: string | null;
  skinName: string;
  emoteId?: string | null;
  emoteName: string;
  skinAssetPath?: string | null;
  emoteAssetPath?: string | null;
  variantTag?: string | null;
  speed: number;
  createdAt: string;
  backpackId?: string | null;
  backpackName?: string | null;
  pickaxeId?: string | null;
  pickaxeName?: string | null;
  gliderId?: string | null;
  gliderName?: string | null;
  shoeId?: string | null;
  shoeName?: string | null;
}

export interface AppSettings {
  manualFortnitePath?: string | null;
  detectedFortnitePath?: string | null;
  detectedFortniteSource?: string | null;
  authorized3dFolder?: string | null;
  autoCheckEnabled: boolean;
  autoCheckIntervalMinutes: number;
  offlineMode: boolean;
  cacheImagesLocally: boolean;
  lastDetectedVersion?: string | null;
  lastApiBuild?: string | null;
  lastScanAt?: string | null;
  lastApiSyncAt?: string | null;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  fortniteVersionChanged: boolean;
  apiBuildChanged: boolean;
  localFortniteVersion?: string | null;
  previousFortniteVersion?: string | null;
  remoteApiBuild?: string | null;
  previousApiBuild?: string | null;
  checkedAt: string;
  message: string;
}

export interface IndexedFileInfo {
  relativePath: string;
  source: string;
  sizeBytes: number;
  mtimeSecs: number;
  fileKind: string;
  status: string;
}

export interface StorageInfo {
  databasePath: string;
  databaseSizeBytes: number;
  readOnlyFortnitePolicy: boolean;
}

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  variant: 'info' | 'success' | 'warning' | 'error';
}

export interface PipelineStatus {
  detectedBuild?: string | null;
  detectedSource?: string | null;
  expectedUeVersion?: string | null;
  publishedBuild?: string | null;
  keyProvider?: string | null;
  keyValidated: boolean;
  dynamicKeysCount: number;
  usmapPath?: string | null;
  mappingsValid: boolean;
  degraded: boolean;
  degradedWarning?: string | null;
  gameCosmeticsCount: number;
  cachedModelsCount: number;
  lastResolvedAt?: string | null;
  quarantinedProviders: string[];
}

export interface CycleOutcome {
  exitCode: number;
  skippedAlreadyResolved: boolean;
  build?: string | null;
  provider?: string | null;
  cosmeticsEnumerated: number;
  cosmeticsEnriched: number;
  degraded: boolean;
  message: string;
}

export interface ResolvedModelResult {
  cosmeticId: string;
  build?: string | null;
  origin: ModelOrigin | string;
  tier: number;
  modelPath?: string | null;
  assetPath?: string | null;
  stale: boolean;
  isExternal: boolean;
  modelable: boolean;
  fallbackReason?: string | null;
  exportQueued: boolean;
}

export interface ModelExportProgressEvent {
  jobId: string;
  cosmeticId: string;
  build: string;
  assetPath: string;
  status: 'queued' | 'exporting' | 'retrying' | 'completed' | 'failed' | string;
  attempt: number;
  maxAttempts: number;
  queuedCount: number;
  activeCount: number;
  gltfPath?: string | null;
  reason?: string | null;
}

export interface ExportWorkerStatus {
  queued: number;
  active: number;
  maxConcurrency: number;
}

export interface ExportedAudioTrack {
  name: string;
  label: string;
  role: string;
  format: string;
  originalFormat: string;
  audioPath: string;
  duration: number;
  startTime: number;
  looping: boolean;
  bytes: number;
}

export interface ResolvedAudioResult {
  cosmeticId: string;
  build?: string | null;
  tracks: ExportedAudioTrack[];
  cached: boolean;
  reason?: string | null;
}

export function getRarityPalette(rarity: string, seriesColors?: string[]): {
  border: string;
  badgeBg: string;
  gradient: string;
  accentHex: string;
} {
  if (seriesColors && seriesColors.length >= 2) {
    const c1 = `#${seriesColors[0].slice(0, 6)}`;
    const c2 = `#${seriesColors[Math.min(2, seriesColors.length - 1)].slice(0, 6)}`;
    return {
      border: `${c1}99`,
      badgeBg: `${c1}2b`,
      gradient: `linear-gradient(155deg, ${c1}55 0%, ${c2}35 55%, rgba(10,14,26,0.96) 100%)`,
      accentHex: c1,
    };
  }

  switch (rarity.toLowerCase()) {
    case 'marvel':
      return {
        border: '#ef444499',
        badgeBg: 'rgba(239,68,68,0.2)',
        gradient: 'linear-gradient(155deg, rgba(220,38,38,0.42), rgba(10,14,26,0.96))',
        accentHex: '#ef4444',
      };
    case 'dc':
      return {
        border: '#3b82f699',
        badgeBg: 'rgba(59,130,246,0.2)',
        gradient: 'linear-gradient(155deg, rgba(37,99,235,0.42), rgba(10,14,26,0.96))',
        accentHex: '#3b82f6',
      };
    case 'gaminglegends':
      return {
        border: '#818cf899',
        badgeBg: 'rgba(129,140,248,0.22)',
        gradient: 'linear-gradient(155deg, rgba(99,102,241,0.42), rgba(10,14,26,0.96))',
        accentHex: '#818cf8',
      };
    case 'starwars':
      return {
        border: '#38bdf899',
        badgeBg: 'rgba(56,189,248,0.2)',
        gradient: 'linear-gradient(155deg, rgba(14,165,233,0.38), rgba(10,14,26,0.96))',
        accentHex: '#38bdf8',
      };
    case 'icon':
      return {
        border: '#2dd4bf99',
        badgeBg: 'rgba(45,212,191,0.2)',
        gradient: 'linear-gradient(155deg, rgba(20,184,166,0.38), rgba(10,14,26,0.96))',
        accentHex: '#2dd4bf',
      };
    case 'mythic':
      return {
        border: '#facc1599',
        badgeBg: 'rgba(250,204,21,0.2)',
        gradient: 'linear-gradient(155deg, rgba(234,179,8,0.38), rgba(10,14,26,0.96))',
        accentHex: '#facc15',
      };
    case 'legendary':
      return {
        border: '#f9731699',
        badgeBg: 'rgba(249,115,22,0.2)',
        gradient: 'linear-gradient(155deg, rgba(234,88,12,0.38), rgba(10,14,26,0.96))',
        accentHex: '#f97316',
      };
    case 'epic':
      return {
        border: '#a855f799',
        badgeBg: 'rgba(168,85,247,0.22)',
        gradient: 'linear-gradient(155deg, rgba(147,51,234,0.38), rgba(10,14,26,0.96))',
        accentHex: '#a855f7',
      };
    case 'rare':
      return {
        border: '#0ea5e999',
        badgeBg: 'rgba(14,165,233,0.2)',
        gradient: 'linear-gradient(155deg, rgba(2,132,199,0.36), rgba(10,14,26,0.96))',
        accentHex: '#0ea5e9',
      };
    case 'uncommon':
      return {
        border: '#22c55e88',
        badgeBg: 'rgba(34,197,94,0.18)',
        gradient: 'linear-gradient(155deg, rgba(22,163,74,0.32), rgba(10,14,26,0.96))',
        accentHex: '#22c55e',
      };
    default:
      return {
        border: '#64748b66',
        badgeBg: 'rgba(100,116,139,0.2)',
        gradient: 'linear-gradient(155deg, rgba(71,85,105,0.3), rgba(10,14,26,0.96))',
        accentHex: '#94a3b8',
      };
  }
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return 'Nunca';
  try {
    return new Date(iso).toLocaleString('es-ES', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export interface RarityFacet {
  value: string;
  display: string;
  count: number;
}

export interface SetFacet {
  value: string;
  count: number;
}

export interface FilterFacets {
  chapters: string[];
  seasons: string[];
  rarities: RarityFacet[];
  topSets: SetFacet[];
  totalWithVariants: number;
  totalNew: number;
  totalMusicPacks: number;
}

export interface BuildSnapshotItem {
  id: string;
  name: string;
  typeValue: string;
  rarityValue: string;
  variantsCount: number;
  iconUrl?: string | null;
}

export interface BuildSnapshotSummary {
  build: string;
  capturedAt: string;
  cosmeticCount: number;
  skinsCount: number;
  emotesCount: number;
}

export interface CategoryCount {
  category: string;
  label: string;
  count: number;
}

export interface BuildDiffModifiedItem {
  item: CosmeticItem;
  previousVariantsCount: number;
  currentVariantsCount: number;
  changeSummary: string;
}

export interface BuildDiffResult {
  fromBuild: string;
  toBuild: string;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  added: CosmeticItem[];
  modified: BuildDiffModifiedItem[];
  removed: BuildSnapshotItem[];
  addedByCategory: CategoryCount[];
}

export interface PatchHighlightsResult {
  build: string;
  capturedAt: string;
  totalNew: number;
  byCategory: CategoryCount[];
  items: CosmeticItem[];
}

export interface BinaryExportResult {
  savedPath: string;
  bytesWritten: number;
  convertedFormat: string;
  note?: string | null;
}

export interface AppUpdateInfo {
  configured: boolean;
  repo: string;
  currentVersion: string;
  currentCommit: string;
  currentExeSha256?: string | null;
  updateAvailable: boolean;
  ciBuilding: boolean;
  remoteVersion?: string | null;
  remoteCommit?: string | null;
  remoteShortCommit?: string | null;
  commitMessage?: string | null;
  publishedAt?: string | null;
  downloadUrl?: string | null;
  releaseUrl?: string | null;
  expectedSha256?: string | null;
  sizeBytes?: number | null;
  checkedAt: string;
  statusMessage: string;
}

export interface AppUpdateProgressEvent {
  stage: 'downloading' | 'verifying' | 'restarting' | string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  message: string;
}
