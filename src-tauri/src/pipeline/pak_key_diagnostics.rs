use crate::pipeline::build_detector::extract_build_version;
use crate::pipeline::key_resolver::{normalize_aes_key, normalize_pak_guid, DynamicAesKey};
use crate::pipeline::logger::PipelineLogger;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

pub const FPAK_INFO_MAGIC: u32 = 0x5A6F_12E1;
pub const FPAK_INFO_MIN_SIZE: u64 = 61;
pub const WITNESS_PAK_NAME: &str = "pakchunk0-WindowsClient.pak";
const ZERO_GUID: &str = "00000000000000000000000000000000";

/// Mandatory diagnostic taxonomy for per-pak and global AES key validation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PakKeyStatus {
    Valid,
    KeyMissing,
    KeyMalformed,
    KeyStaleBuild,
    KeyWrong,
    DynamicKeyMissing,
    DynamicKeyWrong,
    PakNotEncrypted,
    PakCorrupt,
}

impl PakKeyStatus {
    pub fn as_code(self) -> &'static str {
        match self {
            Self::Valid => "VALID",
            Self::KeyMissing => "KEY_MISSING",
            Self::KeyMalformed => "KEY_MALFORMED",
            Self::KeyStaleBuild => "KEY_STALE_BUILD",
            Self::KeyWrong => "KEY_WRONG",
            Self::DynamicKeyMissing => "DYNAMIC_KEY_MISSING",
            Self::DynamicKeyWrong => "DYNAMIC_KEY_WRONG",
            Self::PakNotEncrypted => "PAK_NOT_ENCRYPTED",
            Self::PakCorrupt => "PAK_CORRUPT",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FPakInfoFooter {
    pub magic: u32,
    pub version: u32,
    pub index_offset: i64,
    pub index_size: i64,
    pub index_hash: [u8; 20],
    pub b_encrypted_index: u8,
    pub key_guid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PakValidationEntry {
    pub pak_name: String,
    pub pak_path: String,
    pub status: PakKeyStatus,
    pub guid: String,
    pub encrypted_index: bool,
    pub is_witness: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyValidationReport {
    pub global_status: PakKeyStatus,
    pub global_message: String,
    pub local_build: Option<String>,
    pub key_build: Option<String>,
    pub key_prefix: Option<String>,
    pub witness_pak: Option<String>,
    pub valid_count: usize,
    pub unencrypted_count: usize,
    pub failed_count: usize,
    pub total_paks: usize,
    pub paks: Vec<PakValidationEntry>,
    pub text_report: String,
}

type CacheKey = (String, PathBuf, u64);

fn validation_cache() -> &'static Mutex<HashMap<CacheKey, PakValidationEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<CacheKey, PakValidationEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

fn decode_hex_32(hex_64: &str) -> Option<[u8; 32]> {
    if hex_64.len() != 64 {
        return None;
    }
    let bytes = hex_64.as_bytes();
    let mut out = [0u8; 32];
    for i in 0..32 {
        let hi = hex_nibble(bytes[i * 2])?;
        let lo = hex_nibble(bytes[i * 2 + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn format_guid_bytes(bytes: &[u8; 16]) -> String {
    // UE FGuid is 4 x u32 little-endian displayed as 32 uppercase hex chars
    let a = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let b = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let c = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    let d = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
    format!("{:08X}{:08X}{:08X}{:08X}", a, b, c, d)
}

/// Reads `Build.version` from `FortniteGame/Binaries/Win64/Build.version` (with root fallback).
pub fn read_local_build_version(game_dir: &Path) -> Option<String> {
    let candidates = [
        game_dir
            .join("FortniteGame")
            .join("Binaries")
            .join("Win64")
            .join("Build.version"),
        game_dir.join("FortniteGame").join("Build.version"),
        game_dir.join("Build.version"),
    ];
    for path in candidates {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Some(ver) = extract_build_version(&content) {
                return Some(ver);
            }
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Parses the 61-byte `FPakInfo` footer from the end of a `.pak` file.
/// Layout:
/// - `magic` (u32 LE, offset 0..4) == 0x5A6F12E1
/// - `version` (u32 LE, offset 4..8)
/// - `indexOffset` (i64 LE, offset 8..16)
/// - `indexSize` (i64 LE, offset 16..24)
/// - `indexHash` (20 bytes, offset 24..44)
/// - `bEncryptedIndex` (u8, offset 44)
/// - `keyGuid` (16 bytes, offset 45..61)
///
/// Also supports UE4.25+/UE5 extended `FPakInfo` footers (where `EncryptionKeyGuid` +
/// `bEncryptedIndex` precede `Magic` and compression method names follow `IndexHash`)
/// if the exact 61-byte tail does not contain `0x5A6F12E1`.
pub fn read_pak_footer(pak_path: &Path) -> Result<FPakInfoFooter, PakKeyStatus> {
    let mut file = File::open(pak_path).map_err(|_| PakKeyStatus::PakCorrupt)?;
    let file_len = file
        .metadata()
        .map(|m| m.len())
        .map_err(|_| PakKeyStatus::PakCorrupt)?;
    if file_len < FPAK_INFO_MIN_SIZE {
        return Err(PakKeyStatus::PakCorrupt);
    }

    // 1. Primary 61-byte FPakInfo footer at EOF
    let mut buf61 = [0u8; 61];
    file.seek(SeekFrom::End(-(FPAK_INFO_MIN_SIZE as i64)))
        .map_err(|_| PakKeyStatus::PakCorrupt)?;
    file.read_exact(&mut buf61)
        .map_err(|_| PakKeyStatus::PakCorrupt)?;

    let magic = u32::from_le_bytes([buf61[0], buf61[1], buf61[2], buf61[3]]);
    if magic == FPAK_INFO_MAGIC {
        let version = u32::from_le_bytes([buf61[4], buf61[5], buf61[6], buf61[7]]);
        let index_offset = i64::from_le_bytes(buf61[8..16].try_into().unwrap());
        let index_size = i64::from_le_bytes(buf61[16..24].try_into().unwrap());
        let mut index_hash = [0u8; 20];
        index_hash.copy_from_slice(&buf61[24..44]);
        let b_encrypted_index = buf61[44];
        let mut guid_bytes = [0u8; 16];
        guid_bytes.copy_from_slice(&buf61[45..61]);
        return Ok(FPakInfoFooter {
            magic,
            version,
            index_offset,
            index_size,
            index_hash,
            b_encrypted_index,
            key_guid: format_guid_bytes(&guid_bytes),
        });
    }

    // 2. Fallback: UE4.25+/UE5 extended FPakInfo (v8B/v9/v11) in real Fortnite .pak files:
    //    [16B guid][1B bEncryptedIndex][4B magic][4B version][8B indexOffset][8B indexSize][20B hash][...compression methods...]
    let tail_len = file_len.min(512) as usize;
    let mut tail = vec![0u8; tail_len];
    file.seek(SeekFrom::End(-(tail_len as i64)))
        .map_err(|_| PakKeyStatus::PakCorrupt)?;
    file.read_exact(&mut tail)
        .map_err(|_| PakKeyStatus::PakCorrupt)?;

    let magic_le = FPAK_INFO_MAGIC.to_le_bytes();
    for pos in (17..=tail_len.saturating_sub(44)).rev() {
        if tail[pos..pos + 4] == magic_le {
            let mut guid_bytes = [0u8; 16];
            guid_bytes.copy_from_slice(&tail[pos - 17..pos - 1]);
            let b_encrypted_index = tail[pos - 1];
            let version = u32::from_le_bytes(tail[pos + 4..pos + 8].try_into().unwrap());
            let index_offset = i64::from_le_bytes(tail[pos + 8..pos + 16].try_into().unwrap());
            let index_size = i64::from_le_bytes(tail[pos + 16..pos + 24].try_into().unwrap());
            let mut index_hash = [0u8; 20];
            index_hash.copy_from_slice(&tail[pos + 24..pos + 44]);
            if index_offset >= 0 && (index_offset as u64) < file_len {
                return Ok(FPakInfoFooter {
                    magic: FPAK_INFO_MAGIC,
                    version,
                    index_offset,
                    index_size,
                    index_hash,
                    b_encrypted_index,
                    key_guid: format_guid_bytes(&guid_bytes),
                });
            }
        }
    }

    Err(PakKeyStatus::PakCorrupt)
}

/// Validates a single encrypted `.pak` index header using AES-256-ECB on the first 16 bytes
/// at `footer.index_offset`:
/// - Reads 32 bytes at `index_offset`
/// - Decrypts the first 16 bytes with AES-256-ECB using `key_32`
/// - Interprets bytes `0..4` as `i32` LE: valid ONLY if in `1..=300` AND bytes `4..7 == b"../"`
pub fn verify_pak_index_aes(
    pak_path: &Path,
    footer: &FPakInfoFooter,
    key_32: &[u8; 32],
) -> Result<bool, PakKeyStatus> {
    if footer.index_offset < 0 {
        return Err(PakKeyStatus::PakCorrupt);
    }
    let mut file = File::open(pak_path).map_err(|_| PakKeyStatus::PakCorrupt)?;
    let file_len = file
        .metadata()
        .map(|m| m.len())
        .map_err(|_| PakKeyStatus::PakCorrupt)?;
    let offset = footer.index_offset as u64;
    if offset.saturating_add(32) > file_len {
        return Err(PakKeyStatus::PakCorrupt);
    }
    let mut enc_buf = [0u8; 32];
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| PakKeyStatus::PakCorrupt)?;
    file.read_exact(&mut enc_buf)
        .map_err(|_| PakKeyStatus::PakCorrupt)?;

    let mut block = [0u8; 16];
    block.copy_from_slice(&enc_buf[0..16]);
    let dec = aes256_decrypt_block(&block, key_32);

    let mount_len = i32::from_le_bytes([dec[0], dec[1], dec[2], dec[3]]);
    let valid_len = (1..=300).contains(&mount_len);
    let valid_prefix = &dec[4..7] == b"../";
    Ok(valid_len && valid_prefix)
}

/// Validates a single pak file directly (without witness orchestration).
pub fn validate_single_pak(pak_path: &Path, raw_key: Option<&str>) -> PakKeyStatus {
    let footer = match read_pak_footer(pak_path) {
        Ok(f) => f,
        Err(st) => return st,
    };
    if footer.b_encrypted_index == 0 {
        return PakKeyStatus::PakNotEncrypted;
    }
    let Some(rk) = raw_key.map(str::trim).filter(|s| !s.is_empty()) else {
        return PakKeyStatus::KeyMissing;
    };
    let Some(norm) = normalize_aes_key(rk) else {
        return PakKeyStatus::KeyMalformed;
    };
    let Some(key_32) = decode_hex_32(&norm) else {
        return PakKeyStatus::KeyMalformed;
    };
    match verify_pak_index_aes(pak_path, &footer, &key_32) {
        Ok(true) => PakKeyStatus::Valid,
        Ok(false) => PakKeyStatus::KeyWrong,
        Err(st) => st,
    }
}

/// Runs full pre-mount key diagnostics across `paks_dir`:
/// - Checks `KEY_MISSING`, `KEY_MALFORMED`, and `KEY_STALE_BUILD` (against `Build.version`)
/// - Validates witness pak `pakchunk0-WindowsClient.pak` first
/// - Validates every `.pak` in `paks_dir`, classifying `DYNAMIC_KEY_MISSING`, `DYNAMIC_KEY_WRONG`,
///   `PAK_NOT_ENCRYPTED`, `PAK_CORRUPT`, and `VALID`
/// - Caches per-pak results by `(sha256(key), pak_path, mtime)`
/// - Logs one structured JSON line per pak (status, GUID, build, key prefix only — never full key)
pub fn run_pak_key_diagnostics(
    game_dir: &Path,
    paks_dir: &Path,
    raw_main_key: Option<&str>,
    key_build: Option<&str>,
    dynamic_keys: &[DynamicAesKey],
    logger: &PipelineLogger,
) -> KeyValidationReport {
    let local_build = read_local_build_version(game_dir);
    let key_build_clean = key_build
        .and_then(|b| extract_build_version(b).or_else(|| {
            let t = b.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }));

    // 1. Check KEY_MISSING / KEY_MALFORMED
    let raw_trimmed = raw_main_key.map(str::trim).unwrap_or("");
    if raw_trimmed.is_empty() {
        let msg = "No hay ninguna clave AES introducida.".to_string();
        return build_report(
            PakKeyStatus::KeyMissing,
            msg,
            local_build,
            key_build_clean,
            None,
            None,
            Vec::new(),
        );
    }

    let normalized_main = match normalize_aes_key(raw_trimmed) {
        Some(k) => k,
        None => {
            let msg = format!(
                "Clave AES mal formada ({} caracteres): debe tener exactamente 64 caracteres hexadecimales (prefijo 0x opcional).",
                raw_trimmed.len()
            );
            return build_report(
                PakKeyStatus::KeyMalformed,
                msg,
                local_build,
                key_build_clean,
                Some(raw_trimmed.chars().take(8).collect()),
                None,
                Vec::new(),
            );
        }
    };
    let key_prefix = normalized_main[..8].to_string();
    let main_key_bytes = match decode_hex_32(&normalized_main) {
        Some(b) => b,
        None => {
            return build_report(
                PakKeyStatus::KeyMalformed,
                "Clave AES mal formada: contiene caracteres no hexadecimales.".to_string(),
                local_build,
                key_build_clean,
                Some(key_prefix),
                None,
                Vec::new(),
            );
        }
    };

    // 2. Compare key_build vs local Build.version BEFORE mounting anything
    let is_stale_build = match (&key_build_clean, &local_build) {
        (Some(kb), Some(lb)) => kb != lb,
        _ => false,
    };
    if is_stale_build {
        let kb = key_build_clean.as_deref().unwrap_or("desconocida");
        let lb = local_build.as_deref().unwrap_or("desconocida");
        let msg = format!(
            "Clave desactualizada: pertenece a la build {}, pero tu Build.version local es {}; espera la nueva clave o pégala manualmente.",
            kb, lb
        );
        logger.warn(
            "pak_key_diagnostic",
            local_build.as_deref(),
            None,
            None,
            Some(&format!(
                "status=KEY_STALE_BUILD keyBuild={} localBuild={} keyPrefix={}",
                kb, lb, key_prefix
            )),
        );
        return build_report(
            PakKeyStatus::KeyStaleBuild,
            msg,
            local_build,
            key_build_clean,
            Some(key_prefix),
            None,
            Vec::new(),
        );
    }

    // 3. Index dynamic keys by normalized 32-char uppercase GUID
    let mut dyn_map: HashMap<String, String> = HashMap::new();
    for dk in dynamic_keys {
        if let Some(norm) = normalize_aes_key(&dk.key) {
            dyn_map.insert(normalize_pak_guid(&dk.pak_guid), norm);
        }
    }

    // 4. Enumerate all .pak files in paks_dir, putting witness pakchunk0-WindowsClient.pak first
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

    let witness_path = pak_paths
        .iter()
        .find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case(WITNESS_PAK_NAME))
                .unwrap_or(false)
        })
        .cloned();
    let witness_name = witness_path
        .as_ref()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(|s| s.to_string());

    let main_key_hash = sha256_hex(&normalized_main);
    let mut witness_failed = false;
    let mut entries = Vec::with_capacity(pak_paths.len());

    for pak_path in &pak_paths {
        let pak_name = pak_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown.pak")
            .to_string();
        let is_witness = pak_name.eq_ignore_ascii_case(WITNESS_PAK_NAME);
        let mtime = fs::metadata(pak_path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let footer = match read_pak_footer(pak_path) {
            Ok(f) => f,
            Err(_) => {
                let entry = PakValidationEntry {
                    pak_name: pak_name.clone(),
                    pak_path: pak_path.to_string_lossy().to_string(),
                    status: PakKeyStatus::PakCorrupt,
                    guid: ZERO_GUID.to_string(),
                    encrypted_index: false,
                    is_witness,
                    message: format!(
                        "El archivo {} está truncado o tiene un footer FPakInfo inválido.",
                        pak_name
                    ),
                };
                log_pak_entry(logger, &entry, local_build.as_deref(), &key_prefix);
                entries.push(entry);
                continue;
            }
        };

        let guid = footer.key_guid.clone();
        if footer.b_encrypted_index == 0 {
            let entry = PakValidationEntry {
                pak_name: pak_name.clone(),
                pak_path: pak_path.to_string_lossy().to_string(),
                status: PakKeyStatus::PakNotEncrypted,
                guid,
                encrypted_index: false,
                is_witness,
                message: "Este pak no está cifrado, puedes abrirlo sin clave.".to_string(),
            };
            log_pak_entry(logger, &entry, local_build.as_deref(), &key_prefix);
            entries.push(entry);
            continue;
        }

        let is_dynamic_guid = guid != ZERO_GUID;
        let effective_key_hex = if is_dynamic_guid {
            dyn_map.get(&guid).cloned()
        } else {
            Some(normalized_main.clone())
        };

        let cache_key_hash = effective_key_hex
            .as_deref()
            .map(sha256_hex)
            .unwrap_or_else(|| format!("missing:{}", main_key_hash));
        let ck: CacheKey = (cache_key_hash, pak_path.clone(), mtime);

        if let Ok(guard) = validation_cache().lock() {
            if let Some(cached) = guard.get(&ck) {
                if is_witness && cached.status == PakKeyStatus::KeyWrong {
                    witness_failed = true;
                }
                log_pak_entry(logger, cached, local_build.as_deref(), &key_prefix);
                entries.push(cached.clone());
                continue;
            }
        }

        let (status, message) = if is_dynamic_guid {
            match effective_key_hex.as_deref().and_then(decode_hex_32) {
                None => (
                    PakKeyStatus::DynamicKeyMissing,
                    format!(
                        "Falta la dynamicKey del pak {} (GUID {}); la mainKey es correcta.",
                        pak_name, guid
                    ),
                ),
                Some(dk_bytes) => match verify_pak_index_aes(pak_path, &footer, &dk_bytes) {
                    Ok(true) => (
                        PakKeyStatus::Valid,
                        format!("Descifrado válido con dynamicKey (GUID {}).", guid),
                    ),
                    Ok(false) => (
                        PakKeyStatus::DynamicKeyWrong,
                        format!(
                            "La dynamicKey del pak {} (GUID {}) no descifra el índice.",
                            pak_name, guid
                        ),
                    ),
                    Err(_) => (
                        PakKeyStatus::PakCorrupt,
                        format!(
                            "El archivo {} tiene un indexOffset inválido o está truncado.",
                            pak_name
                        ),
                    ),
                },
            }
        } else {
            match verify_pak_index_aes(pak_path, &footer, &main_key_bytes) {
                Ok(true) => (
                    PakKeyStatus::Valid,
                    "Descifrado válido con la mainKey.".to_string(),
                ),
                Ok(false) => {
                    if is_witness {
                        witness_failed = true;
                    }
                    let lb = local_build.as_deref().unwrap_or("actual");
                    let msg = if let Some(ref kb) = key_build_clean {
                        format!(
                            "Clave incorrecta para la build {}; la última publicada es de la {}, espera la nueva o pégala manualmente.",
                            lb, kb
                        )
                    } else {
                        format!(
                            "Clave incorrecta para la build {}; espera la nueva o pégala manualmente.",
                            lb
                        )
                    };
                    (PakKeyStatus::KeyWrong, msg)
                }
                Err(_) => (
                    PakKeyStatus::PakCorrupt,
                    format!(
                        "El archivo {} tiene un indexOffset inválido o está truncado.",
                        pak_name
                    ),
                ),
            }
        };

        let entry = PakValidationEntry {
            pak_name,
            pak_path: pak_path.to_string_lossy().to_string(),
            status,
            guid,
            encrypted_index: true,
            is_witness,
            message,
        };
        if let Ok(mut guard) = validation_cache().lock() {
            guard.insert(ck, entry.clone());
        }
        log_pak_entry(logger, &entry, local_build.as_deref(), &key_prefix);
        entries.push(entry);
    }

    // 5. Compute global status & actionable message
    let any_key_wrong = witness_failed
        || entries
            .iter()
            .any(|e| e.status == PakKeyStatus::KeyWrong);
    let any_dyn_wrong = entries
        .iter()
        .any(|e| e.status == PakKeyStatus::DynamicKeyWrong);
    let any_dyn_missing = entries
        .iter()
        .any(|e| e.status == PakKeyStatus::DynamicKeyMissing);
    let any_corrupt = entries
        .iter()
        .any(|e| e.status == PakKeyStatus::PakCorrupt);
    let any_valid = entries.iter().any(|e| e.status == PakKeyStatus::Valid);

    let (global_status, global_message) = if any_key_wrong {
        let lb = local_build.as_deref().unwrap_or("actual");
        let msg = if let Some(ref kb) = key_build_clean {
            format!(
                "Clave incorrecta para la build {}; la última publicada es de la {}, espera la nueva o pégala manualmente.",
                lb, kb
            )
        } else {
            format!(
                "Clave incorrecta para la build {}; espera la nueva o pégala manualmente.",
                lb
            )
        };
        (PakKeyStatus::KeyWrong, msg)
    } else if any_dyn_wrong {
        let first = entries
            .iter()
            .find(|e| e.status == PakKeyStatus::DynamicKeyWrong)
            .unwrap();
        (PakKeyStatus::DynamicKeyWrong, first.message.clone())
    } else if any_dyn_missing {
        let first = entries
            .iter()
            .find(|e| e.status == PakKeyStatus::DynamicKeyMissing)
            .unwrap();
        (PakKeyStatus::DynamicKeyMissing, first.message.clone())
    } else if any_valid {
        (
            PakKeyStatus::Valid,
            format!(
                "Clave AES válida para la build {} (pak testigo verificado).",
                local_build.as_deref().unwrap_or("actual")
            ),
        )
    } else if any_corrupt {
        (
            PakKeyStatus::PakCorrupt,
            "Se detectaron archivos .pak corruptos o truncados.".to_string(),
        )
    } else {
        (
            PakKeyStatus::PakNotEncrypted,
            "Este pak no está cifrado, puedes abrirlo sin clave.".to_string(),
        )
    };

    build_report(
        global_status,
        global_message,
        local_build,
        key_build_clean,
        Some(key_prefix),
        witness_name,
        entries,
    )
}

fn log_pak_entry(
    logger: &PipelineLogger,
    entry: &PakValidationEntry,
    build: Option<&str>,
    key_prefix: &str,
) {
    let detail = format!(
        "status={} guid={} keyPrefix={}",
        entry.status.as_code(),
        entry.guid,
        key_prefix
    );
    match entry.status {
        PakKeyStatus::Valid | PakKeyStatus::PakNotEncrypted => {
            logger.info(
                "pak_key_diagnostic",
                build,
                None,
                Some(&entry.pak_name),
                Some(&detail),
            );
        }
        _ => {
            logger.warn(
                "pak_key_diagnostic",
                build,
                None,
                Some(&entry.pak_name),
                Some(&detail),
            );
        }
    }
}

fn build_report(
    global_status: PakKeyStatus,
    global_message: String,
    local_build: Option<String>,
    key_build: Option<String>,
    key_prefix: Option<String>,
    witness_pak: Option<String>,
    paks: Vec<PakValidationEntry>,
) -> KeyValidationReport {
    let valid_count = paks
        .iter()
        .filter(|p| p.status == PakKeyStatus::Valid)
        .count();
    let unencrypted_count = paks
        .iter()
        .filter(|p| p.status == PakKeyStatus::PakNotEncrypted)
        .count();
    let failed_count = paks
        .iter()
        .filter(|p| {
            !matches!(
                p.status,
                PakKeyStatus::Valid | PakKeyStatus::PakNotEncrypted
            )
        })
        .count();
    let total_paks = paks.len();

    let mut lines = vec![
        format!("=== Informe de Validación de Clave AES ==="),
        format!("Estado global : {}", global_status.as_code()),
        format!("Resumen       : {}", global_message),
        format!(
            "Build local   : {}",
            local_build.as_deref().unwrap_or("desconocida")
        ),
        format!(
            "Build clave   : {}",
            key_build.as_deref().unwrap_or("desconocida")
        ),
        format!(
            "Prefijo clave : {}",
            key_prefix.as_deref().unwrap_or("ninguno")
        ),
        format!(
            "Paks          : {} total | {} válidos | {} sin cifrar | {} con fallo",
            total_paks, valid_count, unencrypted_count, failed_count
        ),
        String::new(),
    ];
    for p in &paks {
        lines.push(format!(
            "- {} -> {} (GUID: {}) — {}",
            p.pak_name,
            p.status.as_code(),
            p.guid,
            p.message
        ));
    }

    KeyValidationReport {
        global_status,
        global_message,
        local_build,
        key_build,
        key_prefix,
        witness_pak,
        valid_count,
        unencrypted_count,
        failed_count,
        total_paks,
        paks,
        text_report: lines.join("\n"),
    }
}

// ============================================================================
// Pure-Rust FIPS-197 AES-256-ECB (single 16-byte block encrypt/decrypt)
// ============================================================================

const SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

const RCON: [u8; 8] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80];

fn aes256_expand_key(key: &[u8; 32]) -> [[u8; 16]; 15] {
    let mut w = [[0u8; 4]; 60];
    for i in 0..8 {
        w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]];
    }
    for i in 8..60 {
        let mut temp = w[i - 1];
        if i % 8 == 0 {
            temp = [
                SBOX[temp[1] as usize] ^ RCON[(i / 8) - 1],
                SBOX[temp[2] as usize],
                SBOX[temp[3] as usize],
                SBOX[temp[0] as usize],
            ];
        } else if i % 8 == 4 {
            temp = [
                SBOX[temp[0] as usize],
                SBOX[temp[1] as usize],
                SBOX[temp[2] as usize],
                SBOX[temp[3] as usize],
            ];
        }
        w[i] = [
            w[i - 8][0] ^ temp[0],
            w[i - 8][1] ^ temp[1],
            w[i - 8][2] ^ temp[2],
            w[i - 8][3] ^ temp[3],
        ];
    }
    let mut round_keys = [[0u8; 16]; 15];
    for r in 0..15 {
        for c in 0..4 {
            round_keys[r][4 * c..4 * c + 4].copy_from_slice(&w[4 * r + c]);
        }
    }
    round_keys
}

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1b;
        }
        b >>= 1;
    }
    p
}

fn add_round_key(state: &mut [u8; 16], rk: &[u8; 16]) {
    for i in 0..16 {
        state[i] ^= rk[i];
    }
}

pub fn aes256_encrypt_block(input: &[u8; 16], key: &[u8; 32]) -> [u8; 16] {
    let rks = aes256_expand_key(key);
    let mut s = *input;
    add_round_key(&mut s, &rks[0]);
    for r in 1..14 {
        for b in &mut s {
            *b = SBOX[*b as usize];
        }
        // ShiftRows
        s = [
            s[0], s[5], s[10], s[15], s[4], s[9], s[14], s[3], s[8], s[13], s[2], s[7], s[12],
            s[1], s[6], s[11],
        ];
        // MixColumns
        for c in 0..4 {
            let i = c * 4;
            let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
            s[i] = gf_mul(a0, 2) ^ gf_mul(a1, 3) ^ a2 ^ a3;
            s[i + 1] = a0 ^ gf_mul(a1, 2) ^ gf_mul(a2, 3) ^ a3;
            s[i + 2] = a0 ^ a1 ^ gf_mul(a2, 2) ^ gf_mul(a3, 3);
            s[i + 3] = gf_mul(a0, 3) ^ a1 ^ a2 ^ gf_mul(a3, 2);
        }
        add_round_key(&mut s, &rks[r]);
    }
    for b in &mut s {
        *b = SBOX[*b as usize];
    }
    s = [
        s[0], s[5], s[10], s[15], s[4], s[9], s[14], s[3], s[8], s[13], s[2], s[7], s[12], s[1],
        s[6], s[11],
    ];
    add_round_key(&mut s, &rks[14]);
    s
}

pub fn aes256_decrypt_block(input: &[u8; 16], key: &[u8; 32]) -> [u8; 16] {
    let rks = aes256_expand_key(key);
    let mut s = *input;
    add_round_key(&mut s, &rks[14]);
    for r in (1..14).rev() {
        // InvShiftRows
        s = [
            s[0], s[13], s[10], s[7], s[4], s[1], s[14], s[11], s[8], s[5], s[2], s[15], s[12],
            s[9], s[6], s[3],
        ];
        for b in &mut s {
            *b = INV_SBOX[*b as usize];
        }
        add_round_key(&mut s, &rks[r]);
        // InvMixColumns
        for c in 0..4 {
            let i = c * 4;
            let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
            s[i] = gf_mul(a0, 0x0e) ^ gf_mul(a1, 0x0b) ^ gf_mul(a2, 0x0d) ^ gf_mul(a3, 0x09);
            s[i + 1] = gf_mul(a0, 0x09) ^ gf_mul(a1, 0x0e) ^ gf_mul(a2, 0x0b) ^ gf_mul(a3, 0x0d);
            s[i + 2] = gf_mul(a0, 0x0d) ^ gf_mul(a1, 0x09) ^ gf_mul(a2, 0x0e) ^ gf_mul(a3, 0x0b);
            s[i + 3] = gf_mul(a0, 0x0b) ^ gf_mul(a1, 0x0d) ^ gf_mul(a2, 0x09) ^ gf_mul(a3, 0x0e);
        }
    }
    s = [
        s[0], s[13], s[10], s[7], s[4], s[1], s[14], s[11], s[8], s[5], s[2], s[15], s[12], s[9],
        s[6], s[3],
    ];
    for b in &mut s {
        *b = INV_SBOX[*b as usize];
    }
    add_round_key(&mut s, &rks[0]);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use uuid::Uuid;

    const KEY_44_00: &str = "8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b";
    const KEY_44_10: &str = "1111111111111111111111111111111111111111111111111111111111111111";

    fn write_synthetic_pak(
        path: &Path,
        key_hex: Option<&str>,
        encrypted: bool,
        guid: [u8; 16],
        magic: u32,
    ) {
        let mut f = File::create(path).unwrap();
        let mut index_plain = [0u8; 32];
        index_plain[0..4].copy_from_slice(&14i32.to_le_bytes());
        index_plain[4..18].copy_from_slice(b"../../../Game\0");

        let mut index_bytes = index_plain;
        if encrypted {
            let k = decode_hex_32(key_hex.unwrap()).unwrap();
            let b0 = aes256_encrypt_block(index_plain[0..16].try_into().unwrap(), &k);
            let b1 = aes256_encrypt_block(index_plain[16..32].try_into().unwrap(), &k);
            index_bytes[0..16].copy_from_slice(&b0);
            index_bytes[16..32].copy_from_slice(&b1);
        }
        f.write_all(&index_bytes).unwrap();

        let mut footer = [0u8; 61];
        footer[0..4].copy_from_slice(&magic.to_le_bytes());
        footer[4..8].copy_from_slice(&11u32.to_le_bytes());
        footer[8..16].copy_from_slice(&0i64.to_le_bytes());
        footer[16..24].copy_from_slice(&32i64.to_le_bytes());
        footer[44] = if encrypted { 1 } else { 0 };
        footer[45..61].copy_from_slice(&guid);
        f.write_all(&footer).unwrap();
    }

    fn make_temp_game(build_version: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("pak_diag_test_{}", Uuid::new_v4()));
        let bin_dir = root.join("FortniteGame").join("Binaries").join("Win64");
        let paks_dir = root.join("FortniteGame").join("Content").join("Paks");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::create_dir_all(&paks_dir).unwrap();
        fs::write(
            bin_dir.join("Build.version"),
            format!("++Fortnite+Release-{}-CL-12345678-Windows", build_version),
        )
        .unwrap();
        (root, paks_dir)
    }

