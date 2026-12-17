use crate::models::FortniteInstallation;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};

#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;

const FORTNITE_CATALOG_ITEM_ID: &str = "4fe75bbc5a674f4f9b356b5c90567da5";

/// Apertura estrictamente de solo lectura con compartición completa en Windows
/// (FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE = 0x7)
/// para NUNCA bloquear a Fortnite ni al Epic Games Launcher durante actualizaciones.
pub fn open_readonly_shared(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        opts.share_mode(0x0000_0007);
    }
    opts.open(path)
}

pub fn read_file_string_shared(path: &Path) -> std::io::Result<String> {
    let mut file = open_readonly_shared(path)?;
    let mut content = String::new();
    file.read_to_string(&mut content)?;
    Ok(content)
}

#[derive(Debug, Clone)]
pub struct EpicEnvironmentDiagnostics {
    pub launcher_detected: bool,
    pub launcher_path: Option<String>,
    pub installations_jsonl_detected: bool,
    pub installations_jsonl_path: Option<String>,
    pub registry_app_data_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RememberedInstallation {
    pub path: String,
    pub version: String,
    pub source: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EpicItemManifest {
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    app_name: String,
    #[serde(default)]
    main_game_app_name: String,
    #[serde(default)]
    app_version_string: String,
    #[serde(default)]
    install_location: String,
    #[serde(default)]
    catalog_namespace: Option<String>,
    #[serde(default)]
    catalog_item_id: Option<String>,
    #[serde(default)]
    install_size: Option<u64>,
    #[serde(default)]
    is_incomplete_install: Option<bool>,
}

/// Localiza el ejecutable de Epic Games Launcher (nuevo EGL v2 en %LOCALAPPDATA% y clásico en Program Files).
pub fn detect_epic_launcher_exe() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(&local_app_data)
                .join("Epic Games")
                .join("Launcher")
                .join("EpicGamesLauncher.exe"),
        );
    } else if let Some(local_dir) = dirs::data_local_dir() {
        candidates.push(
            local_dir
                .join("Epic Games")
                .join("Launcher")
                .join("EpicGamesLauncher.exe"),
        );
    }

    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        candidates.push(
            PathBuf::from(&pf86)
                .join("Epic Games")
                .join("Launcher")
                .join("Portal")
                .join("Binaries")
                .join("Win64")
                .join("EpicGamesLauncher.exe"),
        );
        candidates.push(
            PathBuf::from(&pf86)
                .join("Epic Games")
                .join("Launcher")
                .join("Portal")
                .join("Binaries")
                .join("Win32")
                .join("EpicGamesLauncher.exe"),
        );
    }

    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(
            PathBuf::from(&pf)
                .join("Epic Games")
                .join("Launcher")
                .join("Portal")
                .join("Binaries")
                .join("Win64")
                .join("EpicGamesLauncher.exe"),
        );
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// Prioridad 1: Consulta AppDataPath en el Registro de Windows si existe (nunca falla si no existe).
pub fn get_registry_app_data_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let reg_paths = [
            (
                HKEY_LOCAL_MACHINE,
                r"SOFTWARE\WOW6432Node\Epic Games\EpicGamesLauncher",
            ),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Epic Games\EpicGamesLauncher"),
            (HKEY_CURRENT_USER, r"SOFTWARE\Epic Games\EpicGamesLauncher"),
        ];

        for (root, subkey) in reg_paths {
            if let Ok(key) = RegKey::predef(root).open_subkey_with_flags(subkey, KEY_READ) {
                if let Ok(app_data_path) = key.get_value::<String, _>("AppDataPath") {
                    let trimmed = app_data_path.trim();
                    if !trimmed.is_empty() {
                        return Some(PathBuf::from(trimmed));
                    }
                }
            }
        }
    }
    None
}

/// Prioridad 2: Ruta alternativa en `%LOCALAPPDATA%\com.epicgames.eglv2` para el nuevo Epic Games Launcher v2.
pub fn get_localappdata_eglv2_dir() -> Option<PathBuf> {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        if !local_app_data.trim().is_empty() {
            return Some(PathBuf::from(local_app_data).join("com.epicgames.eglv2"));
        }
    }
    dirs::data_local_dir().map(|d| d.join("com.epicgames.eglv2"))
}

