use crate::pipeline::build_cache::BuildAssetCache;
use crate::pipeline::key_resolver::{normalize_aes_key, normalize_pak_guid, DynamicAesKey};
use crate::pipeline::pak_key_diagnostics::{
    read_pak_footer, verify_pak_index_aes, FPakInfoFooter, PakKeyStatus, WITNESS_PAK_NAME,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const ZERO_GUID: &str = "00000000000000000000000000000000";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredDynamicKey {
    pub build: String,
    pub guid: String,
    pub key: String,
    pub source: String,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PakResolutionOutcome {
    pub pak_name: String,
    pub pak_path: String,
    pub guid: String,
    pub status: PakKeyStatus,
    pub key_source: Option<String>,
    pub can_mount: bool,
    pub is_witness: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentMountSummary {
    pub build: String,
    pub total_paks: usize,
    pub valid_paks: usize,
    pub unencrypted_paks: usize,
    pub missing_dynamic_key_paks: usize,
    pub wrong_dynamic_key_paks: usize,
    pub wrong_main_key_paks: usize,
    pub corrupt_paks: usize,
    pub mountable_paks: Vec<String>,
    pub paks: Vec<PakResolutionOutcome>,
}

/// Dedicated local SQLite store (`<appData>/keys.db`) holding `dynamic_keys(build, guid, key, source, fetched_at)`
/// with `guid` strictly normalized to 32-char uppercase hex without `0x` prefix.
pub struct DynamicKeysStore {
    conn: Mutex<Connection>,
    db_path: PathBuf,
}

impl DynamicKeysStore {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating keys.db directory: {}", e))?;
        }
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed opening keys.db at {}: {}", db_path.display(), e))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS dynamic_keys (
                 build TEXT NOT NULL,
                 guid TEXT NOT NULL,
                 key TEXT NOT NULL,
                 source TEXT NOT NULL,
                 fetched_at TEXT NOT NULL,
                 PRIMARY KEY (build, guid)
             );
             CREATE INDEX IF NOT EXISTS idx_dynamic_keys_guid ON dynamic_keys (guid);",
        )
        .map_err(|e| format!("Failed initializing dynamic_keys table: {}", e))?;

        Ok(Self {
            conn: Mutex::new(conn),
            db_path,
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Upserts one dynamic key into `keys.db`, strictly normalizing `guid` (32 uppercase hex, no 0x)
    /// and `key` (existing 64-char lowercase hex format).
    pub fn upsert_key(
        &self,
        build: &str,
        raw_guid: &str,
        raw_key: &str,
        source: &str,
    ) -> Result<bool, String> {
        let norm_guid = normalize_pak_guid(raw_guid);
        if norm_guid == ZERO_GUID {
            return Ok(false);
        }
        let Some(norm_key) = normalize_aes_key(raw_key) else {
            return Ok(false);
        };
        let now = Utc::now().to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "keys.db mutex poisoned".to_string())?;
        conn.execute(
            "INSERT INTO dynamic_keys (build, guid, key, source, fetched_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(build, guid) DO UPDATE SET
                 key = excluded.key,
                 source = excluded.source,
                 fetched_at = excluded.fetched_at",
            params![build.trim(), norm_guid, norm_key, source.trim(), now],
        )
        .map_err(|e| format!("Failed upserting dynamic key: {}", e))?;
        Ok(true)
    }

    /// Bulk-imports `dynamicKeys` returned by APIs (`fortnite-api.com`, `uedb.dev`, `dilly_apis`).
    pub fn upsert_many(
        &self,
        build: &str,
        keys: &[DynamicAesKey],
        source: &str,
    ) -> Result<usize, String> {
        let mut stored = 0usize;
        for dk in keys {
            if self.upsert_key(build, &dk.pak_guid, &dk.key, source)? {
                stored += 1;
            }
        }
        Ok(stored)
    }

    /// Looks up the dynamicKey for `(build, guid)`. Never returns a `mainKey`.
    pub fn get_for_build_and_guid(
        &self,
        build: &str,
        raw_guid: &str,
    ) -> Result<Option<StoredDynamicKey>, String> {
        let norm_guid = normalize_pak_guid(raw_guid);
        if norm_guid == ZERO_GUID {
            return Ok(None);
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| "keys.db mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT build, guid, key, source, fetched_at
             FROM dynamic_keys
             WHERE build = ?1 AND guid = ?2",
            params![build.trim(), norm_guid],
            |row| {
                Ok(StoredDynamicKey {
                    build: row.get(0)?,
                    guid: row.get(1)?,
                    key: row.get(2)?,
                    source: row.get(3)?,
                    fetched_at: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed querying dynamic_keys: {}", e))
    }

    /// Lists all dynamic keys stored for a given build.
    pub fn list_for_build(&self, build: &str) -> Result<Vec<StoredDynamicKey>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "keys.db mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT build, guid, key, source, fetched_at
                 FROM dynamic_keys
                 WHERE build = ?1
                 ORDER BY guid ASC",
            )
            .map_err(|e| format!("Failed preparing dynamic_keys query: {}", e))?;
        let rows = stmt
            .query_map(params![build.trim()], |row| {
                Ok(StoredDynamicKey {
                    build: row.get(0)?,
                    guid: row.get(1)?,
                    key: row.get(2)?,
                    source: row.get(3)?,
                    fetched_at: row.get(4)?,
                })
            })
            .map_err(|e| format!("Failed reading dynamic_keys: {}", e))?;
        let mut out = Vec::new();
        for r in rows.flatten() {
            out.push(r);
        }
        Ok(out)
    }

    /// Converts all stored dynamic keys for `build` into `Vec<DynamicAesKey>` compatible with CUE4Parse.
    pub fn as_pipeline_dynamic_keys(&self, build: &str) -> Vec<DynamicAesKey> {
        self.list_for_build(build)
            .unwrap_or_default()
            .into_iter()
            .map(|k| DynamicAesKey {
                pak_filename: None,
                pak_guid: k.guid,
                key: k.key,
            })
            .collect()
    }
}

/// Extracts a normalized 32-char uppercase GUID from a pak filename if present (e.g.
/// `pakchunk1009-F1A5BDB11026AE9AE4023FE9CD5A208D-WindowsClient.pak` or UUID-style segments).
pub fn extract_guid_from_filename(filename: &str) -> Option<String> {
    // Check hyphenated UUIDs or contiguous 32-hex segments
    for token in filename.split(|c: char| !c.is_ascii_hexdigit() && c != '-') {
        let hex_only: String = token.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        if hex_only.len() == 32 {
            let norm = normalize_pak_guid(&hex_only);
            if norm != ZERO_GUID {
                return Some(norm);
            }
        }
    }
    None
}

/// Resolves the canonical normalized GUID for a pak by reading BOTH its `FPakInfo` footer
/// AND its filename (preferring the pak header's non-zero GUID when present).
pub fn resolve_pak_guid(pak_path: &Path, footer: &FPakInfoFooter) -> String {
    let header_guid = normalize_pak_guid(&footer.key_guid);
    if header_guid != ZERO_GUID {
        return header_guid;
    }
    if let Some(fname) = pak_path.file_name().and_then(|n| n.to_str()) {
        if let Some(fn_guid) = extract_guid_from_filename(fname) {
            return fn_guid;
        }
    }
    ZERO_GUID.to_string()
}

fn decode_hex_32(hex_64: &str) -> Option<[u8; 32]> {
    if hex_64.len() != 64 {
        return None;
    }
    let bytes = hex_64.as_bytes();
    let mut out = [0u8; 32];
    for i in 0..32 {
        let hi = match bytes[i * 2] {
            b'0'..=b'9' => bytes[i * 2] - b'0',
            b'a'..=b'f' => bytes[i * 2] - b'a' + 10,
            b'A'..=b'F' => bytes[i * 2] - b'A' + 10,
            _ => return None,
        };
        let lo = match bytes[i * 2 + 1] {
            b'0'..=b'9' => bytes[i * 2 + 1] - b'0',
            b'a'..=b'f' => bytes[i * 2 + 1] - b'a' + 10,
            b'A'..=b'F' => bytes[i * 2 + 1] - b'A' + 10,
            _ => return None,
        };
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

/// Resolves and validates a single pak using strict resolution rules:
/// 1. Reads `FPakInfo` footer via existing `pak_key_diagnostics::read_pak_footer`.
/// 2. If `bEncryptedIndex == 0` -> `PAK_NOT_ENCRYPTED` (`can_mount = true`).
/// 3. If pak has a non-zero GUID (from header or filename):
///    - Looks up `(build, guid)` in `keys.db` `dynamic_keys`.
///    - NEVER uses `mainKey` as a dynamicKey!
///    - If missing -> `DYNAMIC_KEY_MISSING` (`can_mount = false`, skips ONLY this pak).
///    - If present -> validates via existing `pak_key_diagnostics::verify_pak_index_aes`:
///      valid -> `VALID` (`can_mount = true`), else -> `DYNAMIC_KEY_WRONG` (`can_mount = false`).
/// 4. If pak has zero GUID -> validates using `mainKey` via `verify_pak_index_aes`.
/// Never panics or throws an uncaught exception.
pub fn resolve_single_pak_with_store(
    build: &str,
    pak_path: &Path,
    raw_main_key: Option<&str>,
    store: &DynamicKeysStore,
) -> PakResolutionOutcome {
    let pak_name = pak_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown.pak")
        .to_string();
    let is_witness = pak_name.eq_ignore_ascii_case(WITNESS_PAK_NAME);

    let footer = match read_pak_footer(pak_path) {
        Ok(f) => f,
        Err(_) => {
            return PakResolutionOutcome {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                guid: ZERO_GUID.to_string(),
                status: PakKeyStatus::PakCorrupt,
                key_source: None,
                can_mount: false,
                is_witness,
                message: format!(
                    "El archivo {} está truncado o tiene un footer FPakInfo inválido.",
                    pak_name
                ),
            };
        }
    };

    let guid = resolve_pak_guid(pak_path, &footer);
    if footer.b_encrypted_index == 0 {
        return PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::PakNotEncrypted,
            key_source: None,
            can_mount: true,
            is_witness,
            message: "Este pak no está cifrado, puedes abrirlo sin clave.".to_string(),
        };
    }

    // Dynamic-GUID encrypted pak: STRICTLY resolve via dynamic_keys(build, guid), NEVER mainKey!
    if guid != ZERO_GUID {
        let lookup = match store.get_for_build_and_guid(build, &guid) {
            Ok(v) => v,
            Err(err) => {
                return PakResolutionOutcome {
                    pak_name,
                    pak_path: pak_path.to_string_lossy().to_string(),
                    guid,
                    status: PakKeyStatus::DynamicKeyMissing,
                    key_source: None,
                    can_mount: false,
                    is_witness,
                    message: format!("Error leyendo keys.db ({}); pak omitido.", err),
                };
            }
        };

        let Some(stored_dk) = lookup else {
            return PakResolutionOutcome {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                guid: guid.clone(),
                status: PakKeyStatus::DynamicKeyMissing,
                key_source: None,
                can_mount: false,
                is_witness,
                message: format!(
                    "Falta la dynamicKey del pak {} (GUID {}); el resto de paks siguen disponibles.",
                    pak_name, guid
                ),
            };
        };

        let Some(dk_bytes) = decode_hex_32(&stored_dk.key) else {
            return PakResolutionOutcome {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                guid: guid.clone(),
                status: PakKeyStatus::DynamicKeyWrong,
                key_source: Some(stored_dk.source),
                can_mount: false,
                is_witness,
                message: format!(
                    "La dynamicKey almacenada para {} (GUID {}) está mal formada.",
                    pak_name, guid
                ),
            };
        };

        return match verify_pak_index_aes(pak_path, &footer, &dk_bytes) {
            Ok(true) => PakResolutionOutcome {
                pak_name,
                pak_path: pak_path.to_string_lossy().to_string(),
                guid: guid.clone(),
                status: PakKeyStatus::Valid,
                key_source: Some(stored_dk.source),
                can_mount: true,
                is_witness,
                message: format!("Descifrado válido con dynamicKey (GUID {}).", guid),
            },
            Ok(false) => PakResolutionOutcome {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                guid: guid.clone(),
                status: PakKeyStatus::DynamicKeyWrong,
                key_source: Some(stored_dk.source),
                can_mount: false,
                is_witness,
                message: format!(
                    "La dynamicKey del pak {} (GUID {}) no descifra el índice.",
                    pak_name, guid
                ),
            },
            Err(_) => PakResolutionOutcome {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                guid,
                status: PakKeyStatus::PakCorrupt,
                key_source: Some(stored_dk.source),
                can_mount: false,
                is_witness,
                message: format!("El pak {} tiene un indexOffset inválido o está truncado.", pak_name),
            },
        };
    }

    // Zero-GUID main encrypted pak: validate with mainKey
    let Some(rk) = raw_main_key.map(str::trim).filter(|s| !s.is_empty()) else {
        return PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::KeyMissing,
            key_source: None,
            can_mount: false,
            is_witness,
            message: "No hay ninguna clave AES principal introducida.".to_string(),
        };
    };
    let Some(norm_main) = normalize_aes_key(rk) else {
        return PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::KeyMalformed,
            key_source: None,
            can_mount: false,
            is_witness,
            message: "Clave AES principal mal formada (debe ser 64 caracteres hex).".to_string(),
        };
    };
    let Some(main_bytes) = decode_hex_32(&norm_main) else {
        return PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::KeyMalformed,
            key_source: None,
            can_mount: false,
            is_witness,
            message: "Clave AES principal mal formada.".to_string(),
        };
    };

    match verify_pak_index_aes(pak_path, &footer, &main_bytes) {
        Ok(true) => PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::Valid,
            key_source: Some("main_key".to_string()),
            can_mount: true,
            is_witness,
            message: "Descifrado válido con la mainKey.".to_string(),
        },
        Ok(false) => PakResolutionOutcome {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::KeyWrong,
            key_source: Some("main_key".to_string()),
            can_mount: false,
            is_witness,
            message: format!(
                "Clave incorrecta para la build {}; espera la nueva o pégala manualmente.",
                build
            ),
        },
        Err(_) => PakResolutionOutcome {
            pak_name: pak_name.clone(),
            pak_path: pak_path.to_string_lossy().to_string(),
            guid,
            status: PakKeyStatus::PakCorrupt,
            key_source: None,
            can_mount: false,
            is_witness,
            message: format!("El pak {} está corrupto o truncado.", pak_name),
        },
    }
}

