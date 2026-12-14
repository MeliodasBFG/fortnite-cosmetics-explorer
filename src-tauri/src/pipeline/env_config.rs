use std::path::PathBuf;
use std::time::Duration;

/// Log severity threshold configured via `FN_LOG_LEVEL`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Debug = 1,
    Info = 2,
    Warn = 3,
    Error = 4,
}

impl LogLevel {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "trace" | "debug" => Self::Debug,
            "warn" | "warning" => Self::Warn,
            "error" | "err" => Self::Error,
            _ => Self::Info,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

/// Environment-driven runtime configuration.
/// No hardcoded user paths or API keys are permitted.
#[derive(Debug, Clone)]
pub struct PipelineEnvConfig {
    pub game_dir: Option<PathBuf>,
    pub config_path: PathBuf,
    pub db_path: PathBuf,
    pub cache_dir: PathBuf,
    pub api_key: Option<String>,
    pub http_timeout_ms: u64,
    pub debounce_ms: u64,
    pub log_level: LogLevel,
    pub log_file: Option<PathBuf>,
    pub cue4parse_bridge_path: Option<PathBuf>,
    pub export_concurrency: usize,
}

impl PipelineEnvConfig {
    pub const DEFAULT_HTTP_TIMEOUT_MS: u64 = 10_000;
    pub const DEFAULT_DEBOUNCE_MS: u64 = 30_000;
    pub const DEFAULT_EXPORT_CONCURRENCY: usize = 2;

    /// Loads configuration from process environment variables with portable defaults.
    pub fn from_env() -> Self {
        let base_dir = default_app_data_dir();

        let game_dir = env_non_empty("FN_GAME_DIR").map(PathBuf::from);

        let db_path = env_non_empty("FN_DB_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| base_dir.join("fortnite_cosmetics.db"));

        let config_path = env_non_empty("FN_CONFIG_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| base_dir.join("pipeline_config.json"));

        let cache_dir = env_non_empty("FN_CACHE_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| base_dir.join("cache"));

        let api_key = env_non_empty("FN_API_KEY");

        let http_timeout_ms = env_non_empty("FN_HTTP_TIMEOUT_MS")
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(Self::DEFAULT_HTTP_TIMEOUT_MS);

        let debounce_ms = env_non_empty("FN_DEBOUNCE_MS")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(Self::DEFAULT_DEBOUNCE_MS);

        let log_level = env_non_empty("FN_LOG_LEVEL")
            .map(|v| LogLevel::parse(&v))
            .unwrap_or(LogLevel::Info);

        let log_file = env_non_empty("FN_LOG_FILE").map(PathBuf::from);
        let cue4parse_bridge_path = env_non_empty("FN_CUE4PARSE_BRIDGE").map(PathBuf::from);

        let export_concurrency = env_non_empty("FN_EXPORT_CONCURRENCY")
            .and_then(|v| v.parse::<usize>().ok())
            .map(|v| v.clamp(1, 8))
            .unwrap_or(Self::DEFAULT_EXPORT_CONCURRENCY);

        Self {
            game_dir,
            config_path,
            db_path,
            cache_dir,
            api_key,
            http_timeout_ms,
            debounce_ms,
            log_level,
            log_file,
            cue4parse_bridge_path,
            export_concurrency,
        }
    }

    pub fn http_timeout(&self) -> Duration {
        Duration::from_millis(self.http_timeout_ms)
    }

    pub fn debounce_duration(&self) -> Duration {
        Duration::from_millis(self.debounce_ms)
    }

    pub fn mappings_cache_dir(&self) -> PathBuf {
        self.cache_dir.join("mappings")
    }

    pub fn models_cache_dir(&self) -> PathBuf {
        self.cache_dir.join("models")
    }

    pub fn keys_cache_dir(&self) -> PathBuf {
        self.cache_dir.join("keys")
    }
}

pub fn default_app_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("FortniteCosmeticsExplorer")
}

pub fn resolve_db_path_from_env() -> PathBuf {
    env_non_empty("FN_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_app_data_dir().join("fortnite_cosmetics.db"))
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
