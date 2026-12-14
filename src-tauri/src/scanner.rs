use crate::api_client;
use crate::database::Database;
use crate::epic_detector::{detect_fortnite_full, open_readonly_shared};
use crate::models::{LocalAsset3D, ScanProgressEvent, ScanResult};
use chrono::Utc;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

/// Calcula una huella rápida y segura de solo lectura (sin bloquear ni descifrar archivos).
/// Para archivos > 128 KB lee únicamente los primeros 64 KB + últimos 64 KB + tamaño total.
fn compute_quick_hash(path: &Path, size_bytes: u64) -> Result<String, String> {
    let mut file = open_readonly_shared(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    hasher.update(size_bytes.to_le_bytes());

    let mut buf = vec![0u8; 65536];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    hasher.update(&buf[..n]);

    if size_bytes > 131_072 {
        file.seek(SeekFrom::End(-65536))
            .map_err(|e| e.to_string())?;
        let n2 = file.read(&mut buf).map_err(|e| e.to_string())?;
        hasher.update(&buf[..n2]);
    }

    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{:02x}", b)).collect())
}

fn classify_file_kind(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "pak" | "utoc" | "ucas" | "sig" | "uondemandtoc" | "umeta" => "protected_native_archive",
        "glb" | "gltf" | "fbx" => "model_3d",
        "item" | "manifest" | "mancpn" | "jsonl" => "manifest",
        _ => "other",
    }
}

fn infer_3d_asset_kind(path: &Path) -> &'static str {
    let lower = path.to_string_lossy().to_lowercase();
    if lower.contains("emote")
        || lower.contains("dance")
        || lower.contains("baile")
        || lower.contains("anim")
        || lower.contains("eid_")
    {
        "emote_animation"
    } else if lower.contains("pickaxe")
        || lower.contains("backpack")
        || lower.contains("glider")
        || lower.contains("prop")
        || lower.contains("pico")
        || lower.contains("mochila")
    {
        "prop_model"
    } else {
        "skin_model"
    }
}

struct DirDiffSummary {
    files_total: usize,
    files_added: usize,
    files_modified: usize,
    files_removed: usize,
    files_unchanged: usize,
    protected_archives: usize,
    local_3d_assets: Vec<LocalAsset3D>,
    cancelled: bool,
}

