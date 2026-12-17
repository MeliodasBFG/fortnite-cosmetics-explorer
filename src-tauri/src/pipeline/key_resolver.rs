use crate::pipeline::build_detector::extract_build_version;
use crate::pipeline::html_scraper::extract_aes_from_html;
use crate::pipeline::http_client::{FetchError, HttpTransport, ResilientHttpClient};
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::quarantine::ProviderQuarantine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

pub const PROVIDER_LOCAL_CACHE: &str = "local_cache";
pub const PROVIDER_FORTNITE_API: &str = "fortnite_api";
pub const PROVIDER_OSIRION_GG: &str = "osirion_gg";
pub const PROVIDER_DILLY_APIS: &str = "dilly_apis";
pub const PROVIDER_UEDB_DEV: &str = "uedb_dev";
pub const PROVIDER_DIPPYSHERE_ARCHIVE: &str = "dippyshere_archive";
pub const PROVIDER_DIPPYSHERE_README: &str = "dippyshere_readme";
pub const PROVIDER_FOURFINGER_HTML: &str = "fourfinger_html";
pub const PROVIDER_FNLOOKUP_HTML: &str = "fnlookup_html";

pub const DEFAULT_FORTNITE_API_AES_URL: &str = "https://fortnite-api.com/v2/aes?keyFormat=hex";
pub const DEFAULT_OSIRION_GG_AES_URL: &str = "https://fnapi.osirion.gg/v1/aes";
pub const DEFAULT_DILLY_APIS_AES_URL: &str = "https://export-service.dillyapis.com/v1/aes";
pub const DEFAULT_UEDB_DEV_AES_URL: &str = "https://uedb.dev/svc/api/v1/fortnite/aes";
pub const DEFAULT_DIPPYSHERE_ARCHIVE_URL: &str =
    "https://raw.githubusercontent.com/dippyshere/fortnite-aes-archive/master/api/archive/{build}.json";
pub const DEFAULT_DIPPYSHERE_README_URL: &str =
    "https://raw.githubusercontent.com/dippyshere/fortnite-aes-archive/master/readme.md";
pub const DEFAULT_FOURFINGER_HTML_URL: &str = "https://4fingerstudios.com/Fortnite/AES";
pub const DEFAULT_FNLOOKUP_HTML_URL: &str = "https://fnlookup.github.io/aes/";

/// Dynamic pak AES key normalized to 64-character lowercase hex.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DynamicAesKey {
    pub pak_filename: Option<String>,
    pub pak_guid: String,
    pub key: String,
}

/// Candidate key bundle emitted by a provider in the strict KeyResolver chain.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AesKeyBundle {
    pub build: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub provider: String,
    pub fetched_at: String,
}

/// Normalizes a candidate AES key to strict 64-character lowercase hex.
/// Any candidate with another length or non-hex characters is discarded immediately.
pub fn normalize_aes_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);

    if stripped.len() != 64 {
        return None;
    }
    if !stripped.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(stripped.to_ascii_lowercase())
}

/// Normalizes a pak GUID to uppercase 32-character hex without hyphens/prefix.
pub fn normalize_pak_guid(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X")
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_uppercase();
    if cleaned.len() == 32 {
        cleaned
    } else {
        "00000000000000000000000000000000".to_string()
    }
}

/// Local build key cache abstraction (backed by SQLite in production, or in-memory in tests).
pub trait LocalKeyCache: Send + Sync {
    fn get_for_build(&self, build: &str) -> Result<Option<AesKeyBundle>, String>;
    fn put_for_build(&self, bundle: &AesKeyBundle) -> Result<(), String>;
}

#[derive(Debug, Clone)]
pub struct KeyProviderEndpoints {
    pub fortnite_api_url: String,
    pub osirion_gg_url: String,
    pub dilly_apis_url: String,
    pub uedb_dev_url: String,
    pub dippyshere_url: String,
    pub dippyshere_readme_url: String,
    pub fourfinger_url: String,
    pub fnlookup_url: String,
    pub api_key: Option<String>,
}

