use crate::api_client;
use crate::database::{Database, SqliteKeyCache};
use crate::models::PipelineStatus;
use crate::pipeline::build_detector::{
    is_valid_build_version, BuildDetectionOverrides, BuildDetector, DetectedBuild,
};
use crate::pipeline::config_adapter::{ConfigAdapter, PublishedParserConfig};
use crate::pipeline::cue4parse_bridge::Cue4ParseBackend;
use crate::pipeline::env_config::PipelineEnvConfig;
use crate::pipeline::game_inventory::GameInventoryService;
use crate::pipeline::http_client::{HttpTransport, ResilientHttpClient};
use crate::pipeline::key_resolver::{
    KeyProviderEndpoints, KeyResolutionError, KeyResolver, LocalKeyCache,
};
use crate::pipeline::key_validator::KeyValidator;
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::mappings_resolver::{
    MappingsError, MappingsResolver, MappingsResolverConfig, DEFAULT_MAPPINGS_API_URL,
};
use crate::pipeline::model_resolver::{ModelResolver, ModelResolverConfig};
use crate::pipeline::quarantine::ProviderQuarantine;
use crate::pipeline::PipelineExitCode;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

pub const STATE_RESOLVED_BUILD: &str = "resolved_build";
pub const STATE_RESOLVED_FINGERPRINT: &str = "resolved_fingerprint";
pub const STATE_DEGRADED: &str = "degraded";
pub const STATE_DEGRADED_WARNING: &str = "degraded_warning";
pub const STATE_LAST_RESOLVED_AT: &str = "last_resolved_at";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleOutcome {
    pub exit_code: i32,
    pub skipped_already_resolved: bool,
    pub build: Option<String>,
    pub provider: Option<String>,
    pub published_config: Option<PublishedParserConfig>,
    pub cosmetics_enumerated: usize,
    pub cosmetics_enriched: usize,
    pub degraded: bool,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct OrchestratorOptions {
    pub detection_overrides: BuildDetectionOverrides,
    pub key_endpoints: KeyProviderEndpoints,
    pub mappings_index_url: String,
    pub retry_base_backoff: Duration,
    pub enumerate_inventory: bool,
    pub enrich_external_metadata: bool,
}

impl OrchestratorOptions {
    pub fn from_env(env: &PipelineEnvConfig) -> Self {
        let mut detection_overrides = BuildDetectionOverrides::default();
        detection_overrides.game_dir = env.game_dir.clone();

        let mut key_endpoints = KeyProviderEndpoints::default();
        key_endpoints.api_key = env.api_key.clone();

        Self {
            detection_overrides,
            key_endpoints,
            mappings_index_url: DEFAULT_MAPPINGS_API_URL.to_string(),
            retry_base_backoff: Duration::from_secs(1),
            enumerate_inventory: true,
            enrich_external_metadata: true,
        }
    }
}

/// Top-level unattended pipeline orchestrator executing:
/// BuildDetector -> KeyResolver (+ quarantine) -> KeyValidator -> MappingsResolver
/// -> atomic ConfigAdapter -> GameInventory -> optional external metadata enrichment.
/// Never blocks app startup on provider outage; retains last known-good key with warning.
pub struct PipelineOrchestrator<T: HttpTransport + Clone + 'static> {
    env: PipelineEnvConfig,
    options: OrchestratorOptions,
    transport: T,
    backend: Arc<dyn Cue4ParseBackend>,
    db: Arc<Database>,
    quarantine: Arc<ProviderQuarantine>,
    logger: PipelineLogger,
}

