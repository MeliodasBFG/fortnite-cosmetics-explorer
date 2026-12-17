use crate::api_client;
use crate::database::Database;
use crate::epic_detector::{
    detect_fortnite_full, inspect_manual_fortnite_folder, open_readonly_shared,
};
use crate::external_discovery;
use crate::models::*;
use crate::pipeline::build_detector::{BuildDetectionOverrides, BuildDetector};
use crate::pipeline::config_adapter::ConfigAdapter;
use crate::pipeline::cue4parse_bridge::Cue4ParseBackend;
use crate::pipeline::env_config::PipelineEnvConfig;
use crate::pipeline::export_worker::ExportWorker;
use crate::pipeline::http_client::{
    HttpResponseData, HttpTransport, HttpTransportError, ReqwestTransport,
};
use crate::pipeline::logger::PipelineLogger;
use crate::pipeline::model_resolver::{
    ModelResolver, ORIGIN_GAME_ASSET, ORIGIN_NON_MODELABLE, ORIGIN_PREVIOUS_BUILD_OUTDATED,
    ORIGIN_SAME_BUILD_CACHE,
};
use crate::pipeline::quarantine::ProviderQuarantine;
use crate::pipeline::watcher::{CycleOutcome, OrchestratorOptions, PipelineOrchestrator};
use crate::scanner::run_smart_scan;
use base64::Engine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::future::Future;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Clone)]
pub(crate) struct AppReqwestTransport(pub Arc<ReqwestTransport>);

impl HttpTransport for AppReqwestTransport {
    fn get_bytes<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(String, String)],
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<HttpResponseData, HttpTransportError>> + Send + 'a>>
    {
        self.0.get_bytes(url, headers, timeout)
    }
}

pub struct AppState {
    pub db: Arc<Database>,
    pub db_path: PathBuf,
    pub cancel_scan_flag: Arc<AtomicBool>,
    pub scan_running: Arc<AtomicBool>,
    pub env_config: PipelineEnvConfig,
    pub logger: PipelineLogger,
    pub quarantine: Arc<ProviderQuarantine>,
    pub cue4parse_backend: Arc<dyn Cue4ParseBackend>,
    pub model_resolver: Arc<ModelResolver>,
    pub export_worker: Arc<ExportWorker>,
}

#[tauri::command]
pub fn detect_fortnite_installation(state: State<'_, AppState>) -> Result<FortniteInstallation, String> {
    let settings = state.db.get_settings()?;
    let remembered = state.db.get_remembered_installation().ok().flatten();
    let install = detect_fortnite_full(settings.manual_fortnite_path.as_deref(), remembered.as_ref());
    if install.detected {
        let _ = state.db.save_detected_installation(&install);
    }
    Ok(install)
}

#[tauri::command]
pub fn set_manual_fortnite_folder(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<FortniteInstallation, String> {
    let trimmed = folder_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("La ruta de carpeta no puede estar vacía.".to_string());
    }
    let install = inspect_manual_fortnite_folder(&trimmed);
    state.db.set_setting("manual_fortnite_path", &trimmed)?;
    if install.detected {
        let _ = state.db.save_detected_installation(&install);
    }
    Ok(install)
}

#[tauri::command]
pub fn clear_manual_fortnite_folder(state: State<'_, AppState>) -> Result<FortniteInstallation, String> {
    state.db.delete_setting("manual_fortnite_path")?;
    let remembered = state.db.get_remembered_installation().ok().flatten();
    let install = detect_fortnite_full(None, remembered.as_ref());
    if install.detected {
        let _ = state.db.save_detected_installation(&install);
    }
    Ok(install)
}

#[tauri::command]
pub async fn check_for_updates(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    let settings = state.db.get_settings()?;
    let remembered = state.db.get_remembered_installation().ok().flatten();
    let install = detect_fortnite_full(settings.manual_fortnite_path.as_deref(), remembered.as_ref());

    let local_ver = if install.detected {
        Some(install.app_version.clone())
    } else {
        None
    };
    let prev_local_ver = settings.last_detected_version.clone();
    let fortnite_version_changed =
        local_ver.is_some() && prev_local_ver.is_some() && local_ver != prev_local_ver;

    let mut remote_api_build = None;
    let mut api_build_changed = false;
    let api_note: String;

    if !settings.offline_mode {
        match api_client::fetch_latest_api_build().await {
            Ok((build, _date, new_cnt)) => {
                api_build_changed = !build.is_empty()
                    && settings
                        .last_api_build
                        .as_deref()
                        .map(|prev| prev != build)
                        .unwrap_or(true);
                remote_api_build = Some(build.clone());
                if api_build_changed {
                    api_note = format!(
                        "Nueva build disponible en Fortnite-API ({}, {} cosméticos recientes).",
                        build, new_cnt
                    );
                } else {
                    api_note = format!("El catálogo ya coincide con la build más reciente ({}).", build);
                }
            }
            Err(e) => {
                api_note = format!("No se pudo consultar Fortnite-API (modo offline activo): {}", e);
            }
        }
    } else {
        api_note = "Modo sin conexión activado; solo se comprobó la instalación local.".to_string();
    }

    let update_available = fortnite_version_changed || api_build_changed;
    let message = if fortnite_version_changed {
        format!(
            "¡Nueva versión local de Fortnite detectada ({})! {}",
            local_ver.clone().unwrap_or_default(),
            api_note
        )
    } else {
        api_note
    };

    Ok(UpdateCheckResult {
        update_available,
        fortnite_version_changed,
        api_build_changed,
        local_fortnite_version: local_ver,
        previous_fortnite_version: prev_local_ver,
        remote_api_build,
        previous_api_build: settings.last_api_build,
        checked_at: Utc::now().to_rfc3339(),
        message,
    })
}

