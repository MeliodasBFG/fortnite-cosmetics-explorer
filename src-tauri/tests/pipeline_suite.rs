use chrono::Utc;
use fortnite_cosmetics_explorer_lib::api_client::parse_enrichment_from_api_json;
use fortnite_cosmetics_explorer_lib::database::{Database, SqliteKeyCache, SqliteQuarantineStore};
use fortnite_cosmetics_explorer_lib::models::{CosmeticItem, LocalAsset3D};
use fortnite_cosmetics_explorer_lib::pipeline::build_detector::{
    is_valid_build_version, BuildDetectionOverrides, BuildDetector, BuildSource, DetectedBuild,
    UeVersion,
};
use fortnite_cosmetics_explorer_lib::pipeline::config_adapter::{
    ConfigAdapter, PublishedParserConfig, WriteFaultPoint,
};
use fortnite_cosmetics_explorer_lib::pipeline::cue4parse_bridge::{
    Cue4ParseBackend, EnumerateCosmeticsRequest, EnumerateCosmeticsResponse, ExportGltfRequest,
    ExportGltfResponse, GameCosmeticAssetRecord, ValidateKeyRequest, ValidateKeyResponse,
};
use fortnite_cosmetics_explorer_lib::pipeline::env_config::{LogLevel, PipelineEnvConfig};
use fortnite_cosmetics_explorer_lib::pipeline::export_worker::ExportWorker;
use fortnite_cosmetics_explorer_lib::pipeline::game_inventory::{
    GameInventoryService, INVENTORY_SOURCE_GAME_PAKS, METADATA_SOURCE_EXTERNAL_ENRICHED,
    METADATA_SOURCE_GAME_NATIVE, MODELABILITY_NON_MODELABLE,
};
use fortnite_cosmetics_explorer_lib::pipeline::html_scraper::extract_aes_from_html;
use fortnite_cosmetics_explorer_lib::pipeline::http_client::{
    compute_backoff_with_jitter, HttpResponseData, HttpTransport, HttpTransportError,
    ResilientHttpClient,
};
use fortnite_cosmetics_explorer_lib::pipeline::key_resolver::{
    normalize_aes_key, AesKeyBundle, KeyProviderEndpoints, KeyResolver,
    PROVIDER_DIPPYSHERE_ARCHIVE, PROVIDER_FNLOOKUP_HTML, PROVIDER_FORTNITE_API,
};
use fortnite_cosmetics_explorer_lib::pipeline::key_validator::KeyValidator;
use fortnite_cosmetics_explorer_lib::pipeline::logger::PipelineLogger;
use fortnite_cosmetics_explorer_lib::pipeline::mappings_resolver::{
    parse_usmap_header, MappingsError, MappingsResolver, MappingsResolverConfig,
};
use fortnite_cosmetics_explorer_lib::pipeline::model_resolver::{
    ModelResolver, ModelResolverConfig, ORIGIN_EXTERNAL_FALLBACK, ORIGIN_GAME_ASSET,
    ORIGIN_NON_MODELABLE, ORIGIN_PREVIOUS_BUILD_OUTDATED, ORIGIN_SAME_BUILD_CACHE,
};
use fortnite_cosmetics_explorer_lib::pipeline::quarantine::ProviderQuarantine;
use fortnite_cosmetics_explorer_lib::pipeline::watcher::{
    DebounceTracker, OrchestratorOptions, PipelineOrchestrator,
};
use fortnite_cosmetics_explorer_lib::pipeline::PipelineExitCode;
use std::collections::HashMap;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
}

fn read_fixture_bytes(name: &str) -> Vec<u8> {
    fs::read(fixtures_dir().join(name))
        .unwrap_or_else(|e| panic!("missing fixture {}: {}", name, e))
}

fn read_fixture_text(name: &str) -> String {
    fs::read_to_string(fixtures_dir().join(name))
        .unwrap_or_else(|e| panic!("missing fixture {}: {}", name, e))
}

fn make_temp_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("fce_{}_{}", prefix, uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Deterministic offline HTTP transport serving saved fixtures by URL and recording call counts.
#[derive(Clone, Default)]
struct FixtureHttpTransport {
    routes: Arc<Mutex<HashMap<String, Result<HttpResponseData, HttpTransportError>>>>,
    calls: Arc<Mutex<HashMap<String, usize>>>,
}

impl FixtureHttpTransport {
    fn set_response(&self, url: &str, status: u16, body: Vec<u8>) {
        self.routes
            .lock()
            .unwrap()
            .insert(url.to_string(), Ok(HttpResponseData { status, body }));
    }

    fn set_network_error(&self, url: &str, msg: &str) {
        self.routes
            .lock()
            .unwrap()
            .insert(url.to_string(), Err(HttpTransportError::Network(msg.to_string())));
    }

    fn call_count(&self, url: &str) -> usize {
        *self.calls.lock().unwrap().get(url).unwrap_or(&0)
    }
}

impl HttpTransport for FixtureHttpTransport {
    fn get_bytes<'a>(
        &'a self,
        url: &'a str,
        _headers: &'a [(String, String)],
        _timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<HttpResponseData, HttpTransportError>> + Send + 'a>>
    {
        let routes = Arc::clone(&self.routes);
        let calls = Arc::clone(&self.calls);
        let key = url.to_string();
        Box::pin(async move {
            {
                let mut c = calls.lock().unwrap();
                *c.entry(key.clone()).or_insert(0) += 1;
            }
            let r = routes.lock().unwrap().get(&key).cloned();
            match r {
                Some(res) => res,
                None => Err(HttpTransportError::Network(format!(
                    "offline fixture route not configured for {}",
                    key
                ))),
            }
        })
    }
}

/// Deterministic offline CUE4Parse backend mock accepting only configured valid AES key(s).
struct MockCue4ParseBackend {
    valid_main_keys: Mutex<Vec<String>>,
    cosmetics: Mutex<Vec<GameCosmeticAssetRecord>>,
    fail_export_assets: Mutex<Vec<String>>,
    export_calls: AtomicUsize,
    export_delay_ms: u64,
    active_exports: AtomicUsize,
    peak_exports: AtomicUsize,
}

impl MockCue4ParseBackend {
    fn new(valid_keys: Vec<&str>) -> Self {
        Self {
            valid_main_keys: Mutex::new(
                valid_keys
                    .into_iter()
                    .map(|k| k.to_ascii_lowercase())
                    .collect(),
            ),
            cosmetics: Mutex::new(Vec::new()),
            fail_export_assets: Mutex::new(Vec::new()),
            export_calls: AtomicUsize::new(0),
            export_delay_ms: 0,
            active_exports: AtomicUsize::new(0),
            peak_exports: AtomicUsize::new(0),
        }
    }

    fn with_cosmetics(self, items: Vec<GameCosmeticAssetRecord>) -> Self {
        *self.cosmetics.lock().unwrap() = items;
        self
    }

    fn with_export_delay(mut self, ms: u64) -> Self {
        self.export_delay_ms = ms;
        self
    }

    fn fail_export_for(&self, asset_path: &str) {
        self.fail_export_assets
            .lock()
            .unwrap()
            .push(asset_path.to_string());
    }
}

impl Cue4ParseBackend for MockCue4ParseBackend {
    fn validate_key(&self, req: &ValidateKeyRequest) -> Result<ValidateKeyResponse, String> {
        let valid = self
            .valid_main_keys
            .lock()
            .unwrap()
            .iter()
            .any(|k| k.eq_ignore_ascii_case(&req.main_key));
        if valid {
            Ok(ValidateKeyResponse {
                ok: true,
                mounted_count: 1,
                probe_mounted: true,
                probe_file: req
                    .probe_file
                    .as_ref()
                    .map(|p| p.to_string_lossy().to_string()),
                probe_entry_count: 12,
                error: None,
            })
        } else {
            Ok(ValidateKeyResponse {
                ok: false,
                mounted_count: 0,
                probe_mounted: false,
                probe_file: req
                    .probe_file
                    .as_ref()
                    .map(|p| p.to_string_lossy().to_string()),
                probe_entry_count: 0,
                error: Some("AES decryption failed: wrong key for build pak header".to_string()),
            })
        }
    }

    fn enumerate_cosmetics(
        &self,
        req: &EnumerateCosmeticsRequest,
    ) -> Result<EnumerateCosmeticsResponse, String> {
        let valid = self
            .valid_main_keys
            .lock()
            .unwrap()
            .iter()
            .any(|k| k.eq_ignore_ascii_case(&req.main_key));
        if !valid {
            return Ok(EnumerateCosmeticsResponse {
                ok: false,
                total: 0,
                items: vec![],
                error: Some("invalid AES key".to_string()),
            });
        }
        let items = self.cosmetics.lock().unwrap().clone();
        Ok(EnumerateCosmeticsResponse {
            ok: true,
            total: items.len(),
            items,
            error: None,
        })
    }

    fn export_gltf(&self, req: &ExportGltfRequest) -> Result<ExportGltfResponse, String> {
        self.export_calls.fetch_add(1, Ordering::SeqCst);
        let cur = self.active_exports.fetch_add(1, Ordering::SeqCst) + 1;
        let mut peak = self.peak_exports.load(Ordering::SeqCst);
        while cur > peak {
            match self.peak_exports.compare_exchange(
                peak,
                cur,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(actual) => peak = actual,
            }
        }

        if self.export_delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(self.export_delay_ms));
        }

        let should_fail = self
            .fail_export_assets
            .lock()
            .unwrap()
            .iter()
            .any(|a| a.eq_ignore_ascii_case(&req.asset_path));

        self.active_exports.fetch_sub(1, Ordering::SeqCst);

        if should_fail {
            return Ok(ExportGltfResponse {
                ok: false,
                gltf_path: None,
                exported_files: vec![],
                error: Some(format!("simulated CUE4Parse mesh export failure for {}", req.asset_path)),
            });
        }

        fs::create_dir_all(&req.output_dir).map_err(|e| e.to_string())?;
        let gltf_path = req.output_dir.join("exported_lod0.gltf");
        fs::write(
            &gltf_path,
            br#"{"asset":{"version":"2.0","generator":"CUE4Parse-Conversion"}}"#,
        )
        .map_err(|e| e.to_string())?;

        Ok(ExportGltfResponse {
            ok: true,
            gltf_path: Some(gltf_path.clone()),
            exported_files: vec![gltf_path],
            error: None,
        })
    }
}

