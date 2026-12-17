use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FortniteInstallation {
    pub detected: bool,
    pub source: String, // "eglv2_installations_jsonl" | "registry_eglv2" | "epic_manifest" | "manual" | "remembered" | "not_found"
    pub detection_method_label: String,
    pub display_name: String,
    pub app_name: String,
    pub app_version: String,
    pub install_location: String,
    pub installation_id: Option<String>,
    pub manifest_path: Option<String>,
    pub catalog_namespace: Option<String>,
    pub catalog_item_id: Option<String>,
    pub install_size_bytes: Option<u64>,
    pub paks_dir_exists: bool,
    pub paks_dir_path: Option<String>,
    pub manifest_modified_at: Option<String>,
    pub detected_at: String,
    pub read_only_verified: bool,
    pub is_complete_install: bool,
    pub launcher_detected: bool,
    pub launcher_path: Option<String>,
    pub installations_jsonl_detected: bool,
    pub installations_jsonl_path: Option<String>,
    pub registry_app_data_path: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CosmeticVariantOption {
    pub tag: String,
    pub name: Option<String>,
    pub image: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CosmeticVariant {
    pub channel: String,
    #[serde(rename = "type")]
    pub variant_type: Option<String>,
    pub options: Vec<CosmeticVariantOption>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CosmeticItem {
    pub id: String,
    pub name: String,
    pub name_en: String,
    pub description: String,
    pub type_value: String,
    pub type_display: String,
    pub type_backend: String,
    pub rarity_value: String,
    pub rarity_display: String,
    pub series_backend: Option<String>,
    pub series_display: Option<String>,
    pub series_category: String,
    pub series_source: String, // "api_series" | "verified_set" | "unclassified"
    pub series_colors: Vec<String>,
    pub set_value: Option<String>,
    pub set_backend: Option<String>,
    pub set_text: Option<String>,
    pub intro_chapter: Option<String>,
    pub intro_season: Option<String>,
    pub intro_text: Option<String>,
    pub icon_url: Option<String>,
    pub small_icon_url: Option<String>,
    pub featured_url: Option<String>,
    pub lego_url: Option<String>,
    pub variants: Vec<CosmeticVariant>,
    pub showcase_video: Option<String>,
    pub meta_tags: Vec<String>,
    pub added_at: Option<String>,
    pub is_new: bool,
    pub is_favorite: bool,
    pub aliases_text: String,
    pub local_asset_path: Option<String>,
    pub local_asset_format: Option<String>,
    pub local_asset_source: Option<String>,
    pub local_asset_validation: Option<String>,
    pub local_asset_quality: Option<String>,
    #[serde(default)]
    pub inventory_source: String, // "game_paks" | "legacy"
    #[serde(default)]
    pub metadata_source: String, // "game_native" | "external_enriched"
    #[serde(default)]
    pub game_asset_path: Option<String>,
    #[serde(default)]
    pub mesh_asset_path: Option<String>,
    #[serde(default)]
    pub modelability: String, // "modelable" | "non_modelable"
    #[serde(default)]
    pub external_price_vbucks: Option<u32>,
    #[serde(default)]
    pub model_origin: Option<String>, // "game_asset" | "same_build_cache" | "previous_build_outdated" | "external_fallback" | "non_modelable"
    #[serde(default)]
    pub model_stale: bool,
    #[serde(default)]
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchCosmeticsParams {
    pub query: Option<String>,
    pub cosmetic_type: Option<String>,       // single type or "accessories"
    pub types_filter: Option<Vec<String>>,   // explicit multi-type filter
    pub series_category: Option<String>,
    pub rarity: Option<String>,
    #[serde(default)]
    pub intro_chapter: Option<String>,
    #[serde(default)]
    pub intro_season: Option<String>,
    #[serde(default)]
    pub set_query: Option<String>,
    #[serde(default)]
    pub has_variants: Option<bool>,
    #[serde(default)]
    pub has_built_in_emote: Option<bool>,
    #[serde(default)]
    pub only_reactive: Option<bool>,
    #[serde(default)]
    pub only_with_audio: Option<bool>,
    pub only_favorites: Option<bool>,
    pub only_new: Option<bool>,
    pub only_with_3d: Option<bool>,
    pub sort_by: Option<String>,             // "relevance" | "newest" | "name_asc" | "name_desc" | "rarity"
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCosmeticsResult {
    pub items: Vec<CosmeticItem>,
    pub total: usize,
    pub limit: usize,
    pub offset: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesStat {
    pub category: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub total_cosmetics: usize,
    pub skins_count: usize,
    pub emotes_count: usize,
    pub backpacks_count: usize,
    pub pickaxes_count: usize,
    pub sprites_count: usize,
    pub accessories_count: usize,
    pub favorites_count: usize,
    pub new_cosmetics_count: usize,
    pub local_3d_assets_count: usize,
    pub indexed_files_count: usize,
    pub protected_archives_count: usize,
    pub series_breakdown: Vec<SeriesStat>,
    pub sync_status: String, // "synced" | "never_synced" | "offline_ready" | "syncing" | "error"
    pub last_scan_at: Option<String>,
    pub last_api_sync_at: Option<String>,
    pub detected_fortnite_version: Option<String>,
    pub api_build_version: Option<String>,
    pub offline_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub scan_id: String,
    pub step_index: u8,     // 1..=7
    pub step_total: u8,     // 7
    pub stage: String,
    pub message: String,
    pub files_total: usize,
    pub files_processed: usize,
    pub files_unchanged: usize,
    pub files_added: usize,
    pub files_modified: usize,
    pub files_removed: usize,
    pub percent: f32,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub scan_id: String,
    pub status: String, // "completed" | "cancelled" | "error"
    pub trigger_type: String, // "manual" | "auto"
    pub started_at: String,
    pub finished_at: String,
    pub duration_ms: u64,
    pub fortnite_version_before: Option<String>,
    pub fortnite_version_after: Option<String>,
    pub api_build_before: Option<String>,
    pub api_build_after: Option<String>,
    pub version_changed: bool,
    pub files_total: usize,
    pub files_added: usize,
    pub files_modified: usize,
    pub files_removed: usize,
    pub files_unchanged: usize,
    pub protected_archives_count: usize,
    pub local_3d_discovered: usize,
    pub cosmetics_synced: usize,
    pub new_cosmetics_detected: usize,
    pub api_synced: bool,
    pub summary: String,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAsset3D {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub format: String,     // "glb" | "gltf" | "fbx"
    pub asset_kind: String, // "skin_model" | "emote_animation" | "prop_model"
    pub linked_cosmetic_id: Option<String>,
    pub linked_cosmetic_name: Option<String>,
    pub display_name: String,
    pub file_size: u64,
    pub file_hash: String,
    pub skeleton_profile: String,
    pub textures: Vec<String>,
    pub resource_source: String,   // "original_authorized" | "imported_user" | "demo_sandbox"
    pub quality_tier: String,      // "original_authorized" | "external_verified_license" | "external_recreation_authorized" | "alternative_animation" | "demo" | "pending"
    pub provider_name: String,
    pub author_name: String,
    pub license_name: String,
    pub license_url: Option<String>,
    pub source_page_url: Option<String>,
    pub compatibility_score: u8,
    pub validation_status: String, // "valid" | "duplicate" | "mislinked" | "missing_file" | "no_animation_tracks" | "no_skeleton" | "pending"
    pub validation_message: String,
    pub animation_clips_count: usize,
    pub mesh_count: usize,
    pub clip_name: Option<String>,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCandidate {
    pub id: String,
    pub cosmetic_id: String,
    pub cosmetic_name: String,
    pub cosmetic_type: String,
    pub asset_kind: String, // "skin_model" | "emote_animation" | "prop_model"
    pub title: String,
    pub provider: String,   // "Sketchfab" | "Quaternius" | "Kenney" | "Fab" | "Open License GLB"
    pub author: String,
    pub license_name: String,
    pub license_verified: bool,
    pub license_url: Option<String>,
    pub source_url: String,
    pub download_url: Option<String>, // Solo presente para repos abiertos con descarga directa permitida
    pub thumbnail_url: Option<String>,
    pub format: String,
    pub quality_tier: String, // 6 niveles oficiales
    pub visual_match_score: u8,
    pub skeleton_compatibility: String,
    pub compatibility_score: u8,
    pub match_reasons: Vec<String>,
    pub approval_status: String, // "pending_approval" | "approved" | "auto_linked" | "rejected"
    pub auto_link_eligible: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSearchResult {
    pub cosmetic_id: String,
    pub cosmetic_name: String,
    pub candidates: Vec<ExternalCandidate>,
    pub providers_queried: Vec<String>,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarterExperienceResult {
    pub skin_asset: LocalAsset3D,
    pub emote_asset: LocalAsset3D,
    pub bonus_robot_asset: Option<LocalAsset3D>,
    pub linked_skin_cosmetic_id: Option<String>,
    pub linked_skin_cosmetic_name: Option<String>,
    pub linked_emote_cosmetic_id: Option<String>,
    pub linked_emote_cosmetic_name: Option<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceAuditIssue {
    pub asset_id: String,
    pub display_name: String,
    pub severity: String, // "warning" | "error"
    pub issue_kind: String, // "duplicate_file" | "shared_emote_animation" | "mislinked_type" | "missing_file" | "no_animation_tracks" | "no_skeleton"
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceLibraryAudit {
    pub total_assets: usize,
    pub valid_count: usize,
    pub duplicate_count: usize,
    pub mislinked_count: usize,
    pub missing_file_count: usize,
    pub issues: Vec<ResourceAuditIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioPreset {
    pub id: String,
    pub name: String,
    pub skin_id: Option<String>,
    pub skin_name: String,
    pub emote_id: Option<String>,
    pub emote_name: String,
    pub skin_asset_path: Option<String>,
    pub emote_asset_path: Option<String>,
    pub variant_tag: Option<String>,
    pub speed: f32,
    pub created_at: String,
    #[serde(default)]
    pub backpack_id: Option<String>,
    #[serde(default)]
    pub backpack_name: Option<String>,
    #[serde(default)]
    pub pickaxe_id: Option<String>,
    #[serde(default)]
    pub pickaxe_name: Option<String>,
    #[serde(default)]
    pub glider_id: Option<String>,
    #[serde(default)]
    pub glider_name: Option<String>,
    #[serde(default)]
    pub shoe_id: Option<String>,
    #[serde(default)]
    pub shoe_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub manual_fortnite_path: Option<String>,
    pub detected_fortnite_path: Option<String>,
    pub detected_fortnite_source: Option<String>,
    pub authorized_3d_folder: Option<String>,
    pub auto_check_enabled: bool,
    pub auto_check_interval_minutes: u64,
    pub offline_mode: bool,
    pub cache_images_locally: bool,
    pub last_detected_version: Option<String>,
    pub last_api_build: Option<String>,
    pub last_scan_at: Option<String>,
    pub last_api_sync_at: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            manual_fortnite_path: None,
            detected_fortnite_path: None,
            detected_fortnite_source: None,
            authorized_3d_folder: None,
            auto_check_enabled: true,
            auto_check_interval_minutes: 30,
            offline_mode: false,
            cache_images_locally: true,
            last_detected_version: None,
            last_api_build: None,
            last_scan_at: None,
            last_api_sync_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub update_available: bool,
    pub fortnite_version_changed: bool,
    pub api_build_changed: bool,
    pub local_fortnite_version: Option<String>,
    pub previous_fortnite_version: Option<String>,
    pub remote_api_build: Option<String>,
    pub previous_api_build: Option<String>,
    pub checked_at: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedFileInfo {
    pub relative_path: String,
    pub source: String,
    pub size_bytes: u64,
    pub mtime_secs: i64,
    pub file_kind: String,
    pub status: String,
}

/// Optional metadata enrichment from external sources (e.g. fortnite-api.com).
/// Applied ONLY onto existing game-enumerated cosmetics and marked as external.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCosmeticEnrichment {
    pub id: String,
    pub name: Option<String>,
    pub name_en: Option<String>,
    pub description: Option<String>,
    pub type_display: Option<String>,
    pub rarity_display: Option<String>,
    pub series_backend: Option<String>,
    pub series_display: Option<String>,
    pub series_colors: Vec<String>,
    pub set_value: Option<String>,
    pub set_backend: Option<String>,
    pub set_text: Option<String>,
    pub intro_chapter: Option<String>,
    pub intro_season: Option<String>,
    pub intro_text: Option<String>,
    pub icon_url: Option<String>,
    pub small_icon_url: Option<String>,
    pub featured_url: Option<String>,
    pub lego_url: Option<String>,
    pub variants: Vec<CosmeticVariant>,
    pub showcase_video: Option<String>,
    pub meta_tags: Vec<String>,
    pub added_at: Option<String>,
    pub price_vbucks: Option<u32>,
}

/// Live unattended pipeline status surfaced to UI and `keys status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStatus {
    pub detected_build: Option<String>,
    pub detected_source: Option<String>,
    pub expected_ue_version: Option<String>,
    pub published_build: Option<String>,
    pub key_provider: Option<String>,
    pub key_validated: bool,
    pub dynamic_keys_count: usize,
    pub usmap_path: Option<String>,
    pub mappings_valid: bool,
    pub degraded: bool,
    pub degraded_warning: Option<String>,
    pub game_cosmetics_count: usize,
    pub cached_models_count: usize,
    pub last_resolved_at: Option<String>,
    pub quarantined_providers: Vec<String>,
}

/// Hard-priority 3D model resolution result returned to viewers and CLI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelResult {
    pub cosmetic_id: String,
    pub build: Option<String>,
    pub origin: String, // "game_asset" | "same_build_cache" | "previous_build_outdated" | "external_fallback" | "non_modelable" | "unavailable"
    pub tier: u8,       // 1..=4, 0 for non_modelable / unavailable
    pub model_path: Option<String>,
    pub asset_path: Option<String>,
    pub stale: bool,
    pub is_external: bool,
    pub modelable: bool,
    pub fallback_reason: Option<String>,
    pub export_queued: bool,
}

/// Non-blocking export queue progress emitted to UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelExportProgressEvent {
    pub job_id: String,
    pub cosmetic_id: String,
    pub build: String,
    pub asset_path: String,
    pub status: String, // "queued" | "exporting" | "retrying" | "completed" | "failed"
    pub attempt: u32,
    pub max_attempts: u32,
    pub queued_count: usize,
    pub active_count: usize,
    pub gltf_path: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RarityFacet {
    pub value: String,
    pub display: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetFacet {
    pub value: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterFacets {
    pub chapters: Vec<String>,
    pub seasons: Vec<String>,
    pub rarities: Vec<RarityFacet>,
    pub top_sets: Vec<SetFacet>,
    pub total_with_variants: usize,
    pub total_new: usize,
    pub total_music_packs: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildSnapshotItem {
    pub id: String,
    pub name: String,
    pub type_value: String,
    pub rarity_value: String,
    pub variants_count: usize,
    pub icon_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildSnapshotSummary {
    pub build: String,
    pub captured_at: String,
    pub cosmetic_count: usize,
    pub skins_count: usize,
    pub emotes_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub category: String,
    pub label: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildDiffModifiedItem {
    pub item: CosmeticItem,
    pub previous_variants_count: usize,
    pub current_variants_count: usize,
    pub change_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildDiffResult {
    pub from_build: String,
    pub to_build: String,
    pub added_count: usize,
    pub removed_count: usize,
    pub modified_count: usize,
    pub added: Vec<CosmeticItem>,
    pub modified: Vec<BuildDiffModifiedItem>,
    pub removed: Vec<BuildSnapshotItem>,
    pub added_by_category: Vec<CategoryCount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchHighlightsResult {
    pub build: String,
    pub captured_at: String,
    pub total_new: usize,
    pub by_category: Vec<CategoryCount>,
    pub items: Vec<CosmeticItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryExportResult {
    pub saved_path: String,
    pub bytes_written: usize,
    pub converted_format: String,
    pub note: Option<String>,
}
