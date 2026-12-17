use crate::pipeline::key_resolver::DynamicAesKey;
use serde::{Deserialize, Serialize};
use std::io::Write;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateKeyRequest {
    pub paks_dir: PathBuf,
    pub probe_file: Option<PathBuf>,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateKeyResponse {
    pub ok: bool,
    #[serde(default)]
    pub mounted_count: usize,
    #[serde(default)]
    pub probe_mounted: bool,
    #[serde(default)]
    pub probe_file: Option<String>,
    #[serde(default)]
    pub probe_entry_count: usize,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnumerateCosmeticsRequest {
    pub paks_dir: PathBuf,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: PathBuf,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameCosmeticAssetRecord {
    pub id: String,
    pub asset_path: String,
    pub class_name: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub type_value: String,
    pub rarity_value: String,
    #[serde(default)]
    pub series_backend: Option<String>,
    #[serde(default)]
    pub set_backend: Option<String>,
    #[serde(default)]
    pub mesh_asset_path: Option<String>,
    #[serde(default)]
    pub has_mesh_asset: bool,
    #[serde(default)]
    pub icon_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnumerateCosmeticsResponse {
    pub ok: bool,
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub items: Vec<GameCosmeticAssetRecord>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportGltfRequest {
    pub paks_dir: PathBuf,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: PathBuf,
    pub asset_path: String,
    pub output_dir: PathBuf,
    #[serde(default)]
    pub variant_tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportGltfResponse {
    pub ok: bool,
    #[serde(default)]
    pub gltf_path: Option<PathBuf>,
    #[serde(default)]
    pub exported_files: Vec<PathBuf>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectVariantsRequest {
    pub paks_dir: PathBuf,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: PathBuf,
    pub asset_path: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeVariantOption {
    pub tag: String,
    pub name: String,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeVariantChannel {
    pub channel: String,
    #[serde(rename = "type")]
    pub variant_type: String,
    #[serde(default)]
    pub options: Vec<BridgeVariantOption>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectVariantsResponse {
    pub ok: bool,
    #[serde(default)]
    pub variants: Vec<BridgeVariantChannel>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyUsmapRequest {
    pub usmap_path: PathBuf,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyUsmapResponse {
    pub ok: bool,
    #[serde(default)]
    pub type_count: usize,
    #[serde(default)]
    pub enum_count: usize,
    #[serde(default)]
    pub error: Option<String>,
}

/// Abstract CUE4Parse execution interface allowing deterministic offline testing
/// alongside the real local CUE4Parse bridge.
pub trait Cue4ParseBackend: Send + Sync {
    fn validate_key(&self, req: &ValidateKeyRequest) -> Result<ValidateKeyResponse, String>;
    fn verify_usmap(&self, _req: &VerifyUsmapRequest) -> Result<VerifyUsmapResponse, String> {
        Ok(VerifyUsmapResponse {
            ok: true,
            type_count: 1,
            enum_count: 1,
            error: None,
        })
    }
    fn enumerate_cosmetics(
        &self,
        req: &EnumerateCosmeticsRequest,
    ) -> Result<EnumerateCosmeticsResponse, String>;
    fn inspect_variants(
        &self,
        _req: &InspectVariantsRequest,
    ) -> Result<InspectVariantsResponse, String> {
        Ok(InspectVariantsResponse {
            ok: true,
            variants: Vec::new(),
            error: None,
        })
    }
    fn export_gltf(&self, req: &ExportGltfRequest) -> Result<ExportGltfResponse, String>;
    fn export_audio(
        &self,
        _req: &ExportAudioRequest,
    ) -> Result<ExportAudioResponse, String> {
        Ok(ExportAudioResponse {
            ok: true,
            tracks: Vec::new(),
            reason: None,
            error: None,
        })
    }
    fn export_icons(
        &self,
        _req: &ExportIconsRequest,
    ) -> Result<ExportIconsResponse, String> {
        Ok(ExportIconsResponse {
            ok: true,
            icons: std::collections::HashMap::new(),
            error: None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconExportItem {
    pub id: String,
    pub asset_path: String,
}

#[derive(Debug, Clone)]
pub struct ExportIconsRequest {
    pub paks_dir: PathBuf,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: PathBuf,
    pub output_dir: PathBuf,
    pub items: Vec<IconExportItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportIconsResponse {
    pub ok: bool,
    #[serde(default)]
    pub icons: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ExportAudioRequest {
    pub paks_dir: PathBuf,
    pub game_version: String,
    pub main_key: String,
    pub dynamic_keys: Vec<DynamicAesKey>,
    pub usmap_path: PathBuf,
    pub asset_path: String,
    pub output_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedAudioTrack {
    pub name: String,
    pub label: String,
    pub role: String,
    pub format: String,
    #[serde(default)]
    pub original_format: String,
    pub audio_path: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub start_time: f64,
    #[serde(default)]
    pub looping: bool,
    #[serde(default)]
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudioResponse {
    pub ok: bool,
    #[serde(default)]
    pub tracks: Vec<ExportedAudioTrack>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeRpcPayload<'a> {
    command: &'a str,
    paks_dir: String,
    probe_file: Option<String>,
    game_version: &'a str,
    main_key: &'a str,
    dynamic_keys: &'a [DynamicAesKey],
    usmap_path: Option<String>,
    asset_path: Option<&'a str>,
    output_dir: Option<String>,
    variant_tags: Option<&'a [String]>,
}

/// Production driver invoking the minimal local CUE4Parse bridge over JSON stdio.
pub struct ProcessCue4ParseBackend {
    bridge_path: Option<PathBuf>,
}

impl ProcessCue4ParseBackend {
    pub fn new(bridge_path: Option<PathBuf>) -> Self {
        Self { bridge_path }
    }

    pub fn locate_bridge(&self) -> Option<PathBuf> {
        if let Some(ref explicit) = self.bridge_path {
            if explicit.is_file() {
                return Some(explicit.clone());
            }
        }
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("Cue4ParseBridge.exe"));
                candidates.push(dir.join("Cue4ParseBridge.dll"));
                candidates.push(dir.join("cue4parse-bridge").join("Cue4ParseBridge.exe"));
                candidates.push(dir.join("cue4parse-bridge").join("Cue4ParseBridge.dll"));
            }
        }
        // Sibling bridge next to the executable (if user placed custom bridge alongside)
        if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
            return Some(found);
        }

        // Self-contained portable release: auto-extract embedded Cue4ParseBridge + native audio tools
        #[cfg(feature = "embedded-bridge")]
        {
            if let Ok(extracted) = ensure_embedded_bridge_extracted() {
                return Some(extracted);
            }
        }

        // Development tree fallback relative to Cargo manifest directory
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let dev_candidates = [
            manifest_dir
                .join("cue4parse-bridge")
                .join("bin")
                .join("Release")
                .join("net10.0")
                .join("Cue4ParseBridge.exe"),
            manifest_dir
                .join("cue4parse-bridge")
                .join("bin")
                .join("Release")
                .join("net10.0")
                .join("Cue4ParseBridge.dll"),
            manifest_dir
                .join("cue4parse-bridge")
                .join("bin")
                .join("Debug")
                .join("net10.0")
                .join("Cue4ParseBridge.exe"),
            manifest_dir
                .join("cue4parse-bridge")
                .join("bin")
                .join("Debug")
                .join("net10.0")
                .join("Cue4ParseBridge.dll"),
        ];

        dev_candidates.into_iter().find(|p| p.is_file())
    }

    fn invoke<P: Serialize, R: for<'de> Deserialize<'de>>(
        &self,
        payload: &P,
    ) -> Result<R, String> {
        let bridge = self.locate_bridge().ok_or_else(|| {
            "CUE4Parse bridge executable/assembly not found (build cue4parse-bridge or set FN_CUE4PARSE_BRIDGE)"
                .to_string()
        })?;

        let mut cmd = if bridge
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("dll"))
            .unwrap_or(false)
        {
            let mut c = Command::new("dotnet");
            c.arg(&bridge);
            c
        } else {
            Command::new(&bridge)
        };

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("failed to spawn CUE4Parse bridge {}: {}", bridge.display(), e))?;

        let serialized = serde_json::to_string(payload)
            .map_err(|e| format!("failed to serialize CUE4Parse bridge request: {}", e))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(serialized.as_bytes())
                .map_err(|e| format!("failed to write CUE4Parse bridge stdin: {}", e))?;
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("failed waiting for CUE4Parse bridge: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let json_line = stdout
            .lines()
            .rev()
            .find(|l| l.trim_start().starts_with('{'))
            .unwrap_or(stdout.trim());

        if json_line.is_empty() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "CUE4Parse bridge exited with {:?} and empty stdout (stderr: {})",
                output.status.code(),
                stderr.trim()
            ));
        }

        serde_json::from_str::<R>(json_line).map_err(|e| {
            format!(
                "failed to decode CUE4Parse bridge response JSON: {} (raw: {})",
                e,
                json_line.chars().take(240).collect::<String>()
            )
        })
    }
}

impl Cue4ParseBackend for ProcessCue4ParseBackend {
    fn validate_key(&self, req: &ValidateKeyRequest) -> Result<ValidateKeyResponse, String> {
        let payload = BridgeRpcPayload {
            command: "validate-key",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            probe_file: req
                .probe_file
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: None,
            asset_path: None,
            output_dir: None,
            variant_tags: None,
        };
        self.invoke(&payload)
    }

    fn verify_usmap(&self, req: &VerifyUsmapRequest) -> Result<VerifyUsmapResponse, String> {
        let payload = BridgeRpcPayload {
            command: "verify-usmap",
            paks_dir: String::new(),
            probe_file: None,
            game_version: "",
            main_key: "",
            dynamic_keys: &[],
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            asset_path: None,
            output_dir: None,
            variant_tags: None,
        };
        self.invoke(&payload)
    }

    fn enumerate_cosmetics(
        &self,
        req: &EnumerateCosmeticsRequest,
    ) -> Result<EnumerateCosmeticsResponse, String> {
        let payload = BridgeRpcPayload {
            command: "enumerate-cosmetics",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            probe_file: None,
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            asset_path: None,
            output_dir: None,
            variant_tags: None,
        };
        self.invoke(&payload)
    }

    fn inspect_variants(
        &self,
        req: &InspectVariantsRequest,
    ) -> Result<InspectVariantsResponse, String> {
        let payload = BridgeRpcPayload {
            command: "inspect-variants",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            probe_file: None,
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            asset_path: Some(&req.asset_path),
            output_dir: None,
            variant_tags: None,
        };
        self.invoke(&payload)
    }

    fn export_gltf(&self, req: &ExportGltfRequest) -> Result<ExportGltfResponse, String> {
        let payload = BridgeRpcPayload {
            command: "export-gltf",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            probe_file: None,
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            asset_path: Some(&req.asset_path),
            output_dir: Some(req.output_dir.to_string_lossy().to_string()),
            variant_tags: if req.variant_tags.is_empty() {
                None
            } else {
                Some(&req.variant_tags)
            },
        };
        self.invoke(&payload)
    }

    fn export_audio(&self, req: &ExportAudioRequest) -> Result<ExportAudioResponse, String> {
        let payload = BridgeRpcPayload {
            command: "export-audio",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            probe_file: None,
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            asset_path: Some(&req.asset_path),
            output_dir: Some(req.output_dir.to_string_lossy().to_string()),
            variant_tags: None,
        };
        self.invoke(&payload)
    }

    fn export_icons(&self, req: &ExportIconsRequest) -> Result<ExportIconsResponse, String> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct ExportIconsRpcPayload<'a> {
            command: &'a str,
            paks_dir: String,
            game_version: &'a str,
            main_key: &'a str,
            dynamic_keys: &'a [DynamicAesKey],
            usmap_path: Option<String>,
            output_dir: Option<String>,
            icon_items: &'a [IconExportItem],
        }
        let payload = ExportIconsRpcPayload {
            command: "export-icons",
            paks_dir: req.paks_dir.to_string_lossy().to_string(),
            game_version: &req.game_version,
            main_key: &req.main_key,
            dynamic_keys: &req.dynamic_keys,
            usmap_path: Some(req.usmap_path.to_string_lossy().to_string()),
            output_dir: Some(req.output_dir.to_string_lossy().to_string()),
            icon_items: &req.items,
        };
        self.invoke(&payload)
    }
}

#[cfg(feature = "embedded-bridge")]
const EMBEDDED_BRIDGE_BUNDLE_GZ: &[u8] = include_bytes!("../../embedded/bridge_bundle.bin.gz");

#[cfg(feature = "embedded-bridge")]
pub fn ensure_embedded_bridge_extracted() -> Result<PathBuf, String> {
    use flate2::read::GzDecoder;
    use sha2::{Digest, Sha256};
    use std::io::Read;
    use std::sync::OnceLock;

    static EXTRACTED: OnceLock<Result<PathBuf, String>> = OnceLock::new();
    EXTRACTED
        .get_or_init(|| {
            let mut hasher = Sha256::new();
            hasher.update(EMBEDDED_BRIDGE_BUNDLE_GZ);
            let expected_hash: String = hasher
                .finalize()
                .iter()
                .map(|b| format!("{:02x}", b))
                .collect();

            let short_hash = &expected_hash[..expected_hash.len().min(12)];
            let bin_root = dirs::data_local_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("FortniteCosmeticsExplorer")
                .join("bin");
            // Content-addressed subdir prevents Windows file-lock failures when replacing a running Cue4ParseBridge.exe
            let bin_dir = bin_root.join(short_hash);
            std::fs::create_dir_all(&bin_dir)
                .map_err(|e| format!("failed creating portable bridge dir: {}", e))?;

            let bridge_exe = bin_dir.join("Cue4ParseBridge.exe");
            let stamp_path = bin_dir.join(".bundle_sha256");

            if bridge_exe.is_file() {
                if let Ok(existing_hash) = std::fs::read_to_string(&stamp_path) {
                    if existing_hash.trim().eq_ignore_ascii_case(&expected_hash) {
                        return Ok(bridge_exe);
                    }
                }
            }

            let mut decoder = GzDecoder::new(EMBEDDED_BRIDGE_BUNDLE_GZ);
            let mut magic = [0u8; 8];
            decoder
                .read_exact(&mut magic)
                .map_err(|e| format!("embedded bridge bundle corrupted (magic): {}", e))?;
            if &magic != b"FCEB0001" {
                return Err("embedded bridge bundle magic mismatch".to_string());
            }

            let mut count_buf = [0u8; 4];
            decoder
                .read_exact(&mut count_buf)
                .map_err(|e| format!("embedded bridge bundle corrupted (count): {}", e))?;
            let file_count = u32::from_le_bytes(count_buf) as usize;

            for _ in 0..file_count {
                let mut name_len_buf = [0u8; 4];
                decoder
                    .read_exact(&mut name_len_buf)
                    .map_err(|e| format!("embedded bridge bundle corrupted (name_len): {}", e))?;
                let name_len = u32::from_le_bytes(name_len_buf) as usize;
                let mut name_bytes = vec![0u8; name_len];
                decoder
                    .read_exact(&mut name_bytes)
                    .map_err(|e| format!("embedded bridge bundle corrupted (name): {}", e))?;
                let rel_name = String::from_utf8(name_bytes)
                    .map_err(|e| format!("embedded bridge bundle invalid utf8 name: {}", e))?;

                // Guard against path traversal
                let rel_path = Path::new(&rel_name);
                if rel_path.is_absolute()
                    || rel_path
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir))
                {
                    return Err(format!("unsafe embedded bundle entry: {}", rel_name));
                }

                let mut data_len_buf = [0u8; 8];
                decoder
                    .read_exact(&mut data_len_buf)
                    .map_err(|e| format!("embedded bridge bundle corrupted (data_len): {}", e))?;
                let data_len = u64::from_le_bytes(data_len_buf) as usize;

                let mut data = vec![0u8; data_len];
                decoder
                    .read_exact(&mut data)
                    .map_err(|e| format!("embedded bridge bundle corrupted (data): {}", e))?;

                let dest = bin_dir.join(rel_path);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| format!("failed creating subdir for {}: {}", rel_name, e))?;
                }
                let tmp = bin_dir.join(format!(
                    ".{}.tmp.{}",
                    dest.file_name().and_then(|s| s.to_str()).unwrap_or("bin"),
                    uuid::Uuid::new_v4()
                ));
                std::fs::write(&tmp, &data)
                    .map_err(|e| format!("failed writing temp {}: {}", rel_name, e))?;
                if dest.exists() {
                    let _ = std::fs::remove_file(&dest);
                }
                std::fs::rename(&tmp, &dest)
                    .map_err(|e| format!("failed committing {}: {}", rel_name, e))?;
            }

            let _ = std::fs::write(&stamp_path, &expected_hash);
            if !bridge_exe.is_file() {
                return Err("Cue4ParseBridge.exe missing after embedded extraction".to_string());
            }
            Ok(bridge_exe)
        })
        .clone()
}