fn scan_directory_incremental(
    root: &Path,
    source_tag: &str,
    scan_id: &str,
    db: &Database,
    cancel_flag: &Arc<AtomicBool>,
    only_3d_models: bool,
    mut on_progress: impl FnMut(usize, usize, usize, usize, usize),
) -> Result<DirDiffSummary, String> {
    let previous = db.load_indexed_files(source_tag)?;
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut upserts: Vec<(String, u64, i64, String, String)> = Vec::new();
    let mut local_3d_assets: Vec<LocalAsset3D> = Vec::new();

    // Recolección previa de rutas (solo lectura, ignora errores de permisos)
    let mut candidates: Vec<PathBuf> = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_depth(8)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if cancel_flag.load(Ordering::Relaxed) {
            return Ok(DirDiffSummary {
                files_total: candidates.len(),
                files_added: 0,
                files_modified: 0,
                files_removed: 0,
                files_unchanged: 0,
                protected_archives: 0,
                local_3d_assets: vec![],
                cancelled: true,
            });
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let kind = classify_file_kind(p);
        if only_3d_models && kind != "model_3d" {
            continue;
        }
        // Para la carpeta de Fortnite indexamos archivos relevantes (paquetes, manifiestos y modelos estándar)
        // para mantener el índice veloz, ligero y sin bloquear el juego.
        if !only_3d_models && kind == "other" {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !matches!(ext.as_str(), "ini" | "json" | "uproject" | "exe" | "version") {
                continue;
            }
        }
        candidates.push(p.to_path_buf());
    }

    let files_total = candidates.len();
    let mut files_added = 0usize;
    let mut files_modified = 0usize;
    let mut files_unchanged = 0usize;
    let mut protected_archives = 0usize;

    for (idx, file_path) in candidates.iter().enumerate() {
        if cancel_flag.load(Ordering::Relaxed) {
            return Ok(DirDiffSummary {
                files_total,
                files_added,
                files_modified,
                files_removed: 0,
                files_unchanged,
                protected_archives,
                local_3d_assets,
                cancelled: true,
            });
        }

        let rel = file_path
            .strip_prefix(root)
            .unwrap_or(file_path)
            .to_string_lossy()
            .replace('\\', "/");
        seen_paths.insert(rel.clone());

        let meta = match std::fs::metadata(file_path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let size = meta.len();
        let mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let kind = classify_file_kind(file_path).to_string();
        if kind == "protected_native_archive" {
            protected_archives += 1;
        }

        // Clave del escaneo incremental: NO reprocesar archivos sin cambios (mismo tamaño y mtime)
        let unchanged = match previous.get(&rel) {
            Some((prev_size, prev_mtime, _prev_hash, prev_kind)) => {
                *prev_size == size && *prev_mtime == mtime_secs && prev_kind == &kind
            }
            None => false,
        };

        if unchanged {
            files_unchanged += 1;
        } else {
            // Archivo nuevo o modificado: calcular quick_hash sin bloquear ni descifrar
            let quick_hash = compute_quick_hash(file_path, size).unwrap_or_default();
            if previous.contains_key(&rel) {
                files_modified += 1;
            } else {
                files_added += 1;
            }
            upserts.push((rel.clone(), size, mtime_secs, quick_hash, kind.clone()));
        }

        // Registrar archivos 3D autorizados (.glb, .gltf, .fbx)
        if kind == "model_3d" {
            let file_name = file_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("modelo")
                .to_string();
            let stem = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Modelo 3D");
            let format = file_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("glb")
                .to_lowercase();
            let linked_cosmetic_id = db.try_match_cosmetic_id_by_filename(stem).unwrap_or(None);

            let asset_hash = compute_quick_hash(file_path, size).unwrap_or_default();
            local_3d_assets.push(LocalAsset3D {
                id: uuid::Uuid::new_v4().to_string(),
                file_path: file_path.to_string_lossy().to_string(),
                file_name,
                format,
                asset_kind: infer_3d_asset_kind(file_path).to_string(),
                linked_cosmetic_id,
                linked_cosmetic_name: None,
                display_name: stem.replace(['_', '-'], " "),
                file_size: size,
                file_hash: asset_hash,
                skeleton_profile: "Pendiente de inspección".to_string(),
                textures: vec![],
                resource_source: "imported_user".to_string(),
                quality_tier: "external_verified_license".to_string(),
                provider_name: "Biblioteca local del usuario".to_string(),
                author_name: "Usuario / Proveedor local".to_string(),
                license_name: "Autorizado localmente".to_string(),
                license_url: None,
                source_page_url: None,
                compatibility_score: 0,
                validation_status: "pending".to_string(),
                validation_message: "Pendiente de validación".to_string(),
                animation_clips_count: 0,
                mesh_count: 0,
                clip_name: None,
                added_at: Utc::now().to_rfc3339(),
            });
        }

        if idx % 20 == 0 || idx + 1 == files_total {
            on_progress(
                files_total,
                idx + 1,
                files_unchanged,
                files_added,
                files_modified,
            );
        }
    }

    let removed_paths: Vec<String> = previous
        .keys()
        .filter(|k| !seen_paths.contains(*k))
        .cloned()
        .collect();
    let files_removed = removed_paths.len();

    db.apply_indexed_file_changes(source_tag, scan_id, &upserts, &removed_paths)?;
    for asset in &local_3d_assets {
        let _ = db.upsert_local_asset(asset);
    }

    Ok(DirDiffSummary {
        files_total,
        files_added,
        files_modified,
        files_removed,
        files_unchanged,
        protected_archives,
        local_3d_assets,
        cancelled: false,
    })
}

fn emit_progress(app: &AppHandle, evt: ScanProgressEvent) {
    let _ = app.emit("scan-progress", evt);
}

/// Ejecuta el flujo inteligente completo de 7 pasos:
/// 1. Detecta instalación y versión de Fortnite.
/// 2. Comprueba qué archivos han cambiado (incremental, sin reprocesar los sin cambios).
/// 3. Actualiza el índice local en SQLite y biblioteca 3D autorizada.
/// 4. Sincroniza el catálogo de cosméticos desde Fortnite-API (si no está en modo offline).
/// 5. Enlaza nombres reales y alias (ES + EN).
/// 6. Actualiza las categorías y las 9 series fiables.
/// 7. Emite evento de finalización / notificación de biblioteca actualizada.
pub async fn run_smart_scan(
    app: AppHandle,
    db: Arc<Database>,
    cancel_flag: Arc<AtomicBool>,
    scan_running: Arc<AtomicBool>,
    trigger_type: String,
    sync_api: bool,
) -> Result<ScanResult, String> {
    if scan_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Ya hay un escaneo en curso. Puedes detenerlo desde el botón Detener escaneo.".to_string());
    }
    cancel_flag.store(false, Ordering::SeqCst);

    let result = run_smart_scan_inner(
        &app,
        &db,
        &cancel_flag,
        trigger_type,
        sync_api,
    )
    .await;

    scan_running.store(false, Ordering::SeqCst);
    result
}