/// Evaluates EVERY `.pak` in `paks_dir` independently using `keys.db` dynamicKeys by GUID.
/// A missing/wrong dynamicKey or corrupt pak NEVER blocks valid paks from being mounted!
pub fn evaluate_content_paks(
    build: &str,
    paks_dir: &Path,
    raw_main_key: Option<&str>,
    store: &DynamicKeysStore,
) -> ContentMountSummary {
    let mut pak_paths: Vec<PathBuf> = fs::read_dir(paks_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.eq_ignore_ascii_case("pak"))
                    .unwrap_or(false)
        })
        .collect();
    pak_paths.sort_by(|a, b| {
        let a_wit = a
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case(WITNESS_PAK_NAME))
            .unwrap_or(false);
        let b_wit = b
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case(WITNESS_PAK_NAME))
            .unwrap_or(false);
        b_wit.cmp(&a_wit).then_with(|| a.cmp(b))
    });

    let mut paks = Vec::with_capacity(pak_paths.len());
    let mut mountable_paks = Vec::new();
    let mut valid_paks = 0usize;
    let mut unencrypted_paks = 0usize;
    let mut missing_dynamic_key_paks = 0usize;
    let mut wrong_dynamic_key_paks = 0usize;
    let mut wrong_main_key_paks = 0usize;
    let mut corrupt_paks = 0usize;

    for p in &pak_paths {
        let res = resolve_single_pak_with_store(build, p, raw_main_key, store);
        if res.can_mount {
            mountable_paks.push(res.pak_name.clone());
        }
        match res.status {
            PakKeyStatus::Valid => valid_paks += 1,
            PakKeyStatus::PakNotEncrypted => unencrypted_paks += 1,
            PakKeyStatus::DynamicKeyMissing => missing_dynamic_key_paks += 1,
            PakKeyStatus::DynamicKeyWrong => wrong_dynamic_key_paks += 1,
            PakKeyStatus::KeyWrong | PakKeyStatus::KeyMissing | PakKeyStatus::KeyMalformed | PakKeyStatus::KeyStaleBuild => {
                wrong_main_key_paks += 1
            }
            PakKeyStatus::PakCorrupt => corrupt_paks += 1,
        }
        paks.push(res);
    }

    ContentMountSummary {
        build: build.to_string(),
        total_paks: paks.len(),
        valid_paks,
        unencrypted_paks,
        missing_dynamic_key_paks,
        wrong_dynamic_key_paks,
        wrong_main_key_paks,
        corrupt_paks,
        mountable_paks,
        paks,
    }
}

