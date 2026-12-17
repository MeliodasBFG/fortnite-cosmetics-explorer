use crate::pipeline::build_detector::DetectedBuild;
use crate::pipeline::cue4parse_bridge::{Cue4ParseBackend, ValidateKeyRequest};
use crate::pipeline::key_resolver::{normalize_aes_key, AesKeyBundle, DynamicAesKey};
use crate::pipeline::logger::PipelineLogger;
use chrono::Utc;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Sealed witness proving an AES key bundle passed `KeyValidator` against a real
/// pak/utoc archive from the target build.
/// Because its constructor is private to this module, NO unvalidated key can ever
/// enter `ConfigAdapter`.
#[derive(Debug, Clone)]
pub struct ValidatedKeyBundle {
    bundle: AesKeyBundle,
    probe_archive: PathBuf,
    validated_at: String,
}

impl ValidatedKeyBundle {
    pub fn bundle(&self) -> &AesKeyBundle {
        &self.bundle
    }

    pub fn build(&self) -> &str {
        &self.bundle.build
    }

    pub fn main_key(&self) -> &str {
        &self.bundle.main_key
    }

    pub fn dynamic_keys(&self) -> &[DynamicAesKey] {
        &self.bundle.dynamic_keys
    }

    pub fn provider(&self) -> &str {
        &self.bundle.provider
    }

    pub fn probe_archive(&self) -> &Path {
        &self.probe_archive
    }

    pub fn validated_at(&self) -> &str {
        &self.validated_at
    }
}

/// Validates candidate AES keys by opening a small `.pak`/`.utoc` from the build with CUE4Parse.
pub struct KeyValidator {
    backend: Arc<dyn Cue4ParseBackend>,
    logger: PipelineLogger,
}

impl KeyValidator {
    pub fn new(backend: Arc<dyn Cue4ParseBackend>, logger: PipelineLogger) -> Self {
        Self { backend, logger }
    }

    /// Selects the smallest non-dynamic `.pak`/`.utoc` archive inside `paks_dir`
    /// (excluding `pakchunk1000+` dynamic-GUID cosmetics chunks when main-key archives exist)
    /// to verify `mainKey` header & AES decryption with minimal latency.
    pub fn select_small_probe_archive(paks_dir: &Path) -> Option<PathBuf> {
        if !paks_dir.is_dir() {
            return None;
        }
        let mut main_utocs: Vec<(u64, PathBuf)> = Vec::new();
        let mut main_paks: Vec<(u64, PathBuf)> = Vec::new();
        let mut other_paks: Vec<(u64, PathBuf)> = Vec::new();
        let mut other_utocs: Vec<(u64, PathBuf)> = Vec::new();

        for entry in fs::read_dir(paks_dir).ok()?.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if len == 0 {
                continue;
            }
            let name_lower = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_dynamic = is_dynamic_pakchunk_name(&name_lower);
            match path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .as_deref()
            {
                Some("utoc") if !is_dynamic => main_utocs.push((len, path)),
                Some("pak") if !is_dynamic => main_paks.push((len, path)),
                Some("pak") => other_paks.push((len, path)),
                Some("utoc") => other_utocs.push((len, path)),
                _ => {}
            }
        }

        main_utocs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        main_paks.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        other_paks.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        other_utocs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

