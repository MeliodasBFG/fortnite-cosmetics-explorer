use crate::database::Database;
use crate::models::{CosmeticItem, LocalAsset3D, ResolvedModelResult};
use crate::pipeline::build_cache::BuildAssetCache;
use crate::pipeline::build_detector::DetectedBuild;
use crate::pipeline::config_adapter::PublishedParserConfig;
use crate::pipeline::cue4parse_bridge::{Cue4ParseBackend, ExportGltfRequest};
use crate::pipeline::game_inventory::{
    classify_modelability, MODELABILITY_NON_MODELABLE,
};
use crate::pipeline::logger::PipelineLogger;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub const ORIGIN_GAME_ASSET: &str = "game_asset";
pub const ORIGIN_SAME_BUILD_CACHE: &str = "same_build_cache";
pub const ORIGIN_PREVIOUS_BUILD_OUTDATED: &str = "previous_build_outdated";
pub const ORIGIN_EXTERNAL_FALLBACK: &str = "external_fallback";
pub const ORIGIN_NON_MODELABLE: &str = "non_modelable";
pub const ORIGIN_UNAVAILABLE: &str = "unavailable";

pub const QUALITY_GAME_EXTRACTED: &str = "game_extracted";
pub const RESOURCE_SOURCE_GAME_EXTRACTED: &str = "game_extracted";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tier1DiskManifest {
    build: String,
    asset_path: String,
    gltf_path: String,
    exported_at: String,
}

#[derive(Debug, Clone)]
pub struct ModelResolverConfig {
    pub cache_root: PathBuf,
    pub max_export_retries: u32,
    pub retry_backoff_ms: u64,
}

impl ModelResolverConfig {
    pub fn new(cache_root: PathBuf) -> Self {
        Self {
            cache_root,
            max_export_retries: 3,
            retry_backoff_ms: 250,
        }
    }
}

/// Canonicalizes requested variant tags into a deterministic sorted lowercase list
/// for stable `{build, assetPath, variants}` disk cache keys.
pub fn normalize_variant_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = tags
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case("default"))
        .map(|t| t.to_string())
        .collect();
    out.sort_by_key(|s| s.to_ascii_lowercase());
    out.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    out
}

/// Computes the deterministic disk & DB cache key for an asset + optional variant selection.
/// Emotes/toys include an `#fxv2` tag so prop+VFX-enabled GLBs automatically supersede older
/// animation-only exports without colliding with base outfit/prop tests.
pub fn effective_cache_asset_key(asset_path: &str, type_value: &str, variant_tags: &[String]) -> String {
    let norm_variants = normalize_variant_tags(variant_tags);
    let is_fx_v2 = matches!(type_value, "emote" | "toy");
    let is_pet_v2 = matches!(type_value, "pet" | "petcarrier")
        || asset_path.to_ascii_lowercase().contains("petcarrier");
    let base_key = if is_fx_v2 {
        format!("{}#fxv5", asset_path)
    } else if is_pet_v2 {
        format!("{}#petv3", asset_path)
    } else {
        asset_path.to_string()
    };
    if norm_variants.is_empty() {
        base_key
    } else {
        let suffix: Vec<String> = norm_variants
            .iter()
            .map(|v| v.to_ascii_lowercase())
            .collect();
        format!("{}#v={}", base_key, suffix.join(","))
    }
}