/// Recolecta diagnósticos reales del entorno Epic Games en Windows (solo lectura).
pub fn collect_epic_diagnostics() -> EpicEnvironmentDiagnostics {
    let launcher = detect_epic_launcher_exe();
    let reg_path = get_registry_app_data_path();

    let mut jsonl_candidate: Option<PathBuf> = None;
    if let Some(ref reg) = reg_path {
        let p = reg.join("installations.jsonl");
        if p.is_file() {
            jsonl_candidate = Some(p);
        }
    }
    if jsonl_candidate.is_none() {
        if let Some(eglv2_dir) = get_localappdata_eglv2_dir() {
            let p = eglv2_dir.join("installations.jsonl");
            if p.is_file() {
                jsonl_candidate = Some(p);
            }
        }
    }

    EpicEnvironmentDiagnostics {
        launcher_detected: launcher.is_some(),
        launcher_path: launcher.map(|p| p.to_string_lossy().to_string()),
        installations_jsonl_detected: jsonl_candidate.is_some(),
        installations_jsonl_path: jsonl_candidate.map(|p| p.to_string_lossy().to_string()),
        registry_app_data_path: reg_path.map(|p| p.to_string_lossy().to_string()),
    }
}

/// Directorios de manifiestos `.item` del Epic Games Launcher clásico (compatibilidad retroactiva).
pub fn get_legacy_epic_manifest_directories(registry_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs_found: Vec<PathBuf> = Vec::new();

    if let Some(reg) = registry_app_data {
        let manifests = reg.join("Manifests");
        if !dirs_found.contains(&manifests) {
            dirs_found.push(manifests);
        }
    }

    if let Ok(program_data) = std::env::var("ProgramData") {
        let p = PathBuf::from(program_data)
            .join("Epic")
            .join("EpicGamesLauncher")
            .join("Data")
            .join("Manifests");
        if !dirs_found.contains(&p) {
            dirs_found.push(p);
        }
    }

    let default_pd = PathBuf::from(r"C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests");
    if !dirs_found.contains(&default_pd) {
        dirs_found.push(default_pd);
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data)
            .join("EpicGamesLauncher")
            .join("Saved")
            .join("Data")
            .join("Manifests");
        if !dirs_found.contains(&p) {
            dirs_found.push(p);
        }
    }

    dirs_found
}

#[derive(Debug, Clone)]
struct ParsedEglV2Entry {
    installation_id: String,
    complete: bool,
    dir: String,
    artifact_id: String,
    namespace: Option<String>,
    item_id: Option<String>,
    version: Option<String>,
    pending_version: Option<String>,
    written_at: Option<String>,
    line_index: usize,
}

