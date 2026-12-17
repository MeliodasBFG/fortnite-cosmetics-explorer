use crate::pipeline::build_cache::{
    BuildAssetCache, BuildCacheSummary, DEFAULT_CACHE_WARN_LIMIT_BYTES,
};
use crate::pipeline::dynamic_keys_store::{
    evaluate_content_paks, DynamicKeysStore, PakResolutionOutcome,
};
use crate::pipeline::pak_key_diagnostics::{read_local_build_version, PakKeyStatus};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Global application content readiness state.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum AppContentMode {
    #[serde(rename = "OK")]
    Ok,
    #[serde(rename = "DEGRADADO")]
    Degraded,
    #[serde(rename = "ERROR")]
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentStatusSnapshot {
    pub mode: AppContentMode,
    pub reason: String,
    pub selected_build: Option<String>,
    pub local_build: Option<String>,
    pub has_valid_key: bool,
    pub has_valid_cache: bool,
    pub can_use_3d_viewer: bool,
    pub total_paks: usize,
    pub valid_paks: usize,
    pub unencrypted_paks: usize,
    pub missing_dynamic_key_paks: usize,
    pub wrong_dynamic_key_paks: usize,
    pub wrong_main_key_paks: usize,
    pub corrupt_paks: usize,
    pub dynamic_keys_stored: usize,
    pub cache_warn_limit_bytes: u64,
    pub paks: Vec<PakResolutionOutcome>,
    pub cached_builds: Vec<BuildCacheSummary>,
}

/// Evaluates the complete application state (`OK`, `DEGRADADO`, or `ERROR`) from:
/// - Part A: per-build `BuildAssetCache` (`<appData>/cache/<build>/manifest.json`)
/// - Part C: `keys.db` `DynamicKeysStore` (`dynamic_keys(build, guid, key, source, fetched_at)`)
/// - Existing `pak_key_diagnostics` validator (consumed read-only, never modified)
///
/// Guarantees:
/// - If valid cache exists for the selected build -> `can_use_3d_viewer = true` and `mode = OK` WITHOUT needing any key!
/// - If no valid key AND no valid cache -> `mode = DEGRADADO` (catalog/icons remain usable, never blocking modal error!).
/// - If corrupt paks prevent mounting -> `mode = ERROR`.
/// - Never panics or throws uncaught exceptions.
pub fn compute_content_status(
    game_dir: Option<&Path>,
    paks_dir: Option<&Path>,
    selected_build_override: Option<&str>,
    raw_main_key: Option<&str>,
    cache: &BuildAssetCache,
    dyn_store: &DynamicKeysStore,
) -> ContentStatusSnapshot {
    let local_build = game_dir.and_then(read_local_build_version);
    let cached_builds = cache.list_builds();
    let selected_build = selected_build_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| local_build.clone())
        .or_else(|| cached_builds.first().map(|b| b.build.clone()));

    let build_for_eval = selected_build.as_deref().unwrap_or("unknown");
    let has_valid_cache = selected_build
        .as_deref()
        .map(|b| cache.has_valid_cache_for_build(b))
        .unwrap_or(false);
    let dynamic_keys_stored = dyn_store
        .list_for_build(build_for_eval)
        .map(|v| v.len())
        .unwrap_or(0);

    let mount_summary = if let Some(pd) = paks_dir.filter(|p| p.is_dir()) {
        evaluate_content_paks(build_for_eval, pd, raw_main_key, dyn_store)
    } else {
        crate::pipeline::dynamic_keys_store::ContentMountSummary {
            build: build_for_eval.to_string(),
            total_paks: 0,
            valid_paks: 0,
            unencrypted_paks: 0,
            missing_dynamic_key_paks: 0,
            wrong_dynamic_key_paks: 0,
            wrong_main_key_paks: 0,
            corrupt_paks: 0,
            mountable_paks: Vec::new(),
            paks: Vec::new(),
        }
    };

    // Main key is considered valid if witness pak (or at least one encrypted zero-GUID pak) validated cleanly
    let witness_valid = mount_summary
        .paks
        .iter()
        .find(|p| p.is_witness)
        .map(|p| matches!(p.status, PakKeyStatus::Valid | PakKeyStatus::PakNotEncrypted))
        .unwrap_or_else(|| mount_summary.valid_paks > 0);
    let has_valid_key = witness_valid && mount_summary.wrong_main_key_paks == 0 && mount_summary.total_paks > 0;

    let can_use_3d_viewer = has_valid_cache || has_valid_key || mount_summary.unencrypted_paks > 0;

    // Determine AppContentMode: ERROR (corrupt paks) vs OK (valid key or valid cache) vs DEGRADADO
    let (mode, reason) = if mount_summary.corrupt_paks > 0 && !can_use_3d_viewer {
        (
            AppContentMode::Error,
            format!(
                "Se detectaron {} archivo(s) .pak corruptos o truncados en esta instalación.",
                mount_summary.corrupt_paks
            ),
        )
    } else if has_valid_cache && !has_valid_key {
        (
            AppContentMode::Ok,
            format!(
                "Caché local verificada disponible para la build {} (el visor 3D funciona sin clave AES).",
                build_for_eval
            ),
        )
    } else if has_valid_key && mount_summary.corrupt_paks > 0 {
        (
            AppContentMode::Error,
            format!(
                "Clave válida en {} pak(s), pero se detectaron {} pak(s) corruptos.",
                mount_summary.valid_paks, mount_summary.corrupt_paks
            ),
        )
    } else if has_valid_key {
        let extra = if mount_summary.missing_dynamic_key_paks > 0 {
            format!(
                " ({} pak(s) cifrados omitidos por falta de dynamicKey; el resto funciona con normalidad)",
                mount_summary.missing_dynamic_key_paks
            )
        } else {
            String::new()
        };
        (
            AppContentMode::Ok,
            format!(
                "Clave AES válida para la build {}{}.",
                build_for_eval, extra
            ),
        )
    } else {
        let reason = if mount_summary.total_paks == 0 {
            "Modo degradado: no se detectaron archivos .pak ni caché local válida. Puedes navegar el catálogo e iconos 2D.".to_string()
        } else {
            format!(
                "Modo degradado: sin clave AES válida ni caché verificada para la build {}. El catálogo y los iconos 2D siguen disponibles; el visor 3D se activará al validar la clave.",
                build_for_eval
            )
        };
        (AppContentMode::Degraded, reason)
    };

    ContentStatusSnapshot {
        mode,
        reason,
        selected_build,
        local_build,
        has_valid_key,
        has_valid_cache,
        can_use_3d_viewer,
        total_paks: mount_summary.total_paks,
        valid_paks: mount_summary.valid_paks,
        unencrypted_paks: mount_summary.unencrypted_paks,
        missing_dynamic_key_paks: mount_summary.missing_dynamic_key_paks,
        wrong_dynamic_key_paks: mount_summary.wrong_dynamic_key_paks,
        wrong_main_key_paks: mount_summary.wrong_main_key_paks,
        corrupt_paks: mount_summary.corrupt_paks,
        dynamic_keys_stored,
        cache_warn_limit_bytes: cache.warn_limit_bytes().max(1),
        paks: mount_summary.paks,
        cached_builds,
    }
}