impl<T: HttpTransport + Clone + 'static> PipelineOrchestrator<T> {
    pub fn new(
        env: PipelineEnvConfig,
        options: OrchestratorOptions,
        transport: T,
        backend: Arc<dyn Cue4ParseBackend>,
        db: Arc<Database>,
        quarantine: Arc<ProviderQuarantine>,
        logger: PipelineLogger,
    ) -> Self {
        Self {
            env,
            options,
            transport,
            backend,
            db,
            quarantine,
            logger,
        }
    }

    pub fn detect_build(&self) -> Option<DetectedBuild> {
        let mut overrides = self.options.detection_overrides.clone();
        if overrides.game_dir.is_none() && !overrides.disable_host_discovery {
            if let Ok(settings) = self.db.get_settings() {
                if let Some(manual) = settings.manual_fortnite_path {
                    if !manual.trim().is_empty() {
                        overrides.game_dir = Some(PathBuf::from(manual));
                    }
                }
            }
        }
        let detector = BuildDetector::new(self.logger.clone());
        detector.detect(&overrides)
    }

    pub fn config_adapter(&self) -> ConfigAdapter {
        ConfigAdapter::new(
            self.env.config_path.clone(),
            Some(Arc::clone(&self.db)),
            self.logger.clone(),
        )
    }

    pub fn model_resolver(&self) -> ModelResolver {
        ModelResolver::new(
            Arc::clone(&self.backend),
            Arc::clone(&self.db),
            ModelResolverConfig::new(self.env.models_cache_dir()),
            self.logger.clone(),
        )
    }

    /// Runs a complete unattended resolution cycle.
    /// When `force` is false and the detected build is already resolved + published,
    /// exits immediately with `Ok` without repeating resolution or re-exporting Tier 1 models.
    pub async fn run_cycle(&self, force: bool) -> CycleOutcome {
        let detected = match self.detect_build() {
            Some(b) => b,
            None => {
                let msg = "No installed Fortnite build matching ^\\d{1,3}\\.\\d{2}$ was detected"
                    .to_string();
                self.record_degraded(true, Some(&msg));
                return CycleOutcome {
                    exit_code: PipelineExitCode::NoBuild.code(),
                    skipped_already_resolved: false,
                    build: None,
                    provider: None,
                    published_config: self.config_adapter().read_current().ok().flatten(),
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: msg,
                };
            }
        };

        let adapter = self.config_adapter();
        let current_cfg = adapter.read_current().ok().flatten();
        let prev_resolved_build = self
            .db
            .get_pipeline_state(STATE_RESOLVED_BUILD)
            .ok()
            .flatten();

        // Persistence check: skip redundant cycle if this exact build is already resolved & valid,
        // game inventory is populated, AND Content/Paks + manifest did not mutate offline (mid-patch hotfix).
        let mut paks_mutated_offline = false;
        if !force {
            if let Some(ref cfg) = current_cfg {
                let already_recorded = prev_resolved_build.as_deref() == Some(detected.build.as_str());
                let usmap_ok = Path::new(&cfg.usmap_path).is_file();
                let inventory_ready = !self.options.enumerate_inventory
                    || self.db.count_game_inventory_cosmetics().unwrap_or(0) > 0;
                if already_recorded && cfg.build == detected.build && usmap_ok && inventory_ready {
                    let prev_fp = self
                        .db
                        .get_pipeline_state(STATE_RESOLVED_FINGERPRINT)
                        .ok()
                        .flatten();
                    let cur_fp = compute_watch_fingerprint(
                        &detected.paks_dir,
                        detected.manifest_path.as_deref(),
                    );
                    if let Some(ref saved_fp) = prev_fp {
                        if !saved_fp.is_empty() && saved_fp != &cur_fp {
                            paks_mutated_offline = true;
                            self.logger.info(
                                "pipeline_offline_pak_change_detected",
                                Some(&detected.build),
                                Some(&cfg.provider),
                                None,
                                Some("Content/Paks or manifest changed while app was closed; refreshing keys and inventory"),
                            );
                        }
                    }

                    if !paks_mutated_offline {
                        self.logger.debug(
                            "pipeline_cycle_skipped_up_to_date",
                            Some(&detected.build),
                            Some(&cfg.provider),
                            None,
                            Some("Installed build already resolved and published; skipping redundant cycle"),
                        );
                        return CycleOutcome {
                            exit_code: PipelineExitCode::Ok.code(),
                            skipped_already_resolved: true,
                            build: Some(detected.build),
                            provider: Some(cfg.provider.clone()),
                            published_config: Some(cfg.clone()),
                            cosmetics_enumerated: 0,
                            cosmetics_enriched: 0,
                            degraded: false,
                            message: "Build already resolved; skipped duplicate cycle".to_string(),
                        };
                    }
                }
            }
        }

        // New build detected -> invalidate Tier 2 cache without deleting Tier 1 exports of new build
        let is_new_build = prev_resolved_build.as_deref() != Some(detected.build.as_str());
        let resolver = self.model_resolver();
        if is_new_build {
            let _ = resolver.invalidate_for_new_build(&detected.build);
        }

        // Step 1: KeyResolver strict chain + KeyValidator (CUE4Parse pak probe)
        let http_keys = ResilientHttpClient::new(
            self.transport.clone(),
            self.env.http_timeout(),
            self.logger.clone(),
        )
        .with_base_backoff(self.options.retry_base_backoff);

        let key_cache: Arc<dyn LocalKeyCache> = Arc::new(SqliteKeyCache::new(Arc::clone(&self.db)));
        let key_resolver = KeyResolver::new(
            http_keys,
            Arc::clone(&self.quarantine),
            Some(key_cache),
            self.options.key_endpoints.clone(),
            self.logger.clone(),
        );
        let key_validator = KeyValidator::new(Arc::clone(&self.backend), self.logger.clone());

        let mut validated_key_holder = None;
        let key_res = key_resolver
            .resolve_and_validate_with_options(
                &detected.build,
                force || paks_mutated_offline,
                |candidate| {
                let validated = key_validator.validate(&detected, candidate)?;
                validated_key_holder = Some(validated);
                Ok(())
            })
            .await;

        let validated_key = match (key_res, validated_key_holder) {
            (Ok(_), Some(vk)) => vk,
            (Err(KeyResolutionError::AllCandidatesInvalid { reason, .. }), _) => {
                let warn = format!(
                    "{}; retaining last known-good configuration without blocking startup",
                    reason
                );
                self.record_degraded(true, Some(&warn));
                self.logger.warn(
                    "pipeline_degraded_invalid_key",
                    Some(&detected.build),
                    None,
                    None,
                    Some(&warn),
                );
                return CycleOutcome {
                    exit_code: PipelineExitCode::InvalidKey.code(),
                    skipped_already_resolved: false,
                    build: Some(detected.build),
                    provider: None,
                    published_config: current_cfg,
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: warn,
                };
            }
            (Err(KeyResolutionError::NoProviderAvailable { .. }), _) | (Ok(_), None) => {
                let warn = format!(
                    "No AES key provider available for build {} (all failed or quarantined); retaining last known-good configuration",
                    detected.build
                );
                self.record_degraded(true, Some(&warn));
                self.logger.warn(
                    "pipeline_degraded_no_provider",
                    Some(&detected.build),
                    None,
                    None,
                    Some(&warn),
                );
                return CycleOutcome {
                    exit_code: PipelineExitCode::NoProvider.code(),
                    skipped_already_resolved: false,
                    build: Some(detected.build),
                    provider: None,
                    published_config: current_cfg,
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: warn,
                };
            }
        };

        // Step 2: MappingsResolver (.usmap download + UE version coherence verification)
        let http_map = ResilientHttpClient::new(
            self.transport.clone(),
            self.env.http_timeout(),
            self.logger.clone(),
        )
        .with_base_backoff(self.options.retry_base_backoff);

        let mappings_resolver = MappingsResolver::new(
            http_map,
            Arc::clone(&self.quarantine),
            MappingsResolverConfig {
                mappings_index_url: self.options.mappings_index_url.clone(),
                cache_dir: self.env.mappings_cache_dir(),
            },
            self.logger.clone(),
        )
        .with_backend(Arc::clone(&self.backend))
        .with_local_discovery(!self.options.detection_overrides.disable_host_discovery);

        let validated_pair = match mappings_resolver
            .resolve_and_pair(&detected, validated_key)
            .await
        {
            Ok(pair) => pair,
            Err(MappingsError::IncoherentMappings(reason)) => {
                let warn = format!(
                    "Mappings incoherent for build {} ({}); full key+mappings pair invalidated, retaining previous good config",
                    detected.build, reason
                );
                self.record_degraded(true, Some(&warn));
                return CycleOutcome {
                    exit_code: PipelineExitCode::IncoherentMappings.code(),
                    skipped_already_resolved: false,
                    build: Some(detected.build),
                    provider: None,
                    published_config: current_cfg,
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: warn,
                };
            }
            Err(MappingsError::ProviderUnavailable(reason)) => {
                let warn = format!(
                    "Mappings provider unavailable for build {} ({}); retaining last known-good config",
                    detected.build, reason
                );
                self.record_degraded(true, Some(&warn));
                return CycleOutcome {
                    exit_code: PipelineExitCode::NoProvider.code(),
                    skipped_already_resolved: false,
                    build: Some(detected.build),
                    provider: None,
                    published_config: current_cfg,
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: warn,
                };
            }
        };

        // Step 3: Atomic ConfigAdapter publish (tmp + fsync + backup + rename)
        let published = match adapter.publish(&validated_pair) {
            Ok(cfg) => cfg,
            Err(err) => {
                let warn = format!("Failed publishing validated config atomically: {}", err);
                self.record_degraded(true, Some(&warn));
                return CycleOutcome {
                    exit_code: PipelineExitCode::PublishFailure.code(),
                    skipped_already_resolved: false,
                    build: Some(detected.build),
                    provider: Some(validated_pair.key_bundle().provider().to_string()),
                    published_config: current_cfg,
                    cosmetics_enumerated: 0,
                    cosmetics_enriched: 0,
                    degraded: true,
                    message: warn,
                };
            }
        };

        // Step 4: Sole-source game inventory enumeration + optional external enrichment
        let mut cosmetics_enumerated = 0usize;
        let mut cosmetics_enriched = 0usize;

        if self.options.enumerate_inventory {
            let inv = GameInventoryService::new(
                Arc::clone(&self.backend),
                Arc::clone(&self.db),
                self.logger.clone(),
            );
            match inv.enumerate_from_game(&detected, &published) {
                Ok(summary) => {
                    cosmetics_enumerated = summary.total_enumerated;
                    if self.options.enrich_external_metadata && cosmetics_enumerated > 0 {
                        if let Ok(enrichments) = api_client::fetch_external_metadata_enrichment(
                            self.env.api_key.as_deref(),
                            self.env.http_timeout(),
                        )
                        .await
                        {
                            if let Ok(cnt) = inv.apply_external_enrichment(&detected.build, &enrichments) {
                                cosmetics_enriched = cnt;
                            }
                        }
                    }
                }
                Err(err) => {
                    self.logger.warn(
                        "game_inventory_cycle_warning",
                        Some(&detected.build),
                        Some("cue4parse"),
                        None,
                        Some(&format!(
                            "Key+mappings published successfully, but game inventory enumeration reported: {}",
                            err
                        )),
                    );
                }
            }
        }

        // Step 5: Persist resolved build state & capture patch-diff snapshot so restarts & watcher never repeat cycles
        let fp = compute_watch_fingerprint(&detected.paks_dir, detected.manifest_path.as_deref());
        let _ = self.db.set_pipeline_state(STATE_RESOLVED_BUILD, &detected.build);
        let _ = self.db.set_pipeline_state(STATE_RESOLVED_FINGERPRINT, &fp);
        let _ = self
            .db
            .set_pipeline_state(STATE_LAST_RESOLVED_AT, &Utc::now().to_rfc3339());
        if cosmetics_enumerated > 0 {
            let _ = self.db.capture_build_snapshot(&detected.build);
        }
        self.record_degraded(false, None);

        CycleOutcome {
            exit_code: PipelineExitCode::Ok.code(),
            skipped_already_resolved: false,
            build: Some(detected.build),
            provider: Some(published.provider.clone()),
            published_config: Some(published),
            cosmetics_enumerated,
            cosmetics_enriched,
            degraded: false,
            message: format!(
                "Resolved, validated, and published keys+mappings ({} game cosmetics enumerated, {} externally enriched)",
                cosmetics_enumerated, cosmetics_enriched
            ),
        }
    }

    /// Verifies that the installed build, published AES key, `.usmap` header UE version,
    /// and (optionally) a specific cosmetic's game mesh asset are valid for `target_build`.
    pub fn verify_build(&self, target_build: &str, cosmetic_id: Option<&str>) -> (PipelineExitCode, String) {
        if !is_valid_build_version(target_build) {
            return (
                PipelineExitCode::NoBuild,
                format!("Invalid build format '{}'; expected ^\\d{{1,3}}\\.\\d{{2}}$", target_build),
            );
        }

        let detected = match self.detect_build() {
            Some(d) => d,
            None => {
                return (
                    PipelineExitCode::NoBuild,
                    "No installed Fortnite build detected".to_string(),
                )
            }
        };

        if detected.build != target_build {
            return (
                PipelineExitCode::NoBuild,
                format!(
                    "Installed build is '{}' which does not match requested --build '{}'",
                    detected.build, target_build
                ),
            );
        }

        let adapter = self.config_adapter();
        let cfg = match adapter.read_current() {
            Ok(Some(c)) if c.build == target_build => c,
            Ok(Some(c)) => {
                return (
                    PipelineExitCode::InvalidKey,
                    format!(
                        "Published config is for build '{}', not requested '{}'",
                        c.build, target_build
                    ),
                )
            }
            Ok(None) => {
                return (
                    PipelineExitCode::NoProvider,
                    "No published AES config found; run `keys resolve` first".to_string(),
                )
            }
            Err(e) => {
                return (
                    PipelineExitCode::PublishFailure,
                    format!("Published config unreadable: {}", e),
                )
            }
        };

        // Re-validate key via CUE4Parse KeyValidator
        let validator = KeyValidator::new(Arc::clone(&self.backend), self.logger.clone());
        let bundle = crate::pipeline::key_resolver::AesKeyBundle {
            build: cfg.build.clone(),
            main_key: cfg.main_key.clone(),
            dynamic_keys: cfg.dynamic_keys.clone(),
            provider: cfg.provider.clone(),
            fetched_at: cfg.published_at.clone(),
        };
        if let Err(err) = validator.validate(&detected, &bundle) {
            return (
                PipelineExitCode::InvalidKey,
                format!("KeyValidator rejected published key for build {}: {}", target_build, err),
            );
        }

        // Re-validate .usmap header UE coherence
        let http_dummy = ResilientHttpClient::new(
            self.transport.clone(),
            self.env.http_timeout(),
            self.logger.clone(),
        );
        let map_resolver = MappingsResolver::new(
            http_dummy,
            Arc::clone(&self.quarantine),
            MappingsResolverConfig {
                mappings_index_url: self.options.mappings_index_url.clone(),
                cache_dir: self.env.mappings_cache_dir(),
            },
            self.logger.clone(),
        )
        .with_backend(Arc::clone(&self.backend))
        .with_local_discovery(!self.options.detection_overrides.disable_host_discovery);
        if let Err(err) = map_resolver.verify_local_usmap_file(Path::new(&cfg.usmap_path), &detected) {
            return (
                PipelineExitCode::IncoherentMappings,
                format!("Mappings header verification failed: {}", err),
            );
        }

        // Optional cosmetic 3D model asset verification (exit code 15 if missing)
        if let Some(cid) = cosmetic_id {
            match self.db.get_cosmetic_by_id(cid) {
                Ok(Some(item)) => {
                    let resolved = self.model_resolver().resolve_cosmetic(
                        &item,
                        Some(&detected),
                        Some(&cfg),
                        true,
                    );
                    if resolved.model_path.is_none() {
                        return (
                            PipelineExitCode::NoModelAsset,
                            format!(
                                "No 3D model asset found for cosmetic '{}' (origin: {}, reason: {})",
                                cid,
                                resolved.origin,
                                resolved.fallback_reason.unwrap_or_else(|| "none".to_string())
                            ),
                        );
                    }
                }
                _ => {
                    return (
                        PipelineExitCode::NoModelAsset,
                        format!("Cosmetic '{}' not found in game inventory", cid),
                    );
                }
            }
        }

        (
            PipelineExitCode::Ok,
            format!(
                "Verified build {} (UE {}, provider {}, {} dynamic keys, mappings {})",
                detected.build,
                detected.expected_ue_version.display(),
                cfg.provider,
                cfg.dynamic_keys.len(),
                cfg.usmap_path
            ),
        )
    }

    /// Collects current pipeline health and status for `keys status` and UI diagnostics.
    pub fn status(&self) -> PipelineStatus {
        let detected = self.detect_build();
        let current_cfg = self.config_adapter().read_current().ok().flatten();
        let degraded = self
            .db
            .get_pipeline_state(STATE_DEGRADED)
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or(false);
        let degraded_warning = self
            .db
            .get_pipeline_state(STATE_DEGRADED_WARNING)
            .ok()
            .flatten()
            .filter(|s| !s.is_empty());
        let last_resolved_at = self
            .db
            .get_pipeline_state(STATE_LAST_RESOLVED_AT)
            .ok()
            .flatten();
        let quarantined_providers: Vec<String> = self
            .quarantine
            .active_entries(Utc::now())
            .into_iter()
            .map(|e| e.provider)
            .collect();

        let mappings_valid = match (&detected, &current_cfg) {
            (Some(det), Some(cfg)) if cfg.build == det.build => {
                Path::new(&cfg.usmap_path).is_file()
                    && fs::read(&cfg.usmap_path)
                        .ok()
                        .and_then(|b| crate::pipeline::mappings_resolver::parse_usmap_header(&b).ok())
                        .map(|h| {
                            h.declared_ue_version
                                .map(|ue| {
                                    ue == det.expected_ue_version
                                        || (det.source
                                            != crate::pipeline::build_detector::BuildSource::BuildVersion
                                            && (ue.major, ue.minor)
                                                >= (
                                                    det.expected_ue_version.major,
                                                    det.expected_ue_version.minor,
                                                ))
                                })
                                .unwrap_or(!h.has_versioning && h.compressed_size > 0)
                        })
                        .unwrap_or(false)
            }
            _ => false,
        };

        PipelineStatus {
            detected_build: detected.as_ref().map(|d| d.build.clone()),
            detected_source: detected.as_ref().map(|d| d.source.as_str().to_string()),
            expected_ue_version: detected.as_ref().map(|d| d.expected_ue_version.display()),
            published_build: current_cfg.as_ref().map(|c| c.build.clone()),
            key_provider: current_cfg.as_ref().map(|c| c.provider.clone()),
            key_validated: current_cfg.is_some(),
            dynamic_keys_count: current_cfg.as_ref().map(|c| c.dynamic_keys.len()).unwrap_or(0),
            usmap_path: current_cfg.as_ref().map(|c| c.usmap_path.clone()),
            mappings_valid,
            degraded,
            degraded_warning,
            game_cosmetics_count: self.db.count_game_inventory_cosmetics().unwrap_or(0),
            cached_models_count: self.db.count_valid_model_cache_entries().unwrap_or(0),
            last_resolved_at,
            quarantined_providers,
        }
    }

    fn record_degraded(&self, degraded: bool, warning: Option<&str>) {
        let _ = self
            .db
            .set_pipeline_state(STATE_DEGRADED, if degraded { "true" } else { "false" });
        let _ = self
            .db
            .set_pipeline_state(STATE_DEGRADED_WARNING, warning.unwrap_or(""));
    }
}