/// Interpreta `installations.jsonl` del nuevo Epic Games Launcher v2 (solo lectura).
/// - Ignora la línea de cabecera (`{"version":1,"writtenAt":"...","entries":N}`).
/// - Soporta múltiples líneas por `installationId` (log append-only) eligiendo el estado más reciente.
/// - Busca instalaciones completas (`complete == true`) cuyo `artifactId` sea `"Fortnite"`.
/// - Valida que existe `dir` y `dir\FortniteGame\Content\Paks`.
/// - Extrae la versión desde el campo `version`.
pub fn detect_fortnite_from_installations_jsonl(
    jsonl_path: &Path,
    source_tag: &str,
    diag: &EpicEnvironmentDiagnostics,
) -> Option<FortniteInstallation> {
    if !jsonl_path.is_file() {
        return None;
    }

    let content = read_file_string_shared(jsonl_path).ok()?;
    let clean_content = content.trim_start_matches('\u{feff}');

    // Mapas por installationId para rastrear último estado y último estado completo
    let mut latest_by_id: HashMap<String, ParsedEglV2Entry> = HashMap::new();
    let mut latest_complete_by_id: HashMap<String, ParsedEglV2Entry> = HashMap::new();

    for (line_idx, raw_line) in clean_content.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let val: serde_json::Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue, // Ignorar líneas parciales o corruptas con seguridad
        };

        let obj = match val.as_object() {
            Some(o) => o,
            None => continue,
        };

        // Ignorar línea de cabecera (no tiene artifactId ni dir)
        let artifact_id = match obj.get("artifactId").and_then(|v| v.as_str()) {
            Some(a) if !a.trim().is_empty() => a.trim().to_string(),
            _ => continue,
        };

        let dir = match obj.get("dir").and_then(|v| v.as_str()) {
            Some(d) if !d.trim().is_empty() => d.trim().to_string(),
            _ => continue,
        };

        let item_id = obj
            .get("itemId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        // Identificar Fortnite mediante artifactId == "Fortnite" (o fallback por itemId oficial)
        let is_fortnite = artifact_id.eq_ignore_ascii_case("Fortnite")
            || item_id
                .as_deref()
                .map(|id| id.eq_ignore_ascii_case(FORTNITE_CATALOG_ITEM_ID))
                .unwrap_or(false);
        if !is_fortnite {
            continue;
        }

        // Si un registro indica eliminación/desinstalación explícita, retirar de candidatos
        let removed = obj
            .get("removed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || obj
                .get("deleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

        let installation_id = obj
            .get("installationId")
            .and_then(|v| v.as_str())
            .unwrap_or(&dir)
            .to_string();

        if removed {
            latest_by_id.remove(&installation_id);
            latest_complete_by_id.remove(&installation_id);
            continue;
        }

        let complete = obj
            .get("complete")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let version = obj
            .get("version")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let pending_version = obj
            .get("pendingVersion")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let namespace = obj
            .get("namespace")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let written_at = obj
            .get("writtenAt")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let parsed = ParsedEglV2Entry {
            installation_id: installation_id.clone(),
            complete,
            dir,
            artifact_id,
            namespace,
            item_id,
            version,
            pending_version,
            written_at,
            line_index: line_idx,
        };

        latest_by_id.insert(installation_id.clone(), parsed.clone());
        if complete {
            latest_complete_by_id.insert(installation_id, parsed);
        }
    }

    // Ordenar candidatas completas por fecha writtenAt / índice de línea descendente
    let mut complete_candidates: Vec<ParsedEglV2Entry> =
        latest_complete_by_id.into_values().collect();
    complete_candidates.sort_by(|a, b| {
        b.written_at
            .cmp(&a.written_at)
            .then_with(|| b.line_index.cmp(&a.line_index))
    });

    // Seleccionar primero una instalación completa cuya carpeta y `FortniteGame\Content\Paks` existan
    let chosen = complete_candidates
        .iter()
        .find(|entry| {
            let paks = PathBuf::from(&entry.dir)
                .join("FortniteGame")
                .join("Content")
                .join("Paks");
            paks.is_dir()
        })
        .cloned()
        .or_else(|| {
            complete_candidates
                .into_iter()
                .find(|entry| PathBuf::from(&entry.dir).is_dir())
        })?;

    let install_path = PathBuf::from(&chosen.dir);
    let paks_dir = install_path
        .join("FortniteGame")
        .join("Content")
        .join("Paks");
    let paks_dir_exists = paks_dir.is_dir();

    // Comprobar si el estado más reciente para el mismo installationId está en proceso de actualización
    let latest_state = latest_by_id.get(&chosen.installation_id);
    let update_in_progress_note = latest_state.and_then(|st| {
        if !st.complete {
            st.pending_version.as_ref().map(|pv| {
                format!(
                    "Actualización en curso en Epic Games Launcher hacia {}. Se mantiene acceso seguro de solo lectura.",
                    pv
                )
            })
        } else {
            None
        }
    });

    let manifest_modified_at = chosen.written_at.clone().or_else(|| {
        fs::metadata(jsonl_path)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .map(|st| DateTime::<Utc>::from(st).to_rfc3339())
    });

    let resolved_version = chosen
        .version
        .clone()
        .or_else(|| chosen.pending_version.clone())
        .unwrap_or_else(|| "Versión desconocida".to_string());

    let method_label = if source_tag == "registry_eglv2" {
        "Epic Games Launcher v2 (Registro + installations.jsonl)".to_string()
    } else {
        "Epic Games Launcher v2 (LOCALAPPDATA\\com.epicgames.eglv2\\installations.jsonl)".to_string()
    };

    let note = update_in_progress_note.or_else(|| {
        if paks_dir_exists {
            Some(
                "Instalación completa detectada automáticamente en Epic Games Launcher v2 (estructura FortniteGame\\Content\\Paks validada en modo solo lectura)."
                    .to_string(),
            )
        } else {
            Some(
                "Instalación detectada en installations.jsonl, pero no se encontró la subcarpeta FortniteGame\\Content\\Paks."
                    .to_string(),
            )
        }
    });

    Some(FortniteInstallation {
        detected: true,
        source: source_tag.to_string(),
        detection_method_label: method_label,
        display_name: "Fortnite".to_string(),
        app_name: chosen.artifact_id,
        app_version: resolved_version,
        install_location: chosen.dir,
        installation_id: Some(chosen.installation_id),
        manifest_path: Some(jsonl_path.to_string_lossy().to_string()),
        catalog_namespace: chosen.namespace.or_else(|| Some("fn".to_string())),
        catalog_item_id: chosen
            .item_id
            .or_else(|| Some(FORTNITE_CATALOG_ITEM_ID.to_string())),
        install_size_bytes: None,
        paks_dir_exists,
        paks_dir_path: if paks_dir_exists {
            Some(paks_dir.to_string_lossy().to_string())
        } else {
            None
        },
        manifest_modified_at,
        detected_at: Utc::now().to_rfc3339(),
        read_only_verified: true,
        is_complete_install: chosen.complete,
        launcher_detected: diag.launcher_detected,
        launcher_path: diag.launcher_path.clone(),
        installations_jsonl_detected: true,
        installations_jsonl_path: Some(jsonl_path.to_string_lossy().to_string()),
        registry_app_data_path: diag.registry_app_data_path.clone(),
        note,
    })
}

fn is_fortnite_manifest(m: &EpicItemManifest) -> bool {
    if m.app_name.eq_ignore_ascii_case("Fortnite") {
        return true;
    }
    if m.main_game_app_name.eq_ignore_ascii_case("Fortnite")
        && m.display_name.to_lowercase().contains("fortnite")
    {
        return true;
    }
    if let Some(ref cid) = m.catalog_item_id {
        if cid.eq_ignore_ascii_case(FORTNITE_CATALOG_ITEM_ID) {
            return true;
        }
    }
    false
}

/// Busca Fortnite en los directorios de manifiestos `.item` del Epic Games Launcher clásico.
pub fn detect_fortnite_in_manifest_dirs(
    dirs: &[PathBuf],
    diag: &EpicEnvironmentDiagnostics,
) -> Option<FortniteInstallation> {
    let now = Utc::now().to_rfc3339();

    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        let entries = match fs::read_dir(dir) {
            Ok(e) => e,
            Err(_) => continue,
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("item") {
                continue;
            }
            let content = match read_file_string_shared(&path) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let clean = content.trim_start_matches('\u{feff}');
            let manifest: EpicItemManifest = match serde_json::from_str(clean) {
                Ok(m) => m,
                Err(_) => continue,
            };

            if is_fortnite_manifest(&manifest) {
                let install_path = PathBuf::from(&manifest.install_location);
                let paks_dir = install_path
                    .join("FortniteGame")
                    .join("Content")
                    .join("Paks");
                let paks_dir_exists = paks_dir.is_dir();
                let manifest_modified_at = fs::metadata(&path)
                    .ok()
                    .and_then(|meta| meta.modified().ok())
                    .map(|st| DateTime::<Utc>::from(st).to_rfc3339());
                let is_complete = !manifest.is_incomplete_install.unwrap_or(false);

                let note = if !is_complete {
                    Some(
                        "Epic Games Launcher indica que la instalación o actualización está en curso."
                            .to_string(),
                    )
                } else if !install_path.exists() {
                    Some(
                        "Manifiesto .item encontrado, pero la carpeta de instalación no es accesible actualmente."
                            .to_string(),
                    )
                } else {
                    Some(
                        "Instalación detectada automáticamente mediante manifiesto .item del Epic Games Launcher clásico."
                            .to_string(),
                    )
                };

                return Some(FortniteInstallation {
                    detected: true,
                    source: "epic_manifest".to_string(),
                    detection_method_label: "Epic Games Launcher clásico (manifiesto .item)"
                        .to_string(),
                    display_name: if manifest.display_name.is_empty() {
                        "Fortnite".to_string()
                    } else {
                        manifest.display_name
                    },
                    app_name: if manifest.app_name.is_empty() {
                        "Fortnite".to_string()
                    } else {
                        manifest.app_name
                    },
                    app_version: if manifest.app_version_string.is_empty() {
                        "Versión desconocida".to_string()
                    } else {
                        manifest.app_version_string
                    },
                    install_location: manifest.install_location,
                    installation_id: None,
                    manifest_path: Some(path.to_string_lossy().to_string()),
                    catalog_namespace: manifest.catalog_namespace,
                    catalog_item_id: manifest.catalog_item_id,
                    install_size_bytes: manifest.install_size,
                    paks_dir_exists,
                    paks_dir_path: if paks_dir_exists {
                        Some(paks_dir.to_string_lossy().to_string())
                    } else {
                        None
                    },
                    manifest_modified_at,
                    detected_at: now,
                    read_only_verified: true,
                    is_complete_install: is_complete,
                    launcher_detected: diag.launcher_detected,
                    launcher_path: diag.launcher_path.clone(),
                    installations_jsonl_detected: diag.installations_jsonl_detected,
                    installations_jsonl_path: diag.installations_jsonl_path.clone(),
                    registry_app_data_path: diag.registry_app_data_path.clone(),
                    note,
                });
            }
        }
    }

    None
}

