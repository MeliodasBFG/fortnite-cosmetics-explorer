use crate::pipeline::build_detector::{extract_build_version, DetectedBuild, UeVersion};
use crate::pipeline::cue4parse_bridge::{Cue4ParseBackend, VerifyUsmapRequest};
use crate::pipeline::http_client::{FetchError, HttpTransport, ResilientHttpClient};
use crate::pipeline::key_validator::ValidatedKeyBundle;
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::quarantine::ProviderQuarantine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const USMAP_MAGIC: u16 = 0x30C4;
pub const PROVIDER_MAPPINGS_UADB: &str = "uedb_mappings";
pub const PROVIDER_MAPPINGS_CENTRAL: &str = "fortnite_central_mappings";
pub const PROVIDER_MAPPINGS_LOCAL_DISCOVERY: &str = "local_usmap_discovery";
pub const DEFAULT_MAPPINGS_API_URL: &str = "https://uedb.dev/svc/api/v1/fortnite/mappings";
pub const FALLBACK_MAPPINGS_CENTRAL_URL: &str = "https://fortnitecentral.genxgames.gg/api/v1/mappings";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsmapHeaderInfo {
    pub usmap_version: u8,
    pub has_versioning: bool,
    pub file_version_ue4: i32,
    pub file_version_ue5: i32,
    pub compression_method: u8,
    pub compressed_size: u32,
    pub decompressed_size: u32,
    pub declared_ue_version: Option<UeVersion>,
}

/// Parses the binary `.usmap` header following CUE4Parse `UsmapParser.cs` specification
/// (`EUsmapVersion`: Initial=0, PackageVersioning=1, LongFName=2, LargeEnums=3,
/// ExplicitEnumValues=4, EngineVersioning=5).
pub fn parse_usmap_header(bytes: &[u8]) -> Result<UsmapHeaderInfo, String> {
    let mut cursor = 0usize;

    let read_u8 = |cur: &mut usize| -> Result<u8, String> {
        if *cur + 1 > bytes.len() {
            return Err("truncated .usmap header (u8)".to_string());
        }
        let v = bytes[*cur];
        *cur += 1;
        Ok(v)
    };
    let read_u16 = |cur: &mut usize| -> Result<u16, String> {
        if *cur + 2 > bytes.len() {
            return Err("truncated .usmap header (u16)".to_string());
        }
        let v = u16::from_le_bytes([bytes[*cur], bytes[*cur + 1]]);
        *cur += 2;
        Ok(v)
    };
    let read_u32 = |cur: &mut usize| -> Result<u32, String> {
        if *cur + 4 > bytes.len() {
            return Err("truncated .usmap header (u32)".to_string());
        }
        let v = u32::from_le_bytes([
            bytes[*cur],
            bytes[*cur + 1],
            bytes[*cur + 2],
            bytes[*cur + 3],
        ]);
        *cur += 4;
        Ok(v)
    };
    let read_i32 = |cur: &mut usize| -> Result<i32, String> {
        Ok(read_u32(cur)? as i32)
    };

    let magic = read_u16(&mut cursor)?;
    if magic != USMAP_MAGIC {
        return Err(format!(
            "invalid .usmap magic: expected 0x{:04X}, got 0x{:04X}",
            USMAP_MAGIC, magic
        ));
    }

    let usmap_version = read_u8(&mut cursor)?;
    if usmap_version > 5 {
        return Err(format!("unsupported .usmap format version {}", usmap_version));
    }

    let mut has_versioning = false;
    let mut file_version_ue4 = 0i32;
    let mut file_version_ue5 = 0i32;
    let mut explicit_engine_ue: Option<UeVersion> = None;

    if usmap_version >= 1 {
        let ver_flag = read_u32(&mut cursor)?;
        if ver_flag > 1 {
            return Err(format!("invalid .usmap bHasVersioning flag: {}", ver_flag));
        }
        has_versioning = ver_flag == 1;
        if has_versioning {
            file_version_ue4 = read_i32(&mut cursor)?;
            file_version_ue5 = read_i32(&mut cursor)?;
            let custom_ver_count = read_u32(&mut cursor)?;
            // Guard against corrupted huge counts
            if custom_ver_count > 4096 {
                return Err(format!(
                    "unreasonable .usmap custom version count: {}",
                    custom_ver_count
                ));
            }
            let skip_bytes = (custom_ver_count as usize) * 20; // 16-byte FGuid + 4-byte i32
            if cursor + skip_bytes + 4 > bytes.len() {
                return Err("truncated .usmap custom versions block".to_string());
            }
            cursor += skip_bytes;
            let _net_cl = read_u32(&mut cursor)?;
        }
    }

    // EUsmapVersion.EngineVersioning (5): optional explicit engine version (major u16, minor u16, patch u16)
    if usmap_version >= 5 && has_versioning {
        if cursor + 6 <= bytes.len() {
            let eng_major = read_u16(&mut cursor)?;
            let eng_minor = read_u16(&mut cursor)?;
            let _eng_patch = read_u16(&mut cursor)?;
            if (4..=6).contains(&eng_major) {
                explicit_engine_ue = Some(UeVersion::new(eng_major as u32, eng_minor as u32));
            }
        }
    }

    let compression_method = read_u8(&mut cursor)?;
    if compression_method > 3 {
        return Err(format!(
            "unknown .usmap compression method {}",
            compression_method
        ));
    }
    let compressed_size = read_u32(&mut cursor)?;
    let decompressed_size = read_u32(&mut cursor)?;

    if cursor + (compressed_size as usize) > bytes.len() {
        return Err(format!(
            "truncated .usmap payload: header declares {} compressed bytes, only {} available",
            compressed_size,
            bytes.len().saturating_sub(cursor)
        ));
    }

    let declared_ue_version = explicit_engine_ue
        .or_else(|| UeVersion::from_usmap_file_version(file_version_ue4, file_version_ue5));

    Ok(UsmapHeaderInfo {
        usmap_version,
        has_versioning,
        file_version_ue4,
        file_version_ue5,
        compression_method,
        compressed_size,
        decompressed_size,
        declared_ue_version,
    })
}

