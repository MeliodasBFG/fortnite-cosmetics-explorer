pub mod build_cache;
pub mod build_detector;
pub mod config_adapter;
pub mod content_state;
pub mod cue4parse_bridge;
pub mod dynamic_keys_store;
pub mod env_config;
pub mod export_worker;
pub mod game_inventory;
pub mod html_scraper;
pub mod http_client;
pub mod key_resolver;
pub mod key_validator;
pub mod logger;
pub mod mappings_resolver;
pub mod model_resolver;
pub mod pak_key_diagnostics;
pub mod quarantine;
pub mod watcher;

/// Standardized CLI and orchestrator exit codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum PipelineExitCode {
    Ok = 0,
    NoBuild = 10,
    NoProvider = 11,
    InvalidKey = 12,
    IncoherentMappings = 13,
    PublishFailure = 14,
    NoModelAsset = 15,
}

impl PipelineExitCode {
    pub fn code(self) -> i32 {
        self as i32
    }
}