/// Valida una carpeta seleccionada manualmente por el usuario (solo lectura).
pub fn inspect_manual_fortnite_folder(folder: &str) -> FortniteInstallation {
    let now = Utc::now().to_rfc3339();
    let diag = collect_epic_diagnostics();
    let base = PathBuf::from(folder);
    let exists = base.is_dir();

    let paks_standard = base.join("FortniteGame").join("Content").join("Paks");
    let paks_alt = base.join("Content").join("Paks");
    let paks_direct = base
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("Paks"))
        .unwrap_or(false);

    let (paks_dir_exists, paks_dir_path) = if paks_standard.is_dir() {
        (true, Some(paks_standard.to_string_lossy().to_string()))
    } else if paks_alt.is_dir() {
        (true, Some(paks_alt.to_string_lossy().to_string()))
    } else if exists && paks_direct {
        (true, Some(base.to_string_lossy().to_string()))
    } else {
        (false, None)
    };

    // Si coincide con una instalación real detectada por EGL v2 o manifiestos .item, heredar versión oficial
    let normalized_folder = folder.trim_end_matches(['\\', '/']);
    if let Some(auto_inst) = detect_fortnite_automatic_only(&diag) {
        if auto_inst
            .install_location
            .trim_end_matches(['\\', '/'])
            .eq_ignore_ascii_case(normalized_folder)
        {
            let mut merged = auto_inst;
            merged.source = "manual".to_string();
            merged.detection_method_label =
                "Selección manual (versión verificada con Epic Games Launcher)".to_string();
            merged.note = Some(
                "Carpeta seleccionada manualmente y vinculada con los metadatos oficiales del Epic Games Launcher."
                    .to_string(),
            );
            return merged;
        }
    }

    let mut detected_version = "Carpeta manual (sin versión registrada)".to_string();
    let egstore_dir = base.join(".egstore");
    if egstore_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&egstore_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("mancpn") {
                    if let Ok(text) = read_file_string_shared(&p) {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                            if let Some(app) = val.get("AppName").and_then(|v| v.as_str()) {
                                detected_version = format!("Manual ({})", app);
                            }
                        }
                    }
                }
            }
        }
    }

    let note = if !exists {
        Some("La carpeta seleccionada no existe o no es accesible.".to_string())
    } else if !paks_dir_exists {
        Some("Carpeta seleccionada en modo solo lectura. No se detectó subcarpeta FortniteGame\\Content\\Paks.".to_string())
    } else {
        Some("Instalación de Fortnite verificada manualmente en modo estrictamente solo lectura.".to_string())
    };

    FortniteInstallation {
        detected: exists,
        source: if exists {
            "manual".to_string()
        } else {
            "not_found".to_string()
        },
        detection_method_label: "Selección manual".to_string(),
        display_name: "Fortnite (Selección manual)".to_string(),
        app_name: "Fortnite".to_string(),
        app_version: detected_version,
        install_location: folder.to_string(),
        installation_id: None,
        manifest_path: None,
        catalog_namespace: Some("fn".to_string()),
        catalog_item_id: Some(FORTNITE_CATALOG_ITEM_ID.to_string()),
        install_size_bytes: None,
        paks_dir_exists,
        paks_dir_path,
        manifest_modified_at: None,
        detected_at: now,
        read_only_verified: true,
        is_complete_install: exists && paks_dir_exists,
        launcher_detected: diag.launcher_detected,
        launcher_path: diag.launcher_path,
        installations_jsonl_detected: diag.installations_jsonl_detected,
        installations_jsonl_path: diag.installations_jsonl_path,
        registry_app_data_path: diag.registry_app_data_path,
        note,
    }
}

