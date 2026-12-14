use crate::pipeline::logger::PipelineLogger;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

pub const DEFAULT_QUARANTINE_SECS: i64 = 15 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarantineEntry {
    pub provider: String,
    pub status_code: u16,
    pub reason: String,
    pub quarantined_until: DateTime<Utc>,
}

/// Optional persistence callback pair so quarantine survives process restarts.
pub trait QuarantineStore: Send + Sync {
    fn load_all(&self) -> Result<Vec<QuarantineEntry>, String>;
    fn save_entry(&self, entry: &QuarantineEntry) -> Result<(), String>;
    fn delete_entry(&self, provider: &str) -> Result<(), String>;
}

/// Tracks 15-minute provider quarantines triggered by HTTP 429 or 403.
pub struct ProviderQuarantine {
    entries: Mutex<HashMap<String, QuarantineEntry>>,
    duration: Duration,
    store: Option<Box<dyn QuarantineStore>>,
    logger: PipelineLogger,
}

impl ProviderQuarantine {
    pub fn new(logger: PipelineLogger) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            duration: Duration::seconds(DEFAULT_QUARANTINE_SECS),
            store: None,
            logger,
        }
    }

    pub fn with_store(mut self, store: Box<dyn QuarantineStore>) -> Self {
        if let Ok(loaded) = store.load_all() {
            if let Ok(mut map) = self.entries.lock() {
                let now = Utc::now();
                for entry in loaded {
                    if entry.quarantined_until > now {
                        map.insert(entry.provider.clone(), entry);
                    }
                }
            }
        }
        self.store = Some(store);
        self
    }

    pub fn with_duration(mut self, duration: Duration) -> Self {
        self.duration = duration;
        self
    }

    pub fn is_quarantined(&self, provider: &str, now: DateTime<Utc>) -> bool {
        self.remaining_seconds(provider, now).is_some()
    }

    pub fn remaining_seconds(&self, provider: &str, now: DateTime<Utc>) -> Option<i64> {
        let mut map = self.entries.lock().ok()?;
        let entry = map.get(provider)?;
        let diff = entry.quarantined_until.signed_duration_since(now).num_seconds();
        if diff > 0 {
            Some(diff)
        } else {
            map.remove(provider);
            if let Some(ref store) = self.store {
                let _ = store.delete_entry(provider);
            }
            None
        }
    }

    pub fn quarantine(
        &self,
        provider: &str,
        status_code: u16,
        reason: &str,
        build: Option<&str>,
        now: DateTime<Utc>,
    ) -> QuarantineEntry {
        let entry = QuarantineEntry {
            provider: provider.to_string(),
            status_code,
            reason: reason.to_string(),
            quarantined_until: now + self.duration,
        };
        if let Ok(mut map) = self.entries.lock() {
            map.insert(provider.to_string(), entry.clone());
        }
        if let Some(ref store) = self.store {
            let _ = store.save_entry(&entry);
        }
        self.logger.warn(
            "provider_quarantined",
            build,
            Some(provider),
            None,
            Some(&format!(
                "quarantined for {}s due to HTTP {}: {}",
                self.duration.num_seconds(),
                status_code,
                reason
            )),
        );
        entry
    }

    pub fn active_entries(&self, now: DateTime<Utc>) -> Vec<QuarantineEntry> {
        let map = match self.entries.lock() {
            Ok(m) => m,
            Err(_) => return vec![],
        };
        map.values()
            .filter(|e| e.quarantined_until > now)
            .cloned()
            .collect()
    }
}