/// Builds a valid minimal `.usmap` binary payload declaring the specified `UeVersion`.
/// Useful for deterministic offline fixture generation and unit testing.
pub fn build_synthetic_usmap_bytes(ue_version: UeVersion) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&USMAP_MAGIC.to_le_bytes());
    out.push(3u8); // EUsmapVersion.LargeEnums (widely standard)
    out.extend_from_slice(&1u32.to_le_bytes()); // bHasVersioning = true
    let (ue4_ver, ue5_ver) = if ue_version.major == 4 {
        (522i32, 0i32)
    } else {
        (522i32, ue_version.representative_ue5_file_version())
    };
    out.extend_from_slice(&ue4_ver.to_le_bytes());
    out.extend_from_slice(&ue5_ver.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // CustomVersionsCount = 0
    out.extend_from_slice(&0u32.to_le_bytes()); // NetCL = 0
    out.push(0u8); // Compression = None
    // Minimal empty uncompressed payload (0 names, 0 enums, 0 structs)
    let payload = [0u8; 12];
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    out
}

/// Validated `.usmap` mappings proven coherent with the target build's UE version.
#[derive(Debug, Clone)]
pub struct ValidatedMappings {
    build: String,
    usmap_path: PathBuf,
    header: UsmapHeaderInfo,
    provider: String,
}

impl ValidatedMappings {
    pub fn build(&self) -> &str {
        &self.build
    }

    pub fn usmap_path(&self) -> &Path {
        &self.usmap_path
    }

    pub fn header(&self) -> &UsmapHeaderInfo {
        &self.header
    }

    pub fn provider(&self) -> &str {
        &self.provider
    }
}

/// Sealed pair combining a validated AES key bundle and coherent `.usmap` mappings
/// for the exact same build. Incoherent mappings invalidate the entire pair.
#[derive(Debug, Clone)]
pub struct ValidatedKeyMappingsPair {
    key_bundle: ValidatedKeyBundle,
    mappings: ValidatedMappings,
}