/// Ejecuta la detección automática siguiendo exactamente la prioridad establecida:
/// 1. Consultar AppDataPath en el Registro, si existe (comprobando installations.jsonl y Manifests\.item).
/// 2. Si no existe o no contiene Fortnite, utilizar `%LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl`.
/// 3. Mantener compatibilidad retroactiva con manifiestos `.item` del Launcher antiguo.
fn detect_fortnite_automatic_only(diag: &EpicEnvironmentDiagnostics) -> Option<FortniteInstallation> {
    let reg_path = diag.registry_app_data_path.as_deref().map(PathBuf::from);

    // Prioridad 1: AppDataPath en el Registro (si existe)
    if let Some(ref reg) = reg_path {
        let reg_jsonl = reg.join("installations.jsonl");
        if let Some(inst) =
            detect_fortnite_from_installations_jsonl(&reg_jsonl, "registry_eglv2", diag)
        {
            return Some(inst);
        }
        let reg_manifests = vec![reg.join("Manifests")];
        if let Some(inst) = detect_fortnite_in_manifest_dirs(&reg_manifests, diag) {
            return Some(inst);
        }
    }

    // Prioridad 2: Nuevo Epic Games Launcher v2 en %LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl
    if let Some(eglv2_dir) = get_localappdata_eglv2_dir() {
        let jsonl_path = eglv2_dir.join("installations.jsonl");
        if let Some(inst) = detect_fortnite_from_installations_jsonl(
            &jsonl_path,
            "eglv2_installations_jsonl",
            diag,
        ) {
            return Some(inst);
        }
    }

    // Prioridad 3: Compatibilidad con instalaciones anteriores mediante manifiestos `.item`
    let legacy_dirs = get_legacy_epic_manifest_directories(reg_path.as_deref());
    if let Some(inst) = detect_fortnite_in_manifest_dirs(&legacy_dirs, diag) {
        return Some(inst);
    }

    None
}