/// Stores an extracted asset from a dynamic-key-resolved pak into `BuildAssetCache` under its exact GUID.
pub fn cache_dynamic_pak_asset(
    cache: &BuildAssetCache,
    build: &str,
    pak_outcome: &PakResolutionOutcome,
    relative_path: &str,
    asset_bytes: &[u8],
    dynamic_key_hex: Option<&str>,
) -> Result<PathBuf, String> {
    if !pak_outcome.can_mount {
        return Err(format!(
            "Cannot cache asset from unmountable pak {} ({})",
            pak_outcome.pak_name,
            pak_outcome.status.as_code()
        ));
    }
    cache.store_asset_bytes(
        build,
        &pak_outcome.guid,
        relative_path,
        asset_bytes,
        dynamic_key_hex,
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pipeline::pak_key_diagnostics::{aes256_encrypt_block, FPAK_INFO_MAGIC};
    use std::fs::File;
    use std::io::Write;
    use uuid::Uuid;

    const MAIN_KEY: &str = "8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b";
    const DYN_KEY_GOOD: &str = "45fd19ed3f0a332e477b6cc11e3c5fa06890163fc83a124747656a20458cde21";
    const DYN_KEY_BAD: &str = "2222222222222222222222222222222222222222222222222222222222222222";

    fn write_pak(path: &Path, key_hex: Option<&str>, encrypted: bool, guid: [u8; 16]) {
        let mut f = File::create(path).unwrap();
        let mut plain = [0u8; 32];
        plain[0..4].copy_from_slice(&14i32.to_le_bytes());
        plain[4..18].copy_from_slice(b"../../../Game\0");
        let mut out = plain;
        if encrypted {
            let k = decode_hex_32(key_hex.unwrap()).unwrap();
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

    fn guid_bytes_for_test() -> ([u8; 16], String) {
        // 4 x u32 LE -> "04030201080706050C0B0A09100F0E0D"
        let bytes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        (bytes, "04030201080706050C0B0A09100F0E0D".to_string())
    }

    #[test]
    fn encrypted_pak_without_dynamic_key_is_omitted_and_never_uses_main_key() {
        let root = std::env::temp_dir().join(format!("dyn_keys_test_{}", Uuid::new_v4()));
        let paks = root.join("Paks");
        fs::create_dir_all(&paks).unwrap();
        let store = DynamicKeysStore::open(root.join("keys.db")).unwrap();

        let (dyn_bytes, dyn_guid) = guid_bytes_for_test();
        write_pak(&paks.join(WITNESS_PAK_NAME), Some(MAIN_KEY), true, [0u8; 16]);
        // Even if encrypted with MAIN_KEY, a non-zero GUID pak MUST NEVER use mainKey!
        write_pak(
            &paks.join("pakchunk1001-WindowsClient.pak"),
            Some(MAIN_KEY),
            true,
            dyn_bytes,
        );

        let summary = evaluate_content_paks("44.10", &paks, Some(MAIN_KEY), &store);
        assert_eq!(summary.valid_paks, 1);
        assert_eq!(summary.missing_dynamic_key_paks, 1);
        assert_eq!(summary.mountable_paks, vec![WITNESS_PAK_NAME.to_string()]);
        let dyn_entry = summary
            .paks
            .iter()
            .find(|p| p.pak_name == "pakchunk1001-WindowsClient.pak")
            .unwrap();
        assert_eq!(dyn_entry.status, PakKeyStatus::DynamicKeyMissing);
        assert_eq!(dyn_entry.guid, dyn_guid);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn wrong_dynamic_key_returns_dynamic_key_wrong_without_exception_and_keeps_others_mounted() {
        let root = std::env::temp_dir().join(format!("dyn_keys_wrong_{}", Uuid::new_v4()));
        let paks = root.join("Paks");
        fs::create_dir_all(&paks).unwrap();
        let store = DynamicKeysStore::open(root.join("keys.db")).unwrap();

        let (dyn_bytes, dyn_guid) = guid_bytes_for_test();
        write_pak(&paks.join(WITNESS_PAK_NAME), Some(MAIN_KEY), true, [0u8; 16]);
        write_pak(
            &paks.join("pakchunk1002-WindowsClient.pak"),
            Some(DYN_KEY_GOOD),
            true,
            dyn_bytes,
        );

        // Store wrong dynamicKey with 0x prefix to also verify normalization
        store
            .upsert_key("44.10", &format!("0x{}", dyn_guid.to_lowercase()), DYN_KEY_BAD, "uedb_dev")
            .unwrap();

        let summary = evaluate_content_paks("44.10", &paks, Some(MAIN_KEY), &store);
        assert_eq!(summary.valid_paks, 1);
        assert_eq!(summary.wrong_dynamic_key_paks, 1);
        assert_eq!(summary.mountable_paks, vec![WITNESS_PAK_NAME.to_string()]);
        let bad_entry = summary
            .paks
            .iter()
            .find(|p| p.pak_name == "pakchunk1002-WindowsClient.pak")
            .unwrap();
        assert_eq!(bad_entry.status, PakKeyStatus::DynamicKeyWrong);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn valid_dynamic_key_mounts_and_caches_with_guid_in_manifest() {
        let root = std::env::temp_dir().join(format!("dyn_keys_ok_{}", Uuid::new_v4()));
        let paks = root.join("Paks");
        fs::create_dir_all(&paks).unwrap();
        let store = DynamicKeysStore::open(root.join("keys.db")).unwrap();
        let cache = BuildAssetCache::new(root.join("cache"));

        let (dyn_bytes, dyn_guid) = guid_bytes_for_test();
        write_pak(
            &paks.join("pakchunk1009-WindowsClient.pak"),
            Some(DYN_KEY_GOOD),
            true,
            dyn_bytes,
        );
        store
            .upsert_key("44.10", &dyn_guid, DYN_KEY_GOOD, "fortnite_api")
            .unwrap();

        let outcome = resolve_single_pak_with_store(
            "44.10",
            &paks.join("pakchunk1009-WindowsClient.pak"),
            None, // mainKey not even needed for dynamic pak!
            &store,
        );
        assert_eq!(outcome.status, PakKeyStatus::Valid);
        assert!(outcome.can_mount);

        let cached = cache_dynamic_pak_asset(
            &cache,
            "44.10",
            &outcome,
            "Collab/CID_Collab.glb",
            b"collab_glb_bytes",
            Some(DYN_KEY_GOOD),
        )
        .unwrap();
        assert!(cached.is_file());
        let sum = cache.summarize_build("44.10");
        assert!(sum.manifest_valid);
        assert!(sum.pak_guids.contains(&dyn_guid));

        let _ = fs::remove_dir_all(&root);
    }
}
