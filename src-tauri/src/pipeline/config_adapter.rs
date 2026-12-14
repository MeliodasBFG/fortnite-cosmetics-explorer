use crate::database::Database;
use crate::pipeline::key_resolver::DynamicAesKey;
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::mappings_resolver::ValidatedKeyMappingsPair;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const SETTING_PIPELINE_CONFIG_JSON: &str = "pipeline_published_config_json";
pub const SETTING_PIPELINE_CONFIG_BACKUP_JSON: &str = "pipeline_published_config_backup_json";

/// Configuration payload published by `ConfigAdapter` and consumed by the parser/bridge.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublishedParserConfig {
    pub build: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: String,
    pub provider: String,
    pub published_at: String,
}

/// Optional fault-injection point used exclusively in tests to simulate interrupted writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteFaultPoint {
    AfterPartialTmpWrite,
    BeforeAtomicRename,
}

/// Atomic publisher for `{ build, mainKey, dynamicKeys[], usmapPath }`.
/// Only accepts a `ValidatedKeyMappingsPair` (which can only be forged after passing both
/// `KeyValidator` and `MappingsResolver`), guaranteeing zero unvalidated keys enter config.
pub struct ConfigAdapter {
    config_path: PathBuf,
    db: Option<Arc<Database>>,
    logger: PipelineLogger,
}

impl ConfigAdapter {
    pub fn new(config_path: PathBuf, db: Option<Arc<Database>>, logger: PipelineLogger) -> Self {
        Self {
            config_path,
            db,
            logger,
        }
    }

    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    pub fn backup_path(&self) -> PathBuf {
        let mut p = self.config_path.as_os_str().to_os_string();
        p.push(".bak");
        PathBuf::from(p)
    }

    /// Publishes a validated `{key, mappings}` pair atomically (tmp + fsync + backup + rename)
    /// and synchronizes the existing SQLite `app_settings` config layer.
    pub fn publish(
        &self,
        pair: &ValidatedKeyMappingsPair,
    ) -> Result<PublishedParserConfig, String> {
        self.publish_with_fault(pair, None)
    }

    /// Internal publish path supporting deterministic interruption testing.
    pub fn publish_with_fault(
        &self,
        pair: &ValidatedKeyMappingsPair,
        fault: Option<WriteFaultPoint>,
    ) -> Result<PublishedParserConfig, String> {
        let payload = PublishedParserConfig {
            build: pair.build().to_string(),
            main_key: pair.key_bundle().main_key().to_string(),
            dynamic_keys: pair.key_bundle().dynamic_keys().to_vec(),
            usmap_path: pair.mappings().usmap_path().to_string_lossy().to_string(),
            provider: pair.key_bundle().provider().to_string(),
            published_at: Utc::now().to_rfc3339(),
        };

        let serialized = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("failed to serialize parser config: {}", e))?;

        let parent = self
            .config_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create config directory {}: {}", parent.display(), e))?;

        // 1. Preserve previous config as backup BEFORE replacing target
        let previous_raw = if self.config_path.is_file() {
            fs::read_to_string(&self.config_path).ok()
        } else {
            None
        };

        if let Some(ref prev_text) = previous_raw {
            self.write_file_atomically(&self.backup_path(), prev_text.as_bytes(), None)
                .map_err(|e| {
                    let msg = format!("failed writing previous config backup: {}", e);
                    self.logger.error(
                        "config_backup_failed",
                        Some(&payload.build),
                        Some(&payload.provider),
                        Some(&self.backup_path().to_string_lossy()),
                        Some(&msg),
                    );
                    msg
                })?;
        }

        // 2. Write new config atomically via sibling temp file + fsync + rename
        if let Err(err) =
            self.write_file_atomically(&self.config_path, serialized.as_bytes(), fault)
        {
            self.logger.error(
                "config_publish_failed",
                Some(&payload.build),
                Some(&payload.provider),
                Some(&self.config_path.to_string_lossy()),
                Some(&err),
            );
            return Err(err);
        }