impl Default for KeyProviderEndpoints {
    fn default() -> Self {
        Self {
            fortnite_api_url: DEFAULT_FORTNITE_API_AES_URL.to_string(),
            osirion_gg_url: DEFAULT_OSIRION_GG_AES_URL.to_string(),
            dilly_apis_url: DEFAULT_DILLY_APIS_AES_URL.to_string(),
            uedb_dev_url: DEFAULT_UEDB_DEV_AES_URL.to_string(),
            dippyshere_url: DEFAULT_DIPPYSHERE_ARCHIVE_URL.to_string(),
            dippyshere_readme_url: DEFAULT_DIPPYSHERE_README_URL.to_string(),
            fourfinger_url: DEFAULT_FOURFINGER_HTML_URL.to_string(),
            fnlookup_url: DEFAULT_FNLOOKUP_HTML_URL.to_string(),
            api_key: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProviderAttempt {
    pub provider: String,
    pub outcome: String,
    pub quarantined: bool,
}

#[derive(Debug, Clone)]
pub enum KeyResolutionError {
    NoProviderAvailable {
        attempts: Vec<ProviderAttempt>,
        reason: String,
    },
    AllCandidatesInvalid {
        attempts: Vec<ProviderAttempt>,
        reason: String,
    },
}

impl std::fmt::Display for KeyResolutionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoProviderAvailable { reason, .. } => {
                write!(f, "no AES key provider available: {}", reason)
            }
            Self::AllCandidatesInvalid { reason, .. } => {
                write!(f, "all candidate AES keys failed validation: {}", reason)
            }
        }
    }
}

/// Strict ordered AES key resolver:
/// 1) Local build cache
/// 2) `https://fortnite-api.com/v2/aes?keyFormat=hex`
/// 3) Raw `dippyshere/fortnite-aes-archive`
/// 4) Tolerant HTML scraping of `https://fnlookup.github.io/aes/`
/// Stops at the first provider whose normalized bundle passes the supplied validator.
pub struct KeyResolver<T: HttpTransport> {
    http: ResilientHttpClient<T>,
    quarantine: Arc<ProviderQuarantine>,
    cache: Option<Arc<dyn LocalKeyCache>>,
    endpoints: KeyProviderEndpoints,
    logger: PipelineLogger,
}

impl<T: HttpTransport> KeyResolver<T> {
    pub fn new(
        http: ResilientHttpClient<T>,
        quarantine: Arc<ProviderQuarantine>,
        cache: Option<Arc<dyn LocalKeyCache>>,
        endpoints: KeyProviderEndpoints,
        logger: PipelineLogger,
    ) -> Self {
        Self {
            http,
            quarantine,
            cache,
            endpoints,
            logger,
        }
    }

    /// Walks the strict provider chain and returns the FIRST bundle that passes `validator`.
    /// No key is ever returned or cached without passing `validator`.
    pub async fn resolve_and_validate<F>(
        &self,
        target_build: &str,
        validator: F,
    ) -> Result<(AesKeyBundle, Vec<ProviderAttempt>), KeyResolutionError>
    where
        F: FnMut(&AesKeyBundle) -> Result<(), String>,
    {
        self.resolve_and_validate_with_options(target_build, false, validator)
            .await
    }