/// Computes a lightweight read-only metadata digest over `Content/Paks` and the launcher manifest
/// without holding open file descriptors or reading archive bodies (leak-free over 24h watch).
pub fn compute_watch_fingerprint(paks_dir: &Path, manifest_path: Option<&Path>) -> String {
    let mut hasher = Sha256::new();

    if let Some(mp) = manifest_path {
        if let Ok(meta) = fs::metadata(mp) {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            hasher.update(b"manifest:");
            hasher.update(mp.to_string_lossy().as_bytes());
            hasher.update(meta.len().to_le_bytes());
            hasher.update(mtime.to_le_bytes());
        }
    }

    if paks_dir.is_dir() {
        let mut entries: Vec<(String, u64, u64)> = Vec::new();
        if let Ok(rd) = fs::read_dir(paks_dir) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let lower = name.to_ascii_lowercase();
                if !(lower.ends_with(".pak")
                    || lower.ends_with(".utoc")
                    || lower.ends_with(".ucas"))
                {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    let mtime = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    entries.push((name, meta.len(), mtime));
                }
            }
        }
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, len, mtime) in entries {
            hasher.update(name.as_bytes());
            hasher.update(len.to_le_bytes());
            hasher.update(mtime.to_le_bytes());
        }
    }

    hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// Pure debouncing state machine for `UpdateWatcher`, separated for deterministic unit testing
