use crate::pipeline::env_config::LogLevel;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Structured JSON-line log record emitted by all pipeline components.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogRecord {
    pub ts: String,
    pub level: String,
    pub event: String,
    pub build: Option<String>,
    pub provider: Option<String>,
    pub asset_path: Option<String>,
    pub reason: Option<String>,
}

/// Thread-safe JSONL logger honoring `FN_LOG_LEVEL`.
/// Supports optional file output and an in-memory buffer for test assertions.
#[derive(Clone)]
pub struct PipelineLogger {
    min_level: LogLevel,
    file_path: Option<PathBuf>,
    emit_stderr: bool,
    memory_sink: Option<Arc<Mutex<Vec<LogRecord>>>>,
    io_lock: Arc<Mutex<()>>,
}

impl PipelineLogger {
    pub fn new(min_level: LogLevel, file_path: Option<PathBuf>) -> Self {
        Self {
            min_level,
            file_path,
            emit_stderr: true,
            memory_sink: None,
            io_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn with_memory_sink(min_level: LogLevel) -> (Self, Arc<Mutex<Vec<LogRecord>>>) {
        let sink = Arc::new(Mutex::new(Vec::new()));
        let logger = Self {
            min_level,
            file_path: None,
            emit_stderr: false,
            memory_sink: Some(Arc::clone(&sink)),
            io_lock: Arc::new(Mutex::new(())),
        };
        (logger, sink)
    }

    pub fn log(
        &self,
        level: LogLevel,
        event: &str,
        build: Option<&str>,
        provider: Option<&str>,
        asset_path: Option<&str>,
        reason: Option<&str>,
    ) {
        if level < self.min_level {
            return;
        }

        let record = LogRecord {
            ts: Utc::now().to_rfc3339(),
            level: level.as_str().to_string(),
            event: event.to_string(),
            build: build.map(|s| s.to_string()),
            provider: provider.map(|s| s.to_string()),
            asset_path: asset_path.map(|s| s.to_string()),
            reason: reason.map(|s| s.to_string()),
        };

        if let Some(ref sink) = self.memory_sink {
            if let Ok(mut guard) = sink.lock() {
                guard.push(record.clone());
            }
        }

        let line = match serde_json::to_string(&record) {
            Ok(s) => s,
            Err(_) => return,
        };

        let _guard = self.io_lock.lock();
        if self.emit_stderr {
            let _ = writeln!(std::io::stderr(), "{}", line);
        }
        if let Some(ref path) = self.file_path {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, "{}", line);
            }
        }
    }

    pub fn debug(
        &self,
        event: &str,
        build: Option<&str>,
        provider: Option<&str>,
        asset_path: Option<&str>,
        reason: Option<&str>,
    ) {
        self.log(LogLevel::Debug, event, build, provider, asset_path, reason);
    }

    pub fn info(
        &self,
        event: &str,
        build: Option<&str>,
        provider: Option<&str>,
        asset_path: Option<&str>,
        reason: Option<&str>,
    ) {
        self.log(LogLevel::Info, event, build, provider, asset_path, reason);
    }

    pub fn warn(
        &self,
        event: &str,
        build: Option<&str>,
        provider: Option<&str>,
        asset_path: Option<&str>,
        reason: Option<&str>,
    ) {
        self.log(LogLevel::Warn, event, build, provider, asset_path, reason);
    }

    pub fn error(
        &self,
        event: &str,
        build: Option<&str>,
        provider: Option<&str>,
        asset_path: Option<&str>,
        reason: Option<&str>,
    ) {
        self.log(LogLevel::Error, event, build, provider, asset_path, reason);
    }
}