        // 3. Mirror into existing SQLite `app_settings` config interface
        if let Some(ref db) = self.db {
            if let Some(ref prev_text) = previous_raw {
                let _ = db.set_setting(SETTING_PIPELINE_CONFIG_BACKUP_JSON, prev_text);
            }
            if let Err(err) = db.set_setting(SETTING_PIPELINE_CONFIG_JSON, &serialized) {
                self.logger.warn(
                    "config_sqlite_mirror_failed",
                    Some(&payload.build),
                    Some(&payload.provider),
                    Some(&self.config_path.to_string_lossy()),
                    Some(&err),
                );
            }
        }

        self.logger.info(
            "config_published",
            Some(&payload.build),
            Some(&payload.provider),
            Some(&self.config_path.to_string_lossy()),
            Some(&format!(
                "Published validated AES config ({} dynamic keys) and mappings {}",
                payload.dynamic_keys.len(),
                payload.usmap_path
            )),
        );

        Ok(payload)
    }

    fn write_file_atomically(
        &self,
        target: &Path,
        bytes: &[u8],
        fault: Option<WriteFaultPoint>,
    ) -> Result<(), String> {
        let file_name = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("config.json");
        let tmp_name = format!(
            ".{}.tmp.{}.{}",
            file_name,
            std::process::id(),
            uuid::Uuid::new_v4()
        );
        let tmp_path = target.with_file_name(tmp_name);

        let write_result: Result<(), String> = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)
                .map_err(|e| format!("failed creating temp config {}: {}", tmp_path.display(), e))?;

            if fault == Some(WriteFaultPoint::AfterPartialTmpWrite) {
                let half = bytes.len() / 2;
                let _ = file.write_all(&bytes[..half]);
                let _ = file.flush();
                return Err("simulated interrupted write during temporary config creation".to_string());
            }

            file.write_all(bytes)
                .map_err(|e| format!("failed writing temp config {}: {}", tmp_path.display(), e))?;
            file.flush()
                .map_err(|e| format!("failed flushing temp config {}: {}", tmp_path.display(), e))?;
            file.sync_all()
                .map_err(|e| format!("failed fsyncing temp config {}: {}", tmp_path.display(), e))?;
            Ok(())
        })();

        if let Err(err) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        if fault == Some(WriteFaultPoint::BeforeAtomicRename) {
            let _ = fs::remove_file(&tmp_path);
            return Err("simulated crash immediately before atomic rename".to_string());
        }

        if let Err(e) = fs::rename(&tmp_path, target) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "atomic rename {} -> {} failed: {}",
                tmp_path.display(),
                target.display(),
                e
            ));
        }

        Ok(())
    }

    /// Reads the currently published parser config from `FN_CONFIG_PATH` (or SQLite mirror fallback).
    pub fn read_current(&self) -> Result<Option<PublishedParserConfig>, String> {
        if self.config_path.is_file() {
            let text = fs::read_to_string(&self.config_path).map_err(|e| {
                format!(
                    "failed reading parser config {}: {}",
                    self.config_path.display(),
                    e
                )
            })?;
            let parsed: PublishedParserConfig = serde_json::from_str(&text).map_err(|e| {
                format!(
                    "corrupted parser config JSON at {}: {}",
                    self.config_path.display(),
                    e
                )
            })?;
            return Ok(Some(parsed));
        }

        if let Some(ref db) = self.db {
            if let Ok(Some(raw)) = db.get_setting(SETTING_PIPELINE_CONFIG_JSON) {
                if !raw.trim().is_empty() {
                    let parsed: PublishedParserConfig = serde_json::from_str(&raw)
                        .map_err(|e| format!("corrupted mirrored parser config in SQLite: {}", e))?;
                    return Ok(Some(parsed));
                }
            }
        }

        Ok(None)
    }

    /// Reads the previous backup config if one exists.
    pub fn read_backup(&self) -> Result<Option<PublishedParserConfig>, String> {
        let bak = self.backup_path();
        if bak.is_file() {
            let text = fs::read_to_string(&bak)
                .map_err(|e| format!("failed reading backup config {}: {}", bak.display(), e))?;
            let parsed: PublishedParserConfig = serde_json::from_str(&text)
                .map_err(|e| format!("corrupted backup config JSON at {}: {}", bak.display(), e))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }
}