    /// Walks the strict provider chain. When `refresh_remote_first` is true (e.g. mid-patch
    /// pak update or manual key refresh to pick up newly decrypted dynamicKeys), remote
    /// providers are queried first and the local cache acts as a validated offline fallback.
    pub async fn resolve_and_validate_with_options<F>(
        &self,
        target_build: &str,
        refresh_remote_first: bool,
        mut validator: F,
    ) -> Result<(AesKeyBundle, Vec<ProviderAttempt>), KeyResolutionError>
    where
        F: FnMut(&AesKeyBundle) -> Result<(), String>,
    {
        let mut attempts: Vec<ProviderAttempt> = Vec::new();
        let mut any_candidate_reached_validator = false;

        let try_local_cache = |attempts: &mut Vec<ProviderAttempt>,
                               any_candidate_reached_validator: &mut bool,
                               validator: &mut F|
         -> Option<AesKeyBundle> {
            let cache = self.cache.as_ref()?;
            match cache.get_for_build(target_build) {
                Ok(Some(mut cached)) => {
                    if let Some(norm) = normalize_aes_key(&cached.main_key) {
                        cached.main_key = norm;
                        cached.dynamic_keys = filter_normalize_dynamic_keys(cached.dynamic_keys);
                        *any_candidate_reached_validator = true;
                        match validator(&cached) {
                            Ok(()) => {
                                self.logger.info(
                                    "key_resolved",
                                    Some(target_build),
                                    Some(PROVIDER_LOCAL_CACHE),
                                    None,
                                    Some("Validated AES key bundle loaded from local build cache"),
                                );
                                attempts.push(ProviderAttempt {
                                    provider: PROVIDER_LOCAL_CACHE.to_string(),
                                    outcome: "validated".to_string(),
                                    quarantined: false,
                                });
                                return Some(cached);
                            }
                            Err(err) => {
                                self.logger.warn(
                                    "key_validation_failed",
                                    Some(target_build),
                                    Some(PROVIDER_LOCAL_CACHE),
                                    None,
                                    Some(&err),
                                );
                                attempts.push(ProviderAttempt {
                                    provider: PROVIDER_LOCAL_CACHE.to_string(),
                                    outcome: format!("validation_failed: {}", err),
                                    quarantined: false,
                                });
                            }
                        }
                    } else {
                        attempts.push(ProviderAttempt {
                            provider: PROVIDER_LOCAL_CACHE.to_string(),
                            outcome: "discarded_invalid_length".to_string(),
                            quarantined: false,
                        });
                    }
                }
                Ok(None) => {
                    attempts.push(ProviderAttempt {
                        provider: PROVIDER_LOCAL_CACHE.to_string(),
                        outcome: "cache_miss".to_string(),
                        quarantined: false,
                    });
                }
                Err(err) => {
                    attempts.push(ProviderAttempt {
                        provider: PROVIDER_LOCAL_CACHE.to_string(),
                        outcome: format!("cache_error: {}", err),
                        quarantined: false,
                    });
                }
            }
            None
        };

        // Provider 1: Local cache for this exact build (unless forcing a fresh remote dynamicKeys check)
        if !refresh_remote_first {
            if let Some(cached) =
                try_local_cache(&mut attempts, &mut any_candidate_reached_validator, &mut validator)
            {
                return Ok((cached, attempts));
            }
        }

        let remote_providers = [
            PROVIDER_FORTNITE_API,
            PROVIDER_OSIRION_GG,
            PROVIDER_DILLY_APIS,
            PROVIDER_UEDB_DEV,
            PROVIDER_DIPPYSHERE_ARCHIVE,
            PROVIDER_DIPPYSHERE_README,
            PROVIDER_FOURFINGER_HTML,
            PROVIDER_FNLOOKUP_HTML,
        ];

        for provider in remote_providers {
            let now = Utc::now();
            if let Some(remaining) = self.quarantine.remaining_seconds(provider, now) {
                let reason = format!("provider in quarantine for {}s more", remaining);
                self.logger.warn(
                    "provider_skipped_quarantined",
                    Some(target_build),
                    Some(provider),
                    None,
                    Some(&reason),
                );
                attempts.push(ProviderAttempt {
                    provider: provider.to_string(),
                    outcome: reason,
                    quarantined: true,
                });
                continue;
            }

            let fetched = match provider {
                PROVIDER_FORTNITE_API => self.fetch_fortnite_api(target_build).await,
                PROVIDER_OSIRION_GG => self.fetch_osirion_gg(target_build).await,
                PROVIDER_DILLY_APIS => self.fetch_dilly_apis(target_build).await,
                PROVIDER_UEDB_DEV => self.fetch_uedb_dev(target_build).await,
                PROVIDER_DIPPYSHERE_ARCHIVE => self.fetch_dippyshere(target_build).await,
                PROVIDER_DIPPYSHERE_README => self.fetch_dippyshere_readme(target_build).await,
                PROVIDER_FOURFINGER_HTML => self.fetch_fourfinger_html(target_build).await,
                PROVIDER_FNLOOKUP_HTML => self.fetch_fnlookup_html(target_build).await,
                _ => unreachable!(),
            };

            match fetched {
                Ok(bundle) => {
                    any_candidate_reached_validator = true;
                    match validator(&bundle) {
                        Ok(()) => {
                            if let Some(ref cache) = self.cache {
                                let _ = cache.put_for_build(&bundle);
                            }
                            self.logger.info(
                                "key_resolved",
                                Some(target_build),
                                Some(provider),
                                None,
                                Some("Validated AES key bundle resolved from provider"),
                            );
                            attempts.push(ProviderAttempt {
                                provider: provider.to_string(),
                                outcome: "validated".to_string(),
                                quarantined: false,
                            });
                            return Ok((bundle, attempts));
                        }
                        Err(err) => {
                            self.logger.warn(
                                "key_validation_failed",
                                Some(target_build),
                                Some(provider),
                                None,
                                Some(&err),
                            );
                            attempts.push(ProviderAttempt {
                                provider: provider.to_string(),
                                outcome: format!("validation_failed: {}", err),
                                quarantined: false,
                            });
                        }
                    }
                }
                Err(ProviderFetchFailure::Quarantine { status, reason }) => {
                    self.quarantine
                        .quarantine(provider, status, &reason, Some(target_build), Utc::now());
                    attempts.push(ProviderAttempt {
                        provider: provider.to_string(),
                        outcome: reason,
                        quarantined: true,
                    });
                }
                Err(ProviderFetchFailure::ParseOrUnavailable(reason)) => {
                    self.logger.warn(
                        "key_provider_failed",
                        Some(target_build),
                        Some(provider),
                        None,
                        Some(&reason),
                    );
                    attempts.push(ProviderAttempt {
                        provider: provider.to_string(),
                        outcome: reason,
                        quarantined: false,
                    });
                }
            }
        }

        // If remote refresh failed (e.g. offline), fall back safely to validated local build cache
        if refresh_remote_first {
            if let Some(cached) =
                try_local_cache(&mut attempts, &mut any_candidate_reached_validator, &mut validator)
            {
                return Ok((cached, attempts));
            }
        }

        if any_candidate_reached_validator {
            Err(KeyResolutionError::AllCandidatesInvalid {
                attempts,
                reason: format!(
                    "all candidate AES keys for build {} failed KeyValidator",
                    target_build
                ),
            })
        } else {
            Err(KeyResolutionError::NoProviderAvailable {
                attempts,
                reason: format!(
                    "no provider yielded a valid 64-hex AES key for build {}",
                    target_build
                ),
            })
        }
    }