impl ValidatedKeyMappingsPair {
    pub fn build(&self) -> &str {
        self.key_bundle.build()
    }

    pub fn key_bundle(&self) -> &ValidatedKeyBundle {
        &self.key_bundle
    }

    pub fn mappings(&self) -> &ValidatedMappings {
        &self.mappings
    }
}

#[derive(Debug, Clone)]
pub enum MappingsError {
    ProviderUnavailable(String),
    IncoherentMappings(String),
}

impl std::fmt::Display for MappingsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ProviderUnavailable(msg) => write!(f, "mappings provider unavailable: {}", msg),
            Self::IncoherentMappings(msg) => write!(f, "incoherent .usmap mappings: {}", msg),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MappingsResolverConfig {
    pub mappings_index_url: String,
    pub cache_dir: PathBuf,
}

/// Resolves and verifies `.usmap` mappings for a specific Fortnite build.
/// Verifies `.usmap` binary header UE version coherence against `DetectedBuild`.
/// Any incoherence invalidates the complete `{key, mappings}` pair.
pub struct MappingsResolver<T: HttpTransport> {
    http: ResilientHttpClient<T>,
    quarantine: Arc<ProviderQuarantine>,
    config: MappingsResolverConfig,
    logger: PipelineLogger,
    backend: Option<Arc<dyn Cue4ParseBackend>>,
    allow_local_tool_discovery: bool,
}

impl<T: HttpTransport> MappingsResolver<T> {
    pub fn new(
        http: ResilientHttpClient<T>,
        quarantine: Arc<ProviderQuarantine>,
        config: MappingsResolverConfig,
        logger: PipelineLogger,
    ) -> Self {
        Self {
            http,
            quarantine,
            config,
            logger,
            backend: None,
            allow_local_tool_discovery: false,
        }
    }

    pub fn with_backend(mut self, backend: Arc<dyn Cue4ParseBackend>) -> Self {
        self.backend = Some(backend);
        self
    }

    pub fn with_local_discovery(mut self, enabled: bool) -> Self {
        self.allow_local_tool_discovery = enabled;
        self
    }