/// Detecta Fortnite automáticamente (EGL v2 + Registro + manifiestos `.item` antiguos),
/// respetando una carpeta manual explícita únicamente si apunta a una ubicación diferente
/// (o si la detección automática no encontró instalación) y recordando la última instalación
/// válida persistida en SQLite como respaldo offline.
pub fn detect_fortnite_full(
    manual_override: Option<&str>,
    remembered: Option<&RememberedInstallation>,
) -> FortniteInstallation {
    let diag = collect_epic_diagnostics();
    let auto_detected = detect_fortnite_automatic_only(&diag);

    // Si el usuario estableció explícitamente una carpeta manual diferente a la detectada automáticamente, respetarla
    if let Some(manual_path) = manual_override {
        let trimmed = manual_path.trim();
        if !trimmed.is_empty() {
            if let Some(ref auto_inst) = auto_detected {
                let norm_manual = trimmed.trim_end_matches(['\\', '/']);
                let norm_auto = auto_inst.install_location.trim_end_matches(['\\', '/']);
                if norm_manual.eq_ignore_ascii_case(norm_auto) {
                    return auto_inst.clone();
                }
            }
            return inspect_manual_fortnite_folder(trimmed);
        }
    }

    // Detección automática prioritaria (Registro -> EGL v2 installations.jsonl -> manifiestos .item)
    if let Some(inst) = auto_detected {
        return inst;
    }

    // Respaldo: instalación recordada previamente en SQLite si sigue presente en disco
    if let Some(rem) = remembered {
        let rem_path = PathBuf::from(&rem.path);
        if rem_path.is_dir() {
            let paks_dir = rem_path
                .join("FortniteGame")
                .join("Content")
                .join("Paks");
            let paks_exists = paks_dir.is_dir();
            return FortniteInstallation {
                detected: true,
                source: "remembered".to_string(),
                detection_method_label: format!("Instalación recordada ({})", rem.source),
                display_name: "Fortnite".to_string(),
                app_name: "Fortnite".to_string(),
                app_version: rem.version.clone(),
                install_location: rem.path.clone(),
                installation_id: None,
                manifest_path: None,
                catalog_namespace: Some("fn".to_string()),
                catalog_item_id: Some(FORTNITE_CATALOG_ITEM_ID.to_string()),
                install_size_bytes: None,
                paks_dir_exists: paks_exists,
                paks_dir_path: if paks_exists {
                    Some(paks_dir.to_string_lossy().to_string())
                } else {
                    None
                },
                manifest_modified_at: None,
                detected_at: Utc::now().to_rfc3339(),
                read_only_verified: true,
                is_complete_install: paks_exists,
                launcher_detected: diag.launcher_detected,
                launcher_path: diag.launcher_path,
                installations_jsonl_detected: diag.installations_jsonl_detected,
                installations_jsonl_path: diag.installations_jsonl_path,
                registry_app_data_path: diag.registry_app_data_path,
                note: Some(
                    "Instalación restaurada desde los datos guardados en SQLite (modo solo lectura)."
                        .to_string(),
                ),
            };
        }
    }

    FortniteInstallation {
        detected: false,
        source: "not_found".to_string(),
        detection_method_label: "No detectado".to_string(),
        display_name: "Fortnite".to_string(),
        app_name: "Fortnite".to_string(),
        app_version: "No detectado".to_string(),
        install_location: String::new(),
        installation_id: None,
        manifest_path: None,
        catalog_namespace: None,
        catalog_item_id: None,
        install_size_bytes: None,
        paks_dir_exists: false,
        paks_dir_path: None,
        manifest_modified_at: None,
        detected_at: Utc::now().to_rfc3339(),
        read_only_verified: true,
        is_complete_install: false,
        launcher_detected: diag.launcher_detected,
        launcher_path: diag.launcher_path,
        installations_jsonl_detected: diag.installations_jsonl_detected,
        installations_jsonl_path: diag.installations_jsonl_path,
        registry_app_data_path: diag.registry_app_data_path,
        note: Some(
            "No se encontró Fortnite en installations.jsonl ni en manifiestos .item. Puedes seleccionar la carpeta manualmente en Configuración."
                .to_string(),
        ),
    }
}