/// (24h stability, zero repeated cycles, burst coalescing).
pub struct DebounceTracker {
    debounce: Duration,
    stable_fingerprint: String,
    pending_fingerprint: Option<String>,
    pending_since: Option<Instant>,
}

impl DebounceTracker {
    pub fn new(debounce: Duration, initial_fingerprint: String) -> Self {
        Self {
            debounce,
            stable_fingerprint: initial_fingerprint,
            pending_fingerprint: None,
            pending_since: None,
        }
    }

    /// Feeds the latest observed fingerprint at `now`.
    /// Returns `Some(new_fingerprint)` ONLY once changes have remained settled for `debounce`.
    pub fn observe(&mut self, current_fingerprint: &str, now: Instant) -> Option<String> {
        if current_fingerprint == self.stable_fingerprint {
            // Reverted or unchanged -> clear any pending timer
            self.pending_fingerprint = None;
            self.pending_since = None;
            return None;
        }

        match self.pending_fingerprint.as_deref() {
            Some(prev_pending) if prev_pending == current_fingerprint => {
                if let Some(since) = self.pending_since {
                    if now.duration_since(since) >= self.debounce {
                        self.stable_fingerprint = current_fingerprint.to_string();
                        self.pending_fingerprint = None;
                        self.pending_since = None;
                        return Some(self.stable_fingerprint.clone());
                    }
                }
            }
            _ => {
                // New or ongoing mutation -> start/reset debounce window
                self.pending_fingerprint = Some(current_fingerprint.to_string());
                self.pending_since = Some(now);
            }
        }

        None
    }