    /// Resolves `.usmap` for `detected_build`, validates its binary header UE version against
    /// `detected_build.expected_ue_version`, and binds it to `validated_keys`.
    /// If incoherent, invalidates the entire pair and removes any invalid cached `.usmap`.
    pub async fn resolve_and_pair_with_same_major_fallback(
        &self,
        detected_build: &DetectedBuild,
        validated_keys: ValidatedKeyBundle,
    ) -> Result<ValidatedKeyMappingsPair, MappingsError> {
        match self
            .resolve_and_pair(detected_build, validated_keys.clone())
            .await
        {
            Ok(pair) => Ok(pair),
            Err(MappingsError::ProviderUnavailable(orig_err)) => {
                let target_major = detected_build.build.split('.').next().unwrap_or("");
                if target_major.is_empty() || !self.config.cache_dir.is_dir() {
                    return Err(MappingsError::ProviderUnavailable(orig_err));
                }
                let mut candidates: Vec<PathBuf> = fs::read_dir(&self.config.cache_dir)
                    .ok()
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_file()
                            && p.extension()
                                .and_then(|e| e.to_str())
                                .map(|s| s.eq_ignore_ascii_case("usmap"))
                                .unwrap_or(false)
                            && p.file_stem()
                                .and_then(|s| s.to_str())
                                .map(|s| s.starts_with(&format!("{}.", target_major)))
                                .unwrap_or(false)
                    })
                    .collect();
                candidates.sort();
                candidates.reverse();

                for cand in candidates {
                    if let Ok(bytes) = fs::read(&cand) {
                        if let Ok(header) = parse_usmap_header(&bytes) {
                            let ue_ok = header
                                .declared_ue_version
                                .map(|v| v == detected_build.expected_ue_version)
                                .unwrap_or(true);
                            if ue_ok {
                                self.logger.warn(
                                    "mappings_same_major_fallback",
                                    Some(&detected_build.build),
                                    Some(PROVIDER_MAPPINGS_LOCAL_DISCOVERY),
                                    Some(&cand.to_string_lossy()),
                                    Some("Remote mappings providers returned 404/unavailable; using coherent same-season cached .usmap"),
                                );
                                let mappings = ValidatedMappings {
                                    build: detected_build.build.clone(),
                                    usmap_path: cand,
                                    provider: PROVIDER_MAPPINGS_LOCAL_DISCOVERY.to_string(),
                                    header,
                                };
                                return Ok(ValidatedKeyMappingsPair {
                                    key_bundle: validated_keys,
                                    mappings,
                                });
                            }
                        }
                    }
                }
                Err(MappingsError::ProviderUnavailable(orig_err))
            }
            Err(other) => Err(other),
        }
    }

    pub async fn resolve_and_pair(
        &self,
        detected_build: &DetectedBuild,
        validated_keys: ValidatedKeyBundle,
    ) -> Result<ValidatedKeyMappingsPair, MappingsError> {
        if validated_keys.build() != detected_build.build {
            let reason = format!(
                "key bundle build ({}) does not match detected build ({}); invalidating full pair",
                validated_keys.build(),
                detected_build.build
            );
            self.logger.error(
                "mappings_pair_invalidated",
                Some(&detected_build.build),
                None,
                None,
                Some(&reason),
            );
            return Err(MappingsError::IncoherentMappings(reason));
        }

        let cached_path = self.cache_path_for_build(&detected_build.build);

        // 1. Check local cached .usmap for the exact build
        if cached_path.is_file() {
            if let Ok(bytes) = fs::read(&cached_path) {
                match self.verify_usmap_coherence(&bytes, detected_build, &cached_path, "local_cache") {
                    Ok(header) => {
                        return Ok(ValidatedKeyMappingsPair {
                            key_bundle: validated_keys,
                            mappings: ValidatedMappings {
                                build: detected_build.build.clone(),
                                usmap_path: cached_path,
                                header,
                                provider: "local_cache".to_string(),
                            },
                        });
                    }
                    Err(reason) => {
                        // Purge corrupted/incoherent cached file and re-fetch
                        let _ = fs::remove_file(&cached_path);
                        self.logger.warn(
                            "cached_usmap_purged",
                            Some(&detected_build.build),
                            Some("local_cache"),
                            Some(&cached_path.to_string_lossy()),
                            Some(&reason),
                        );
                    }
                }
            }
        }

        // 2-3. Remote mappings provider chain (primary configured URL + fallback public endpoint
        //      when using the default URL; isolated unit tests with custom URLs only hit their URL).
        let mut remote_providers: Vec<(&'static str, String)> = vec![(
            if self.config.mappings_index_url == DEFAULT_MAPPINGS_API_URL {
                PROVIDER_MAPPINGS_UADB
            } else {
                PROVIDER_MAPPINGS_CENTRAL
            },
            self.config.mappings_index_url.clone(),
        )];
        if self.config.mappings_index_url == DEFAULT_MAPPINGS_API_URL {
            remote_providers.push((
                PROVIDER_MAPPINGS_CENTRAL,
                FALLBACK_MAPPINGS_CENTRAL_URL.to_string(),
            ));
        }

        let mut remote_failure: Option<MappingsError> = None;
        let mut downloaded: Option<(Vec<u8>, &'static str)> = None;

        for (prov_name, index_url) in &remote_providers {
            if let Some(remaining) = self.quarantine.remaining_seconds(prov_name, Utc::now()) {
                remote_failure = Some(MappingsError::ProviderUnavailable(format!(
                    "mappings provider '{}' quarantined for {}s more",
                    prov_name, remaining
                )));
                continue;
            }

            match self
                .http
                .get_text(prov_name, Some(&detected_build.build), index_url, &[])
                .await
            {
                Ok(index_text) => {
                    match select_mapping_url_for_build(&index_text, &detected_build.build) {
                        Ok(download_url) => {
                            match self
                                .http
                                .get_bytes(
                                    prov_name,
                                    Some(&detected_build.build),
                                    &download_url,
                                    &[],
                                )
                                .await
                            {
                                Ok(b) => {
                                    downloaded = Some((b, prov_name));
                                    break;
                                }
                                Err(FetchError::QuarantineTriggered { status, reason }) => {
                                    self.quarantine.quarantine(
                                        prov_name,
                                        status,
                                        &reason,
                                        Some(&detected_build.build),
                                        Utc::now(),
                                    );
                                    remote_failure =
                                        Some(MappingsError::ProviderUnavailable(reason));
                                }
                                Err(err) => {
                                    remote_failure =
                                        Some(MappingsError::ProviderUnavailable(err.to_string()));
                                }
                            }
                        }
                        Err(reason) => {
                            if remote_providers.len() == 1 {
                                return Err(MappingsError::IncoherentMappings(reason));
                            }
                            remote_failure = Some(MappingsError::IncoherentMappings(reason));
                        }
                    }
                }
                Err(FetchError::QuarantineTriggered { status, reason }) => {
                    self.quarantine.quarantine(
                        prov_name,
                        status,
                        &reason,
                        Some(&detected_build.build),
                        Utc::now(),
                    );
                    remote_failure = Some(MappingsError::ProviderUnavailable(reason));
                }
                Err(err) => {
                    remote_failure = Some(MappingsError::ProviderUnavailable(err.to_string()));
                }
            }
        }

        // 4. Fallback: exact-build local `.usmap` discovery on host (disabled in isolated tests)
        if downloaded.is_none() && self.allow_local_tool_discovery {
            if let Some(local_src) = discover_local_usmap_for_build(&detected_build.build) {
                if let Ok(bytes) = fs::read(&local_src) {
                    self.logger.info(
                        "mappings_local_discovery_hit",
                        Some(&detected_build.build),
                        Some(PROVIDER_MAPPINGS_LOCAL_DISCOVERY),
                        Some(&local_src.to_string_lossy()),
                        Some("Found local exact-build .usmap after remote mappings endpoint failed"),
                    );
                    downloaded = Some((bytes, PROVIDER_MAPPINGS_LOCAL_DISCOVERY));
                }
            }
        }

        // 4b. Patch-day fallback: coherent same-major-season cached `.usmap` (e.g. 44.00.usmap for 44.10)
        //     when ALL remote mappings APIs returned 404/unavailable (disabled in isolated tests)
        if downloaded.is_none()
            && self.allow_local_tool_discovery
            && matches!(remote_failure, Some(MappingsError::ProviderUnavailable(_)) | None)
        {
            let target_major = detected_build.build.split('.').next().unwrap_or("");
            if !target_major.is_empty() && self.config.cache_dir.is_dir() {
                let mut candidates: Vec<PathBuf> = fs::read_dir(&self.config.cache_dir)
                    .ok()
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_file()
                            && p.extension()
                                .and_then(|e| e.to_str())
                                .map(|s| s.eq_ignore_ascii_case("usmap"))
                                .unwrap_or(false)
                            && p.file_stem()
                                .and_then(|s| s.to_str())
                                .map(|s| s.starts_with(&format!("{}.", target_major)))
                                .unwrap_or(false)
                    })
                    .collect();
                candidates.sort();
                candidates.reverse();
                for cand in candidates {
                    if let Ok(bytes) = fs::read(&cand) {
                        if self
                            .verify_usmap_coherence(
                                &bytes,
                                detected_build,
                                &cand,
                                PROVIDER_MAPPINGS_LOCAL_DISCOVERY,
                            )
                            .is_ok()
                        {
                            self.logger.warn(
                                "mappings_same_major_fallback",
                                Some(&detected_build.build),
                                Some(PROVIDER_MAPPINGS_LOCAL_DISCOVERY),
                                Some(&cand.to_string_lossy()),
                                Some("Remote mappings APIs unavailable; using coherent same-season cached .usmap"),
                            );
                            downloaded = Some((bytes, PROVIDER_MAPPINGS_LOCAL_DISCOVERY));
                            break;
                        }
                    }
                }
            }
        }

        let (usmap_bytes, chosen_provider) = match downloaded {
            Some(pair) => pair,
            None => {
                return Err(remote_failure.unwrap_or_else(|| {
                    MappingsError::ProviderUnavailable("no mappings provider succeeded".to_string())
                }));
            }
        };

        // 5. Verify .usmap binary header UE version matches detected build
        let header = self
            .verify_usmap_coherence(
                &usmap_bytes,
                detected_build,
                &cached_path,
                chosen_provider,
            )
            .map_err(MappingsError::IncoherentMappings)?;

        // 6. Write verified .usmap atomically into local mappings cache
        if let Some(parent) = cached_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| MappingsError::ProviderUnavailable(format!("failed creating mappings cache dir: {}", e)))?;
        }
        let tmp_path = cached_path.with_extension(format!("usmap.tmp.{}", uuid::Uuid::new_v4()));
        fs::write(&tmp_path, &usmap_bytes)
            .map_err(|e| MappingsError::ProviderUnavailable(format!("failed writing temp .usmap: {}", e)))?;
        if let Err(e) = fs::rename(&tmp_path, &cached_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(MappingsError::ProviderUnavailable(format!(
                "failed committing .usmap cache file: {}",
                e
            )));
        }

        self.logger.info(
            "mappings_validated",
            Some(&detected_build.build),
            Some(chosen_provider),
            Some(&cached_path.to_string_lossy()),
            Some(&format!(
                "Validated .usmap header UE {} matching build {}",
                header
                    .declared_ue_version
                    .map(|u| u.display())
                    .unwrap_or_else(|| "unknown".to_string()),
                detected_build.build
            )),
        );

        Ok(ValidatedKeyMappingsPair {
            key_bundle: validated_keys,
            mappings: ValidatedMappings {
                build: detected_build.build.clone(),
                usmap_path: cached_path,
                header,
                provider: chosen_provider.to_string(),
            },
        })
    }

    pub fn verify_local_usmap_file(
        &self,
        usmap_path: &Path,
        detected_build: &DetectedBuild,
    ) -> Result<UsmapHeaderInfo, String> {
        let bytes = fs::read(usmap_path)
            .map_err(|e| format!("failed reading .usmap file {}: {}", usmap_path.display(), e))?;
        self.verify_usmap_coherence(&bytes, detected_build, usmap_path, "local_file")
    }

    fn verify_usmap_coherence(
        &self,
        bytes: &[u8],
        detected_build: &DetectedBuild,
        path: &Path,
        provider: &str,
    ) -> Result<UsmapHeaderInfo, String> {
        let mut header = parse_usmap_header(bytes).map_err(|err| {
            self.logger.error(
                "mappings_header_invalid",
                Some(&detected_build.build),
                Some(provider),
                Some(&path.to_string_lossy()),
                Some(&err),
            );
            err
        })?;

        if let Some(declared) = header.declared_ue_version {
            if declared != detected_build.expected_ue_version {
                // Future-proofing: if Fortnite upgrades Unreal Engine (e.g. 5.9 / 6.0) on a future
                // build without a Build.version file, expected_ue_version is only a lower-bound
                // heuristic. If the exact-build .usmap declares a NEWER UE version AND CUE4Parse
                // deserializes it cleanly, accept it; ALWAYS reject older/stale .usmap files.
                let is_newer_ue = (declared.major, declared.minor)
                    > (
                        detected_build.expected_ue_version.major,
                        detected_build.expected_ue_version.minor,
                    );
                let heuristic_source =
                    detected_build.source != crate::pipeline::build_detector::BuildSource::BuildVersion;

                if is_newer_ue && heuristic_source {
                    if let Some(ref backend) = self.backend {
                        let verify_path = if path.is_file() {
                            (path.to_path_buf(), false)
                        } else {
                            let tmp = std::env::temp_dir()
                                .join(format!("fce_verify_ue_{}.usmap", uuid::Uuid::new_v4()));
                            fs::write(&tmp, bytes).map_err(|e| {
                                format!("failed staging .usmap for CUE4Parse verification: {}", e)
                            })?;
                            (tmp, true)
                        };
                        let verify_res = backend.verify_usmap(&VerifyUsmapRequest {
                            usmap_path: verify_path.0.clone(),
                        });
                        if verify_path.1 {
                            let _ = fs::remove_file(&verify_path.0);
                        }
                        if let Ok(resp) = verify_res {
                            if resp.ok && resp.type_count > 0 {
                                self.logger.info(
                                    "mappings_future_ue_verified",
                                    Some(&detected_build.build),
                                    Some(provider),
                                    Some(&path.to_string_lossy()),
                                    Some(&format!(
                                        "Accepted newer UE {} .usmap for future build {} after CUE4Parse verification ({} types)",
                                        declared.display(),
                                        detected_build.build,
                                        resp.type_count
                                    )),
                                );
                                return Ok(header);
                            }
                        }
                    }
                }

                let reason = format!(
                    ".usmap declares UE {} (FileVersionUE5={}) but build {} requires UE {}; invalidating full key+mappings pair",
                    declared.display(),
                    header.file_version_ue5,
                    detected_build.build,
                    detected_build.expected_ue_version.display()
                );
                self.logger.error(
                    "mappings_ue_version_mismatch",
                    Some(&detected_build.build),
                    Some(provider),
                    Some(&path.to_string_lossy()),
                    Some(&reason),
                );
                return Err(reason);
            }
            return Ok(header);
        }

        // Modern v5 .usmap files (e.g. Fortnite 44.00+) may omit package versioning (`bHasVersioning = 0`).
        // Accept them ONLY when CUE4Parse explicitly verifies the `.usmap` deserializes cleanly.
        if !header.has_versioning {
            if let Some(ref backend) = self.backend {
                let verify_path = if path.is_file() {
                    (path.to_path_buf(), false)
                } else {
                    let tmp = std::env::temp_dir()
                        .join(format!("fce_verify_{}.usmap", uuid::Uuid::new_v4()));
                    fs::write(&tmp, bytes).map_err(|e| {
                        format!("failed staging .usmap for CUE4Parse verification: {}", e)
                    })?;
                    (tmp, true)
                };

                let verify_res = backend.verify_usmap(&VerifyUsmapRequest {
                    usmap_path: verify_path.0.clone(),
                });
                if verify_path.1 {
                    let _ = fs::remove_file(&verify_path.0);
                }

                match verify_res {
                    Ok(resp) if resp.ok && resp.type_count > 0 => {
                        header.declared_ue_version = Some(detected_build.expected_ue_version);
                        self.logger.info(
                            "mappings_verified_via_cue4parse",
                            Some(&detected_build.build),
                            Some(provider),
                            Some(&path.to_string_lossy()),
                            Some(&format!(
                                "Verified unversioned v{} .usmap via CUE4Parse ({} types, {} enums) for build {}",
                                header.usmap_version, resp.type_count, resp.enum_count, detected_build.build
                            )),
                        );
                        return Ok(header);
                    }
                    Ok(resp) => {
                        let reason = resp.error.unwrap_or_else(|| {
                            "CUE4Parse rejected unversioned .usmap (0 types)".to_string()
                        });
                        self.logger.error(
                            "mappings_cue4parse_verify_failed",
                            Some(&detected_build.build),
                            Some(provider),
                            Some(&path.to_string_lossy()),
                            Some(&reason),
                        );
                        return Err(reason);
                    }
                    Err(err) => {
                        self.logger.error(
                            "mappings_cue4parse_verify_error",
                            Some(&detected_build.build),
                            Some(provider),
                            Some(&path.to_string_lossy()),
                            Some(&err),
                        );
                        return Err(err);
                    }
                }
            }
        }

        let reason = format!(
            ".usmap header does not declare a recognizable UE version (ue4={}, ue5={}); invalidating key+mappings pair",
            header.file_version_ue4, header.file_version_ue5
        );
        self.logger.error(
            "mappings_ue_version_missing",
            Some(&detected_build.build),
            Some(provider),
            Some(&path.to_string_lossy()),
            Some(&reason),
        );
        Err(reason)
    }

    pub fn cache_path_for_build(&self, build: &str) -> PathBuf {
        self.config.cache_dir.join(format!("{}.usmap", build))
    }
}