    async fn fetch_fortnite_api(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        let mut headers = Vec::new();
        if let Some(ref key) = self.endpoints.api_key {
            headers.push(("Authorization".to_string(), key.clone()));
        }
        let text = self
            .http
            .get_text(
                PROVIDER_FORTNITE_API,
                Some(target_build),
                &self.endpoints.fortnite_api_url,
                &headers,
            )
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        parse_fortnite_api_aes_json(&text, target_build)
            .map_err(ProviderFetchFailure::ParseOrUnavailable)
    }

    async fn fetch_dippyshere(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        let resolved_url = self
            .endpoints
            .dippyshere_url
            .replace("{build}", target_build);
        let text = self
            .http
            .get_text(
                PROVIDER_DIPPYSHERE_ARCHIVE,
                Some(target_build),
                &resolved_url,
                &[],
            )
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        parse_dippyshere_archive_json(&text, target_build)
            .map_err(ProviderFetchFailure::ParseOrUnavailable)
    }

    async fn fetch_osirion_gg(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        self.fetch_simple_aes_json(PROVIDER_OSIRION_GG, &self.endpoints.osirion_gg_url, target_build)
            .await
    }

    async fn fetch_dilly_apis(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        self.fetch_simple_aes_json(PROVIDER_DILLY_APIS, &self.endpoints.dilly_apis_url, target_build)
            .await
    }