/// Compatibilidad con llamadas existentes sin estado recordado.
pub fn detect_fortnite(manual_fallback: Option<&str>) -> FortniteInstallation {
    detect_fortnite_full(manual_fallback, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_diag() -> EpicEnvironmentDiagnostics {
        EpicEnvironmentDiagnostics {
            launcher_detected: true,
            launcher_path: Some(
                r"C:\Users\danin\AppData\Local\Epic Games\Launcher\EpicGamesLauncher.exe"
                    .to_string(),
            ),
            installations_jsonl_detected: true,
            installations_jsonl_path: None,
            registry_app_data_path: None,
        }
    }

    #[test]
    fn test_parse_eglv2_installations_jsonl_real_schema() {
        let temp_dir =
            std::env::temp_dir().join(format!("fce_eglv2_test_{}", uuid::Uuid::new_v4()));
        let fake_install = temp_dir.join("Fortnite");
        let fake_paks = fake_install
            .join("FortniteGame")
            .join("Content")
            .join("Paks");
        fs::create_dir_all(&fake_paks).unwrap();

        let dir_escaped = fake_install.to_string_lossy().replace('\\', "\\\\");
        let jsonl_content = format!(
            concat!(
                "{{\"version\":1,\"writtenAt\":\"2026-12-09T20:05:47Z\",\"entries\":3}}\n",
                "{{\"installationId\":\"A6E51B83D74B0A2537FA968E518DD156\",\"complete\":false,\"dir\":\"{dir}\",\"platform\":\"Windows\",\"namespace\":\"fn\",\"itemId\":\"4fe75bbc5a674f4f9b356b5c90567da5\",\"artifactId\":\"Fortnite\",\"pendingVersion\":\"++Fortnite+Release-44.00-CL-61384392-Windows\",\"writtenAt\":\"2026-12-09T17:16:05Z\"}}\n",
                "{{\"installationId\":\"A6E51B83D74B0A2537FA968E518DD156\",\"complete\":true,\"dir\":\"{dir}\",\"platform\":\"Windows\",\"namespace\":\"fn\",\"itemId\":\"4fe75bbc5a674f4f9b356b5c90567da5\",\"artifactId\":\"Fortnite\",\"version\":\"++Fortnite+Release-44.00-CL-61384392-Windows\",\"writtenAt\":\"2026-12-09T17:26:50Z\"}}\n"
            ),
            dir = dir_escaped
        );

        let jsonl_path = temp_dir.join("installations.jsonl");
        fs::write(&jsonl_path, jsonl_content).unwrap();

        let detected = detect_fortnite_from_installations_jsonl(
            &jsonl_path,
            "eglv2_installations_jsonl",
            &mock_diag(),
        )
        .expect("Debe detectar Fortnite desde installations.jsonl");

        assert!(detected.detected);
        assert_eq!(detected.source, "eglv2_installations_jsonl");
        assert_eq!(detected.app_name, "Fortnite");
        assert_eq!(
            detected.app_version,
            "++Fortnite+Release-44.00-CL-61384392-Windows"
        );
        assert_eq!(detected.install_location, fake_install.to_string_lossy());
        assert!(detected.paks_dir_exists);
        assert!(detected.is_complete_install);
        assert!(detected.read_only_verified);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_eglv2_detects_version_update_on_new_complete_entry() {
        let temp_dir =
            std::env::temp_dir().join(format!("fce_eglv2_upd_{}", uuid::Uuid::new_v4()));
        let fake_install = temp_dir.join("Fortnite");
        let fake_paks = fake_install
            .join("FortniteGame")
            .join("Content")
            .join("Paks");
        fs::create_dir_all(&fake_paks).unwrap();

        let dir_escaped = fake_install.to_string_lossy().replace('\\', "\\\\");
        let jsonl_content = format!(
            concat!(
                "{{\"version\":1,\"writtenAt\":\"2026-12-13T10:00:00Z\",\"entries\":2}}\n",
                "{{\"installationId\":\"ID1\",\"complete\":true,\"dir\":\"{dir}\",\"artifactId\":\"Fortnite\",\"version\":\"++Fortnite+Release-44.00-CL-61384392-Windows\",\"writtenAt\":\"2026-12-09T17:26:50Z\"}}\n",
                "{{\"installationId\":\"ID1\",\"complete\":true,\"dir\":\"{dir}\",\"artifactId\":\"Fortnite\",\"version\":\"++Fortnite+Release-44.10-CL-62000000-Windows\",\"writtenAt\":\"2026-12-13T10:00:00Z\"}}\n"
            ),
            dir = dir_escaped
        );

        let jsonl_path = temp_dir.join("installations.jsonl");
        fs::write(&jsonl_path, jsonl_content).unwrap();

        let detected = detect_fortnite_from_installations_jsonl(
            &jsonl_path,
            "eglv2_installations_jsonl",
            &mock_diag(),
        )
        .unwrap();

        assert_eq!(
            detected.app_version,
            "++Fortnite+Release-44.10-CL-62000000-Windows"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_parse_epic_item_manifest_legacy_compatibility() {
        let temp_dir =
            std::env::temp_dir().join(format!("fce_manifest_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();
        let fake_install = temp_dir.join("FortniteInstall");
        let fake_paks = fake_install
            .join("FortniteGame")
            .join("Content")
            .join("Paks");
        fs::create_dir_all(&fake_paks).unwrap();

        let manifest_json = serde_json::json!({
            "FormatVersion": 0,
            "bIsIncompleteInstall": false,
            "AppName": "Fortnite",
            "DisplayName": "Fortnite",
            "AppVersionString": "++Fortnite+Release-44.00-CL-61084164-Windows",
            "InstallLocation": fake_install.to_string_lossy(),
            "CatalogNamespace": "fn",
            "CatalogItemId": "4fe75bbc5a674f4f9b356b5c90567da5",
            "InstallSize": 68719476736u64
        });

        let item_path = temp_dir.join("ABCDEF123456.item");
        fs::write(&item_path, manifest_json.to_string()).unwrap();

        let detected = detect_fortnite_in_manifest_dirs(&[temp_dir.clone()], &mock_diag())
            .expect("Debe detectar el manifiesto .item legado de Fortnite");
        assert!(detected.detected);
        assert_eq!(detected.source, "epic_manifest");
        assert_eq!(
            detected.app_version,
            "++Fortnite+Release-44.00-CL-61084164-Windows"
        );
        assert!(detected.paks_dir_exists);
        assert!(detected.read_only_verified);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    /// PRUEBA OBLIGATORIA CON LOS DATOS REALES DE ESTE ORDENADOR:
    /// Verifica detección automática sin selección manual cuando existe
    /// `%LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl`.
    #[test]
    fn test_real_machine_auto_detection_without_manual_folder() {
        let real_jsonl = get_localappdata_eglv2_dir()
            .map(|d| d.join("installations.jsonl"))
            .filter(|p| p.is_file());

        if real_jsonl.is_none() {
            // En entornos CI sin Epic instalado no fallar, pero en este equipo SÍ existe y se verifica al 100%
            return;
        }

        let detected = detect_fortnite_full(None, None);
        println!("Detección real automática en este PC: {:#?}", detected);

        assert!(
            detected.detected,
            "Fortnite debe detectarse automáticamente sin selección manual"
        );
        assert_eq!(
            detected.install_location, r"C:\Users\danin\Epic Games\Fortnite",
            "La ruta detectada debe coincidir exactamente con la instalación real"
        );
        assert!(
            detected.app_version.starts_with("++Fortnite+Release-"),
            "La versión detectada debe tener el formato oficial de Fortnite, recibido: {}",
            detected.app_version
        );
        assert!(
            detected.paks_dir_exists,
            "Debe validar la existencia de FortniteGame\\Content\\Paks"
        );
        assert!(
            detected.launcher_detected,
            "Debe detectar EpicGamesLauncher.exe en %LOCALAPPDATA%"
        );
        assert!(
            detected.installations_jsonl_detected,
            "Debe detectar installations.jsonl en %LOCALAPPDATA%\\com.epicgames.eglv2"
        );
        assert!(
            matches!(
                detected.source.as_str(),
                "registry_eglv2" | "eglv2_installations_jsonl"
            ),
            "Debe detectarse vía EGL v2 installations.jsonl, obtenido: {}",
            detected.source
        );
        assert!(detected.read_only_verified);

        // Verificar explícitamente el respaldo de Prioridad 2 cuando AppDataPath NO existe en el Registro
        let mut diag_no_registry = collect_epic_diagnostics();
        diag_no_registry.registry_app_data_path = None;
        let fallback_detected = detect_fortnite_automatic_only(&diag_no_registry)
            .expect("Debe detectar Fortnite vía %LOCALAPPDATA%\\com.epicgames.eglv2 aunque no exista AppDataPath en el Registro");
        assert_eq!(fallback_detected.source, "eglv2_installations_jsonl");
        assert_eq!(
            fallback_detected.install_location,
            r"C:\Users\danin\Epic Games\Fortnite"
        );
        assert!(
            fallback_detected.app_version.starts_with("++Fortnite+Release-"),
            "La versión fallback debe tener el formato oficial de Fortnite, recibido: {}",
            fallback_detected.app_version
        );
        assert!(fallback_detected.paks_dir_exists);
    }
}