fn create_fake_game_dir(root: &Path, build_in_version_file: Option<&str>) -> PathBuf {
    let game_dir = root.join("Fortnite");
    let paks_dir = game_dir.join("FortniteGame").join("Content").join("Paks");
    fs::create_dir_all(&paks_dir).unwrap();
    // Create a small non-stub .pak (> 512 bytes) for KeyValidator probe selection
    fs::write(paks_dir.join("pakchunk1040-WindowsClient.pak"), vec![0x5Au8; 1024]).unwrap();

    if let Some(build) = build_in_version_file {
        let bv_dir = game_dir.join("Engine").join("Build");
        fs::create_dir_all(&bv_dir).unwrap();
        let json = serde_json::json!({
            "MajorVersion": 5,
            "MinorVersion": 8,
            "PatchVersion": 0,
            "BranchName": format!("++Fortnite+Release-{}-CL-61384392", build)
        });
        fs::write(bv_dir.join("Build.version"), json.to_string()).unwrap();
    }
    game_dir
}

// =========================================================================
// 1. BuildDetector precedence & ^\d{1,3}\.\d{2}$ validation
// =========================================================================

#[test]
fn test_build_detector_strict_precedence_and_regex_validation() {
    // Regex contract: ^\d{1,3}\.\d{2}$
    assert!(is_valid_build_version("1.00"));
    assert!(is_valid_build_version("44.00"));
    assert!(is_valid_build_version("123.45"));
    for bad in ["44.0", "44.000", "1234.00", "44.00.1", "v44.00", "", "ab.cd", "44."] {
        assert!(!is_valid_build_version(bad), "expected '{}' to be rejected", bad);
    }

    let root = make_temp_dir("build_prec");
    let game_dir = root.join("Fortnite");
    let paks_dir = game_dir.join("FortniteGame").join("Content").join("Paks");
    let logs_dir = root.join("Logs");
    fs::create_dir_all(&paks_dir).unwrap();
    fs::create_dir_all(&logs_dir).unwrap();

    // Populate all 4 sources with distinct builds to prove exact precedence order:
    // 4) Log -> 41.10
    fs::write(
        logs_dir.join("EpicGamesLauncher.log"),
        "LogInit: Launching ++Fortnite+Release-41.10-CL-50000000-Windows\n",
    )
    .unwrap();
    // 3) Pak name -> 42.20
    fs::write(paks_dir.join("pakchunk0-Release-42.20-WindowsClient.pak"), b"pak").unwrap();
    // 2) Manifest -> 43.30
    let manifest_path = root.join("fortnite.item");
    fs::write(
        &manifest_path,
        serde_json::json!({
            "AppName": "Fortnite",
            "AppVersionString": "++Fortnite+Release-43.30-CL-60000000-Windows",
            "InstallLocation": game_dir.to_string_lossy()
        })
        .to_string(),
    )
    .unwrap();
    // 1) Build.version -> 44.00
    let bv_dir = game_dir.join("Engine").join("Build");
    fs::create_dir_all(&bv_dir).unwrap();
    let bv_path = bv_dir.join("Build.version");
    fs::write(
        &bv_path,
        serde_json::json!({
            "MajorVersion": 5,
            "MinorVersion": 8,
            "BranchName": "++Fortnite+Release-44.00-CL-61384392"
        })
        .to_string(),
    )
    .unwrap();

    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);
    let detector = BuildDetector::new(logger);
    let overrides = BuildDetectionOverrides {
        game_dir: Some(game_dir.clone()),
        manifest_files: vec![manifest_path.clone()],
        log_dirs: vec![logs_dir.clone()],
        disable_host_discovery: true,
    };

    // Priority 1: Build.version wins
    let d1 = detector.detect(&overrides).expect("priority 1");
    assert_eq!(d1.build, "44.00");
    assert_eq!(d1.source, BuildSource::BuildVersion);
    assert_eq!(d1.expected_ue_version, UeVersion::new(5, 8));

    // Remove Build.version -> Priority 2: Launcher manifest wins
    fs::remove_file(&bv_path).unwrap();
    let d2 = detector.detect(&overrides).expect("priority 2");
    assert_eq!(d2.build, "43.30");
    assert_eq!(d2.source, BuildSource::LauncherManifest);

    // Remove manifest -> Priority 3: .pak/.utoc filename wins
    fs::remove_file(&manifest_path).unwrap();
    let d3 = detector.detect(&overrides).expect("priority 3");
    assert_eq!(d3.build, "42.20");
    assert_eq!(d3.source, BuildSource::PakOrUtocName);

    // Rename pak to remove version -> Priority 4: Launcher log wins
    fs::remove_file(paks_dir.join("pakchunk0-Release-42.20-WindowsClient.pak")).unwrap();
    fs::write(paks_dir.join("pakchunk0-WindowsClient.pak"), b"pak").unwrap();
    let d4 = detector.detect(&overrides).expect("priority 4");
    assert_eq!(d4.build, "41.10");
    assert_eq!(d4.source, BuildSource::LauncherLog);

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 2. KeyResolver chain, normalization, retries/backoff, 429/403 quarantine,
//    malformed JSON, and altered HTML tolerant scraping
// =========================================================================