    pub fn stable_fingerprint(&self) -> &str {
        &self.stable_fingerprint
    }
}

/// Watches `Content/Paks` and the launcher manifest with configurable debounce (default 30s).
/// Persists resolved build state in SQLite to guarantee zero repeated cycles across restarts
/// and leak-free 24h continuous execution.
pub struct UpdateWatcher<T: HttpTransport + Clone + 'static> {
    orchestrator: Arc<PipelineOrchestrator<T>>,
    debounce: Duration,
    poll_interval: Duration,
    logger: PipelineLogger,
}

impl<T: HttpTransport + Clone + 'static> UpdateWatcher<T> {
    pub fn new(
        orchestrator: Arc<PipelineOrchestrator<T>>,
        debounce: Duration,
        logger: PipelineLogger,
    ) -> Self {
        // Poll every min(2s, debounce/4) so debounce timing is responsive without CPU spin
        let poll_ms = (debounce.as_millis() as u64 / 4).clamp(50, 2_000);
        Self {
            orchestrator,
            debounce,
            poll_interval: Duration::from_millis(poll_ms),
            logger,
        }
    }

    pub fn with_poll_interval(mut self, poll_interval: Duration) -> Self {
        self.poll_interval = poll_interval;
        self
    }

    /// Runs the unattended watch loop until `stop_flag` is set to true.
    /// Invokes `on_cycle` whenever a startup or debounced update cycle executes.
    pub async fn run_until<F>(&self, stop_flag: Arc<AtomicBool>, mut on_cycle: F)
    where
        F: FnMut(&CycleOutcome),
    {
        // Initial non-blocking reconciliation (no-op if persisted state already matches installed build)
        let initial_outcome = self.orchestrator.run_cycle(false).await;
        on_cycle(&initial_outcome);

        // If a Fortnite update just landed before remote AES keys / .usmap were published,
        // retry periodically (every 3 minutes) until resolved; zero retries once healthy!
        let mut degraded_retry_pending = initial_outcome.degraded;
        let mut last_degraded_attempt = Instant::now();
        let degraded_retry_interval = Duration::from_secs(180);

        let initial_fp = self
            .current_watch_fingerprint()
            .or_else(|| {
                self.orchestrator
                    .db
                    .get_pipeline_state(STATE_RESOLVED_FINGERPRINT)
                    .ok()
                    .flatten()
            })
            .unwrap_or_default();

        let mut tracker = DebounceTracker::new(self.debounce, initial_fp);

        self.logger.info(
            "watcher_started",
            initial_outcome.build.as_deref(),
            Some("update_watcher"),
            None,
            Some(&format!(
                "Watching Content/Paks and launcher manifest with {}ms debounce",
                self.debounce.as_millis()
            )),
        );

        let mut ticker = tokio::time::interval(self.poll_interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        while !stop_flag.load(Ordering::Relaxed) {
            ticker.tick().await;
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }

            if let Some(fp) = self.current_watch_fingerprint() {
                if let Some(settled_fp) = tracker.observe(&fp, Instant::now()) {
                    let prev_fp = self
                        .orchestrator
                        .db
                        .get_pipeline_state(STATE_RESOLVED_FINGERPRINT)
                        .ok()
                        .flatten();
                    let paks_actually_changed = prev_fp.as_deref() != Some(settled_fp.as_str());
                    self.logger.info(
                        "watcher_change_settled",
                        None,
                        Some("update_watcher"),
                        None,
                        Some(&format!(
                            "Paks/manifest change settled after {}ms debounce (fp={}..., changed={})",
                            self.debounce.as_millis(),
                            &settled_fp[..settled_fp.len().min(12)],
                            paks_actually_changed
                        )),
                    );
                    let outcome = self.orchestrator.run_cycle(paks_actually_changed).await;
                    degraded_retry_pending = outcome.degraded;
                    if outcome.degraded {
                        last_degraded_attempt = Instant::now();
                    }
                    on_cycle(&outcome);
                    continue;
                }
            }

            if degraded_retry_pending && last_degraded_attempt.elapsed() >= degraded_retry_interval {
                self.logger.info(
                    "watcher_degraded_retry",
                    None,
                    Some("update_watcher"),
                    None,
                    Some("Retrying key/mappings resolution after earlier post-patch degraded state"),
                );
                let outcome = self.orchestrator.run_cycle(false).await;
                degraded_retry_pending = outcome.degraded;
                last_degraded_attempt = Instant::now();
                on_cycle(&outcome);
            }
        }

        self.logger.info(
            "watcher_stopped",
            None,
            Some("update_watcher"),
            None,
            Some("UpdateWatcher stopped cleanly"),
        );
    }

    fn current_watch_fingerprint(&self) -> Option<String> {
        let quiet_logger = PipelineLogger::new(
            crate::pipeline::env_config::LogLevel::Error,
            None,
        );
        let mut overrides = self.orchestrator.options.detection_overrides.clone();
        if overrides.game_dir.is_none() && !overrides.disable_host_discovery {
            if let Ok(settings) = self.orchestrator.db.get_settings() {
                if let Some(manual) = settings.manual_fortnite_path {
                    if !manual.trim().is_empty() {
                        overrides.game_dir = Some(PathBuf::from(manual));
                    }
                }
            }
        }
        let detected = BuildDetector::new(quiet_logger).detect(&overrides)?;
        Some(compute_watch_fingerprint(
            &detected.paks_dir,
            detected.manifest_path.as_deref(),
        ))
    }
}

/// Convenience helper for locating extra launcher manifest paths when watching a specific game dir.
pub fn find_manifest_for_game_dir(game_dir: &Path) -> Option<PathBuf> {
    let cloud = game_dir.join("Cloud").join("cloudcontent.json");
    if cloud.is_file() {
        return Some(cloud);
    }
    let bv = game_dir.join("Engine").join("Build").join("Build.version");
    if bv.is_file() {
        return Some(bv);
    }
    None
}