    async fn fetch_uedb_dev(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        self.fetch_simple_aes_json(PROVIDER_UEDB_DEV, &self.endpoints.uedb_dev_url, target_build)
            .await
    }

    async fn fetch_simple_aes_json(
        &self,
        provider_name: &str,
        url: &str,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        if url.trim().is_empty() {
            return Err(ProviderFetchFailure::ParseOrUnavailable(format!(
                "{} endpoint disabled",
                provider_name
            )));
        }

        let body = self
            .http
            .get_text(provider_name, Some(target_build), url, &[])
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| {
            ProviderFetchFailure::ParseOrUnavailable(format!(
                "malformed {} JSON: {}",
                provider_name, e
            ))
        })?;

        if let Some(ver_raw) = json
            .get("version")
            .or_else(|| json.get("build"))
            .and_then(|v| v.as_str())
        {
            if let Some(parsed_build) = extract_build_version(ver_raw) {
                if parsed_build != target_build {
                    return Err(ProviderFetchFailure::ParseOrUnavailable(format!(
                        "{} reports build {} instead of requested {}",
                        provider_name, parsed_build, target_build
                    )));
                }
            }
        }

        let main_key_raw = json
            .get("mainKey")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                ProviderFetchFailure::ParseOrUnavailable(format!(
                    "{} response missing mainKey",
                    provider_name
                ))
            })?;
        let main_key = normalize_aes_key(main_key_raw).ok_or_else(|| {
            ProviderFetchFailure::ParseOrUnavailable(format!(
                "{} mainKey is not valid 64-hex",
                provider_name
            ))
        })?;

        let mut dynamic_keys = Vec::new();
        if let Some(arr) = json
            .get("dynamicKeys")
            .or_else(|| json.get("dynamicPaks"))
            .and_then(|v| v.as_array())
        {
            for item in arr {
                let raw_key = item
                    .get("key")
                    .or_else(|| item.get("aesKey"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let Some(norm_key) = normalize_aes_key(raw_key) else {
                    continue;
                };
                let guid = item
                    .get("guid")
                    .or_else(|| item.get("pakGuid"))
                    .and_then(|v| v.as_str())
                    .map(normalize_pak_guid)
                    .unwrap_or_else(|| "00000000000000000000000000000000".to_string());
                let filename = item
                    .get("name")
                    .or_else(|| item.get("pakFilename"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                dynamic_keys.push(DynamicAesKey {
                    pak_filename: filename,
                    pak_guid: guid,
                    key: norm_key,
                });
            }
        }

        Ok(AesKeyBundle {
            build: target_build.to_string(),
            main_key,
            dynamic_keys,
            provider: provider_name.to_string(),
            fetched_at: Utc::now().to_rfc3339(),
        })
    }

    async fn fetch_dippyshere_readme(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        if self.endpoints.dippyshere_readme_url.trim().is_empty() {
            return Err(ProviderFetchFailure::ParseOrUnavailable(
                "dippyshere_readme endpoint disabled".to_string(),
            ));
        }

        let md = self
            .http
            .get_text(
                PROVIDER_DIPPYSHERE_README,
                Some(target_build),
                &self.endpoints.dippyshere_readme_url,
                &[],
            )
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        for line in md.lines() {
            let trimmed = line.trim();
            if !trimmed.starts_with('|') {
                continue;
            }
            let cells: Vec<&str> = trimmed.split('|').map(str::trim).filter(|s| !s.is_empty()).collect();
            if cells.len() < 2 {
                continue;
            }
            if let Some(row_build) = extract_build_version(cells[0]) {
                if row_build == target_build {
                    let candidate_key = cells[1].trim_matches('`').trim();
                    if let Some(norm) = normalize_aes_key(candidate_key) {
                        return Ok(AesKeyBundle {
                            build: target_build.to_string(),
                            main_key: norm,
                            dynamic_keys: Vec::new(),
                            provider: PROVIDER_DIPPYSHERE_README.to_string(),
                            fetched_at: Utc::now().to_rfc3339(),
                        });
                    }
                }
            }
        }

        Err(ProviderFetchFailure::ParseOrUnavailable(format!(
            "dippyshere readme.md did not contain a valid 64-hex mainKey for build {}",
            target_build
        )))
    }

    async fn fetch_fourfinger_html(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        if self.endpoints.fourfinger_url.trim().is_empty() {
            return Err(ProviderFetchFailure::ParseOrUnavailable(
                "fourfinger_html endpoint disabled".to_string(),
            ));
        }

        let html = self
            .http
            .get_text(
                PROVIDER_FOURFINGER_HTML,
                Some(target_build),
                &self.endpoints.fourfinger_url,
                &[],
            )
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        let scraped = extract_aes_from_html(&html);
        if let Some(ref page_build) = scraped.build {
            if page_build != target_build {
                return Err(ProviderFetchFailure::ParseOrUnavailable(format!(
                    "4fingerstudios HTML reports build {} instead of requested {}",
                    page_build, target_build
                )));
            }
        }

        let main_key = scraped.main_key.ok_or_else(|| {
            ProviderFetchFailure::ParseOrUnavailable(
                "4fingerstudios HTML did not contain a valid 64-hex mainKey".to_string(),
            )
        })?;

        Ok(AesKeyBundle {
            build: target_build.to_string(),
            main_key,
            dynamic_keys: filter_normalize_dynamic_keys(scraped.dynamic_keys),
            provider: PROVIDER_FOURFINGER_HTML.to_string(),
            fetched_at: Utc::now().to_rfc3339(),
        })
    }

    async fn fetch_fnlookup_html(
        &self,
        target_build: &str,
    ) -> Result<AesKeyBundle, ProviderFetchFailure> {
        let html = self
            .http
            .get_text(
                PROVIDER_FNLOOKUP_HTML,
                Some(target_build),
                &self.endpoints.fnlookup_url,
                &[],
            )
            .await
            .map_err(ProviderFetchFailure::from_fetch_error)?;

        let scraped = extract_aes_from_html(&html);
        if let Some(ref page_build) = scraped.build {
            if page_build != target_build {
                return Err(ProviderFetchFailure::ParseOrUnavailable(format!(
                    "fnlookup HTML reports build {} instead of requested {}",
                    page_build, target_build
                )));
            }
        }

        let main_key = scraped.main_key.ok_or_else(|| {
            ProviderFetchFailure::ParseOrUnavailable(
                "fnlookup HTML did not contain a valid 64-hex mainKey".to_string(),
            )
        })?;

        Ok(AesKeyBundle {
            build: target_build.to_string(),
            main_key,
            dynamic_keys: filter_normalize_dynamic_keys(scraped.dynamic_keys),
            provider: PROVIDER_FNLOOKUP_HTML.to_string(),
            fetched_at: Utc::now().to_rfc3339(),
        })
    }
}

enum ProviderFetchFailure {
    Quarantine { status: u16, reason: String },
    ParseOrUnavailable(String),
}

impl ProviderFetchFailure {
    fn from_fetch_error(err: FetchError) -> Self {
        match err {
            FetchError::QuarantineTriggered { status, reason } => {
                Self::Quarantine { status, reason }
            }
            other => Self::ParseOrUnavailable(other.to_string()),
        }
    }
}

fn filter_normalize_dynamic_keys(raw: Vec<DynamicAesKey>) -> Vec<DynamicAesKey> {
    raw.into_iter()
        .filter_map(|dk| {
            normalize_aes_key(&dk.key).map(|norm| DynamicAesKey {
                pak_filename: dk.pak_filename,
                pak_guid: normalize_pak_guid(&dk.pak_guid),
                key: norm,
            })
        })
        .collect()
}

/// Strictly parses `https://fortnite-api.com/v2/aes?keyFormat=hex` using `serde_json` (no regex).
pub fn parse_fortnite_api_aes_json(raw_json: &str, target_build: &str) -> Result<AesKeyBundle, String> {
    #[derive(Deserialize)]
    struct Resp {
        #[serde(default)]
        status: u16,
        data: Option<Data>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Data {
        #[serde(default)]
        build: String,
        #[serde(default)]
        main_key: Option<String>,
        #[serde(default)]
        dynamic_keys: Vec<DynEntry>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DynEntry {
        #[serde(default)]
        pak_filename: Option<String>,
        #[serde(default)]
        pak_guid: String,
        #[serde(default)]
        key: String,
    }

    let parsed: Resp = serde_json::from_str(raw_json)
        .map_err(|e| format!("malformed fortnite-api AES JSON: {}", e))?;
    if parsed.status != 0 && parsed.status != 200 {
        return Err(format!("fortnite-api returned internal status {}", parsed.status));
    }
    let data = parsed
        .data
        .ok_or_else(|| "fortnite-api AES payload missing `data` field".to_string())?;

    if let Some(api_build) = extract_build_version(&data.build) {
        if api_build != target_build {
            return Err(format!(
                "fortnite-api reports build {} which does not match target {}",
                api_build, target_build
            ));
        }
    }

    let main_key_raw = data
        .main_key
        .ok_or_else(|| "fortnite-api payload missing mainKey".to_string())?;
    let main_key = normalize_aes_key(&main_key_raw).ok_or_else(|| {
        format!(
            "fortnite-api mainKey discarded (invalid hex64 length: {})",
            main_key_raw.trim().len()
        )
    })?;

    let dynamic_keys: Vec<DynamicAesKey> = data
        .dynamic_keys
        .into_iter()
        .filter_map(|d| {
            normalize_aes_key(&d.key).map(|norm| DynamicAesKey {
                pak_filename: d.pak_filename,
                pak_guid: normalize_pak_guid(&d.pak_guid),
                key: norm,
            })
        })
        .collect();

    Ok(AesKeyBundle {
        build: target_build.to_string(),
        main_key,
        dynamic_keys,
        provider: PROVIDER_FORTNITE_API.to_string(),
        fetched_at: Utc::now().to_rfc3339(),
    })
}

/// Strictly parses raw JSON from `dippyshere/fortnite-aes-archive` using `serde_json` (no regex).
/// Supports archive schemas:
/// 1) Map keyed by build string (`{"44.00": {"mainKey": "...", "dynamicKeys": [...]}}` or `{"++Fortnite+Release-44.00-...": ...}`)
/// 2) Array of build records (`[{"build": "44.00", "mainKey": "...", "dynamicKeys": [...]}]`)
/// 3) Single object (`{"build": "...", "mainKey": "...", "dynamicKeys": [...]}`)
pub fn parse_dippyshere_archive_json(
    raw_json: &str,
    target_build: &str,
) -> Result<AesKeyBundle, String> {
    let val: serde_json::Value = serde_json::from_str(raw_json)
        .map_err(|e| format!("malformed dippyshere archive JSON: {}", e))?;

    if let Some(arr) = val.as_array() {
        for entry in arr {
            if let Some(bundle) = try_extract_archive_record(entry, target_build) {
                return Ok(bundle);
            }
        }
        return Err(format!(
            "dippyshere archive array contains no valid key entry for build {}",
            target_build
        ));
    }

    if let Some(obj) = val.as_object() {
        // Direct single-entry object with mainKey / main_key (e.g. api/archive/{build}.json)
        if obj.contains_key("mainKey") || obj.contains_key("main_key") || obj.contains_key("key") {
            let has_build_field = obj.contains_key("build")
                || obj.contains_key("version")
                || obj.contains_key("Build");
            if has_build_field {
                if let Some(bundle) = try_extract_archive_record(&val, target_build) {
                    return Ok(bundle);
                }
            } else if let Some(bundle) = extract_record_fields(&val, target_build) {
                return Ok(bundle);
            }
        }

        // Map keyed by build version or release string
        for (k, v) in obj {
            let key_matches = k == target_build
                || extract_build_version(k).as_deref() == Some(target_build);
            if !key_matches {
                continue;
            }
            if let Some(s) = v.as_str() {
                if let Some(main_key) = normalize_aes_key(s) {
                    return Ok(AesKeyBundle {
                        build: target_build.to_string(),
                        main_key,
                        dynamic_keys: vec![],
                        provider: PROVIDER_DIPPYSHERE_ARCHIVE.to_string(),
                        fetched_at: Utc::now().to_rfc3339(),
                    });
                }
            } else if let Some(bundle) = extract_record_fields(v, target_build) {
                return Ok(bundle);
            }
        }
    }

    Err(format!(
        "dippyshere archive contains no valid 64-hex key for build {}",
        target_build
    ))
}

fn try_extract_archive_record(entry: &serde_json::Value, target_build: &str) -> Option<AesKeyBundle> {
    let obj = entry.as_object()?;
    let build_field = obj
        .get("build")
        .or_else(|| obj.get("version"))
        .or_else(|| obj.get("Build"))
        .and_then(|v| v.as_str());
    if let Some(raw_b) = build_field {
        let extracted = extract_build_version(raw_b)?;
        if extracted != target_build {
            return None;
        }
    } else {
        return None;
    }
    extract_record_fields(entry, target_build)
}

fn extract_record_fields(entry: &serde_json::Value, target_build: &str) -> Option<AesKeyBundle> {
    let obj = entry.as_object()?;
    let main_raw = obj
        .get("mainKey")
        .or_else(|| obj.get("main_key"))
        .or_else(|| obj.get("key"))
        .or_else(|| obj.get("aes"))
        .and_then(|v| v.as_str())?;
    let main_key = normalize_aes_key(main_raw)?;

    let mut dynamic_keys = Vec::new();
    let dyn_val = obj
        .get("dynamicKeys")
        .or_else(|| obj.get("dynamic_keys"))
        .or_else(|| obj.get("dynamic"));

    if let Some(arr) = dyn_val.and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(dobj) = item.as_object() {
                let raw_k = dobj
                    .get("key")
                    .or_else(|| dobj.get("aesKey"))
                    .and_then(|v| v.as_str());
                if let Some(norm_k) = raw_k.and_then(normalize_aes_key) {
                    let pak_filename = dobj
                        .get("pakFilename")
                        .or_else(|| dobj.get("pak_filename"))
                        .or_else(|| dobj.get("name"))
                        .or_else(|| dobj.get("fileName"))
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    let guid = dobj
                        .get("pakGuid")
                        .or_else(|| dobj.get("pak_guid"))
                        .or_else(|| dobj.get("guid"))
                        .and_then(|v| v.as_str())
                        .map(normalize_pak_guid)
                        .unwrap_or_else(|| "00000000000000000000000000000000".to_string());
                    dynamic_keys.push(DynamicAesKey {
                        pak_filename,
                        pak_guid: guid,
                        key: norm_k,
                    });
                }
            }
        }
    } else if let Some(map) = dyn_val.and_then(|v| v.as_object()) {
        for (k, v) in map {
            if let Some(norm_k) = v.as_str().and_then(normalize_aes_key) {
                let is_pak_name = k.to_ascii_lowercase().contains("pak");
                dynamic_keys.push(DynamicAesKey {
                    pak_filename: if is_pak_name { Some(k.clone()) } else { None },
                    pak_guid: if is_pak_name {
                        "00000000000000000000000000000000".to_string()
                    } else {
                        normalize_pak_guid(k)
                    },
                    key: norm_k,
                });
            }
        }
    }

    // Deduplicate dynamic keys preserving order
    let mut seen: HashMap<String, ()> = HashMap::new();
    dynamic_keys.retain(|dk| {
        let sig = format!("{}:{}:{}", dk.pak_guid, dk.pak_filename.as_deref().unwrap_or(""), dk.key);
        seen.insert(sig, ()).is_none()
    });

    Some(AesKeyBundle {
        build: target_build.to_string(),
        main_key,
        dynamic_keys,
        provider: PROVIDER_DIPPYSHERE_ARCHIVE.to_string(),
        fetched_at: Utc::now().to_rfc3339(),
    })
}