/// Deterministic disk cache directory for `{build, assetPath}` (Tier 1 storage).
pub fn tier1_asset_dir(cache_root: &Path, build: &str, asset_path: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(asset_path.to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    let hex_hash: String = digest.iter().take(12).map(|b| format!("{:02x}", b)).collect();
    let safe_build: String = build
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    cache_root.join(safe_build).join(hex_hash)
}

/// Returns true for mismatched generic stock 3D example models (Three.js Soldier, Michelle,
/// RobotExpressive, Xbot, etc.) that must never be substituted for real Fortnite cosmetics.
pub fn is_generic_stock_demo_asset(asset: &LocalAsset3D) -> bool {
    let prov = asset.provider_name.to_ascii_lowercase();
    let fname = asset.file_name.to_ascii_lowercase();
    prov.contains("three.js")
        || prov.contains("khronos")
        || prov.contains("laulh")
        || fname.contains("soldier_mit")
        || fname.contains("michelle_mit")
        || fname.contains("robotexpressive")
        || fname.contains("xbot_mit")
        || fname.contains("_r_mit_mixamo")
}

/// Hard-priority 4-tier 3D model resolver enforcing the Golden Rule:
/// 1. Game asset exported via CUE4Parse to glTF (mesh + materials + textures, highest LOD) & cached
/// 2. Same-build prior export cache
/// 3. Previous-build game asset if the `assetPath` still exists (marked "outdated")
/// 4. External or placeholder model, explicitly marked and logged with reason
///
/// Non-modelable cosmetics (sprays, stickers, colors/wraps, banners, music, loading screens)
/// are marked `non_modelable` and NEVER trigger external lookups.
pub struct ModelResolver {
    backend: Arc<dyn Cue4ParseBackend>,
    db: Arc<Database>,
    config: ModelResolverConfig,
    logger: PipelineLogger,
}

impl ModelResolver {
    pub fn new(
        backend: Arc<dyn Cue4ParseBackend>,
        db: Arc<Database>,
        config: ModelResolverConfig,
        logger: PipelineLogger,
    ) -> Self {
        Self {
            backend,
            db,
            config,
            logger,
        }
    }

    pub fn cache_root(&self) -> &Path {
        &self.config.cache_root
    }

    /// Invalidates Tier 2 cache pointers when a new Fortnite build is detected,
    /// WITHOUT deleting Tier 1 exports already present for `new_build` and
    /// preserving previous-build game exports on disk for Tier 3 outdated fallback.
    pub fn invalidate_for_new_build(&self, new_build: &str) -> Result<usize, String> {
        let invalidated = self.db.invalidate_tier2_cache_for_new_build(new_build)?;
        self.logger.info(
            "model_cache_tier2_invalidated",
            Some(new_build),
            None,
            Some(&self.config.cache_root.to_string_lossy()),
            Some(&format!(
                "Invalidated {} Tier-2 model cache entries from prior builds; Tier-1 exports for build {} preserved",
                invalidated, new_build
            )),
        );
        Ok(invalidated)
    }

    pub fn build_asset_cache(&self) -> BuildAssetCache {
        let base = if self
            .config
            .cache_root
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.eq_ignore_ascii_case("models"))
            .unwrap_or(false)
        {
            self.config
                .cache_root
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| self.config.cache_root.clone())
        } else {
            self.config.cache_root.clone()
        };
        BuildAssetCache::new(base)
    }

    /// Checks whether `{build, asset_path}` is already exported in Tier 1 on disk.
    /// First checks the verified per-build `BuildAssetCache` (`<appData>/cache/<build>/manifest.json`),
    /// which allows viewing cached 3D assets WITHOUT any AES key.
    pub fn check_tier1_disk_cache(&self, build: &str, asset_path: &str) -> Option<PathBuf> {
        let build_cache = self.build_asset_cache();
        if let Some(verified) = build_cache.get_verified_asset(build, None, asset_path, None) {
            return Some(verified);
        }
        // Also match build-cache entries stored under `<asset_path>/<exported_filename>`
        if let crate::pipeline::build_cache::BuildCacheVerification::Valid(manifest) =
            build_cache.verify_build_cache(build)
        {
            let prefix = format!(
                "{}/",
                crate::pipeline::build_cache::sanitize_relative_asset_path(asset_path)
                    .to_string_lossy()
                    .replace('\\', "/")
            );
            if let Some(entry) = manifest.assets.iter().find(|a| {
                a.status == crate::pipeline::build_cache::CachedAssetStatus::Ok
                    && a.relative_path.to_ascii_lowercase().starts_with(&prefix.to_ascii_lowercase())
            }) {
                let p = build_cache.asset_disk_path(build, &entry.pak_guid, &entry.relative_path);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        let dir = tier1_asset_dir(&self.config.cache_root, build, asset_path);
        let manifest_path = dir.join("manifest.json");
        let text = fs::read_to_string(&manifest_path).ok()?;
        let manifest: Tier1DiskManifest = serde_json::from_str(&text).ok()?;
        if manifest.build != build || !manifest.asset_path.eq_ignore_ascii_case(asset_path) {
            return None;
        }
        let gltf = PathBuf::from(&manifest.gltf_path);
        if gltf.is_file() {
            Some(gltf)
        } else {
            None
        }
    }

    /// Resolves a cosmetic's 3D model strictly honoring the 4-tier hard priority.
    /// If `allow_live_export` is true and the game mesh asset is not yet cached for `build`,
    /// performs the CUE4Parse glTF export with retries before considering lower tiers.
    pub fn resolve_cosmetic(
        &self,
        cosmetic: &CosmeticItem,
        detected_build: Option<&DetectedBuild>,
        parser_config: Option<&PublishedParserConfig>,
        allow_live_export: bool,
    ) -> ResolvedModelResult {
        self.resolve_cosmetic_with_variants(
            cosmetic,
            detected_build,
            parser_config,
            allow_live_export,
            &[],
        )
    }

    /// Resolves a cosmetic's 3D model with optional multi-channel variant tags (e.g. Blackheart
    /// `["Stage8", "Mat3"]`), caching each variant combination independently on disk.
    pub fn resolve_cosmetic_with_variants(
        &self,
        cosmetic: &CosmeticItem,
        detected_build: Option<&DetectedBuild>,
        parser_config: Option<&PublishedParserConfig>,
        allow_live_export: bool,
        variant_tags: &[String],
    ) -> ResolvedModelResult {
        let build_str = detected_build
            .map(|b| b.build.as_str())
            .or_else(|| parser_config.map(|c| c.build.as_str()));

        // Short-circuit: non-modelable cosmetics NEVER trigger external models or exports.
        let modelability = if cosmetic.modelability.is_empty() {
            classify_modelability(&cosmetic.type_value)
        } else {
            cosmetic.modelability.as_str()
        };

        if modelability == MODELABILITY_NON_MODELABLE {
            let _ = self.db.update_cosmetic_model_resolution(
                &cosmetic.id,
                ORIGIN_NON_MODELABLE,
                false,
                None,
            );
            return ResolvedModelResult {
                cosmetic_id: cosmetic.id.clone(),
                build: build_str.map(str::to_string),
                origin: ORIGIN_NON_MODELABLE.to_string(),
                tier: 0,
                model_path: None,
                asset_path: None,
                stale: false,
                is_external: false,
                modelable: false,
                fallback_reason: None,
                export_queued: false,
            };
        }

        let mesh_asset_path = cosmetic
            .mesh_asset_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let norm_variants = normalize_variant_tags(variant_tags);
        let mut export_failure_reason: Option<String> = None;

        if let Some(asset_path) = mesh_asset_path {
            let cache_key = effective_cache_asset_key(asset_path, &cosmetic.type_value, &norm_variants);
            if let Some(build) = build_str {
                // Tier 1 (already cached on disk for current build + variant — never re-export!)
                if let Some(gltf_path) = self.check_tier1_disk_cache(build, &cache_key) {
                    let path_str = gltf_path.to_string_lossy().to_string();
                    if norm_variants.is_empty() {
                        self.record_game_asset_binding(cosmetic, build, &cache_key, &path_str, 1);
                    } else {
                        let _ = self.db.upsert_model_cache_entry(
                            build,
                            &cache_key,
                            Some(&cosmetic.id),
                            &path_str,
                            1,
                        );
                    }
                    let _ = self.db.update_cosmetic_model_resolution(
                        &cosmetic.id,
                        ORIGIN_GAME_ASSET,
                        false,
                        None,
                    );
                    return ResolvedModelResult {
                        cosmetic_id: cosmetic.id.clone(),
                        build: Some(build.to_string()),
                        origin: ORIGIN_GAME_ASSET.to_string(),
                        tier: 1,
                        model_path: Some(path_str),
                        asset_path: Some(cache_key),
                        stale: false,
                        is_external: false,
                        modelable: true,
                        fallback_reason: None,
                        export_queued: false,
                    };
                }

                // Tier 2 (prior valid cache index entry for SAME build + variant)
                if let Ok(Some((cached_path, _tier, tier2_valid))) =
                    self.db.get_model_cache_entry(build, &cache_key)
                {
                    if tier2_valid && Path::new(&cached_path).is_file() {
                        if norm_variants.is_empty() {
                            self.record_game_asset_binding(
                                cosmetic,
                                build,
                                &cache_key,
                                &cached_path,
                                2,
                            );
                        }
                        let _ = self.db.update_cosmetic_model_resolution(
                            &cosmetic.id,
                            ORIGIN_SAME_BUILD_CACHE,
                            false,
                            None,
                        );
                        return ResolvedModelResult {
                            cosmetic_id: cosmetic.id.clone(),
                            build: Some(build.to_string()),
                            origin: ORIGIN_SAME_BUILD_CACHE.to_string(),
                            tier: 2,
                            model_path: Some(cached_path),
                            asset_path: Some(cache_key),
                            stale: false,
                            is_external: false,
                            modelable: true,
                            fallback_reason: None,
                            export_queued: false,
                        };
                    }
                }

                // Tier 1 live extraction via CUE4Parse (with retries on failure)
                if allow_live_export {
                    if let (Some(det), Some(cfg)) = (detected_build, parser_config) {
                        match self.export_game_asset_with_retries_and_variants(
                            cosmetic,
                            det,
                            cfg,
                            asset_path,
                            &norm_variants,
                        ) {
                            Ok(gltf_path) => {
                                // Persist atomically in <appData>/cache/<build>/<pakGuid>/<relPath>/<filename> + manifest.json
                                let bcache = self.build_asset_cache();
                                let fname = gltf_path
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .unwrap_or("model.glb");
                                let rel_with_file = format!("{}/{}", cache_key, fname);
                                let stored_path = bcache
                                    .store_asset_from_file(
                                        &det.build,
                                        "00000000000000000000000000000000",
                                        &rel_with_file,
                                        &gltf_path,
                                        Some(&cfg.main_key),
                                        None,
                                    )
                                    .unwrap_or_else(|_| gltf_path.clone());
                                let path_str = stored_path.to_string_lossy().to_string();
                                if norm_variants.is_empty() {
                                    self.record_game_asset_binding(
                                        cosmetic,
                                        &det.build,
                                        &cache_key,
                                        &path_str,
                                        1,
                                    );
                                } else {
                                    let _ = self.db.upsert_model_cache_entry(
                                        &det.build,
                                        &cache_key,
                                        Some(&cosmetic.id),
                                        &path_str,
                                        1,
                                    );
                                }
                                let _ = self.db.update_cosmetic_model_resolution(
                                    &cosmetic.id,
                                    ORIGIN_GAME_ASSET,
                                    false,
                                    None,
                                );
                                return ResolvedModelResult {
                                    cosmetic_id: cosmetic.id.clone(),
                                    build: Some(det.build.clone()),
                                    origin: ORIGIN_GAME_ASSET.to_string(),
                                    tier: 1,
                                    model_path: Some(path_str),
                                    asset_path: Some(cache_key),
                                    stale: false,
                                    is_external: false,
                                    modelable: true,
                                    fallback_reason: None,
                                    export_queued: false,
                                };
                            }
                            Err(err) => {
                                let _ = self.build_asset_cache().record_failed_asset(
                                    &det.build,
                                    "00000000000000000000000000000000",
                                    &cache_key,
                                    Some(&cfg.main_key),
                                    &err,
                                );
                                export_failure_reason = Some(err);
                            }
                        }
                    } else {
                        let reason =
                            "game mesh asset exists but validated key+mappings config is unavailable"
                                .to_string();
                        self.logger.warn(
                            "game_asset_export_skipped_no_config",
                            Some(build),
                            None,
                            Some(asset_path),
                            Some(&reason),
                        );
                        export_failure_reason = Some(reason);
                    }
                }

                // Tier 3: game asset exported from a PREVIOUS build, ONLY if the assetPath still exists
                let path_still_exists = self
                    .db
                    .has_game_asset_path_in_inventory(asset_path)
                    .unwrap_or(true);
                if path_still_exists {
                    if let Ok(Some((prev_build, prev_gltf))) =
                        self.db.find_previous_build_model_cache(build, &cache_key)
                    {
                        if Path::new(&prev_gltf).is_file() {
                            let reason = match export_failure_reason {
                                Some(ref err) => format!(
                                    "serving outdated game asset from build {} after current build export failure: {}",
                                    prev_build, err
                                ),
                                None => format!(
                                    "serving outdated game asset from previous build {} while current build export is pending",
                                    prev_build
                                ),
                            };
                            self.logger.warn(
                                "model_served_previous_build_outdated",
                                Some(build),
                                Some("previous_build_cache"),
                                Some(asset_path),
                                Some(&reason),
                            );
                            let _ = self.db.update_cosmetic_model_resolution(
                                &cosmetic.id,
                                ORIGIN_PREVIOUS_BUILD_OUTDATED,
                                true,
                                Some(&reason),
                            );
                            return ResolvedModelResult {
                                cosmetic_id: cosmetic.id.clone(),
                                build: Some(prev_build),
                                origin: ORIGIN_PREVIOUS_BUILD_OUTDATED.to_string(),
                                tier: 3,
                                model_path: Some(prev_gltf),
                                asset_path: Some(cache_key),
                                stale: true,
                                is_external: false,
                                modelable: true,
                                fallback_reason: Some(reason),
                                export_queued: false,
                            };
                        }
                    }
                }
            }
        }

        // Tier 4: External or placeholder fallback — ONLY when no game asset exists
        // OR after game asset export failed and was explicitly logged with reason.
        let asset_kind = match cosmetic.type_value.as_str() {
            "emote" => Some("emote_animation"),
            "outfit" => Some("skin_model"),
            _ => Some("prop_model"),
        };

        if let Ok(Some(external)) = self
            .db
            .get_local_asset_for_cosmetic(&cosmetic.id, asset_kind)
            .or_else(|_| self.db.get_local_asset_for_cosmetic(&cosmetic.id, None))
        {
            if Path::new(&external.file_path).is_file() && !is_generic_stock_demo_asset(&external) {
                let reason = match (mesh_asset_path, export_failure_reason) {
                    (Some(_), Some(err)) => format!(
                        "game mesh asset export failed after retries ({}); falling back to external model '{}'",
                        err, external.provider_name
                    ),
                    (Some(_), None) => format!(
                        "game mesh asset unavailable for synchronous serve; external model '{}' present",
                        external.provider_name
                    ),
                    (None, _) => format!(
                        "no game mesh asset exists in installed paks for cosmetic '{}'; serving external model '{}'",
                        cosmetic.id, external.provider_name
                    ),
                };

                self.logger.warn(
                    "model_fallback_external",
                    build_str,
                    Some(&external.provider_name),
                    mesh_asset_path.or(Some(&external.file_path)),
                    Some(&reason),
                );
                let _ = self.db.update_cosmetic_model_resolution(
                    &cosmetic.id,
                    ORIGIN_EXTERNAL_FALLBACK,
                    false,
                    Some(&reason),
                );

                return ResolvedModelResult {
                    cosmetic_id: cosmetic.id.clone(),
                    build: build_str.map(str::to_string),
                    origin: ORIGIN_EXTERNAL_FALLBACK.to_string(),
                    tier: 4,
                    model_path: Some(external.file_path),
                    asset_path: mesh_asset_path.map(str::to_string),
                    stale: false,
                    is_external: true,
                    modelable: true,
                    fallback_reason: Some(reason),
                    export_queued: false,
                };
            }
        }

        // No game model and no external model available
        let unavailable_reason = export_failure_reason.or_else(|| {
            Some(format!(
                "no game or external 3D model available for cosmetic '{}'",
                cosmetic.id
            ))
        });
        self.logger.warn(
            "model_unavailable",
            build_str,
            None,
            mesh_asset_path,
            unavailable_reason.as_deref(),
        );
        let _ = self.db.update_cosmetic_model_resolution(
            &cosmetic.id,
            ORIGIN_UNAVAILABLE,
            false,
            unavailable_reason.as_deref(),
        );

        ResolvedModelResult {
            cosmetic_id: cosmetic.id.clone(),
            build: build_str.map(str::to_string),
            origin: ORIGIN_UNAVAILABLE.to_string(),
            tier: 0,
            model_path: None,
            asset_path: mesh_asset_path.map(str::to_string),
            stale: false,
            is_external: false,
            modelable: true,
            fallback_reason: unavailable_reason,
            export_queued: false,
        }
    }

    /// Exports a game mesh asset via CUE4Parse to glTF (LOD0 + materials + textures)
    /// with retry attempts and mandatory error audit logging on failure.
    pub fn export_game_asset_with_retries(
        &self,
        cosmetic: &CosmeticItem,
        detected_build: &DetectedBuild,
        config: &PublishedParserConfig,
        asset_path: &str,
    ) -> Result<PathBuf, String> {
        self.export_game_asset_with_retries_and_variants(
            cosmetic,
            detected_build,
            config,
            asset_path,
            &[],
        )
    }

    pub fn export_game_asset_with_retries_and_variants(
        &self,
        cosmetic: &CosmeticItem,
        detected_build: &DetectedBuild,
        config: &PublishedParserConfig,
        asset_path: &str,
        variant_tags: &[String],
    ) -> Result<PathBuf, String> {
        let norm_variants = normalize_variant_tags(variant_tags);
        let cache_key = effective_cache_asset_key(asset_path, &cosmetic.type_value, &norm_variants);
        let out_dir = tier1_asset_dir(&self.config.cache_root, &detected_build.build, &cache_key);
        fs::create_dir_all(&out_dir)
            .map_err(|e| format!("failed creating model cache dir {}: {}", out_dir.display(), e))?;

        let max_attempts = self.config.max_export_retries.max(1);
        let mut last_error = String::new();

        for attempt in 1..=max_attempts {
            let req = ExportGltfRequest {
                paks_dir: detected_build.paks_dir.clone(),
                game_version: detected_build.expected_ue_version.cue4parse_egame(),
                main_key: config.main_key.clone(),
                dynamic_keys: config.dynamic_keys.clone(),
                usmap_path: PathBuf::from(&config.usmap_path),
                asset_path: asset_path.to_string(),
                output_dir: out_dir.clone(),
                variant_tags: norm_variants.clone(),
            };

            match self.backend.export_gltf(&req) {
                Ok(resp) if resp.ok => {
                    if let Some(gltf_path) = resp.gltf_path {
                        if gltf_path.is_file() {
                            let manifest = Tier1DiskManifest {
                                build: detected_build.build.clone(),
                                asset_path: cache_key.clone(),
                                gltf_path: gltf_path.to_string_lossy().to_string(),
                                exported_at: Utc::now().to_rfc3339(),
                            };
                            let manifest_path = out_dir.join("manifest.json");
                            if let Ok(json) = serde_json::to_string_pretty(&manifest) {
                                let _ = fs::write(&manifest_path, json);
                            }

                            self.logger.info(
                                "model_exported_from_game",
                                Some(&detected_build.build),
                                Some("cue4parse"),
                                Some(&cache_key),
                                Some(&format!(
                                    "Exported game asset for '{}' (variants={:?}) to {} on attempt {}/{}",
                                    cosmetic.id,
                                    norm_variants,
                                    gltf_path.display(),
                                    attempt,
                                    max_attempts
                                )),
                            );
                            return Ok(gltf_path);
                        }
                        last_error = format!(
                            "CUE4Parse reported success but output glTF file '{}' does not exist",
                            gltf_path.display()
                        );
                    } else {
                        last_error = "CUE4Parse reported ok=true without gltfPath".to_string();
                    }
                }
                Ok(resp) => {
                    last_error = resp
                        .error
                        .unwrap_or_else(|| "CUE4Parse glTF export returned ok=false".to_string());
                }
                Err(err) => {
                    last_error = err;
                }
            }

            self.logger.warn(
                "game_asset_export_attempt_failed",
                Some(&detected_build.build),
                Some("cue4parse"),
                Some(asset_path),
                Some(&format!(
                    "attempt {}/{} failed for '{}': {}",
                    attempt, max_attempts, cosmetic.id, last_error
                )),
            );

            if attempt < max_attempts && self.config.retry_backoff_ms > 0 {
                std::thread::sleep(Duration::from_millis(
                    self.config.retry_backoff_ms * (attempt as u64),
                ));
            }
        }

        let final_reason = format!(
            "CUE4Parse glTF export failed after {} attempts: {}",
            max_attempts, last_error
        );
        self.logger.error(
            "game_asset_export_failed",
            Some(&detected_build.build),
            Some("cue4parse"),
            Some(asset_path),
            Some(&final_reason),
        );
        Err(final_reason)
    }

    fn record_game_asset_binding(
        &self,
        cosmetic: &CosmeticItem,
        build: &str,
        asset_path: &str,
        gltf_path: &str,
        tier: u8,
    ) {
        let _ = self.db.upsert_model_cache_entry(
            build,
            asset_path,
            Some(&cosmetic.id),
            gltf_path,
            tier,
        );

        let p = Path::new(gltf_path);
        let file_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("model.gltf")
            .to_string();
        let format = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("gltf")
            .to_ascii_lowercase();
        let file_size = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        let asset_kind = match cosmetic.type_value.as_str() {
            "emote" => "emote_animation",
            "outfit" => "skin_model",
            _ => "prop_model",
        };

        let _ = self.db.upsert_local_asset(&LocalAsset3D {
            id: format!("game-{}-{}", build, cosmetic.id),
            file_path: gltf_path.to_string(),
            file_name,
            format,
            asset_kind: asset_kind.to_string(),
            linked_cosmetic_id: Some(cosmetic.id.clone()),
            linked_cosmetic_name: Some(cosmetic.name.clone()),
            display_name: format!("{} (Game Build {})", cosmetic.name, build),
            file_size,
            file_hash: format!("game:{}:{}", build, asset_path),
            skeleton_profile: "UE Mannequin".to_string(),
            textures: vec![],
            resource_source: RESOURCE_SOURCE_GAME_EXTRACTED.to_string(),
            quality_tier: QUALITY_GAME_EXTRACTED.to_string(),
            provider_name: format!("Fortnite Game Paks ({})", build),
            author_name: "Epic Games (Local Game Files)".to_string(),
            license_name: "Local Game Extraction".to_string(),
            license_url: None,
            source_page_url: None,
            compatibility_score: 100,
            validation_status: "valid".to_string(),
            validation_message: format!("Extracted locally from build {} paks", build),
            animation_clips_count: 0,
            mesh_count: 1,
            clip_name: None,
            added_at: Utc::now().to_rfc3339(),
        });
    }
}