#[tokio::test]
async fn test_key_resolver_chain_quarantine_fixtures_and_altered_html() {
    // Hex64 normalization & invalid-length discarding
    assert_eq!(
        normalize_aes_key("0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        Some("a".repeat(64))
    );
    assert_eq!(normalize_aes_key(&"a".repeat(63)), None);
    assert_eq!(normalize_aes_key(&"a".repeat(65)), None);
    assert_eq!(normalize_aes_key("0xGGGG"), None);

    // Exponential backoff 1s / 2s / 4s with ±30% jitter
    let b0_min = compute_backoff_with_jitter(Duration::from_secs(1), 0, 0.0);
    let b0_max = compute_backoff_with_jitter(Duration::from_secs(1), 0, 1.0);
    assert_eq!(b0_min, Duration::from_millis(700));
    assert_eq!(b0_max, Duration::from_millis(1300));
    let b2_mid = compute_backoff_with_jitter(Duration::from_secs(1), 2, 0.5);
    assert_eq!(b2_mid, Duration::from_millis(4000));

    // Tolerant HTML scraping on both standard and altered HTML fixtures
    let scraped_valid = extract_aes_from_html(&read_fixture_text("fnlookup_aes_valid.html"));
    assert_eq!(scraped_valid.build.as_deref(), Some("44.00"));
    assert_eq!(scraped_valid.main_key, Some("e".repeat(64)));
    assert_eq!(scraped_valid.dynamic_keys.len(), 1);
    assert_eq!(scraped_valid.dynamic_keys[0].key, "f".repeat(64));

    let scraped_altered = extract_aes_from_html(&read_fixture_text("fnlookup_aes_altered.html"));
    assert_eq!(scraped_altered.build.as_deref(), Some("44.00"));
    assert_eq!(
        scraped_altered.main_key.as_deref(),
        Some("111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000")
    );
    assert_eq!(scraped_altered.dynamic_keys.len(), 1);

    let root = make_temp_dir("key_resolver");
    let db = Arc::new(Database::open(&root.join("test.db")).unwrap());
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    // Scenario A: Provider 1 (fortnite-api) returns 429 -> quarantined 15 min -> completes via Provider 2 (dippyshere)
    let transport = FixtureHttpTransport::default();
    let endpoints = KeyProviderEndpoints {
        fortnite_api_url: "https://fixture.local/aes".to_string(),
        osirion_gg_url: String::new(),
        dilly_apis_url: String::new(),
        uedb_dev_url: String::new(),
        dippyshere_url: "https://fixture.local/dippyshere.json".to_string(),
        dippyshere_readme_url: String::new(),
        fourfinger_url: String::new(),
        fnlookup_url: "https://fixture.local/fnlookup.html".to_string(),
        api_key: None,
    };
    transport.set_response(&endpoints.fortnite_api_url, 429, read_fixture_bytes("http_429.txt"));
    transport.set_response(
        &endpoints.dippyshere_url,
        200,
        read_fixture_bytes("dippyshere_aes_valid.json"),
    );

    let quarantine = Arc::new(
        ProviderQuarantine::new(logger.clone())
            .with_store(Box::new(SqliteQuarantineStore::new(Arc::clone(&db)))),
    );
    let http = ResilientHttpClient::new(transport.clone(), Duration::from_secs(2), logger.clone())
        .with_base_backoff(Duration::from_millis(1));
    let resolver = KeyResolver::new(
        http,
        Arc::clone(&quarantine),
        Some(Arc::new(SqliteKeyCache::new(Arc::clone(&db)))),
        endpoints.clone(),
        logger.clone(),
    );

    let (bundle, attempts) = resolver
        .resolve_and_validate("44.00", |_| Ok(()))
        .await
        .expect("provider 2 should succeed when provider 1 returns 429");
    assert_eq!(bundle.provider, PROVIDER_DIPPYSHERE_ARCHIVE);
    assert_eq!(bundle.main_key, "c".repeat(64));
    assert_eq!(transport.call_count(&endpoints.fortnite_api_url), 1); // 429 must NOT retry
    assert!(quarantine.is_quarantined(PROVIDER_FORTNITE_API, Utc::now()));
    assert!(attempts.iter().any(|a| a.provider == PROVIDER_FORTNITE_API && a.quarantined));

    // Scenario B: Provider 1 still quarantined (persisted in SQLite!), Provider 2 returns 403 -> quarantined ->
    // falls through to Provider 3 (fnlookup altered HTML!)
    let db2 = Arc::new(Database::open(&root.join("test.db")).unwrap());
    let quarantine_reloaded = Arc::new(
        ProviderQuarantine::new(logger.clone())
            .with_store(Box::new(SqliteQuarantineStore::new(Arc::clone(&db2)))),
    );
    assert!(quarantine_reloaded.is_quarantined(PROVIDER_FORTNITE_API, Utc::now()));

    let transport2 = FixtureHttpTransport::default();
    transport2.set_response(&endpoints.dippyshere_url, 403, read_fixture_bytes("http_403.txt"));
    transport2.set_response(
        &endpoints.fnlookup_url,
        200,
        read_fixture_bytes("fnlookup_aes_altered.html"),
    );
    let http2 = ResilientHttpClient::new(transport2.clone(), Duration::from_secs(2), logger.clone())
        .with_base_backoff(Duration::from_millis(1));
    // No cache so we exercise remote providers
    let resolver2 = KeyResolver::new(http2, Arc::clone(&quarantine_reloaded), None, endpoints.clone(), logger.clone());
    let (bundle2, _) = resolver2
        .resolve_and_validate("44.00", |_| Ok(()))
        .await
        .expect("altered fnlookup HTML should resolve when upstream providers are quarantined");
    assert_eq!(bundle2.provider, PROVIDER_FNLOOKUP_HTML);
    assert_eq!(transport2.call_count(&endpoints.fortnite_api_url), 0); // Skipped due to persisted quarantine!
    assert!(quarantine_reloaded.is_quarantined(PROVIDER_DIPPYSHERE_ARCHIVE, Utc::now()));

    // Scenario C: Malformed JSON on provider 1 + 500 server error (retries 3x = 4 attempts) on provider 2 -> succeeds on provider 3
    let transport3 = FixtureHttpTransport::default();
    transport3.set_response(
        &endpoints.fortnite_api_url,
        200,
        read_fixture_bytes("malformed.json"),
    );
    transport3.set_response(&endpoints.dippyshere_url, 503, b"service unavailable".to_vec());
    transport3.set_response(
        &endpoints.fnlookup_url,
        200,
        read_fixture_bytes("fnlookup_aes_valid.html"),
    );
    let fresh_q = Arc::new(ProviderQuarantine::new(logger.clone()));
    let http3 = ResilientHttpClient::new(transport3.clone(), Duration::from_secs(2), logger.clone())
        .with_base_backoff(Duration::from_millis(1));
    let resolver3 = KeyResolver::new(http3, fresh_q, None, endpoints.clone(), logger);
    let (bundle3, _) = resolver3
        .resolve_and_validate("44.00", |_| Ok(()))
        .await
        .expect("provider 3 should resolve after malformed JSON and 503 retries");
    assert_eq!(bundle3.provider, PROVIDER_FNLOOKUP_HTML);
    assert_eq!(bundle3.main_key, "e".repeat(64));
    assert_eq!(transport3.call_count(&endpoints.dippyshere_url), 4); // 1 initial + 3 retries

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 3. KeyValidator rejects neighbor-build key & MappingsResolver rejects previous-build .usmap
// =========================================================================

#[tokio::test]
async fn test_key_validator_rejects_neighbor_key_and_mappings_rejects_old_usmap() {
    let root = make_temp_dir("val_map");
    let game_dir = create_fake_game_dir(&root, Some("44.00"));
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    let detector = BuildDetector::new(logger.clone());
    let detected = detector
        .detect(&BuildDetectionOverrides {
            game_dir: Some(game_dir),
            disable_host_discovery: true,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(detected.build, "44.00");
    assert_eq!(detected.expected_ue_version, UeVersion::new(5, 8));

    // Only build 44.00's real key ("cccc...") decrypts the pak; neighbor build 43.90 key ("9999...") fails!
    let backend = Arc::new(MockCue4ParseBackend::new(vec![&"c".repeat(64)]));
    let validator = KeyValidator::new(backend, logger.clone());

    let neighbor_bundle = AesKeyBundle {
        build: "44.00".to_string(),
        main_key: "9".repeat(64),
        dynamic_keys: vec![],
        provider: PROVIDER_FORTNITE_API.to_string(),
        fetched_at: Utc::now().to_rfc3339(),
    };
    assert!(
        validator.validate(&detected, &neighbor_bundle).is_err(),
        "KeyValidator must reject key from neighbor build"
    );

    let valid_bundle = AesKeyBundle {
        build: "44.00".to_string(),
        main_key: "c".repeat(64),
        dynamic_keys: vec![],
        provider: PROVIDER_DIPPYSHERE_ARCHIVE.to_string(),
        fetched_at: Utc::now().to_rfc3339(),
    };
    let validated_key = validator
        .validate(&detected, &valid_bundle)
        .expect("KeyValidator must accept valid key for current build");

    // Verify binary .usmap fixture headers
    let old_usmap = read_fixture_bytes("mappings_previous_ue56.usmap");
    let old_hdr = parse_usmap_header(&old_usmap).expect("parse old usmap header");
    assert_eq!(old_hdr.declared_ue_version, Some(UeVersion::new(5, 6)));

    let cur_usmap = read_fixture_bytes("mappings_current_ue58.usmap");
    let cur_hdr = parse_usmap_header(&cur_usmap).expect("parse current usmap header");
    assert_eq!(cur_hdr.declared_ue_version, Some(UeVersion::new(5, 8)));

    // MappingsResolver with previous-build .usmap (UE 5.6) served for build 44.00 (UE 5.8) -> MUST invalidate full pair!
    let transport = FixtureHttpTransport::default();
    let idx_url = "https://fixture.local/mappings";
    transport.set_response(idx_url, 200, read_fixture_bytes("mappings_index.json"));
    transport.set_response(
        "https://fixture.local/mappings/44.00-ue58.usmap",
        200,
        old_usmap, // intentionally incoherent UE 5.6 mappings!
    );

    let http = ResilientHttpClient::new(transport.clone(), Duration::from_secs(2), logger.clone())
        .with_base_backoff(Duration::from_millis(1));
    let quarantine = Arc::new(ProviderQuarantine::new(logger.clone()));
    let map_resolver = MappingsResolver::new(
        http,
        Arc::clone(&quarantine),
        MappingsResolverConfig {
            mappings_index_url: idx_url.to_string(),
            cache_dir: root.join("mappings_cache"),
        },
        logger.clone(),
    );

    let err = map_resolver
        .resolve_and_pair(&detected, validated_key.clone())
        .await
        .expect_err("incoherent UE 5.6 .usmap must invalidate full pair for UE 5.8 build");
    assert!(matches!(err, MappingsError::IncoherentMappings(_)));
    assert!(!map_resolver.cache_path_for_build("44.00").exists());

    // Now serve coherent UE 5.8 .usmap -> succeeds!
    transport.set_response(
        "https://fixture.local/mappings/44.00-ue58.usmap",
        200,
        cur_usmap,
    );
    let pair = map_resolver
        .resolve_and_pair(&detected, validated_key)
        .await
        .expect("coherent UE 5.8 .usmap must succeed");
    assert_eq!(pair.build(), "44.00");
    assert!(pair.mappings().usmap_path().is_file());

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 4. ConfigAdapter atomic write, backup, and interrupted write integrity
// =========================================================================

#[tokio::test]
async fn test_config_adapter_interrupted_write_preserves_previous_value() {
    let root = make_temp_dir("cfg_atomic");
    let db = Arc::new(Database::open(&root.join("cfg.db")).unwrap());
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);
    let config_path = root.join("pipeline_config.json");
    let adapter = ConfigAdapter::new(config_path.clone(), Some(Arc::clone(&db)), logger.clone());

    let make_pair = |build: &str, key_char: &str, ue: UeVersion| {
        let gdir = create_fake_game_dir(&root.join(build), Some(build));
        let det = DetectedBuild {
            build: build.to_string(),
            raw_version: format!("++Fortnite+Release-{}", build),
            source: BuildSource::BuildVersion,
            source_path: gdir.join("Engine/Build/Build.version"),
            paks_dir: gdir.join("FortniteGame/Content/Paks"),
            game_dir: gdir,
            manifest_path: None,
            expected_ue_version: ue,
        };
        let key = key_char.repeat(64);
        let backend = Arc::new(MockCue4ParseBackend::new(vec![&key]));
        let vk = KeyValidator::new(backend, logger.clone())
            .validate(
                &det,
                &AesKeyBundle {
                    build: build.to_string(),
                    main_key: key,
                    dynamic_keys: vec![],
                    provider: PROVIDER_FORTNITE_API.to_string(),
                    fetched_at: Utc::now().to_rfc3339(),
                },
            )
            .unwrap();
        let usmap_dir = root.join("usmaps");
        fs::create_dir_all(&usmap_dir).unwrap();
        fs::write(
            usmap_dir.join(format!("{}.usmap", build)),
            fortnite_cosmetics_explorer_lib::pipeline::mappings_resolver::build_synthetic_usmap_bytes(ue),
        )
        .unwrap();
        let transport = FixtureHttpTransport::default();
        let mr = MappingsResolver::new(
            ResilientHttpClient::new(transport, Duration::from_secs(1), logger.clone()),
            Arc::new(ProviderQuarantine::new(logger.clone())),
            MappingsResolverConfig {
                mappings_index_url: "https://unused.local".to_string(),
                cache_dir: usmap_dir,
            },
            logger.clone(),
        );
        (det, vk, mr)
    };

    let (det1, vk1, mr1) = make_pair("43.90", "a", UeVersion::new(5, 7));
    let pair1 = mr1.resolve_and_pair(&det1, vk1).await.unwrap();
    let published1 = adapter.publish(&pair1).expect("publish 43.90");
    assert_eq!(published1.build, "43.90");

    let (det2, vk2, mr2) = make_pair("44.00", "b", UeVersion::new(5, 8));
    let pair2 = mr2.resolve_and_pair(&det2, vk2).await.unwrap();

    // Fault 1: interrupted mid-tmp write -> target file MUST stay intact with 43.90!
    assert!(adapter
        .publish_with_fault(&pair2, Some(WriteFaultPoint::AfterPartialTmpWrite))
        .is_err());
    let intact1 = adapter.read_current().unwrap().unwrap();
    assert_eq!(intact1.build, "43.90");
    assert_eq!(intact1.main_key, "a".repeat(64));

    // Fault 2: crash immediately before atomic rename -> target file MUST stay intact with 43.90!
    assert!(adapter
        .publish_with_fault(&pair2, Some(WriteFaultPoint::BeforeAtomicRename))
        .is_err());
    let intact2 = adapter.read_current().unwrap().unwrap();
    assert_eq!(intact2.build, "43.90");
    assert_eq!(intact2.main_key, "a".repeat(64));

    // Clean publish -> target becomes 44.00 and .bak preserves 43.90!
    let published2 = adapter.publish(&pair2).expect("publish 44.00");
    assert_eq!(published2.build, "44.00");
    let current = adapter.read_current().unwrap().unwrap();
    assert_eq!(current.build, "44.00");
    assert_eq!(current.main_key, "b".repeat(64));
    let backup = adapter.read_backup().unwrap().unwrap();
    assert_eq!(backup.build, "43.90");
    assert_eq!(backup.main_key, "a".repeat(64));

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 5. GameInventory sole-source + external enrichment marked external
// =========================================================================

#[test]
fn test_game_inventory_sole_source_and_external_enrichment() {
    let root = make_temp_dir("game_inv");
    let game_dir = create_fake_game_dir(&root, Some("44.00"));
    let db = Arc::new(Database::open(&root.join("inv.db")).unwrap());
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    let key = "a".repeat(64);
    let backend = Arc::new(MockCue4ParseBackend::new(vec![&key]).with_cosmetics(vec![
        GameCosmeticAssetRecord {
            id: "CID_GameHero_001".to_string(),
            asset_path: "/Game/Athena/Items/Cosmetics/Characters/CID_GameHero_001".to_string(),
            class_name: "AthenaCharacterItemDefinition".to_string(),
            display_name: Some("Native Hero".to_string()),
            description: None,
            type_value: "outfit".to_string(),
            rarity_value: "epic".to_string(),
            series_backend: None,
            set_backend: None,
            mesh_asset_path: Some("/Game/Characters/Player/Male/Meshes/SK_GameHero_001".to_string()),
            has_mesh_asset: true,
            icon_path: None,
        },
        GameCosmeticAssetRecord {
            id: "CID_NoExternalMetadata_002".to_string(),
            asset_path: "/Game/Athena/Items/Cosmetics/Characters/CID_NoExternalMetadata_002".to_string(),
            class_name: "AthenaCharacterItemDefinition".to_string(),
            display_name: None, // No display name even in game or API -> still must appear!
            description: None,
            type_value: "outfit".to_string(),
            rarity_value: "rare".to_string(),
            series_backend: None,
            set_backend: None,
            mesh_asset_path: Some("/Game/Characters/Player/Meshes/SK_Unenriched_002".to_string()),
            has_mesh_asset: true,
            icon_path: None,
        },
        GameCosmeticAssetRecord {
            id: "SPID_Sticker_003".to_string(),
            asset_path: "/Game/Athena/Items/Cosmetics/Sprays/SPID_Sticker_003".to_string(),
            class_name: "AthenaSprayItemDefinition".to_string(),
            display_name: Some("Victory Spray".to_string()),
            description: None,
            type_value: "spray".to_string(),
            rarity_value: "uncommon".to_string(),
            series_backend: None,
            set_backend: None,
            mesh_asset_path: None,
            has_mesh_asset: false,
            icon_path: None,
        },
    ]));

    let detected = DetectedBuild {
        build: "44.00".to_string(),
        raw_version: "++Fortnite+Release-44.00".to_string(),
        source: BuildSource::BuildVersion,
        source_path: game_dir.join("Engine/Build/Build.version"),
        paks_dir: game_dir.join("FortniteGame/Content/Paks"),
        game_dir,
        manifest_path: None,
        expected_ue_version: UeVersion::new(5, 8),
    };
    let cfg = PublishedParserConfig {
        build: "44.00".to_string(),
        main_key: key,
        dynamic_keys: vec![],
        usmap_path: root.join("44.00.usmap").to_string_lossy().to_string(),
        provider: PROVIDER_FORTNITE_API.to_string(),
        published_at: Utc::now().to_rfc3339(),
    };

    let inv = GameInventoryService::new(backend, Arc::clone(&db), logger);
    let summary = inv.enumerate_from_game(&detected, &cfg).expect("enumerate game");
    assert_eq!(summary.total_enumerated, 3);
    assert_eq!(summary.non_modelable_count, 1);

    // Enrich from external API JSON containing 1 existing cosmetic + 1 API-only cosmetic that MUST NOT enter inventory
    let api_json = serde_json::json!({
        "status": 200,
        "data": [
            {
                "id": "CID_GameHero_001",
                "name": "Héroe del Juego",
                "description": "Enriched from fortnite-api.com",
                "introduction": { "chapter": "6", "season": "2", "text": "Chapter 6, Season 2" }
            },
            {
                "id": "CID_WebApiOnly_MustNeverAppear",
                "name": "Phantom Web Item",
                "description": "Should never be inserted into inventory"
            }
        ]
    })
    .to_string();

    let enrichments = parse_enrichment_from_api_json(&api_json, None).unwrap();
    let enriched = inv.apply_external_enrichment("44.00", &enrichments).unwrap();
    assert_eq!(enriched, 1);

    // Verify web-API-only item was NEVER inserted
    assert!(db.get_cosmetic_by_id("CID_WebApiOnly_MustNeverAppear").unwrap().is_none());

    // Verify enriched item is tagged external_enriched while preserving game inventory_source
    let hero = db.get_cosmetic_by_id("CID_GameHero_001").unwrap().unwrap();
    assert_eq!(hero.inventory_source, INVENTORY_SOURCE_GAME_PAKS);
    assert_eq!(hero.metadata_source, METADATA_SOURCE_EXTERNAL_ENRICHED);
    assert_eq!(hero.name, "Héroe del Juego");
    assert_eq!(hero.intro_season.as_deref(), Some("2"));

    // Verify unenriched item STILL appears with game_native metadata
    let unenriched = db.get_cosmetic_by_id("CID_NoExternalMetadata_002").unwrap().unwrap();
    assert_eq!(unenriched.inventory_source, INVENTORY_SOURCE_GAME_PAKS);
    assert_eq!(unenriched.metadata_source, METADATA_SOURCE_GAME_NATIVE);
    assert!(!unenriched.name.is_empty());

    // Verify spray is marked non_modelable
    let spray = db.get_cosmetic_by_id("SPID_Sticker_003").unwrap().unwrap();
    assert_eq!(spray.modelability, MODELABILITY_NON_MODELABLE);

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 6. ModelResolver Golden Rule, 4-tier priority, non-modelable, cache
//    invalidation on new build, and ExportWorker bounded concurrency
// =========================================================================

#[tokio::test]
async fn test_model_resolver_golden_rule_tiers_cache_and_worker() {
    let root = make_temp_dir("model_res");
    let game_dir = create_fake_game_dir(&root, Some("44.00"));
    let db = Arc::new(Database::open(&root.join("models.db")).unwrap());
    let (logger, log_sink) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    let key = "a".repeat(64);
    let backend = Arc::new(MockCue4ParseBackend::new(vec![&key]).with_export_delay(20));

    let external_glb = root.join("external_stock.glb");
    fs::write(&external_glb, b"glTF-external-stock").unwrap();

    let det_44 = DetectedBuild {
        build: "44.00".to_string(),
        raw_version: "++Fortnite+Release-44.00".to_string(),
        source: BuildSource::BuildVersion,
        source_path: game_dir.join("Engine/Build/Build.version"),
        paks_dir: game_dir.join("FortniteGame/Content/Paks"),
        game_dir: game_dir.clone(),
        manifest_path: None,
        expected_ue_version: UeVersion::new(5, 8),
    };
    let cfg_44 = PublishedParserConfig {
        build: "44.00".to_string(),
        main_key: key.clone(),
        dynamic_keys: vec![],
        usmap_path: root.join("44.00.usmap").to_string_lossy().to_string(),
        provider: PROVIDER_FORTNITE_API.to_string(),
        published_at: Utc::now().to_rfc3339(),
    };

    // Populate 4 cosmetics:
    // 1) CID_HasGameAndExternal -> has game mesh AND external stock model linked
    // 2) CID_ExportFails -> has game mesh that fails CUE4Parse export -> retries + logs + falls back
    // 3) CID_NoGameAsset -> modelable, no game mesh -> serves external + logs reason
    // 4) SPID_Spray -> non-modelable -> NEVER serves external even if linked
    let make_c = |id: &str, tv: &str, mesh: Option<&str>, modelability: &str| CosmeticItem {
        id: id.to_string(),
        name: id.to_string(),
        name_en: id.to_string(),
        type_value: tv.to_string(),
        inventory_source: INVENTORY_SOURCE_GAME_PAKS.to_string(),
        metadata_source: METADATA_SOURCE_GAME_NATIVE.to_string(),
        mesh_asset_path: mesh.map(str::to_string),
        modelability: modelability.to_string(),
        ..Default::default()
    };

    db.upsert_game_inventory_batch(
        &[
            make_c("CID_HasGameAndExternal", "outfit", Some("/Game/Meshes/SK_HeroA"), "modelable"),
            make_c("CID_ExportFails", "outfit", Some("/Game/Meshes/SK_Broken"), "modelable"),
            make_c("CID_NoGameAsset", "outfit", None, "modelable"),
            make_c("SPID_Spray", "spray", None, MODELABILITY_NON_MODELABLE),
        ],
        "44.00",
    )
    .unwrap();

    // Link an external model to EVERY cosmetic (including the one with a game asset and the spray!)
    for cid in ["CID_HasGameAndExternal", "CID_ExportFails", "CID_NoGameAsset", "SPID_Spray"] {
        let p = root.join(format!("ext_{}.glb", cid));
        fs::write(&p, b"glTF-external").unwrap();
        db.upsert_local_asset(&LocalAsset3D {
            id: format!("ext-{}", cid),
            file_path: p.to_string_lossy().to_string(),
            file_name: format!("ext_{}.glb", cid),
            format: "glb".to_string(),
            asset_kind: "skin_model".to_string(),
            linked_cosmetic_id: Some(cid.to_string()),
            linked_cosmetic_name: None,
            display_name: "External Stock".to_string(),
            file_size: 13,
            file_hash: format!("hash-{}", cid),
            skeleton_profile: "Mixamo".to_string(),
            textures: vec![],
            resource_source: "imported_user".to_string(),
            quality_tier: "external_verified_license".to_string(),
            provider_name: "ExternalStockProvider".to_string(),
            author_name: "External".to_string(),
            license_name: "CC0".to_string(),
            license_url: None,
            source_page_url: None,
            compatibility_score: 90,
            validation_status: "valid".to_string(),
            validation_message: "ok".to_string(),
            animation_clips_count: 0,
            mesh_count: 1,
            clip_name: None,
            added_at: Utc::now().to_rfc3339(),
        })
        .unwrap();
    }

    backend.fail_export_for("/Game/Meshes/SK_Broken");

    let mut mr_cfg = ModelResolverConfig::new(root.join("model_cache"));
    mr_cfg.retry_backoff_ms = 1;
    let resolver = Arc::new(ModelResolver::new(
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        mr_cfg,
        logger.clone(),
    ));

    // A) Golden Rule: Cosmetic WITH game asset MUST be served from game even though external exists!
    let c1 = db.get_cosmetic_by_id("CID_HasGameAndExternal").unwrap().unwrap();
    let r1 = resolver.resolve_cosmetic(&c1, Some(&det_44), Some(&cfg_44), true);
    assert_eq!(r1.origin, ORIGIN_GAME_ASSET);
    assert_eq!(r1.tier, 1);
    assert!(!r1.is_external);
    assert!(!r1.stale);
    assert!(r1.model_path.as_deref().unwrap().ends_with("exported_lod0.gltf"));
    let exports_after_first = backend.export_calls.load(Ordering::SeqCst);
    assert_eq!(exports_after_first, 1);

    // Second resolve for same build hits Tier 1 disk cache without re-exporting!
    let r1_again = resolver.resolve_cosmetic(&c1, Some(&det_44), Some(&cfg_44), true);
    assert_eq!(r1_again.origin, ORIGIN_GAME_ASSET);
    assert_eq!(backend.export_calls.load(Ordering::SeqCst), 1);

    // B) Export failure on existing game asset -> retries (3 attempts), logs failure, logs external fallback reason!
    let c2 = db.get_cosmetic_by_id("CID_ExportFails").unwrap().unwrap();
    let r2 = resolver.resolve_cosmetic(&c2, Some(&det_44), Some(&cfg_44), true);
    assert_eq!(r2.origin, ORIGIN_EXTERNAL_FALLBACK);
    assert_eq!(r2.tier, 4);
    assert!(r2.is_external);
    assert!(r2.fallback_reason.as_deref().unwrap().contains("failed after 3 attempts"));
    assert_eq!(backend.export_calls.load(Ordering::SeqCst), 4); // 1 + 3 retries
    {
        let logs = log_sink.lock().unwrap();
        assert!(logs.iter().any(|l| l.event == "game_asset_export_failed"
            && l.asset_path.as_deref() == Some("/Game/Meshes/SK_Broken")));
        assert!(logs.iter().any(|l| l.event == "model_fallback_external"
            && l.asset_path.as_deref() == Some("/Game/Meshes/SK_Broken")));
    }

    // C) Cosmetic WITHOUT game mesh asset -> serves external and marks it!
    let c3 = db.get_cosmetic_by_id("CID_NoGameAsset").unwrap().unwrap();
    let r3 = resolver.resolve_cosmetic(&c3, Some(&det_44), Some(&cfg_44), true);
    assert_eq!(r3.origin, ORIGIN_EXTERNAL_FALLBACK);
    assert_eq!(r3.tier, 4);
    assert!(r3.is_external);
    assert!(r3.fallback_reason.is_some());

    // D) Non-modelable cosmetic (spray/sticker) -> marked non_modelable and NEVER serves external!
    let c4 = db.get_cosmetic_by_id("SPID_Spray").unwrap().unwrap();
    let r4 = resolver.resolve_cosmetic(&c4, Some(&det_44), Some(&cfg_44), true);
    assert_eq!(r4.origin, ORIGIN_NON_MODELABLE);
    assert!(!r4.modelable);
    assert!(!r4.is_external);
    assert!(r4.model_path.is_none());

    // E) New build 45.00 invalidates Tier 2 without deleting Tier 1 of 45.00,
    //    and preserves 44.00 export as Tier 3 ("previous_build_outdated") when assetPath still exists!
    let mut det_45 = det_44.clone();
    det_45.build = "45.00".to_string();
    let mut cfg_45 = cfg_44.clone();
    cfg_45.build = "45.00".to_string();

    // Seed an already-exported Tier 1 asset for 45.00 before invalidation
    let c_pre45 = make_c("CID_Pre45", "outfit", Some("/Game/Meshes/SK_Pre45"), "modelable");
    let pre_res = resolver.resolve_cosmetic(&c_pre45, Some(&det_45), Some(&cfg_45), true);
    assert_eq!(pre_res.origin, ORIGIN_GAME_ASSET);
    let exports_before_inval = backend.export_calls.load(Ordering::SeqCst);

    resolver.invalidate_for_new_build("45.00").unwrap();

    // Tier 1 already present for 45.00 is NOT deleted and NOT re-exported!
    let pre_res_after = resolver.resolve_cosmetic(&c_pre45, Some(&det_45), Some(&cfg_45), true);
    assert_eq!(pre_res_after.origin, ORIGIN_GAME_ASSET);
    assert_eq!(backend.export_calls.load(Ordering::SeqCst), exports_before_inval);

    // For CID_HasGameAndExternal on 45.00 without live export -> Tier 3 outdated game asset from 44.00!
    let tier3 = resolver.resolve_cosmetic(&c1, Some(&det_45), Some(&cfg_45), false);
    assert_eq!(tier3.origin, ORIGIN_PREVIOUS_BUILD_OUTDATED);
    assert_eq!(tier3.tier, 3);
    assert!(tier3.stale);
    assert!(!tier3.is_external);

    // Tier 2 check: insert a valid same-build SQLite cache entry (pointing to a file outside Tier 1 manifest)
    let tier2_file = root.join("tier2_cached.gltf");
    fs::write(&tier2_file, b"{}").unwrap();
    db.upsert_model_cache_entry(
        "45.00",
        "/Game/Meshes/SK_Tier2Only",
        Some("CID_Tier2"),
        &tier2_file.to_string_lossy(),
        2,
    )
    .unwrap();
    let c_t2 = make_c("CID_Tier2", "outfit", Some("/Game/Meshes/SK_Tier2Only"), "modelable");
    let r_t2 = resolver.resolve_cosmetic(&c_t2, Some(&det_45), Some(&cfg_45), false);
    assert_eq!(r_t2.origin, ORIGIN_SAME_BUILD_CACHE);
    assert_eq!(r_t2.tier, 2);

    // F) ExportWorker respects max_concurrency=2 and runs non-blocking with progress events
    let progress_events = Arc::new(Mutex::new(Vec::new()));
    let prog_clone = Arc::clone(&progress_events);
    let worker = ExportWorker::spawn(
        Arc::clone(&resolver),
        2,
        16,
        logger,
        Some(Arc::new(move |evt| {
            prog_clone.lock().unwrap().push(evt);
        })),
    );
    let mut handles = Vec::new();
    for idx in 0..4 {
        let item = make_c(
            &format!("CID_Worker_{}", idx),
            "outfit",
            Some(&format!("/Game/Meshes/SK_Worker_{}", idx)),
            "modelable",
        );
        let fut = worker.submit_and_await(item, det_45.clone(), cfg_45.clone());
        handles.push(fut);
    }
    for fut in handles {
        let res = fut.await.unwrap();
        assert_eq!(res.origin, ORIGIN_GAME_ASSET);
    }
    assert!(backend.peak_exports.load(Ordering::SeqCst) <= 2);
    assert!(!progress_events.lock().unwrap().is_empty());

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 7. UpdateWatcher debounce, 24h stability without repeated cycles,
//    restart persistence, graceful degradation, and CLI exit codes (0, 10..15)
// =========================================================================

#[tokio::test]
async fn test_watcher_debounce_24h_stability_degradation_and_exit_codes() {
    // A) DebounceTracker: burst writes over 29s coalesce into 0 triggers, settle at 30s -> 1 trigger,
    //    then 24h of stable ticks -> 0 repeated cycles!
    let t0 = Instant::now();
    let mut tracker = DebounceTracker::new(Duration::from_secs(30), "fp_initial".to_string());
    assert!(tracker.observe("fp_patch_1", t0).is_none());
    assert!(tracker.observe("fp_patch_2", t0 + Duration::from_secs(10)).is_none());
    assert!(tracker.observe("fp_patch_final", t0 + Duration::from_secs(20)).is_none());
    // Still only 29s after fp_patch_final -> must NOT fire yet
    assert!(tracker.observe("fp_patch_final", t0 + Duration::from_secs(49)).is_none());
    // 30s settled -> fires ONCE
    assert_eq!(
        tracker.observe("fp_patch_final", t0 + Duration::from_secs(50)),
        Some("fp_patch_final".to_string())
    );
    // Simulate 24 hours of ticks (every 60s = 1440 ticks) with no further changes -> ZERO repeated triggers!
    for minute in 1..=1440u64 {
        assert!(
            tracker
                .observe(
                    "fp_patch_final",
                    t0 + Duration::from_secs(50 + minute * 60)
                )
                .is_none(),
            "24h watch must never repeat cycle when fingerprint is unchanged"
        );
    }

    // B) Full orchestrator cycle, restart persistence (no duplicate cycle), graceful degradation,
    //    and exact exit codes 0, 10, 11, 12, 13, 14, 15
    let root = make_temp_dir("orch_full");
    let game_dir = create_fake_game_dir(&root, Some("44.00"));
    let db = Arc::new(Database::open(&root.join("orch.db")).unwrap());
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    let env = PipelineEnvConfig {
        game_dir: Some(game_dir.clone()),
        config_path: root.join("published_config.json"),
        db_path: root.join("orch.db"),
        cache_dir: root.join("cache"),
        api_key: None,
        http_timeout_ms: 2_000,
        debounce_ms: 30_000,
        log_level: LogLevel::Debug,
        log_file: None,
        cue4parse_bridge_path: None,
        export_concurrency: 2,
    };

    let transport = FixtureHttpTransport::default();
    let api_url = "https://fixture.local/aes";
    let dippy_url = "https://fixture.local/dippy";
    let fn_url = "https://fixture.local/fnlookup";
    let map_url = "https://fixture.local/mappings";

    // Provider 1 down (503), Provider 2 valid (dippyshere key = "cccc...")
    transport.set_response(api_url, 503, b"down".to_vec());
    transport.set_response(dippy_url, 200, read_fixture_bytes("dippyshere_aes_valid.json"));
    transport.set_response(map_url, 200, read_fixture_bytes("mappings_index.json"));
    transport.set_response(
        "https://fixture.local/mappings/44.00-ue58.usmap",
        200,
        read_fixture_bytes("mappings_current_ue58.usmap"),
    );

    let backend = Arc::new(
        MockCue4ParseBackend::new(vec![&"c".repeat(64)]).with_cosmetics(vec![
            GameCosmeticAssetRecord {
                id: "CID_Alpha".to_string(),
                asset_path: "/Game/Athena/Items/Cosmetics/Characters/CID_Alpha".to_string(),
                class_name: "AthenaCharacterItemDefinition".to_string(),
                display_name: Some("Alpha".to_string()),
                description: None,
                type_value: "outfit".to_string(),
                rarity_value: "epic".to_string(),
                series_backend: None,
                set_backend: None,
                mesh_asset_path: Some("/Game/Meshes/SK_Alpha".to_string()),
                has_mesh_asset: true,
                icon_path: None,
            },
            GameCosmeticAssetRecord {
                id: "CID_NoAsset".to_string(),
                asset_path: "/Game/Athena/Items/Cosmetics/Characters/CID_NoAsset".to_string(),
                class_name: "AthenaCharacterItemDefinition".to_string(),
                display_name: Some("Missing Mesh".to_string()),
                description: None,
                type_value: "outfit".to_string(),
                rarity_value: "common".to_string(),
                series_backend: None,
                set_backend: None,
                mesh_asset_path: None,
                has_mesh_asset: false,
                icon_path: None,
            },
        ]),
    );

    let opts = OrchestratorOptions {
        detection_overrides: BuildDetectionOverrides {
            game_dir: Some(game_dir.clone()),
            disable_host_discovery: true,
            ..Default::default()
        },
        key_endpoints: KeyProviderEndpoints {
            fortnite_api_url: api_url.to_string(),
            osirion_gg_url: String::new(),
            dilly_apis_url: String::new(),
            uedb_dev_url: String::new(),
            dippyshere_url: dippy_url.to_string(),
            dippyshere_readme_url: String::new(),
            fourfinger_url: String::new(),
            fnlookup_url: fn_url.to_string(),
            api_key: None,
        },
        mappings_index_url: map_url.to_string(),
        retry_base_backoff: Duration::from_millis(1),
        enumerate_inventory: true,
        enrich_external_metadata: false, // 100% offline!
    };

    let quarantine = Arc::new(ProviderQuarantine::new(logger.clone()));
    let orch = PipelineOrchestrator::new(
        env.clone(),
        opts.clone(),
        transport.clone(),
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        Arc::clone(&quarantine),
        logger.clone(),
    );

    // Cycle 1: Provider 1 down -> completes via Provider 2 -> exit code 0!
    let out1 = orch.run_cycle(false).await;
    assert_eq!(out1.exit_code, PipelineExitCode::Ok.code());
    assert!(!out1.degraded);
    assert_eq!(out1.provider.as_deref(), Some(PROVIDER_DIPPYSHERE_ARCHIVE));
    assert_eq!(out1.cosmetics_enumerated, 2);
    let dippy_calls_after_c1 = transport.call_count(dippy_url);

    // Cycle 2 (simulated restart with persisted DB): skips redundant cycle -> 0 new provider calls!
    let out2 = orch.run_cycle(false).await;
    assert_eq!(out2.exit_code, PipelineExitCode::Ok.code());
    assert!(out2.skipped_already_resolved);
    assert_eq!(transport.call_count(dippy_url), dippy_calls_after_c1);

    // Verify --build 44.00 with valid cosmetic -> exit code 0; with missing model asset -> exit code 15!
    let (v_ok, _) = orch.verify_build("44.00", Some("CID_Alpha"));
    assert_eq!(v_ok, PipelineExitCode::Ok);
    let (v_no_asset, _) = orch.verify_build("44.00", Some("CID_NoAsset"));
    assert_eq!(v_no_asset, PipelineExitCode::NoModelAsset);
    assert_eq!(v_no_asset.code(), 15);

    // Graceful degradation: ALL providers down on forced refresh (and cache cleared for a new build 45.00) ->
    // returns exit code 11, marks degraded=true, and RETAINS last known-good 44.00 config intact!
    let down_transport = FixtureHttpTransport::default();
    down_transport.set_network_error(api_url, "dns failure");
    down_transport.set_network_error(dippy_url, "connection refused");
    down_transport.set_network_error(fn_url, "timeout");
    let game_dir_45 = create_fake_game_dir(&root.join("new45"), Some("45.00"));
    let mut opts_45 = opts.clone();
    opts_45.detection_overrides.game_dir = Some(game_dir_45);
    let orch_down = PipelineOrchestrator::new(
        env.clone(),
        opts_45,
        down_transport,
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        Arc::new(ProviderQuarantine::new(logger.clone())),
        logger.clone(),
    );
    let out_degraded = orch_down.run_cycle(false).await;
    assert_eq!(out_degraded.exit_code, PipelineExitCode::NoProvider.code()); // 11
    assert!(out_degraded.degraded);
    let retained = orch_down.config_adapter().read_current().unwrap().unwrap();
    assert_eq!(retained.build, "44.00", "last known-good key config must be retained on outage");
    assert_eq!(retained.main_key, "c".repeat(64));

    // Exit code 10 (no build)
    let mut opts_nobuild = opts.clone();
    opts_nobuild.detection_overrides.game_dir = Some(root.join("empty_nonexistent"));
    let orch_nobuild = PipelineOrchestrator::new(
        env.clone(),
        opts_nobuild,
        transport.clone(),
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        Arc::new(ProviderQuarantine::new(logger.clone())),
        logger.clone(),
    );
    assert_eq!(orch_nobuild.run_cycle(true).await.exit_code, 10);

    // Exit code 12 (invalid key - all returned keys rejected by KeyValidator)
    let reject_backend = Arc::new(MockCue4ParseBackend::new(vec![&"1".repeat(64)]));
    let orch_badkey = PipelineOrchestrator::new(
        env.clone(),
        opts.clone(),
        transport.clone(),
        reject_backend,
        Arc::new(Database::open(&root.join("badkey.db")).unwrap()),
        Arc::new(ProviderQuarantine::new(logger.clone())),
        logger.clone(),
    );
    assert_eq!(orch_badkey.run_cycle(true).await.exit_code, 12);

    // Exit code 13 (incoherent mappings)
    let badmap_transport = transport.clone();
    badmap_transport.set_response(
        "https://fixture.local/mappings/44.00-ue58.usmap",
        200,
        read_fixture_bytes("mappings_previous_ue56.usmap"),
    );
    let mut env_badmap = env.clone();
    env_badmap.cache_dir = root.join("cache_badmap");
    let orch_badmap = PipelineOrchestrator::new(
        env_badmap,
        opts.clone(),
        badmap_transport,
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::new(Database::open(&root.join("badmap.db")).unwrap()),
        Arc::new(ProviderQuarantine::new(logger.clone())),
        logger.clone(),
    );
    assert_eq!(orch_badmap.run_cycle(true).await.exit_code, 13);

    // Exit code 14 (publish failure: config_path points to an existing directory so rename fails)
    let mut env_pubfail = env.clone();
    let dir_as_file = root.join("dir_blocking_config");
    fs::create_dir_all(&dir_as_file).unwrap();
    env_pubfail.config_path = dir_as_file;
    let orch_pubfail = PipelineOrchestrator::new(
        env_pubfail,
        opts,
        transport,
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::new(Database::open(&root.join("pubfail.db")).unwrap()),
        Arc::new(ProviderQuarantine::new(logger.clone())),
        logger,
    );
    assert_eq!(orch_pubfail.run_cycle(true).await.exit_code, 14);

    // Subprocess CLI smoke check: `keys verify --build invalid` returns exit code 10
    let keys_bin = env!("CARGO_BIN_EXE_keys");
    let cli_out = Command::new(keys_bin)
        .args(["verify", "--build", "badformat"])
        .env("FN_DB_PATH", root.join("cli_test.db"))
        .env("FN_CONFIG_PATH", root.join("cli_cfg.json"))
        .env("FN_GAME_DIR", root.join("no_game_here"))
        .output()
        .expect("execute keys CLI binary");
    assert_eq!(cli_out.status.code(), Some(10));

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 8. Multi-channel variants, emote fxv2 cache keys, and uedb.dev mappings
// =========================================================================

#[tokio::test]
async fn test_variants_independent_cache_and_uedb_mappings_schema() {
    let root = make_temp_dir("variants_and_uedb");
    let game_dir = create_fake_game_dir(&root, Some("44.00"));
    let db = Arc::new(Database::open(&root.join("test.db")).unwrap());
    let logger = PipelineLogger::new(LogLevel::Error, None);

    let key = "a".repeat(64);
    let det_44 = DetectedBuild {
        build: "44.00".to_string(),
        raw_version: "++Fortnite+Release-44.00".to_string(),
        source: BuildSource::BuildVersion,
        source_path: game_dir.join("Engine/Build/Build.version"),
        paks_dir: game_dir.join("FortniteGame/Content/Paks"),
        game_dir: game_dir.clone(),
        manifest_path: None,
        expected_ue_version: UeVersion::new(5, 8),
    };

    // 1. Verify uedb.dev mappings schema resolves ZStandard .usmap for matching build 44.00
    let transport = FixtureHttpTransport::default();
    let uedb_url = "https://uedb.fixture/svc/api/v1/fortnite/mappings";
    let usmap_url = "https://data.uedb.fixture/mappings/44.00-zstd.usmap";
    let uedb_json = format!(
        r#"{{"version":"++Fortnite+Release-44.00-CL-61084164","mappings":{{"ZStandard":"{}","Oodle":"https://data.uedb.fixture/mappings/44.00-oodle.usmap"}}}}"#,
        usmap_url
    );
    transport.set_response(uedb_url, 200, uedb_json.into_bytes());
    transport.set_response(usmap_url, 200, read_fixture_bytes("mappings_current_ue58.usmap"));

    let http = ResilientHttpClient::new(transport, Duration::from_secs(2), logger.clone())
        .with_base_backoff(Duration::from_millis(1));
    let quarantine = Arc::new(ProviderQuarantine::new(logger.clone()));
    let map_resolver = MappingsResolver::new(
        http,
        quarantine,
        MappingsResolverConfig {
            mappings_index_url: uedb_url.to_string(),
            cache_dir: root.join("usmap_cache"),
        },
        logger.clone(),
    );

    let backend = Arc::new(MockCue4ParseBackend::new(vec![&key]));
    let validator = KeyValidator::new(Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>, logger.clone());
    let validated_key = validator
        .validate(
            &det_44,
            &AesKeyBundle {
                build: "44.00".to_string(),
                main_key: key.clone(),
                dynamic_keys: vec![],
                provider: PROVIDER_FORTNITE_API.to_string(),
                fetched_at: Utc::now().to_rfc3339(),
            },
        )
        .expect("validate mock key");

    let pair = map_resolver
        .resolve_and_pair(&det_44, validated_key)
        .await
        .expect("uedb.dev schema must resolve valid 44.00 .usmap");
    assert!(pair.mappings().usmap_path().is_file());
    assert_eq!(pair.mappings().header().declared_ue_version, Some(UeVersion::new(5, 8)));

    // 2. Verify multi-channel variants cache independently and canonicalize tag order
    let cfg_44 = PublishedParserConfig {
        build: "44.00".to_string(),
        main_key: key.clone(),
        dynamic_keys: vec![],
        usmap_path: pair.mappings().usmap_path().to_string_lossy().to_string(),
        provider: PROVIDER_FORTNITE_API.to_string(),
        published_at: Utc::now().to_rfc3339(),
    };

    let pir = CosmeticItem {
        id: "CID_347_Athena_Commando_M_PirateProgressive".to_string(),
        name: "Parchenegro".to_string(),
        name_en: "Blackheart".to_string(),
        type_value: "outfit".to_string(),
        inventory_source: INVENTORY_SOURCE_GAME_PAKS.to_string(),
        metadata_source: METADATA_SOURCE_GAME_NATIVE.to_string(),
        mesh_asset_path: Some("FortniteGame/Content/Athena/Items/Cosmetics/Characters/CID_347_Athena_Commando_M_PirateProgressive".to_string()),
        modelability: "modelable".to_string(),
        ..Default::default()
    };
    let emote = CosmeticItem {
        id: "EID_GeoidTusk".to_string(),
        name: "Zancos".to_string(),
        name_en: "Stilts".to_string(),
        type_value: "emote".to_string(),
        inventory_source: INVENTORY_SOURCE_GAME_PAKS.to_string(),
        metadata_source: METADATA_SOURCE_GAME_NATIVE.to_string(),
        mesh_asset_path: Some("FortniteGame/Content/Athena/Items/Cosmetics/Dances/EID_GeoidTusk".to_string()),
        modelability: "modelable".to_string(),
        ..Default::default()
    };
    db.upsert_game_inventory_batch(&[pir.clone(), emote.clone()], "44.00")
        .unwrap();

    let mut mr_cfg = ModelResolverConfig::new(root.join("model_cache"));
    mr_cfg.retry_backoff_ms = 1;
    let model_resolver = ModelResolver::new(
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        mr_cfg,
        logger.clone(),
    );

    // Export base Parchenegro
    let base_res = model_resolver.resolve_cosmetic_with_variants(&pir, Some(&det_44), Some(&cfg_44), true, &[]);
    assert_eq!(base_res.origin, ORIGIN_GAME_ASSET);

    // Export Stage8 + ClothingColor:Mat3
    let v1 = model_resolver.resolve_cosmetic_with_variants(
        &pir,
        Some(&det_44),
        Some(&cfg_44),
        true,
        &["Progressive:Stage8".to_string(), "ClothingColor:Mat3".to_string()],
    );
    assert_eq!(v1.origin, ORIGIN_GAME_ASSET);
    assert_ne!(v1.model_path, base_res.model_path, "variant must not overwrite base model");

    // Reversed tag order must hit Tier 1 disk cache with zero extra exports!
    let calls_before = backend.export_calls.load(Ordering::SeqCst);
    let v1_reversed = model_resolver.resolve_cosmetic_with_variants(
        &pir,
        Some(&det_44),
        Some(&cfg_44),
        true,
        &["ClothingColor:Mat3".to_string(), "Progressive:Stage8".to_string()],
    );
    assert_eq!(v1_reversed.origin, ORIGIN_GAME_ASSET);
    assert_eq!(v1_reversed.model_path, v1.model_path);
    assert_eq!(backend.export_calls.load(Ordering::SeqCst), calls_before);

    // Emote cache key must include #fxv5 so legacy pre-fxv5 cache never shadows facial animations, synced props & VFX
    let emote_res = model_resolver.resolve_cosmetic_with_variants(&emote, Some(&det_44), Some(&cfg_44), true, &[]);
    assert_eq!(emote_res.origin, ORIGIN_GAME_ASSET);
    assert!(emote_res.asset_path.unwrap().ends_with("#fxv5"));

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_game_update_transition_future_ue_and_offline_pak_hotfix() {
    let root = make_temp_dir("update_resilience");
    let game_dir = create_fake_game_dir(&root, None);
    let paks_dir = game_dir.join("FortniteGame").join("Content").join("Paks");
    let manifest_path = game_dir.join("Cloud").join("cloudcontent.json");
    fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
    fs::write(
        &manifest_path,
        r#"{"AppVersionString":"++Fortnite+Release-44.00-CL-61384392-Windows"}"#,
    )
    .unwrap();

    let db = Arc::new(Database::open(&root.join("upd.db")).unwrap());
    let (logger, _) = PipelineLogger::with_memory_sink(LogLevel::Debug);

    let env = PipelineEnvConfig {
        game_dir: Some(game_dir.clone()),
        config_path: root.join("published_config.json"),
        db_path: root.join("upd.db"),
        cache_dir: root.join("cache"),
        api_key: None,
        http_timeout_ms: 2_000,
        debounce_ms: 30_000,
        log_level: LogLevel::Debug,
        log_file: None,
        cue4parse_bridge_path: None,
        export_concurrency: 2,
    };

    let key_44 = "a".repeat(64);
    let key_45 = "b".repeat(64);
    let dyn_key_hotfix = "d".repeat(64);

    let transport = FixtureHttpTransport::default();
    let api_url = "https://fixture.local/aes";
    let dippy_url = "https://fixture.local/dippy";
    let fn_url = "https://fixture.local/fnlookup";
    let map_url = "https://fixture.local/mappings";

    transport.set_response(
        api_url,
        200,
        format!(
            r#"{{"status":200,"data":{{"build":"++Fortnite+Release-44.00-CL-61384392-Windows","mainKey":"0x{}","dynamicKeys":[]}}}}"#,
            key_44
        )
        .into_bytes(),
    );
    transport.set_response(
        map_url,
        200,
        r#"[{"url":"https://fixture.local/mappings/44.00.usmap","meta":{"version":"++Fortnite+Release-44.00"}}]"#
            .as_bytes()
            .to_vec(),
    );
    transport.set_response(
        "https://fixture.local/mappings/44.00.usmap",
        200,
        read_fixture_bytes("mappings_current_ue58.usmap"),
    );

    let backend = Arc::new(
        MockCue4ParseBackend::new(vec![&key_44, &key_45]).with_cosmetics(vec![
            GameCosmeticAssetRecord {
                id: "Companion_MarlinYeast".to_string(),
                asset_path: "CosmeticCompanions/Content/Assets/Pets/MarlinYeast/Companion_MarlinYeast".to_string(),
                class_name: "AthenaCosmeticItemDefinition".to_string(),
                display_name: Some("El Gato con Botas".to_string()),
                description: None,
                type_value: "sidekick".to_string(),
                rarity_value: "epic".to_string(),
                series_backend: None,
                set_backend: None,
                mesh_asset_path: Some("CosmeticCompanions/Content/Assets/Pets/MarlinYeast/Companion_MarlinYeast".to_string()),
                has_mesh_asset: true,
                icon_path: None,
            },
        ]),
    );

    let mut opts = OrchestratorOptions::from_env(&env);
    opts.detection_overrides.disable_host_discovery = true;
    opts.detection_overrides.game_dir = Some(game_dir.clone());
    opts.detection_overrides.manifest_files = vec![manifest_path.clone()];
    opts.key_endpoints.fortnite_api_url = api_url.to_string();
    opts.key_endpoints.dippyshere_url = dippy_url.to_string();
    opts.key_endpoints.fnlookup_url = fn_url.to_string();
    opts.mappings_index_url = map_url.to_string();
    opts.retry_base_backoff = Duration::from_millis(1);
    opts.enrich_external_metadata = false;

    let quarantine = Arc::new(ProviderQuarantine::new(logger.clone()));
    let orch = PipelineOrchestrator::new(
        env.clone(),
        opts,
        transport.clone(),
        Arc::clone(&backend) as Arc<dyn Cue4ParseBackend>,
        Arc::clone(&db),
        quarantine,
        logger,
    );

    // 1. Initial 44.00 cycle succeeds & user marks favorite
    let r44 = orch.run_cycle(false).await;
    assert_eq!(r44.exit_code, PipelineExitCode::Ok.code());
    assert_eq!(r44.build.as_deref(), Some("44.00"));
    assert!(db.toggle_favorite("Companion_MarlinYeast").unwrap());

    // 2. Simulate Fortnite updating to 45.00 with a future UE 5.9 v5 .usmap!
    fs::write(
        &manifest_path,
        r#"{"AppVersionString":"++Fortnite+Release-45.00-CL-70000001-Windows"}"#,
    )
    .unwrap();

    // Synthesize a valid v5 .usmap explicitly declaring UE 5.9 (newer than heuristic 5.8)
    let mut usmap_ue59 = Vec::new();
    usmap_ue59.extend_from_slice(&0x30C4u16.to_le_bytes()); // USMAP_MAGIC
    usmap_ue59.push(5u8); // EUsmapVersion.EngineVersioning
    usmap_ue59.extend_from_slice(&1u32.to_le_bytes()); // bHasVersioning = true
    usmap_ue59.extend_from_slice(&522i32.to_le_bytes()); // UE4
    usmap_ue59.extend_from_slice(&1019i32.to_le_bytes()); // UE5 future
    usmap_ue59.extend_from_slice(&0u32.to_le_bytes()); // custom versions
    usmap_ue59.extend_from_slice(&0u32.to_le_bytes()); // net CL
    usmap_ue59.extend_from_slice(&5u16.to_le_bytes()); // engine major = 5
    usmap_ue59.extend_from_slice(&9u16.to_le_bytes()); // engine minor = 9
    usmap_ue59.extend_from_slice(&0u16.to_le_bytes()); // engine patch = 0
    usmap_ue59.push(0u8); // compression = None
    let payload = [0u8; 12];
    usmap_ue59.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    usmap_ue59.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    usmap_ue59.extend_from_slice(&payload);

    transport.set_response(
        api_url,
        200,
        format!(
            r#"{{"status":200,"data":{{"build":"++Fortnite+Release-45.00-CL-70000001-Windows","mainKey":"0x{}","dynamicKeys":[]}}}}"#,
            key_45
        )
        .into_bytes(),
    );
    transport.set_response(
        map_url,
        200,
        r#"[{"url":"https://fixture.local/mappings/45.00-ue59.usmap","meta":{"version":"++Fortnite+Release-45.00"}}]"#
            .as_bytes()
            .to_vec(),
    );
    transport.set_response(
        "https://fixture.local/mappings/45.00-ue59.usmap",
        200,
        usmap_ue59,
    );

    let r45 = orch.run_cycle(false).await;
    assert_eq!(r45.exit_code, PipelineExitCode::Ok.code(), "45.00 + UE 5.9 update must succeed: {}", r45.message);
    assert_eq!(r45.build.as_deref(), Some("45.00"));
    assert!(!r45.degraded);
    assert!(orch.status().mappings_valid, "future verified UE 5.9 .usmap must report mappings_valid = true");
    // User favorite MUST survive build update untouched!
    assert!(
        db.get_cosmetic_by_id("Companion_MarlinYeast")
            .unwrap()
            .unwrap()
            .is_favorite
    );

    // 3. Unchanged restart must skip cleanly
    let r45_skip = orch.run_cycle(false).await;
    assert!(r45_skip.skipped_already_resolved);

    // 4. Simulate an OFFLINE mid-patch hotfix pak added while the app was closed (build stays 45.00)
    fs::write(paks_dir.join("pakchunk1001-WindowsClient.pak"), b"NEW_HOTFIX_PAK_DATA").unwrap();
    transport.set_response(
        api_url,
        200,
        format!(
            r#"{{"status":200,"data":{{"build":"++Fortnite+Release-45.00-CL-70000001-Windows","mainKey":"0x{}","dynamicKeys":[{{"pakFilename":"pakchunk1001-WindowsClient.pak","pakGuid":"11111111222222223333333344444444","key":"0x{}"}}]}}}}"#,
            key_45, dyn_key_hotfix
        )
        .into_bytes(),
    );

    let r45_hotfix = orch.run_cycle(false).await;
    assert_eq!(r45_hotfix.exit_code, PipelineExitCode::Ok.code());
    assert!(
        !r45_hotfix.skipped_already_resolved,
        "offline pak hotfix must trigger fresh dynamicKey resolution instead of skipping"
    );
    assert_eq!(
        r45_hotfix.published_config.as_ref().unwrap().dynamic_keys.len(),
        1
    );

    let _ = fs::remove_dir_all(&root);
}

// =========================================================================
// 9. Optional real local Fortnite integration test (ignored by default)
// =========================================================================

#[test]
#[ignore = "optional real integration test against locally installed Fortnite"]
fn test_optional_real_installed_fortnite_build_detection() {
    let env = PipelineEnvConfig::from_env();
    let logger = PipelineLogger::new(LogLevel::Info, None);
    let detector = BuildDetector::new(logger);
    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = env.game_dir;
    let detected = detector
        .detect(&overrides)
        .expect("locally installed Fortnite build must be detected");
    assert!(is_valid_build_version(&detected.build));
    assert!(detected.paks_dir.is_dir());
    let probe = KeyValidator::select_small_probe_archive(&detected.paks_dir)
        .expect("small probe pak/utoc must exist in installed Fortnite Paks");
    assert!(probe.is_file());
}