async fn run_smart_scan_inner(
    app: &AppHandle,
    db: &Arc<Database>,
    cancel_flag: &Arc<AtomicBool>,
    trigger_type: String,
    sync_api: bool,
) -> Result<ScanResult, String> {
    let scan_id = uuid::Uuid::new_v4().to_string();
    let started_at = Utc::now().to_rfc3339();
    let timer = Instant::now();
    let settings = db.get_settings()?;

    let version_before = settings.last_detected_version.clone();
    let api_build_before = settings.last_api_build.clone();

    // PASO 1: Detectar versión de Fortnite
    emit_progress(
        app,
        ScanProgressEvent {
            scan_id: scan_id.clone(),
            step_index: 1,
            step_total: 7,
            stage: "Detectando instalación y versión de Fortnite".to_string(),
            message: "Leyendo installations.jsonl (Epic Games Launcher v2) y manifiestos en modo solo lectura..."
                .to_string(),
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 8.0,
            running: true,
        },
    );

    let remembered = db.get_remembered_installation().ok().flatten();
    let install = detect_fortnite_full(settings.manual_fortnite_path.as_deref(), remembered.as_ref());
    let version_after = if install.detected {
        Some(install.app_version.clone())
    } else {
        None
    };

    if cancel_flag.load(Ordering::Relaxed) {
        return finish_cancelled(
            app,
            db,
            scan_id,
            trigger_type,
            started_at,
            timer,
            version_before,
            version_after,
            api_build_before,
        );
    }

    // PASO 2 y 3: Comprobar archivos cambiados y actualizar índice local
    let mut files_total = 0usize;
    let mut files_added = 0usize;
    let mut files_modified = 0usize;
    let mut files_removed = 0usize;
    let mut files_unchanged = 0usize;
    let mut protected_archives_count = 0usize;
    let mut local_3d_discovered = 0usize;

    emit_progress(
        app,
        ScanProgressEvent {
            scan_id: scan_id.clone(),
            step_index: 2,
            step_total: 7,
            stage: "Comprobando archivos modificados".to_string(),
            message: if install.detected {
                format!(
                    "Analizando cambios en {} sin reprocesar archivos intactos...",
                    install.install_location
                )
            } else {
                "Sin instalación local de Fortnite detectada; comprobando biblioteca 3D autorizada..."
                    .to_string()
            },
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 20.0,
            running: true,
        },
    );

    if install.detected && !install.install_location.is_empty() {
        let root_path = PathBuf::from(&install.install_location);
        if root_path.is_dir() {
            let db_clone = Arc::clone(db);
            let cancel_clone = Arc::clone(cancel_flag);
            let app_clone = app.clone();
            let scan_id_clone = scan_id.clone();

            let diff = tokio::task::spawn_blocking(move || {
                scan_directory_incremental(
                    &root_path,
                    "fortnite_install",
                    &scan_id_clone,
                    &db_clone,
                    &cancel_clone,
                    false,
                    |total, proc_cnt, unch, add, modif| {
                        let pct = if total > 0 {
                            20.0 + (proc_cnt as f32 / total as f32) * 20.0
                        } else {
                            35.0
                        };
                        emit_progress(
                            &app_clone,
                            ScanProgressEvent {
                                scan_id: scan_id_clone.clone(),
                                step_index: 2,
                                step_total: 7,
                                stage: "Comprobando archivos modificados".to_string(),
                                message: format!(
                                    "Procesados {}/{} archivos ({} sin cambios omitidos)",
                                    proc_cnt, total, unch
                                ),
                                files_total: total,
                                files_processed: proc_cnt,
                                files_unchanged: unch,
                                files_added: add,
                                files_modified: modif,
                                files_removed: 0,
                                percent: pct,
                                running: true,
                            },
                        );
                    },
                )
            })
            .await
            .map_err(|e| format!("Error en hilo de escaneo: {e}"))??;

            if diff.cancelled {
                return finish_cancelled(
                    app,
                    db,
                    scan_id,
                    trigger_type,
                    started_at,
                    timer,
                    version_before,
                    version_after,
                    api_build_before,
                );
            }

            files_total += diff.files_total;
            files_added += diff.files_added;
            files_modified += diff.files_modified;
            files_removed += diff.files_removed;
            files_unchanged += diff.files_unchanged;
            protected_archives_count += diff.protected_archives;
            local_3d_discovered += diff.local_3d_assets.len();
        }
    }

    // Escanear también la carpeta de biblioteca 3D autorizada (.glb/.gltf/.fbx) si está configurada
    emit_progress(
        app,
        ScanProgressEvent {
            scan_id: scan_id.clone(),
            step_index: 3,
            step_total: 7,
            stage: "Actualizando índice local y biblioteca 3D".to_string(),
            message: "Indexando modelos 3D estándar (.glb, .gltf, .fbx) autorizados...".to_string(),
            files_total,
            files_processed: files_total,
            files_unchanged,
            files_added,
            files_modified,
            files_removed,
            percent: 45.0,
            running: true,
        },
    );

    if let Some(ref folder_3d) = settings.authorized_3d_folder {
        let p3d = PathBuf::from(folder_3d);
        if p3d.is_dir() {
            let db_clone = Arc::clone(db);
            let cancel_clone = Arc::clone(cancel_flag);
            let scan_id_clone = scan_id.clone();

            let diff3d = tokio::task::spawn_blocking(move || {
                scan_directory_incremental(
                    &p3d,
                    "authorized_3d_library",
                    &scan_id_clone,
                    &db_clone,
                    &cancel_clone,
                    true,
                    |_, _, _, _, _| {},
                )
            })
            .await
            .map_err(|e| format!("Error escaneando carpeta 3D: {e}"))??;

            if diff3d.cancelled {
                return finish_cancelled(
                    app,
                    db,
                    scan_id,
                    trigger_type,
                    started_at,
                    timer,
                    version_before,
                    version_after,
                    api_build_before,
                );
            }

            files_total += diff3d.files_total;
            files_added += diff3d.files_added;
            files_modified += diff3d.files_modified;
            files_removed += diff3d.files_removed;
            files_unchanged += diff3d.files_unchanged;
            local_3d_discovered += diff3d.local_3d_assets.len();
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return finish_cancelled(
            app,
            db,
            scan_id,
            trigger_type,
            started_at,
            timer,
            version_before,
            version_after,
            api_build_before,
        );
    }

    // PASOS 4, 5 y 6: Sincronizar catálogo Fortnite-API, nombres reales y series
    let mut cosmetics_synced = 0usize;
    let new_cosmetics_detected = 0usize;
    let mut api_synced = false;
    let api_build_after = api_build_before.clone();
    let mut api_warning: Option<String> = None;

    if sync_api && !settings.offline_mode {
        let has_game_inventory = db.count_game_inventory_cosmetics().unwrap_or(0) > 0;
        if has_game_inventory {
            emit_progress(
                app,
                ScanProgressEvent {
                    scan_id: scan_id.clone(),
                    step_index: 4,
                    step_total: 7,
                    stage: "Enriqueciendo metadatos externos (Fortnite-API)".to_string(),
                    message: "Completando nombres mostrados, temporadas e iconos sobre el inventario del juego..."
                        .to_string(),
                    files_total,
                    files_processed: files_total,
                    files_unchanged,
                    files_added,
                    files_modified,
                    files_removed,
                    percent: 60.0,
                    running: true,
                },
            );

            let env_cfg = crate::pipeline::env_config::PipelineEnvConfig::from_env();
            match api_client::fetch_external_metadata_enrichment(
                env_cfg.api_key.as_deref(),
                env_cfg.http_timeout(),
            )
            .await
            {
                Ok(enrichments) => {
                    let db_clone = Arc::clone(db);
                    let enriched = tokio::task::spawn_blocking(move || {
                        db_clone.apply_external_metadata_enrichment(&enrichments)
                    })
                    .await
                    .map_err(|e| e.to_string())??;
                    cosmetics_synced = enriched;
                    api_synced = true;
                    let _ = db.set_setting("last_api_sync_at", &Utc::now().to_rfc3339());
                }
                Err(err) => {
                    api_warning = Some(format!(
                        "External metadata enrichment unavailable (game inventory preserved): {}",
                        err
                    ));
                }
            }
        } else {
            api_warning = Some(
                "Game pak inventory not yet enumerated; web API will not be used as inventory source."
                    .to_string(),
            );
        }
    }

    // Guardar marca temporal del último escaneo e instalación detectada en SQLite
    let finished_at = Utc::now().to_rfc3339();
    let _ = db.set_setting("last_scan_at", &finished_at);
    if install.detected {
        let _ = db.save_detected_installation(&install);
    } else if let Some(ref v) = version_after {
        let _ = db.set_setting("last_detected_version", v);
    }

    let version_changed = version_before != version_after && version_after.is_some()
        || (api_build_before != api_build_after && api_build_after.is_some());

    let summary = if api_synced {
        format!(
            "Biblioteca actualizada: {} cosméticos sincronizados ({} nuevos), {} archivos revisados ({} sin cambios omitidos, {} nuevos/modificados).",
            cosmetics_synced,
            new_cosmetics_detected,
            files_total,
            files_unchanged,
            files_added + files_modified
        )
    } else if let Some(ref warn) = api_warning {
        warn.clone()
    } else {
        format!(
            "Escaneo local completado: {} archivos revisados ({} sin cambios omitidos, {} nuevos/modificados, {} modelos 3D autorizados).",
            files_total,
            files_unchanged,
            files_added + files_modified,
            local_3d_discovered
        )
    };

    let scan_result = ScanResult {
        scan_id: scan_id.clone(),
        status: "completed".to_string(),
        trigger_type,
        started_at,
        finished_at,
        duration_ms: timer.elapsed().as_millis() as u64,
        fortnite_version_before: version_before,
        fortnite_version_after: version_after,
        api_build_before,
        api_build_after,
        version_changed,
        files_total,
        files_added,
        files_modified,
        files_removed,
        files_unchanged,
        protected_archives_count,
        local_3d_discovered,
        cosmetics_synced,
        new_cosmetics_detected,
        api_synced,
        summary: summary.clone(),
        error_message: api_warning,
    };

    let _ = db.insert_scan_history(&scan_result);

    // PASO 7: Notificación final
    emit_progress(
        app,
        ScanProgressEvent {
            scan_id,
            step_index: 7,
            step_total: 7,
            stage: "Biblioteca actualizada".to_string(),
            message: summary,
            files_total,
            files_processed: files_total,
            files_unchanged,
            files_added,
            files_modified,
            files_removed,
            percent: 100.0,
            running: false,
        },
    );
    let _ = app.emit("scan-finished", &scan_result);

    Ok(scan_result)
}

#[allow(clippy::too_many_arguments)]
fn finish_cancelled(
    app: &AppHandle,
    db: &Database,
    scan_id: String,
    trigger_type: String,
    started_at: String,
    timer: Instant,
    version_before: Option<String>,
    version_after: Option<String>,
    api_build_before: Option<String>,
) -> Result<ScanResult, String> {
    let finished_at = Utc::now().to_rfc3339();
    let res = ScanResult {
        scan_id: scan_id.clone(),
        status: "cancelled".to_string(),
        trigger_type,
        started_at,
        finished_at,
        duration_ms: timer.elapsed().as_millis() as u64,
        fortnite_version_before: version_before,
        fortnite_version_after: version_after,
        api_build_before: api_build_before.clone(),
        api_build_after: api_build_before,
        version_changed: false,
        files_total: 0,
        files_added: 0,
        files_modified: 0,
        files_removed: 0,
        files_unchanged: 0,
        protected_archives_count: 0,
        local_3d_discovered: 0,
        cosmetics_synced: 0,
        new_cosmetics_detected: 0,
        api_synced: false,
        summary: "Escaneo detenido por el usuario de forma segura.".to_string(),
        error_message: None,
    };
    let _ = db.insert_scan_history(&res);
    emit_progress(
        app,
        ScanProgressEvent {
            scan_id,
            step_index: 7,
            step_total: 7,
            stage: "Escaneo detenido".to_string(),
            message: res.summary.clone(),
            files_total: 0,
            files_processed: 0,
            files_unchanged: 0,
            files_added: 0,
            files_modified: 0,
            files_removed: 0,
            percent: 0.0,
            running: false,
        },
    );
    let _ = app.emit("scan-finished", &res);
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_incremental_scanner_skips_unchanged_and_detects_changes() {
        let db = Database::open_in_memory().unwrap();
        let temp_dir = std::env::temp_dir().join(format!("fce_scan_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let pak_file = temp_dir.join("pakchunk0-WindowsClient.pak");
        let glb_file = temp_dir.join("SpiderMan.glb");
        std::fs::write(&pak_file, b"protected-mock-header-bytes").unwrap();
        std::fs::write(&glb_file, b"glTF-mock-bytes").unwrap();

        let cancel = Arc::new(AtomicBool::new(false));

        // 1st scan: 2 files added
        let first = scan_directory_incremental(
            &temp_dir,
            "fortnite_install",
            "scan-1",
            &db,
            &cancel,
            false,
            |_, _, _, _, _| {},
        )
        .unwrap();
        assert_eq!(first.files_added, 2);
        assert_eq!(first.files_unchanged, 0);
        assert_eq!(first.protected_archives, 1);
        assert_eq!(first.local_3d_assets.len(), 1);

        // 2nd scan without changes: 2 files unchanged, 0 reprocessed!
        let second = scan_directory_incremental(
            &temp_dir,
            "fortnite_install",
            "scan-2",
            &db,
            &cancel,
            false,
            |_, _, _, _, _| {},
        )
        .unwrap();
        assert_eq!(second.files_added, 0);
        assert_eq!(second.files_modified, 0);
        assert_eq!(second.files_unchanged, 2);

        // 3rd scan after adding a new file and deleting one
        let new_fbx = temp_dir.join("Emote_Dance.fbx");
        std::fs::write(&new_fbx, b"Kaydara FBX Binary").unwrap();
        std::fs::remove_file(&glb_file).unwrap();

        let third = scan_directory_incremental(
            &temp_dir,
            "fortnite_install",
            "scan-3",
            &db,
            &cancel,
            false,
            |_, _, _, _, _| {},
        )
        .unwrap();
        assert_eq!(third.files_added, 1);
        assert_eq!(third.files_removed, 1);
        assert_eq!(third.files_unchanged, 1);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