pub fn default_warn_limit_bytes() -> u64 {
    DEFAULT_CACHE_WARN_LIMIT_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pipeline::pak_key_diagnostics::{aes256_encrypt_block, FPAK_INFO_MAGIC, WITNESS_PAK_NAME};
    use std::fs::{self, File};
    use std::io::Write;
    use uuid::Uuid;

    const KEY_44_00: &str = "8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b";
    const KEY_44_10: &str = "1111111111111111111111111111111111111111111111111111111111111111";

    fn hex32(h: &str) -> [u8; 32] {
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap();
        }
        out
    }

    fn write_pak(path: &Path, key_hex: Option<&str>, encrypted: bool, guid: [u8; 16]) {
        let mut f = File::create(path).unwrap();
        let mut plain = [0u8; 32];
        plain[0..4].copy_from_slice(&14i32.to_le_bytes());
        plain[4..18].copy_from_slice(b"../../../Game\0");
        let mut out = plain;
        if encrypted {
            let k = hex32(key_hex.unwrap());
            let b0 = aes256_encrypt_block(plain[0..16].try_into().unwrap(), &k);
            let b1 = aes256_encrypt_block(plain[16..32].try_into().unwrap(), &k);
            out[0..16].copy_from_slice(&b0);
            out[16..32].copy_from_slice(&b1);
        }
        f.write_all(&out).unwrap();
        let mut footer = [0u8; 61];
        footer[0..4].copy_from_slice(&FPAK_INFO_MAGIC.to_le_bytes());
        footer[4..8].copy_from_slice(&11u32.to_le_bytes());
        footer[8..16].copy_from_slice(&0i64.to_le_bytes());
        footer[16..24].copy_from_slice(&32i64.to_le_bytes());
        footer[44] = if encrypted { 1 } else { 0 };
        footer[45..61].copy_from_slice(&guid);
        f.write_all(&footer).unwrap();
    }

    fn setup_env(build: &str) -> (std::path::PathBuf, std::path::PathBuf, BuildAssetCache, DynamicKeysStore) {
        let root = std::env::temp_dir().join(format!("content_state_test_{}", Uuid::new_v4()));
        let bin = root.join("Game").join("FortniteGame").join("Binaries").join("Win64");
        let paks = root.join("Game").join("FortniteGame").join("Content").join("Paks");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&paks).unwrap();
        fs::write(bin.join("Build.version"), format!("++Fortnite+Release-{}-CL-99999", build)).unwrap();
        let cache = BuildAssetCache::new(root.join("cache"));
        let store = DynamicKeysStore::open(root.join("keys.db")).unwrap();
        (root, paks, cache, store)
    }

    #[test]
    fn valid_cache_without_key_keeps_3d_viewer_enabled_and_ok() {
        let (root, paks, cache, store) = setup_env("44.00");
        write_pak(&paks.join(WITNESS_PAK_NAME), Some(KEY_44_00), true, [0u8; 16]);
        cache
            .store_asset_bytes(
                "44.00",
                "00000000000000000000000000000000",
                "Skins/Test.glb",
                b"valid_glb_data",
                Some(KEY_44_00),
                None,
            )
            .unwrap();

        // NO key provided -> still OK & can_use_3d_viewer == true thanks to valid build cache!
        let snap = compute_content_status(Some(&root.join("Game")), Some(&paks), None, None, &cache, &store);
        assert_eq!(snap.mode, AppContentMode::Ok);
        assert!(snap.has_valid_cache);
        assert!(snap.can_use_3d_viewer);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn without_key_and_without_cache_enters_degraded_mode_never_error_screen() {
        let (root, paks, cache, store) = setup_env("44.10");
        write_pak(&paks.join(WITNESS_PAK_NAME), Some(KEY_44_10), true, [0u8; 16]);

        let snap = compute_content_status(Some(&root.join("Game")), Some(&paks), None, Some(KEY_44_00), &cache, &store);
        assert_eq!(snap.mode, AppContentMode::Degraded);
        assert!(!snap.can_use_3d_viewer);
        assert!(!snap.has_valid_key);
        assert!(!snap.has_valid_cache);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn corrupt_pak_without_mountable_content_returns_error_mode() {
        let (root, paks, cache, store) = setup_env("44.10");
        fs::write(paks.join(WITNESS_PAK_NAME), &[0u8; 12]).unwrap();

        let snap = compute_content_status(Some(&root.join("Game")), Some(&paks), None, Some(KEY_44_10), &cache, &store);
        assert_eq!(snap.mode, AppContentMode::Error);
        assert_eq!(snap.corrupt_paks, 1);
        let _ = fs::remove_dir_all(&root);
    }
}