    #[test]
    fn pak_44_00_with_valid_key_is_valid() {
        let (root, paks) = make_temp_game("44.00");
        write_synthetic_pak(
            &paks.join(WITNESS_PAK_NAME),
            Some(KEY_44_00),
            true,
            [0u8; 16],
            FPAK_INFO_MAGIC,
        );
        let report = run_pak_key_diagnostics(
            &root,
            &paks,
            Some(KEY_44_00),
            Some("44.00"),
            &[],
            &PipelineLogger::new(crate::pipeline::env_config::LogLevel::Error, None),
        );
        assert_eq!(report.global_status, PakKeyStatus::Valid);
        assert_eq!(report.valid_count, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn key_44_00_against_44_10_pak_gives_key_wrong_or_stale_build() {
        let (root, paks) = make_temp_game("44.10");
        write_synthetic_pak(
            &paks.join(WITNESS_PAK_NAME),
            Some(KEY_44_10),
            true,
            [0u8; 16],
            FPAK_INFO_MAGIC,
        );
        // Case A: key_build known as 44.00 -> KEY_STALE_BUILD
        let stale = run_pak_key_diagnostics(
            &root,
            &paks,
            Some(KEY_44_00),
            Some("44.00"),
            &[],
            &PipelineLogger::new(crate::pipeline::env_config::LogLevel::Error, None),
        );
        assert_eq!(stale.global_status, PakKeyStatus::KeyStaleBuild);

        // Case B: key_build omitted -> witness pak fails AES -> KEY_WRONG
        let wrong = run_pak_key_diagnostics(
            &root,
            &paks,
            Some(KEY_44_00),
            None,
            &[],
            &PipelineLogger::new(crate::pipeline::env_config::LogLevel::Error, None),
        );
        assert_eq!(wrong.global_status, PakKeyStatus::KeyWrong);
        assert!(!wrong.global_message.contains("mountedEncryptedMain"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unencrypted_pak_returns_pak_not_encrypted_without_decrypting() {
        let (root, paks) = make_temp_game("44.10");
        let pak = paks.join("pakchunk0-WindowsClient.pak");
        write_synthetic_pak(&pak, None, false, [0u8; 16], FPAK_INFO_MAGIC);
        assert_eq!(validate_single_pak(&pak, None), PakKeyStatus::PakNotEncrypted);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn truncated_or_bad_magic_pak_returns_pak_corrupt() {
        let (root, paks) = make_temp_game("44.10");
        let trunc = paks.join("truncated.pak");
        fs::write(&trunc, &[0u8; 20]).unwrap();
        assert_eq!(
            validate_single_pak(&trunc, Some(KEY_44_00)),
            PakKeyStatus::PakCorrupt
        );

        let bad_magic = paks.join("bad_magic.pak");
        write_synthetic_pak(&bad_magic, Some(KEY_44_00), true, [0u8; 16], 0xDEADBEEF);
        assert_eq!(
            validate_single_pak(&bad_magic, Some(KEY_44_00)),
            PakKeyStatus::PakCorrupt
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn key_with_60_chars_returns_key_malformed() {
        let (root, paks) = make_temp_game("44.10");
        let short_key = "a".repeat(60);
        let report = run_pak_key_diagnostics(
            &root,
            &paks,
            Some(&short_key),
            None,
            &[],
            &PipelineLogger::new(crate::pipeline::env_config::LogLevel::Error, None),
        );
        assert_eq!(report.global_status, PakKeyStatus::KeyMalformed);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn dynamic_key_missing_does_not_block_valid_witness_pak() {
        let (root, paks) = make_temp_game("44.10");
        write_synthetic_pak(
            &paks.join(WITNESS_PAK_NAME),
            Some(KEY_44_10),
            true,
            [0u8; 16],
            FPAK_INFO_MAGIC,
        );
        let dyn_guid = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        write_synthetic_pak(
            &paks.join("pakchunk1001-WindowsClient.pak"),
            Some(KEY_44_00),
            true,
            dyn_guid,
            FPAK_INFO_MAGIC,
        );
        let report = run_pak_key_diagnostics(
            &root,
            &paks,
            Some(KEY_44_10),
            Some("44.10"),
            &[],
            &PipelineLogger::new(crate::pipeline::env_config::LogLevel::Error, None),
        );
        assert_eq!(report.valid_count, 1);
        assert_eq!(report.global_status, PakKeyStatus::DynamicKeyMissing);
        assert!(report.global_message.contains("Falta la dynamicKey"));
        let _ = fs::remove_dir_all(&root);
    }
}