/// Discovers an exact-build local `.usmap` on the host (e.g. from local Unreal/Fortnite tooling
/// caches) when remote mappings endpoints are unreachable or rate-limited.
pub fn discover_local_usmap_for_build(target_build: &str) -> Option<PathBuf> {
    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(&local_app);
        search_dirs.push(base.join("FortniteCosmeticsExplorer").join("mappings"));
        search_dirs.push(base.join("FortnitePorting").join(".data"));
        search_dirs.push(base.join("FModel").join("Output").join(".data"));
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        let base = PathBuf::from(&app_data);
        search_dirs.push(base.join("FortnitePorting").join(".data"));
        search_dirs.push(base.join("FModel").join("Output").join(".data"));
    }

    let exact_name = format!("{}.usmap", target_build);
    for dir in &search_dirs {
        let exact = dir.join(&exact_name);
        if exact.is_file() {
            return Some(exact);
        }
    }

    for dir in &search_dirs {
        let Ok(rd) = fs::read_dir(dir) else { continue };
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.to_ascii_lowercase().ends_with(".usmap") {
                continue;
            }
            if extract_build_version(name).as_deref() == Some(target_build) {
                return Some(path);
            }
        }
    }

    None
}

/// Selects the `.usmap` download URL matching `target_build` from a JSON mappings index.
pub fn select_mapping_url_for_build(index_json: &str, target_build: &str) -> Result<String, String> {
    let val: serde_json::Value = serde_json::from_str(index_json)
        .map_err(|e| format!("malformed mappings index JSON: {}", e))?;

    let candidates: Vec<&serde_json::Value> = if let Some(arr) = val.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = val.get("data").and_then(|d| d.as_array()) {
        arr.iter().collect()
    } else if let Some(arr) = val.get("mappings").and_then(|d| d.as_array()) {
        arr.iter().collect()
    } else if val.is_object() {
        vec![&val]
    } else {
        vec![]
    };

    for entry in candidates {
        let obj = match entry.as_object() {
            Some(o) => o,
            None => continue,
        };
        // Supports both standard `{ url, meta: { version } }` arrays AND uedb.dev
        // `{ version, mappings: { ZStandard, Oodle, Uncompressed } }` objects.
        let url = obj
            .get("url")
            .or_else(|| obj.get("downloadUrl"))
            .and_then(|v| v.as_str())
            .or_else(|| {
                obj.get("mappings").and_then(|m| m.as_object()).and_then(|m| {
                    m.get("ZStandard")
                        .or_else(|| m.get("Uncompressed"))
                        .or_else(|| m.get("Oodle"))
                        .or_else(|| m.values().next())
                        .and_then(|v| v.as_str())
                })
            });

        let url = match url {
            Some(u) if !u.trim().is_empty() => u.trim(),
            _ => continue,
        };

        let meta_version = obj
            .get("meta")
            .and_then(|m| m.get("version"))
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("version").and_then(|v| v.as_str()))
            .or_else(|| obj.get("build").and_then(|v| v.as_str()))
            .or_else(|| obj.get("fileName").and_then(|v| v.as_str()));

        let matches_build = meta_version
            .and_then(extract_build_version)
            .map(|b| b == target_build)
            .unwrap_or(false);

        if matches_build {
            return Ok(url.to_string());
        }
    }

    Err(format!(
        "no .usmap entry in mappings index matches build {}",
        target_build
    ))
}