        // Prefer smallest main-key non-stub `.pak` (>512 B) or `.utoc`, then fallback to any pak/utoc
        if let Some((_, p)) = main_paks.iter().find(|(len, _)| *len > 512) {
            return Some(p.clone());
        }
        if let Some((_, u)) = main_utocs.first() {
            return Some(u.clone());
        }
        if let Some((_, p)) = other_paks.iter().find(|(len, _)| *len > 512) {
            return Some(p.clone());
        }
        if let Some((_, u)) = other_utocs.first() {
            return Some(u.clone());
        }
        main_paks
            .into_iter()
            .chain(other_paks)
            .next()
            .map(|(_, p)| p)
    }

    /// Validates a candidate `AesKeyBundle` against `detected_build` using CUE4Parse.
    pub fn validate(
        &self,
        detected_build: &DetectedBuild,
        candidate: &AesKeyBundle,
    ) -> Result<ValidatedKeyBundle, String> {
        let normalized_main = normalize_aes_key(&candidate.main_key).ok_or_else(|| {
            let reason = format!(
                "candidate mainKey has invalid format/length (len={})",
                candidate.main_key.trim().len()
            );
            self.logger.warn(
                "key_validation_rejected_format",
                Some(&detected_build.build),
                Some(&candidate.provider),
                None,
                Some(&reason),
            );
            reason
        })?;

        let probe_archive = Self::select_small_probe_archive(&detected_build.paks_dir)
            .ok_or_else(|| {
                let reason = format!(
                    "no .pak or .utoc archive found under {}",
                    detected_build.paks_dir.display()
                );
                self.logger.error(
                    "key_validation_no_probe",
                    Some(&detected_build.build),
                    Some(&candidate.provider),
                    Some(&detected_build.paks_dir.to_string_lossy()),
                    Some(&reason),
                );
                reason
            })?;

        let mut clean_bundle = candidate.clone();
        clean_bundle.build = detected_build.build.clone();
        clean_bundle.main_key = normalized_main.clone();
        clean_bundle.dynamic_keys = candidate
            .dynamic_keys
            .iter()
            .filter_map(|dk| {
                normalize_aes_key(&dk.key).map(|norm| DynamicAesKey {
                    pak_filename: dk.pak_filename.clone(),
                    pak_guid: dk.pak_guid.clone(),
                    key: norm,
                })
            })
            .collect();

        let req = ValidateKeyRequest {
            paks_dir: detected_build.paks_dir.clone(),
            probe_file: Some(probe_archive.clone()),
            game_version: detected_build.expected_ue_version.cue4parse_egame(),
            main_key: normalized_main,
            dynamic_keys: clean_bundle.dynamic_keys.clone(),
        };

        let resp = self.backend.validate_key(&req).map_err(|err| {
            self.logger.warn(
                "key_validation_backend_error",
                Some(&detected_build.build),
                Some(&candidate.provider),
                Some(&probe_archive.to_string_lossy()),
                Some(&err),
            );
            err
        })?;

        if !resp.ok || !resp.probe_mounted {
            let game_dir = detected_build
                .paks_dir
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
                .unwrap_or(&detected_build.paks_dir);
            let diag = crate::pipeline::pak_key_diagnostics::run_pak_key_diagnostics(
                game_dir,
                &detected_build.paks_dir,
                Some(&clean_bundle.main_key),
                Some(&candidate.build),
                &clean_bundle.dynamic_keys,
                &self.logger,
            );
            let reason = format!(
                "[{}] {}",
                diag.global_status.as_code(),
                diag.global_message
            );
            self.logger.warn(
                "key_validation_failed",
                Some(&detected_build.build),
                Some(&candidate.provider),
                Some(&probe_archive.to_string_lossy()),
                Some(&reason),
            );
            return Err(reason);
        }

        self.logger.info(
            "key_validated",
            Some(&detected_build.build),
            Some(&candidate.provider),
            Some(&probe_archive.to_string_lossy()),
            Some(&format!(
                "CUE4Parse verified probe archive ({} mounted containers)",
                resp.mounted_count
            )),
        );

        Ok(ValidatedKeyBundle {
            bundle: clean_bundle,
            probe_archive,
            validated_at: Utc::now().to_rfc3339(),
        })
    }
}

/// Identifies Fortnite dynamic-key encrypted chunks (`pakchunk1000+` or `optional`/`ondemand`),
/// which use per-chunk dynamic GUID keys rather than the zero-GUID `mainKey`.
fn is_dynamic_pakchunk_name(name_lower: &str) -> bool {
    if name_lower.contains("ondemand") || name_lower.contains("optional") || name_lower.contains("global") {
        return true;
    }
    if let Some(rest) = name_lower.strip_prefix("pakchunk") {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(num) = digits.parse::<u32>() {
            return num >= 1000;
        }
    }
    false
}
