pub mod api_client;
pub mod app_updater;
pub mod commands;
pub mod database;
pub mod epic_detector;
pub mod external_discovery;
pub mod models;
pub mod pipeline;
pub mod scanner;
pub mod series_classifier;

use commands::{AppReqwestTransport, AppState};
use database::{Database, SqliteQuarantineStore};
use epic_detector::detect_fortnite_full;
use pipeline::cue4parse_bridge::{Cue4ParseBackend, ProcessCue4ParseBackend};
use pipeline::env_config::PipelineEnvConfig;
use pipeline::export_worker::ExportWorker;
use pipeline::http_client::ReqwestTransport;
use pipeline::logger::PipelineLogger;
use pipeline::model_resolver::{ModelResolver, ModelResolverConfig};
use pipeline::quarantine::ProviderQuarantine;
use pipeline::watcher::{OrchestratorOptions, PipelineOrchestrator, UpdateWatcher};
use scanner::run_smart_scan;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    app_updater::cleanup_stale_update_artifacts();
    let env_config = PipelineEnvConfig::from_env();
    let logger = PipelineLogger::new(env_config.log_level, env_config.log_file.clone());
    let db_path = env_config.db_path.clone();
    let db = Arc::new(
        Database::open(&db_path)
            .expect("Failed to initialize local SQLite database"),
    );
    if let Ok(purged) = db.purge_legacy_stock_demo_assets() {
        if purged > 0 {
            logger.info(
                "legacy_stock_models_purged",
                None,
                None,
                None,
                Some(&format!(
                    "Removed {} legacy generic stock 3D model link(s) from local_assets",
                    purged
                )),
            );
        }
    }
    let cancel_scan_flag = Arc::new(AtomicBool::new(false));
    let scan_running = Arc::new(AtomicBool::new(false));

    let quarantine = Arc::new(
        ProviderQuarantine::new(logger.clone())
            .with_store(Box::new(SqliteQuarantineStore::new(Arc::clone(&db)))),
    );
    let cue4parse_backend: Arc<dyn Cue4ParseBackend> = Arc::new(ProcessCue4ParseBackend::new(
        env_config.cue4parse_bridge_path.clone(),
    ));
    #[cfg(feature = "embedded-bridge")]
    {
        std::thread::spawn(|| {
            let _ = pipeline::cue4parse_bridge::ensure_embedded_bridge_extracted();
        });
    }
    let model_resolver = Arc::new(ModelResolver::new(
        Arc::clone(&cue4parse_backend),
        Arc::clone(&db),
        ModelResolverConfig::new(env_config.models_cache_dir()),
        logger.clone(),
    ));

    let bg_db = Arc::clone(&db);
    let bg_cancel = Arc::clone(&cancel_scan_flag);
    let bg_running = Arc::clone(&scan_running);
    let watcher_env = env_config.clone();
    let watcher_logger = logger.clone();
    let watcher_db = Arc::clone(&db);
    let watcher_quarantine = Arc::clone(&quarantine);
    let watcher_backend = Arc::clone(&cue4parse_backend);

    // Build a shared progress forwarder initialized inside Tauri setup so the worker
    // can run immediately and emit live events once the AppHandle is ready.
    let progress_handle_slot: Arc<std::sync::Mutex<Option<tauri::AppHandle>>> =
        Arc::new(std::sync::Mutex::new(None));
    let progress_slot_for_worker = Arc::clone(&progress_handle_slot);

    let rt = tokio::runtime::Handle::try_current();
    let export_worker_slot: Arc<std::sync::Mutex<Option<Arc<ExportWorker>>>> =
        Arc::new(std::sync::Mutex::new(None));
    let _ = rt;

    let setup_resolver = Arc::clone(&model_resolver);
    let setup_logger = logger.clone();
    let setup_concurrency = env_config.export_concurrency;

    // Create a placeholder worker via Tauri's async runtime inside setup or lazily;
    // since Tauri provides the Tokio runtime in `setup`, we spawn the worker on a dedicated
    // runtime handle if needed or directly inside `setup` and store it in `AppState`.
    let worker_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("fn-export-worker")
        .build()
        .expect("Failed to create background export worker runtime");

    let export_worker = {
        let _guard = worker_rt.enter();
        Arc::new(ExportWorker::spawn(
            setup_resolver,
            setup_concurrency,
            256,
            setup_logger,
            Some(Arc::new(move |evt| {
                if let Ok(guard) = progress_slot_for_worker.lock() {
                    if let Some(ref handle) = *guard {
                        let _ = handle.emit("model-export-progress", &evt);
                    }
                }
            })),
        ))
    };
    let _ = export_worker_slot;
    // Keep the dedicated export worker runtime alive for the app lifetime
    std::mem::forget(worker_rt);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState {
            db,
            db_path,
            cancel_scan_flag,
            scan_running,
            env_config,
            logger,
            quarantine,
            cue4parse_backend,
            model_resolver,
            export_worker,
        })
        .setup(move |app| {
            let app_handle = app.handle().clone();
            if let Ok(mut slot) = progress_handle_slot.lock() {
                *slot = Some(app_handle.clone());
            }

            // Unattended UpdateWatcher over Content/Paks + manifest (30s default debounce).
            // Startup NEVER blocks if all key providers are unreachable: emits warning and
            // retains the last known-good validated key config.
            let watcher_handle = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(raw_transport) = ReqwestTransport::new() {
                    let transport = AppReqwestTransport(Arc::new(raw_transport));
                    let opts = OrchestratorOptions::from_env(&watcher_env);
                    let debounce = watcher_env.debounce_duration();
                    let orchestrator = Arc::new(PipelineOrchestrator::new(
                        watcher_env,
                        opts,
                        transport,
                        watcher_backend,
                        watcher_db,
                        watcher_quarantine,
                        watcher_logger.clone(),
                    ));
                    let watcher = UpdateWatcher::new(orchestrator, debounce, watcher_logger);
                    let stop_flag = Arc::new(AtomicBool::new(false));
                    watcher
                        .run_until(stop_flag, |outcome| {
                            if outcome.degraded {
                                let _ = watcher_handle.emit("pipeline-warning", outcome);
                            } else if !outcome.skipped_already_resolved {
                                let _ = watcher_handle.emit("pipeline-resolved", outcome);
                            }
                        })
                        .await;
                }
            });

            // Background GitHub self-updater check (non-blocking: 8s after launch + every 30 min)
            let updater_handle = app_handle.clone();
            let updater_db = Arc::clone(&bg_db);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(8)).await;
                loop {
                    let offline = updater_db
                        .get_settings()
                        .map(|s| s.offline_mode)
                        .unwrap_or(false);
                    if !offline {
                        let repo_opt = updater_db
                            .get_setting(app_updater::SETTING_GITHUB_UPDATE_REPO)
                            .ok()
                            .flatten();
                        if app_updater::resolve_configured_repo(repo_opt.as_deref()).is_some() {
                            let info =
                                app_updater::check_github_app_update(repo_opt.as_deref()).await;
                            if info.update_available || info.ci_building {
                                let _ = updater_handle.emit("app-update-available", &info);
                            }
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(30 * 60)).await;
                }
            });

            // Periodic background monitor for incremental scan & metadata refresh
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(45)).await;

                loop {
                    let settings = match bg_db.get_settings() {
                        Ok(s) => s,
                        Err(_) => {
                            tokio::time::sleep(Duration::from_secs(300)).await;
                            continue;
                        }
                    };

                    let wait_mins = settings.auto_check_interval_minutes.max(5);

                    if settings.auto_check_enabled && !bg_running.load(Ordering::SeqCst) {
                        let remembered = bg_db.get_remembered_installation().ok().flatten();
                        let install = detect_fortnite_full(
                            settings.manual_fortnite_path.as_deref(),
                            remembered.as_ref(),
                        );
                        let local_changed = install.detected
                            && settings
                                .last_detected_version
                                .as_deref()
                                .map(|prev| prev != install.app_version)
                                .unwrap_or(false);

                        let mut remote_changed = false;
                        if !settings.offline_mode {
                            if let Ok((remote_build, _, _)) =
                                api_client::fetch_latest_api_build().await
                            {
                                if !remote_build.is_empty()
                                    && settings
                                        .last_api_build
                                        .as_deref()
                                        .map(|prev| prev != remote_build)
                                        .unwrap_or(false)
                                {
                                    remote_changed = true;
                                }
                            }
                        }

                        if local_changed || remote_changed {
                            if let Ok(result) = run_smart_scan(
                                app_handle.clone(),
                                Arc::clone(&bg_db),
                                Arc::clone(&bg_cancel),
                                Arc::clone(&bg_running),
                                "auto".to_string(),
                                !settings.offline_mode,
                            )
                            .await
                            {
                                let _ = app_handle.emit("update-detected", &result);
                            }
                        }
                    }

                    tokio::time::sleep(Duration::from_secs(wait_mins * 60)).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::detect_fortnite_installation,
            commands::set_manual_fortnite_folder,
            commands::clear_manual_fortnite_folder,
            commands::check_for_updates,
            commands::start_smart_scan,
            commands::cancel_active_scan,
            commands::is_scan_running,
            commands::sync_cosmetics_api,
            commands::search_cosmetics,
            commands::get_cosmetic_by_id,
            commands::toggle_favorite,
            commands::get_dashboard_stats,
            commands::get_scan_history,
            commands::get_indexed_files,
            commands::get_settings,
            commands::save_settings,
            commands::register_local_3d_asset,
            commands::update_local_3d_asset_inspection,
            commands::link_local_3d_asset_to_cosmetic,
            commands::get_local_3d_asset_for_cosmetic,
            commands::validate_local_3d_library,
            commands::list_local_3d_assets,
            commands::remove_local_3d_asset,
            commands::read_local_file_base64,
            commands::read_local_model_bytes,
            commands::read_local_companion_file_base64,
            commands::search_external_resources,
            commands::list_external_candidates,
            commands::approve_external_candidate,
            commands::reject_external_candidate,
            commands::install_starter_verified_experience,
            commands::run_auto_discovery_new_cosmetics,
            commands::save_studio_preset,
            commands::list_studio_presets,
            commands::delete_studio_preset,
            commands::get_storage_info,
            commands::get_pipeline_status,
            commands::trigger_pipeline_resolve,
            commands::apply_manual_aes_key,
            commands::validate_aes_key_diagnostics,
            commands::get_content_status,
            commands::retry_content_pak,
            commands::clear_build_cache_manual,
            commands::resolve_cosmetic_3d_model,
            commands::get_cosmetic_variants,
            commands::get_model_export_status,
            commands::resolve_cosmetic_audio,
            commands::read_local_audio_bytes,
            commands::get_filter_facets,
            commands::list_build_snapshots,
            commands::capture_current_build_snapshot,
            commands::compare_build_snapshots,
            commands::get_current_patch_highlights,
            commands::save_binary_export_file,
            commands::get_github_update_repo,
            commands::set_github_update_repo,
            commands::check_app_github_update,
            commands::install_app_github_update,
        ])
        .run(tauri::generate_context!())
        .expect("Error running Fortnite Cosmetics Explorer");
}