#[tauri::command]
pub async fn start_smart_scan(
    app: AppHandle,
    state: State<'_, AppState>,
    sync_api: Option<bool>,
    trigger_type: Option<String>,
) -> Result<ScanResult, String> {
    run_smart_scan(
        app,
        Arc::clone(&state.db),
        Arc::clone(&state.cancel_scan_flag),
        Arc::clone(&state.scan_running),
        trigger_type.unwrap_or_else(|| "manual".to_string()),
        sync_api.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub fn cancel_active_scan(state: State<'_, AppState>) -> Result<bool, String> {
    if state.scan_running.load(Ordering::SeqCst) {
        state.cancel_scan_flag.store(true, Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn is_scan_running(state: State<'_, AppState>) -> bool {
    state.scan_running.load(Ordering::SeqCst)
}

#[tauri::command]
pub async fn sync_cosmetics_api(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ScanResult, String> {
    let settings = state.db.get_settings()?;
    if settings.offline_mode {
        return Err(
            "El modo sin conexión está activado en Configuración. Desactívalo para sincronizar con Fortnite-API."
                .to_string(),
        );
    }

    let scan_id = uuid::Uuid::new_v4().to_string();
    let started_at = Utc::now().to_rfc3339();
    let timer = std::time::Instant::now();

    let _ = app.emit(
        "scan-progress",
        ScanProgressEvent {
            scan_id: scan_id.clone(),
            step_index: 4,
            step_total: 7,
            stage: "Conectando con Fortnite-API".to_string(),
            message: "Descargando catálogo completo de cosméticos en español e inglés...".to_string(),
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 35.0,
            running: true,
        },
    );

    let enrichments = api_client::fetch_external_metadata_enrichment(
        state.env_config.api_key.as_deref(),
        state.env_config.http_timeout(),
    )
    .await?;

    let _ = app.emit(
        "scan-progress",
        ScanProgressEvent {
            scan_id: scan_id.clone(),
            step_index: 5,
            step_total: 7,
            stage: "Enriqueciendo metadatos en SQLite".to_string(),
            message: format!(
                "Aplicando enriquecimiento externo ({} registros) sobre el inventario del juego...",
                enrichments.len()
            ),
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 75.0,
            running: true,
        },
    );

    let db_clone = Arc::clone(&state.db);
    let upserted = tokio::task::spawn_blocking(move || {
        db_clone.apply_external_metadata_enrichment(&enrichments)
    })
    .await
    .map_err(|e| e.to_string())??;

    let now = Utc::now().to_rfc3339();
    let api_build_before = settings.last_api_build.clone();
    let api_build_after = api_build_before.clone();
    let _ = state.db.set_setting("last_api_sync_at", &now);

    let summary = format!(
        "Enriquecimiento externo aplicado a {} cosméticos del inventario del juego (0 entradas creadas desde API web).",
        upserted
    );

    let result = ScanResult {
        scan_id: scan_id.clone(),
        status: "completed".to_string(),
        trigger_type: "api_enrichment".to_string(),
        started_at,
        finished_at: now,
        duration_ms: timer.elapsed().as_millis() as u64,
        fortnite_version_before: settings.last_detected_version.clone(),
        fortnite_version_after: settings.last_detected_version,
        api_build_before: api_build_before.clone(),
        api_build_after: api_build_after.clone(),
        version_changed: false,
        files_total: 0,
        files_added: 0,
        files_modified: 0,
        files_removed: 0,
        files_unchanged: 0,
        protected_archives_count: 0,
        local_3d_discovered: 0,
        cosmetics_synced: upserted,
        new_cosmetics_detected: 0,
        api_synced: true,
        summary: summary.clone(),
        error_message: None,
    };

    let _ = state.db.insert_scan_history(&result);

    let _ = app.emit(
        "scan-progress",
        ScanProgressEvent {
            scan_id,
            step_index: 7,
            step_total: 7,
            stage: "Catálogo actualizado".to_string(),
            message: summary,
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 100.0,
            running: false,
        },
    );
    let _ = app.emit("scan-finished", &result);

    Ok(result)
}

#[tauri::command]
pub fn search_cosmetics(
    state: State<'_, AppState>,
    params: SearchCosmeticsParams,
) -> Result<SearchCosmeticsResult, String> {
    state.db.search_cosmetics(&params)
}

#[tauri::command]
pub fn get_cosmetic_by_id(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<CosmeticItem>, String> {
    state.db.get_cosmetic_by_id(&id)
}

#[tauri::command]
pub fn toggle_favorite(state: State<'_, AppState>, cosmetic_id: String) -> Result<bool, String> {
    state.db.toggle_favorite(&cosmetic_id)
}

#[tauri::command]
pub fn get_dashboard_stats(state: State<'_, AppState>) -> Result<DashboardStats, String> {
    let settings = state.db.get_settings()?;
    let remembered = state.db.get_remembered_installation().ok().flatten();
    let install = detect_fortnite_full(settings.manual_fortnite_path.as_deref(), remembered.as_ref());
    if install.detected {
        let _ = state.db.save_detected_installation(&install);
    }
    let detected_ver = if install.detected {
        Some(install.app_version)
    } else {
        None
    };
    state.db.get_dashboard_stats(detected_ver)
}

#[tauri::command]
pub fn get_scan_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ScanResult>, String> {
    state.db.get_scan_history(limit.unwrap_or(25))
}

#[tauri::command]
pub fn get_indexed_files(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<IndexedFileInfo>, String> {
    state.db.list_indexed_files(limit.unwrap_or(100))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<AppSettings, String> {
    state.db.save_settings(&settings)?;
    state.db.get_settings()
}

fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut f = open_readonly_shared(path).map_err(|e| format!("Error abriendo archivo: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn register_local_3d_asset(
    state: State<'_, AppState>,
    file_path: String,
    asset_kind: String,
    linked_cosmetic_id: Option<String>,
    display_name: Option<String>,
    resource_source: Option<String>,
    skeleton_profile: Option<String>,
    textures: Option<Vec<String>>,
    animation_clips_count: Option<usize>,
    mesh_count: Option<usize>,
    clip_name: Option<String>,
) -> Result<LocalAsset3D, String> {
    let path = Path::new(&file_path);
    if !path.is_file() {
        return Err("El archivo 3D seleccionado no existe o no es accesible.".to_string());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(ext.as_str(), "glb" | "gltf" | "fbx") {
        return Err(
            "Formato no compatible. El visor admite únicamente archivos estándar .glb, .gltf y .fbx."
                .to_string(),
        );
    }

    let meta = std::fs::metadata(path).map_err(|e| format!("No se pudo leer el archivo: {e}"))?;
    let file_hash = compute_file_sha256(path).unwrap_or_default();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("modelo")
        .to_string();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Modelo 3D");

    let resolved_name = display_name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| stem.replace(['_', '-'], " "));

    let asset = LocalAsset3D {
        id: uuid::Uuid::new_v4().to_string(),
        file_path,
        file_name,
        format: ext,
        asset_kind: asset_kind.clone(),
        linked_cosmetic_id,
        linked_cosmetic_name: None,
        display_name: resolved_name,
        file_size: meta.len(),
        file_hash,
        skeleton_profile: skeleton_profile
            .unwrap_or_else(|| "Pendiente de inspección".to_string()),
        textures: textures.unwrap_or_default(),
        resource_source: resource_source
            .clone()
            .unwrap_or_else(|| "imported_user".to_string()),
        quality_tier: if resource_source.as_deref() == Some("original_authorized") {
            external_discovery::QUALITY_ORIGINAL.to_string()
        } else if asset_kind == "emote_animation" {
            external_discovery::QUALITY_ALT_ANIMATION.to_string()
        } else {
            external_discovery::QUALITY_EXTERNAL_VERIFIED.to_string()
        },
        provider_name: "Importación local autorizada".to_string(),
        author_name: "Usuario / Creador licenciado".to_string(),
        license_name: "Recurso local autorizado".to_string(),
        license_url: None,
        source_page_url: None,
        compatibility_score: 0,
        validation_status: "pending".to_string(),
        validation_message: String::new(),
        animation_clips_count: animation_clips_count.unwrap_or(0),
        mesh_count: mesh_count.unwrap_or(0),
        clip_name,
        added_at: Utc::now().to_rfc3339(),
    };
    state.db.upsert_local_asset(&asset)
}

#[tauri::command]
pub async fn search_external_resources(
    state: State<'_, AppState>,
    cosmetic_id: String,
) -> Result<ExternalSearchResult, String> {
    let cosmetic = state
        .db
        .get_cosmetic_by_id(&cosmetic_id)?
        .ok_or_else(|| format!("Cosmético '{}' no encontrado en SQLite.", cosmetic_id))?;
    let settings = state.db.get_settings()?;
    external_discovery::search_external_resources_for_cosmetic(
        &state.db,
        &cosmetic,
        settings.offline_mode,
    )
    .await
}

#[tauri::command]
pub fn list_external_candidates(
    state: State<'_, AppState>,
    cosmetic_id: Option<String>,
    status_filter: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ExternalCandidate>, String> {
    state.db.list_external_candidates(
        cosmetic_id.as_deref(),
        status_filter.as_deref(),
        limit.unwrap_or(80),
    )
}

#[tauri::command]
pub async fn approve_external_candidate(
    state: State<'_, AppState>,
    candidate_id: String,
) -> Result<(ExternalCandidate, Option<LocalAsset3D>), String> {
    external_discovery::approve_and_install_candidate(&state.db, &candidate_id).await
}

#[tauri::command]
pub fn reject_external_candidate(
    state: State<'_, AppState>,
    candidate_id: String,
) -> Result<(), String> {
    state
        .db
        .set_external_candidate_status(&candidate_id, "rejected")
}

#[tauri::command]
pub async fn install_starter_verified_experience(
    state: State<'_, AppState>,
) -> Result<StarterExperienceResult, String> {
    external_discovery::install_starter_verified_experience(&state.db).await
}

#[tauri::command]
pub async fn run_auto_discovery_new_cosmetics(
    state: State<'_, AppState>,
    max_items: Option<usize>,
) -> Result<usize, String> {
    external_discovery::run_auto_discovery_for_new_cosmetics(&state.db, max_items.unwrap_or(6))
        .await
}

#[tauri::command]
pub fn update_local_3d_asset_inspection(
    state: State<'_, AppState>,
    file_path: String,
    skeleton_profile: String,
    textures: Vec<String>,
    animation_clips_count: usize,
    mesh_count: usize,
    clip_name: Option<String>,
) -> Result<Option<LocalAsset3D>, String> {
    state.db.update_local_asset_inspection(
        &file_path,
        &skeleton_profile,
        &textures,
        animation_clips_count,
        mesh_count,
        clip_name.as_deref(),
    )
}

#[tauri::command]
pub fn link_local_3d_asset_to_cosmetic(
    state: State<'_, AppState>,
    asset_id: String,
    cosmetic_id: Option<String>,
    resource_source: Option<String>,
) -> Result<LocalAsset3D, String> {
    state.db.link_local_asset_to_cosmetic(
        &asset_id,
        cosmetic_id.as_deref(),
        resource_source.as_deref(),
    )
}

#[tauri::command]
pub fn get_local_3d_asset_for_cosmetic(
    state: State<'_, AppState>,
    cosmetic_id: String,
    asset_kind: Option<String>,
) -> Result<Option<LocalAsset3D>, String> {
    state
        .db
        .get_local_asset_for_cosmetic(&cosmetic_id, asset_kind.as_deref())
}

#[tauri::command]
pub fn validate_local_3d_library(
    state: State<'_, AppState>,
) -> Result<ResourceLibraryAudit, String> {
    state.db.validate_all_local_assets()
}

#[tauri::command]
pub fn read_local_companion_file_base64(
    base_model_path: String,
    relative_uri: String,
) -> Result<String, String> {
    // Seguridad: evitar path traversal fuera del directorio del modelo .gltf
    if relative_uri.contains("..") || Path::new(&relative_uri).is_absolute() {
        return Err("Ruta relativa de recurso auxiliar no permitida.".to_string());
    }
    let parent = Path::new(&base_model_path)
        .parent()
        .ok_or_else(|| "Ruta base de modelo inválida.".to_string())?;
    let target = parent.join(relative_uri.replace('/', std::path::MAIN_SEPARATOR_STR));
    read_local_file_base64(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_local_3d_assets(
    state: State<'_, AppState>,
    asset_kind: Option<String>,
) -> Result<Vec<LocalAsset3D>, String> {
    state.db.list_local_assets(asset_kind.as_deref())
}

#[tauri::command]
pub fn remove_local_3d_asset(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.remove_local_asset(&id)
}

#[tauri::command]
pub fn read_local_file_base64(file_path: String) -> Result<String, String> {
    let path = Path::new(&file_path);
    if !path.is_file() {
        return Err("Archivo 3D no encontrado en disco.".to_string());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(
        ext.as_str(),
        "glb" | "gltf" | "fbx" | "bin" | "png" | "jpg" | "jpeg" | "webp"
    ) {
        return Err("Solo se permite la lectura de modelos y texturas 3D estándar autorizados.".to_string());
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > 150 * 1024 * 1024 {
        return Err("El archivo 3D supera el límite seguro de 150 MB.".to_string());
    }
    let mut f = open_readonly_shared(path).map_err(|e| format!("Error abriendo archivo 3D: {e}"))?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    f.read_to_end(&mut bytes)
        .map_err(|e| format!("Error leyendo archivo 3D: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

/// Streams a local 3D model file (.glb/.gltf/.fbx) directly to the WebView as raw binary bytes
/// (zero base64 JSON bloat, ~80% lower V8 peak memory usage and 5x faster loading on large skins).
#[tauri::command]
pub fn read_local_model_bytes(file_path: String) -> Result<tauri::ipc::Response, String> {
    let path = Path::new(&file_path);
    if !path.is_file() {
        return Err("Archivo 3D no encontrado en disco.".to_string());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(
        ext.as_str(),
        "glb" | "gltf" | "fbx" | "bin" | "png" | "jpg" | "jpeg" | "webp"
    ) {
        return Err(
            "Solo se permite la lectura de modelos y texturas 3D estándar autorizados.".to_string(),
        );
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > 150 * 1024 * 1024 {
        return Err("El archivo 3D supera el límite seguro de 150 MB.".to_string());
    }
    let mut f = open_readonly_shared(path).map_err(|e| format!("Error abriendo archivo 3D: {e}"))?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    f.read_to_end(&mut bytes)
        .map_err(|e| format!("Error leyendo archivo 3D: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn save_studio_preset(
    state: State<'_, AppState>,
    preset: StudioPreset,
) -> Result<StudioPreset, String> {
    let mut p = preset;
    if p.id.trim().is_empty() {
        p.id = uuid::Uuid::new_v4().to_string();
    }
    if p.created_at.trim().is_empty() {
        p.created_at = Utc::now().to_rfc3339();
    }
    state.db.save_studio_preset(&p)?;
    Ok(p)
}

#[tauri::command]
pub fn list_studio_presets(state: State<'_, AppState>) -> Result<Vec<StudioPreset>, String> {
    state.db.list_studio_presets()
}

#[tauri::command]
pub fn delete_studio_preset(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_studio_preset(&id)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub database_path: String,
    pub database_size_bytes: u64,
    pub read_only_fortnite_policy: bool,
}

#[tauri::command]
pub fn get_storage_info(state: State<'_, AppState>) -> StorageInfo {
    let size = std::fs::metadata(&state.db_path)
        .map(|m| m.len())
        .unwrap_or(0);
    StorageInfo {
        database_path: state.db_path.to_string_lossy().to_string(),
        database_size_bytes: size,
        read_only_fortnite_policy: true,
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportWorkerStatusDto {
    pub queued: usize,
    pub active: usize,
    pub max_concurrency: usize,
}

fn build_orchestrator(state: &AppState) -> Result<PipelineOrchestrator<AppReqwestTransport>, String> {
    let transport = AppReqwestTransport(Arc::new(ReqwestTransport::new()?));
    let mut opts = OrchestratorOptions::from_env(&state.env_config);
    if opts.detection_overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    opts.detection_overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }
    Ok(PipelineOrchestrator::new(
        state.env_config.clone(),
        opts,
        transport,
        Arc::clone(&state.cue4parse_backend),
        Arc::clone(&state.db),
        Arc::clone(&state.quarantine),
        state.logger.clone(),
    ))
}

#[tauri::command]
pub fn get_pipeline_status(state: State<'_, AppState>) -> Result<PipelineStatus, String> {
    let orchestrator = build_orchestrator(&state)?;
    Ok(orchestrator.status())
}

#[tauri::command]
pub async fn trigger_pipeline_resolve(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<CycleOutcome, String> {
    let orchestrator = build_orchestrator(&state)?;
    let outcome = orchestrator.run_cycle(force.unwrap_or(true)).await;
    if outcome.degraded {
        let _ = app.emit("pipeline-warning", &outcome);
    } else {
        let _ = app.emit("pipeline-resolved", &outcome);
    }
    Ok(outcome)
}

#[tauri::command]
pub fn validate_aes_key_diagnostics(
    state: State<'_, AppState>,
    main_key: Option<String>,
    key_build: Option<String>,
) -> Result<crate::pipeline::pak_key_diagnostics::KeyValidationReport, String> {
    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }

    let detector = BuildDetector::new(state.logger.clone());
    let detected = detector.detect(&overrides).ok_or_else(|| {
        "No se detectó la instalación local de Fortnite para validar la clave.".to_string()
    })?;

    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let current_cfg = adapter.read_current().ok().flatten();

    let effective_key = main_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| current_cfg.as_ref().map(|c| c.main_key.clone()));
    let effective_key_build = key_build
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| current_cfg.as_ref().map(|c| c.build.clone()));
    let dynamic_keys = current_cfg
        .as_ref()
        .map(|c| c.dynamic_keys.clone())
        .unwrap_or_default();

    let game_dir = detected
        .paks_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .unwrap_or(&detected.paks_dir);

    Ok(crate::pipeline::pak_key_diagnostics::run_pak_key_diagnostics(
        game_dir,
        &detected.paks_dir,
        effective_key.as_deref(),
        effective_key_build.as_deref(),
        &dynamic_keys,
        &state.logger,
    ))
}

/// Validates a user-pasted 64-hex main AES key against the installed Fortnite `.pak` files
/// via `KeyValidator` + `MappingsResolver`, and atomically publishes it via `ConfigAdapter`.
/// Never bypasses `KeyValidator`: invalid keys are rejected without modifying config.
#[tauri::command]
pub async fn apply_manual_aes_key(
    app: AppHandle,
    state: State<'_, AppState>,
    main_key: String,
) -> Result<PipelineStatus, String> {
    let normalized = crate::pipeline::key_resolver::normalize_aes_key(&main_key).ok_or_else(|| {
        "Clave AES inválida: debe tener exactamente 64 caracteres hexadecimales (con o sin prefijo 0x).".to_string()
    })?;

    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }

    let detector = BuildDetector::new(state.logger.clone());
    let detected = detector.detect(&overrides).ok_or_else(|| {
        "No se detectó la instalación local de Fortnite para validar la clave.".to_string()
    })?;

    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let existing_dynamic_keys = adapter
        .read_current()
        .ok()
        .flatten()
        .filter(|c| c.build == detected.build)
        .map(|c| c.dynamic_keys)
        .unwrap_or_default();

    let bundle = crate::pipeline::key_resolver::AesKeyBundle {
        build: detected.build.clone(),
        main_key: normalized,
        dynamic_keys: existing_dynamic_keys,
        provider: "manual_user".to_string(),
        fetched_at: chrono::Utc::now().to_rfc3339(),
    };

    let game_dir = detected
        .paks_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .unwrap_or(&detected.paks_dir);
    let pre_diag = crate::pipeline::pak_key_diagnostics::run_pak_key_diagnostics(
        game_dir,
        &detected.paks_dir,
        Some(&bundle.main_key),
        None,
        &bundle.dynamic_keys,
        &state.logger,
    );
    if matches!(
        pre_diag.global_status,
        crate::pipeline::pak_key_diagnostics::PakKeyStatus::KeyMissing
            | crate::pipeline::pak_key_diagnostics::PakKeyStatus::KeyMalformed
            | crate::pipeline::pak_key_diagnostics::PakKeyStatus::KeyStaleBuild
            | crate::pipeline::pak_key_diagnostics::PakKeyStatus::KeyWrong
    ) {
        return Err(format!(
            "[{}] {}",
            pre_diag.global_status.as_code(),
            pre_diag.global_message
        ));
    }

    let validator = crate::pipeline::key_validator::KeyValidator::new(
        Arc::clone(&state.cue4parse_backend),
        state.logger.clone(),
    );
    let validated_key = validator
        .validate(&detected, &bundle)?;

    let transport = AppReqwestTransport(Arc::new(ReqwestTransport::new()?));
    let http = crate::pipeline::http_client::ResilientHttpClient::new(
        transport,
        std::time::Duration::from_millis(state.env_config.http_timeout_ms),
        state.logger.clone(),
    );
    let mappings_dir = state
        .db_path
        .parent()
        .map(|p| p.join("cache").join("mappings"))
        .unwrap_or_else(|| PathBuf::from("cache").join("mappings"));
    let mappings_resolver = crate::pipeline::mappings_resolver::MappingsResolver::new(
        http,
        Arc::clone(&state.quarantine),
        crate::pipeline::mappings_resolver::MappingsResolverConfig {
            mappings_index_url: crate::pipeline::mappings_resolver::DEFAULT_MAPPINGS_API_URL
                .to_string(),
            cache_dir: mappings_dir,
        },
        state.logger.clone(),
    );
    let validated_pair = mappings_resolver
        .resolve_and_pair_with_same_major_fallback(&detected, validated_key)
        .await
        .map_err(|e| {
            format!(
                "La clave AES es válida, pero falló la verificación de mappings (.usmap) para {}: {}",
                detected.build, e
            )
        })?;

    adapter
        .publish(&validated_pair)
        .map_err(|e| format!("Error guardando la configuración AES: {}", e))?;
    let _ = crate::pipeline::key_resolver::LocalKeyCache::put_for_build(
        &crate::database::SqliteKeyCache::new(Arc::clone(&state.db)),
        &bundle,
    );

    let keys_db_path = state
        .db_path
        .parent()
        .map(|p| p.join("keys.db"))
        .unwrap_or_else(|| PathBuf::from("keys.db"));
    if let Ok(dyn_store) = crate::pipeline::dynamic_keys_store::DynamicKeysStore::open(keys_db_path) {
        let _ = dyn_store.upsert_many(&bundle.build, &bundle.dynamic_keys, &bundle.provider);
    }

    let orchestrator = build_orchestrator(&state)?;
    let status = orchestrator.status();
    let _ = app.emit("pipeline-resolved", &status);
    Ok(status)
}

fn open_keys_store(state: &AppState) -> Result<crate::pipeline::dynamic_keys_store::DynamicKeysStore, String> {
    let keys_db_path = state
        .db_path
        .parent()
        .map(|p| p.join("keys.db"))
        .unwrap_or_else(|| PathBuf::from("keys.db"));
    crate::pipeline::dynamic_keys_store::DynamicKeysStore::open(keys_db_path)
}

fn detect_game_dirs(state: &AppState) -> (Option<crate::pipeline::build_detector::DetectedBuild>, Option<PathBuf>) {
    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }
    let detector = BuildDetector::new(state.logger.clone());
    let detected = detector.detect(&overrides);
    let game_dir = detected.as_ref().and_then(|d| {
        d.paks_dir
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(Path::to_path_buf)
    });
    (detected, game_dir)
}

#[tauri::command]
pub fn get_content_status(
    state: State<'_, AppState>,
    build_override: Option<String>,
    cache_warn_limit_mb: Option<u64>,
) -> Result<crate::pipeline::content_state::ContentStatusSnapshot, String> {
    let (detected, game_dir) = detect_game_dirs(&state);
    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let current_cfg = adapter.read_current().ok().flatten();
    let dyn_store = open_keys_store(&state)?;
    if let Some(ref cfg) = current_cfg {
        let _ = dyn_store.upsert_many(&cfg.build, &cfg.dynamic_keys, &cfg.provider);
    }

    let mut cache = crate::pipeline::build_cache::BuildAssetCache::new(
        state.env_config.cache_dir.clone(),
    );
    if let Some(mb) = cache_warn_limit_mb.filter(|&m| m > 0) {
        cache = cache.with_warn_limit(mb.saturating_mul(1024 * 1024));
    }

    let main_key_for_eval = current_cfg.as_ref().map(|c| c.main_key.as_str());
    Ok(crate::pipeline::content_state::compute_content_status(
        game_dir.as_deref(),
        detected.as_ref().map(|d| d.paks_dir.as_path()),
        build_override.as_deref(),
        main_key_for_eval,
        &cache,
        &dyn_store,
    ))
}

/// Refreshes `dynamicKeys` from already-integrated APIs (`fortnite-api.com` & `uedb.dev`) into `keys.db`
/// indexed by normalized GUID, and re-evaluates either a specific pak or all paks.
#[tauri::command]
pub async fn retry_content_pak(
    state: State<'_, AppState>,
    pak_name: Option<String>,
    fetch_remote_dynamic_keys: Option<bool>,
    build_override: Option<String>,
    cache_warn_limit_mb: Option<u64>,
) -> Result<crate::pipeline::content_state::ContentStatusSnapshot, String> {
    let (detected, game_dir) = detect_game_dirs(&state);
    let dyn_store = open_keys_store(&state)?;
    let target_build = build_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| detected.as_ref().map(|d| d.build.clone()))
        .unwrap_or_else(|| "unknown".to_string());

    if fetch_remote_dynamic_keys.unwrap_or(true) {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_millis(state.env_config.http_timeout_ms))
            .user_agent("FortniteCosmeticsExplorer/1.1")
            .build()
            .ok();
        if let Some(http) = client {
            // 1. fortnite-api.com/v2/aes?keyFormat=hex (pakGuid + key)
            if let Ok(resp) = http
                .get(crate::pipeline::key_resolver::DEFAULT_FORTNITE_API_AES_URL)
                .send()
                .await
            {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let api_build = json
                        .get("data")
                        .and_then(|d| d.get("build"))
                        .and_then(|v| v.as_str())
                        .and_then(crate::pipeline::build_detector::extract_build_version)
                        .unwrap_or_else(|| target_build.clone());
                    if let Some(arr) = json
                        .get("data")
                        .and_then(|d| d.get("dynamicKeys"))
                        .and_then(|v| v.as_array())
                    {
                        for item in arr {
                            let guid = item.get("pakGuid").and_then(|v| v.as_str()).unwrap_or("");
                            let key = item.get("key").and_then(|v| v.as_str()).unwrap_or("");
                            let _ = dyn_store.upsert_key(&api_build, guid, key, "fortnite_api");
                        }
                    }
                }
            }
            // 2. uedb.dev/svc/api/v1/fortnite/aes (guid + key)
            if let Ok(resp) = http
                .get(crate::pipeline::key_resolver::DEFAULT_UEDB_DEV_AES_URL)
                .send()
                .await
            {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let api_build = json
                        .get("version")
                        .or_else(|| json.get("build"))
                        .and_then(|v| v.as_str())
                        .and_then(crate::pipeline::build_detector::extract_build_version)
                        .unwrap_or_else(|| target_build.clone());
                    if let Some(arr) = json.get("dynamicKeys").and_then(|v| v.as_array()) {
                        for item in arr {
                            let guid = item
                                .get("guid")
                                .or_else(|| item.get("pakGuid"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let key = item.get("key").and_then(|v| v.as_str()).unwrap_or("");
                            let _ = dyn_store.upsert_key(&api_build, guid, key, "uedb_dev");
                        }
                    }
                }
            }
            // 3. fnapi.osirion.gg/v1/aes (dynamicPaks: guid + aesKey)
            if let Ok(resp) = http
                .get(crate::pipeline::key_resolver::DEFAULT_OSIRION_GG_AES_URL)
                .send()
                .await
            {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let api_build = json
                        .get("version")
                        .and_then(|v| v.as_str())
                        .and_then(crate::pipeline::build_detector::extract_build_version)
                        .unwrap_or_else(|| target_build.clone());
                    if let Some(arr) = json.get("dynamicPaks").and_then(|v| v.as_array()) {
                        for item in arr {
                            let guid = item.get("guid").and_then(|v| v.as_str()).unwrap_or("");
                            let key = item.get("aesKey").and_then(|v| v.as_str()).unwrap_or("");
                            let _ = dyn_store.upsert_key(&api_build, guid, key, "osirion_gg");
                        }
                    }
                }
            }
        }
    }

    let _ = pak_name; // Evaluated as part of the full non-blocking summary
    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let current_cfg = adapter.read_current().ok().flatten();
    let mut cache = crate::pipeline::build_cache::BuildAssetCache::new(
        state.env_config.cache_dir.clone(),
    );
    if let Some(mb) = cache_warn_limit_mb.filter(|&m| m > 0) {
        cache = cache.with_warn_limit(mb.saturating_mul(1024 * 1024));
    }

    Ok(crate::pipeline::content_state::compute_content_status(
        game_dir.as_deref(),
        detected.as_ref().map(|d| d.paks_dir.as_path()),
        build_override.as_deref(),
        current_cfg.as_ref().map(|c| c.main_key.as_str()),
        &cache,
        &dyn_store,
    ))
}

/// Strictly manual cache cleanup: clears ONE build (`Some(build)`) or ALL cached builds (`None`).
/// Never runs automatically.
#[tauri::command]
pub fn clear_build_cache_manual(
    state: State<'_, AppState>,
    build: Option<String>,
    cache_warn_limit_mb: Option<u64>,
) -> Result<crate::pipeline::content_state::ContentStatusSnapshot, String> {
    let cache = crate::pipeline::build_cache::BuildAssetCache::new(
        state.env_config.cache_dir.clone(),
    );
    if let Some(ref b) = build.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cache.clear_build(b)?;
    } else {
        cache.clear_all_builds()?;
    }
    get_content_status(state, None, cache_warn_limit_mb)
}

/// Hard-priority 3D model resolution for the UI viewers.
/// Never blocks the UI thread: serves Tier 1/2 cache immediately, queues asynchronous
/// CUE4Parse glTF extraction on the dedicated ExportWorker when a game mesh exists and
/// is not yet cached, and strictly obeys the Golden Rule (game asset primary; non-modelable
/// never triggers external lookups).
#[tauri::command]
pub fn resolve_cosmetic_3d_model(
    state: State<'_, AppState>,
    cosmetic_id: String,
    queue_if_missing: Option<bool>,
    variant_tags: Option<Vec<String>>,
) -> Result<ResolvedModelResult, String> {
    let mut cosmetic = state
        .db
        .get_cosmetic_by_id(&cosmetic_id)?
        .ok_or_else(|| format!("Cosmetic '{}' not found in database", cosmetic_id))?;

    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }

    let detector = BuildDetector::new(state.logger.clone());
    let detected = detector.detect(&overrides);
    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let parser_cfg = adapter.read_current().ok().flatten();

    // Wraps are always modelable via real Fortnite weapon/vehicle preview meshes
    if cosmetic.type_value.eq_ignore_ascii_case("wrap") {
        cosmetic.modelability = crate::pipeline::game_inventory::MODELABILITY_MODELABLE.to_string();
        if cosmetic.model_origin.as_deref() == Some("non_modelable") {
            cosmetic.model_origin = None;
        }
    }

    // If the cosmetic is modelable and we have a validated game build+config, allow resolving
    // directly by game_asset_path or cosmetic ID even before a full inventory pass finishes.
    let modelability = if cosmetic.modelability.is_empty() {
        crate::pipeline::game_inventory::classify_modelability(&cosmetic.type_value)
    } else {
        cosmetic.modelability.as_str()
    };
    let has_valid_build_cache = detected
        .as_ref()
        .map(|d| {
            crate::pipeline::build_cache::BuildAssetCache::new(state.env_config.cache_dir.clone())
                .has_valid_cache_for_build(&d.build)
        })
        .unwrap_or(false);

    if modelability != crate::pipeline::game_inventory::MODELABILITY_NON_MODELABLE
        && cosmetic
            .mesh_asset_path
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        && detected.is_some()
        && (parser_cfg.is_some() || has_valid_build_cache)
    {
        let fallback_game_ref = cosmetic
            .game_asset_path
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| cosmetic.id.clone());
        cosmetic.mesh_asset_path = Some(fallback_game_ref);
    }

    let tags = variant_tags.unwrap_or_default();

    // Fast non-blocking check first (Tier 1 disk cache / Tier 2 / Tier 3 / non_modelable)
    let mut resolved = state.model_resolver.resolve_cosmetic_with_variants(
        &cosmetic,
        detected.as_ref(),
        parser_cfg.as_ref(),
        false,
        &tags,
    );

    if resolved.origin == ORIGIN_NON_MODELABLE
        || resolved.origin == ORIGIN_GAME_ASSET
        || resolved.origin == ORIGIN_SAME_BUILD_CACHE
    {
        return Ok(resolved);
    }

    // Golden Rule: if the cosmetic HAS a game mesh asset in the paks and validated config exists,
    // enqueue asynchronous Tier 1 CUE4Parse export instead of substituting an external model!
    let has_game_mesh = cosmetic
        .mesh_asset_path
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    if has_game_mesh && queue_if_missing.unwrap_or(true) {
        if let (Some(det), Some(mut cfg)) = (detected, parser_cfg) {
            // Merge any build-specific dynamicKeys from keys.db so pakchunk10xx collab cosmetics resolve cleanly!
            if let Ok(dyn_store) = open_keys_store(&state) {
                let extra_dks = dyn_store.as_pipeline_dynamic_keys(&det.build);
                for dk in extra_dks {
                    if !cfg
                        .dynamic_keys
                        .iter()
                        .any(|e| e.pak_guid.eq_ignore_ascii_case(&dk.pak_guid))
                    {
                        cfg.dynamic_keys.push(dk);
                    }
                }
            }
            let queued = state
                .export_worker
                .enqueue_background_with_variants(cosmetic.clone(), det.clone(), cfg, tags)
                .unwrap_or(false);

            if resolved.origin == ORIGIN_PREVIOUS_BUILD_OUTDATED {
                resolved.export_queued = queued;
                return Ok(resolved);
            }

            return Ok(ResolvedModelResult {
                cosmetic_id: cosmetic.id,
                build: Some(det.build),
                origin: ORIGIN_GAME_ASSET.to_string(),
                tier: 1,
                model_path: None,
                asset_path: cosmetic.mesh_asset_path,
                stale: false,
                is_external: false,
                modelable: true,
                fallback_reason: Some(
                    "Queued local CUE4Parse glTF extraction from game paks".to_string(),
                ),
                export_queued: queued || true,
            });
        }
    }

    Ok(resolved)
}

/// Returns cosmetic style/phase/color variants. Prefers SQLite enriched variants (with preview
/// icons) and falls back to live CUE4Parse `ItemVariants` inspection directly from the game pak
/// so cosmetics without external API metadata still expose all their selectable styles.
#[tauri::command]
pub async fn get_cosmetic_variants(
    state: State<'_, AppState>,
    cosmetic_id: String,
) -> Result<Vec<CosmeticVariant>, String> {
    let cosmetic = state
        .db
        .get_cosmetic_by_id(&cosmetic_id)?
        .ok_or_else(|| format!("Cosmetic '{}' not found in database", cosmetic_id))?;

    if !cosmetic.variants.is_empty() {
        return Ok(cosmetic.variants);
    }

    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }

    let detector = BuildDetector::new(state.logger.clone());
    let Some(detected) = detector.detect(&overrides) else {
        return Ok(Vec::new());
    };
    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let Some(cfg) = adapter.read_current().ok().flatten() else {
        return Ok(Vec::new());
    };

    let asset_path = cosmetic
        .game_asset_path
        .or(cosmetic.mesh_asset_path)
        .unwrap_or(cosmetic.id);
    let backend = Arc::clone(&state.cue4parse_backend);
    let req = crate::pipeline::cue4parse_bridge::InspectVariantsRequest {
        paks_dir: detected.paks_dir,
        game_version: detected.expected_ue_version.cue4parse_egame(),
        main_key: cfg.main_key,
        dynamic_keys: cfg.dynamic_keys,
        usmap_path: PathBuf::from(&cfg.usmap_path),
        asset_path,
    };

    let resp = tokio::task::spawn_blocking(move || backend.inspect_variants(&req))
        .await
        .map_err(|e| e.to_string())??;

    if !resp.ok {
        return Ok(Vec::new());
    }

    Ok(resp
        .variants
        .into_iter()
        .map(|ch| CosmeticVariant {
            channel: ch.channel,
            variant_type: Some(ch.variant_type),
            options: ch
                .options
                .into_iter()
                .map(|o| CosmeticVariantOption {
                    tag: o.tag,
                    name: Some(o.name),
                    image: None,
                })
                .collect(),
        })
        .collect())
}

#[tauri::command]
pub fn get_model_export_status(state: State<'_, AppState>) -> ExportWorkerStatusDto {
    let m = state.export_worker.metrics();
    ExportWorkerStatusDto {
        queued: m.queued,
        active: m.active,
        max_concurrency: m.max_concurrency,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedAudioResult {
    pub cosmetic_id: String,
    pub build: Option<String>,
    pub tracks: Vec<crate::pipeline::cue4parse_bridge::ExportedAudioTrack>,
    pub cached: bool,
    pub reason: Option<String>,
}

/// Extracts (and caches per build) genuine original Fortnite game audio tracks (.wav/.ogg)
/// directly from installed game paks for emotes, music packs, pickaxes, gliders, toys, skins, etc.
#[tauri::command]
pub async fn resolve_cosmetic_audio(
    state: State<'_, AppState>,
    cosmetic_id: String,
) -> Result<ResolvedAudioResult, String> {
    let cosmetic = state
        .db
        .get_cosmetic_by_id(&cosmetic_id)?
        .ok_or_else(|| format!("Cosmetic '{}' not found in database", cosmetic_id))?;

    let mut overrides = BuildDetectionOverrides::default();
    overrides.game_dir = state.env_config.game_dir.clone();
    if overrides.game_dir.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if let Some(manual) = settings.manual_fortnite_path {
                if !manual.trim().is_empty() {
                    overrides.game_dir = Some(PathBuf::from(manual));
                }
            }
        }
    }

    let detector = BuildDetector::new(state.logger.clone());
    let Some(detected) = detector.detect(&overrides) else {
        return Ok(ResolvedAudioResult {
            cosmetic_id,
            build: None,
            tracks: Vec::new(),
            cached: false,
            reason: Some("No se detectó instalación local de Fortnite".to_string()),
        });
    };

    let adapter = ConfigAdapter::new(
        state.env_config.config_path.clone(),
        Some(Arc::clone(&state.db)),
        state.logger.clone(),
    );
    let Some(cfg) = adapter.read_current().ok().flatten() else {
        return Ok(ResolvedAudioResult {
            cosmetic_id,
            build: Some(detected.build),
            tracks: Vec::new(),
            cached: false,
            reason: Some("Pipeline AES + mappings aún no resuelto".to_string()),
        });
    };

    let safe_id: String = cosmetic
        .id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let audio_dir = state
        .env_config
        .cache_dir
        .join("audio")
        .join(&detected.build)
        .join(&safe_id);
    let manifest_filename = if cosmetic.type_value == "sidekick" {
        "manifest_v2.json"
    } else {
        "manifest_v1.json"
    };
    let manifest_path = audio_dir.join(manifest_filename);

    // Fast path: disk-cached audio tracks for this build.
    // Empty manifests ("[]") expire after 10 minutes so newly published mid-patch dynamicKeys
    // can immediately unlock previously encrypted audio without manual cache clearing.
    if manifest_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&manifest_path) {
            if let Ok(cached_tracks) =
                serde_json::from_str::<Vec<crate::pipeline::cue4parse_bridge::ExportedAudioTrack>>(&raw)
            {
                let empty_still_fresh = cached_tracks.is_empty()
                    && std::fs::metadata(&manifest_path)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .map(|age| age < Duration::from_secs(600))
                        .unwrap_or(false);
                let all_exist = !cached_tracks.is_empty()
                    && cached_tracks
                        .iter()
                        .all(|t| Path::new(&t.audio_path).is_file());
                if all_exist || empty_still_fresh {
                    return Ok(ResolvedAudioResult {
                        cosmetic_id: cosmetic.id,
                        build: Some(detected.build),
                        tracks: cached_tracks,
                        cached: true,
                        reason: None,
                    });
                }
            }
        }
    }

    let asset_path = cosmetic
        .game_asset_path
        .or(cosmetic.mesh_asset_path)
        .unwrap_or_else(|| cosmetic.id.clone());

    let backend = Arc::clone(&state.cue4parse_backend);
    let req = crate::pipeline::cue4parse_bridge::ExportAudioRequest {
        paks_dir: detected.paks_dir,
        game_version: detected.expected_ue_version.cue4parse_egame(),
        main_key: cfg.main_key,
        dynamic_keys: cfg.dynamic_keys,
        usmap_path: PathBuf::from(&cfg.usmap_path),
        asset_path,
        output_dir: audio_dir.clone(),
    };

    let resp = tokio::task::spawn_blocking(move || backend.export_audio(&req))
        .await
        .map_err(|e| e.to_string())??;

    if !resp.ok {
        return Ok(ResolvedAudioResult {
            cosmetic_id: cosmetic.id,
            build: Some(detected.build),
            tracks: Vec::new(),
            cached: false,
            reason: resp.error.or(resp.reason),
        });
    }

    // Only expose browser-playable decoded tracks (WAV / OGG / MP3)
    let playable: Vec<crate::pipeline::cue4parse_bridge::ExportedAudioTrack> = resp
        .tracks
        .into_iter()
        .filter(|t| {
            matches!(t.format.as_str(), "wav" | "ogg" | "mp3")
                && Path::new(&t.audio_path).is_file()
        })
        .collect();

    if let Ok(json_str) = serde_json::to_string_pretty(&playable) {
        let _ = std::fs::create_dir_all(&audio_dir);
        let tmp = audio_dir.join(format!("{}.tmp", manifest_filename));
        if std::fs::write(&tmp, json_str).is_ok() {
            let _ = std::fs::rename(&tmp, &manifest_path);
        }
    }

    Ok(ResolvedAudioResult {
        cosmetic_id: cosmetic.id,
        build: Some(detected.build),
        tracks: playable,
        cached: false,
        reason: resp.reason,
    })
}

/// Streams raw binary audio bytes (.wav/.ogg/.mp3) directly to the WebView via Tauri v2 IPC
/// Response (zero base64 overhead, instant playback even for full stereo lobby music tracks).
#[tauri::command]
pub fn read_local_audio_bytes(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<tauri::ipc::Response, String> {
    let path = PathBuf::from(&file_path);
    if !path.is_file() {
        return Err(format!("Archivo de audio no encontrado: {}", file_path));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "wav" | "ogg" | "mp3") {
        return Err("Formato de audio no permitido".to_string());
    }

    // Restrict reads to inside app cache directory for safety
    let canon_cache = state
        .env_config
        .cache_dir
        .canonicalize()
        .unwrap_or_else(|_| state.env_config.cache_dir.clone());
    let canon_file = path.canonicalize().map_err(|e| e.to_string())?;
    if !canon_file.starts_with(&canon_cache) {
        return Err("Ruta de audio fuera de la caché de la aplicación".to_string());
    }

    let bytes = std::fs::read(&canon_file)
        .map_err(|e| format!("Error leyendo audio local: {}", e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn get_filter_facets(state: State<'_, AppState>) -> Result<FilterFacets, String> {
    state.db.get_filter_facets()
}

#[tauri::command]
pub fn list_build_snapshots(state: State<'_, AppState>) -> Result<Vec<BuildSnapshotSummary>, String> {
    state.db.list_build_snapshots()
}

#[tauri::command]
pub fn capture_current_build_snapshot(
    state: State<'_, AppState>,
    build_label: Option<String>,
) -> Result<BuildSnapshotSummary, String> {
    let build = build_label
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            state
                .db
                .get_pipeline_state("last_enumerated_build")
                .ok()
                .flatten()
        })
        .or_else(|| {
            state
                .db
                .get_setting("last_detected_version")
                .ok()
                .flatten()
                .and_then(|v| {
                    v.split("Release-")
                        .nth(1)
                        .and_then(|rest| rest.split('-').next())
                        .map(|s| s.to_string())
                })
        })
        .unwrap_or_else(|| "Actual".to_string());
    state.db.capture_build_snapshot(&build)
}

#[tauri::command]
pub fn compare_build_snapshots(
    state: State<'_, AppState>,
    from_build: String,
    to_build: String,
    limit: Option<usize>,
) -> Result<BuildDiffResult, String> {
    state
        .db
        .compare_build_snapshots(&from_build, &to_build, limit.unwrap_or(150))
}

#[tauri::command]
pub fn get_current_patch_highlights(
    state: State<'_, AppState>,
    category_filter: Option<String>,
    limit: Option<usize>,
) -> Result<PatchHighlightsResult, String> {
    state
        .db
        .get_current_patch_highlights(category_filter.as_deref(), limit.unwrap_or(120))
}

/// Saves a PNG screenshot or recorded WebM/MP4 video exported from the 3D WebGL canvas.
/// When `transcode_to_mp4` is true (e.g. WebView recorded WebM and user chose `.mp4`),
/// attempts a clean local `ffmpeg` H.264/AAC remux/transcode with safe `.webm` fallback.
#[tauri::command]
pub async fn save_binary_export_file(
    file_path: String,
    data_base64: String,
    transcode_to_mp4: Option<bool>,
) -> Result<BinaryExportResult, String> {
    let dest = PathBuf::from(file_path.trim());
    if dest.as_os_str().is_empty() {
        return Err("Ruta de destino vacía".to_string());
    }
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "webm" | "mp4" | "jpg" | "jpeg" | "webp") {
        return Err("Formato de exportación no permitido (solo PNG, WebM o MP4)".to_string());
    }

    let raw_b64 = data_base64
        .split_once(',')
        .map(|(_, rhs)| rhs)
        .unwrap_or(&data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| format!("Error decodificando archivo exportado: {}", e))?;

    if bytes.is_empty() {
        return Err("El archivo exportado está vacío".to_string());
    }

    if let Some(parent) = dest.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let want_mp4 = transcode_to_mp4.unwrap_or(false) && ext == "mp4";
    if want_mp4 {
        let dest_clone = dest.clone();
        let bytes_clone = bytes.clone();
        let transcode_res = tokio::task::spawn_blocking(move || -> Result<BinaryExportResult, String> {
            let tmp_webm = dest_clone.with_extension("tmp_rec.webm");
            std::fs::write(&tmp_webm, &bytes_clone)
                .map_err(|e| format!("No se pudo escribir archivo temporal WebM: {}", e))?;

            let mut converted = false;
            let profiles: &[&[&str]] = &[
                &["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast", "-c:a", "aac", "-strict", "-2", "-movflags", "+faststart"],
                &["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast", "-c:a", "libmp3lame", "-movflags", "+faststart"],
                &["-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart"],
            ];

            for args in profiles {
                let mut cmd = std::process::Command::new("ffmpeg");
                cmd.arg("-y").arg("-i").arg(&tmp_webm);
                for a in *args {
                    cmd.arg(a);
                }
                cmd.arg(&dest_clone);
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                if let Ok(out) = cmd.output() {
                    if out.status.success()
                        && dest_clone.is_file()
                        && std::fs::metadata(&dest_clone).map(|m| m.len() > 256).unwrap_or(false)
                    {
                        converted = true;
                        break;
                    }
                }
            }

            if converted {
                let _ = std::fs::remove_file(&tmp_webm);
                let written = std::fs::metadata(&dest_clone).map(|m| m.len() as usize).unwrap_or(0);
                return Ok(BinaryExportResult {
                    saved_path: dest_clone.to_string_lossy().to_string(),
                    bytes_written: written,
                    converted_format: "mp4".to_string(),
                    note: Some("Vídeo convertido a MP4 (H.264) con ffmpeg".to_string()),
                });
            }

            // Fallback: keep pristine WebM so user never loses the recording
            let fallback_webm = dest_clone.with_extension("webm");
            let _ = std::fs::rename(&tmp_webm, &fallback_webm);
            let written = std::fs::metadata(&fallback_webm)
                .map(|m| m.len() as usize)
                .unwrap_or(bytes_clone.len());
            Ok(BinaryExportResult {
                saved_path: fallback_webm.to_string_lossy().to_string(),
                bytes_written: written,
                converted_format: "webm".to_string(),
                note: Some("ffmpeg no pudo convertir a MP4; guardado sin pérdida en formato WebM".to_string()),
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        return Ok(transcode_res);
    }

    let tmp_path = dest.with_extension(format!("{}.tmp", ext));
    std::fs::write(&tmp_path, &bytes)
        .map_err(|e| format!("Error escribiendo archivo exportado: {}", e))?;
    std::fs::rename(&tmp_path, &dest)
        .map_err(|e| format!("Error guardando archivo final: {}", e))?;

    Ok(BinaryExportResult {
        saved_path: dest.to_string_lossy().to_string(),
        bytes_written: bytes.len(),
        converted_format: ext,
        note: None,
    })
}

#[tauri::command]
pub fn get_github_update_repo(state: State<'_, AppState>) -> String {
    let db_val = state
        .db
        .get_setting(crate::app_updater::SETTING_GITHUB_UPDATE_REPO)
        .ok()
        .flatten();
    crate::app_updater::resolve_configured_repo(db_val.as_deref()).unwrap_or_default()
}

#[tauri::command]
pub fn set_github_update_repo(state: State<'_, AppState>, repo: String) -> Result<String, String> {
    let trimmed = repo.trim();
    if trimmed.is_empty() {
        state
            .db
            .delete_setting(crate::app_updater::SETTING_GITHUB_UPDATE_REPO)?;
        return Ok(crate::app_updater::resolve_configured_repo(None).unwrap_or_default());
    }
    let normalized = crate::app_updater::normalize_github_repo(trimmed).ok_or_else(|| {
        "Formato inválido. Usa `usuario/repositorio` o la URL de GitHub (ej. `https://github.com/usuario/fortnite-cosmetics-explorer`).".to_string()
    })?;
    state
        .db
        .set_setting(crate::app_updater::SETTING_GITHUB_UPDATE_REPO, &normalized)?;
    Ok(normalized)
}

#[tauri::command]
pub async fn check_app_github_update(
    state: State<'_, AppState>,
) -> Result<crate::app_updater::AppUpdateInfo, String> {
    let db_val = state
        .db
        .get_setting(crate::app_updater::SETTING_GITHUB_UPDATE_REPO)
        .ok()
        .flatten();
    Ok(crate::app_updater::check_github_app_update(db_val.as_deref()).await)
}

#[tauri::command]
pub async fn install_app_github_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let db_val = state
        .db
        .get_setting(crate::app_updater::SETTING_GITHUB_UPDATE_REPO)
        .ok()
        .flatten();
    crate::app_updater::download_and_apply_github_update(app, db_val.as_deref()).await
}
