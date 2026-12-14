use crate::epic_detector::{
    collect_epic_diagnostics, detect_fortnite_from_installations_jsonl, detect_fortnite_full,
    detect_fortnite_in_manifest_dirs, get_legacy_epic_manifest_directories,
    get_localappdata_eglv2_dir, read_file_string_shared,
};
use crate::pipeline::logger::PipelineLogger;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Origin that yielded the detected Fortnite build version, ordered by strict precedence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BuildSource {
    BuildVersion,
    LauncherManifest,
    PakOrUtocName,
    LauncherLog,
}

impl BuildSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::BuildVersion => "build_version",
            Self::LauncherManifest => "launcher_manifest",
            Self::PakOrUtocName => "pak_or_utoc_name",
            Self::LauncherLog => "launcher_log",
        }
    }
}

/// Unreal Engine major.minor version expected for a Fortnite build.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UeVersion {
    pub major: u32,
    pub minor: u32,
}

impl UeVersion {
    pub fn new(major: u32, minor: u32) -> Self {
        Self { major, minor }
    }

    pub fn display(&self) -> String {
        format!("{}.{}", self.major, self.minor)
    }

    /// Maps UE major.minor to the CUE4Parse `EGame` enum identifier string.
    pub fn cue4parse_egame(&self) -> String {
        match (self.major, self.minor) {
            (4, 27) => "GAME_UE4_27".to_string(),
            (5, 0) => "GAME_UE5_0".to_string(),
            (5, 1) => "GAME_UE5_1".to_string(),
            (5, 2) => "GAME_UE5_2".to_string(),
            (5, 3) => "GAME_UE5_3".to_string(),
            (5, 4) => "GAME_UE5_4".to_string(),
            (5, 5) => "GAME_UE5_5".to_string(),
            (5, 6) => "GAME_UE5_6".to_string(),
            (5, 7) => "GAME_UE5_7".to_string(),
            (5, 8) => "GAME_UE5_8".to_string(),
            (5, m) if m > 8 => "GAME_UE6_LATEST".to_string(),
            (6, _) => "GAME_UE6_LATEST".to_string(),
            _ => "GAME_UE6_LATEST".to_string(),
        }
    }

    /// Maps an `EUnrealEngineObjectUE5Version` integer from a `.usmap` header to UE 5.x.
    /// Reference: Unreal Engine `ObjectVersion.h` / CUE4Parse `EUnrealEngineObjectUE5Version`.
    pub fn from_usmap_file_version(ue4_ver: i32, ue5_ver: i32) -> Option<Self> {
        if ue5_ver <= 0 {
            if ue4_ver >= 522 {
                return Some(Self::new(4, 27));
            }
            if ue4_ver >= 521 {
                return Some(Self::new(4, 26));
            }
            return None;
        }
        // Standard UE5 object version milestones:
        // 5.0: 1000..=1004
        // 5.1: 1005..=1008
        // 5.2: 1009
        // 5.3: 1010..=1011
        // 5.4: 1012
        // 5.5: 1013
        // 5.6: 1014..=1015
        // 5.7: 1016..=1017
        // 5.8: 1018..
        let minor = match ue5_ver {
            1000..=1004 => 0,
            1005..=1008 => 1,
            1009 => 2,
            1010..=1011 => 3,
            1012 => 4,
            1013 => 5,
            1014..=1015 => 6,
            1016..=1017 => 7,
            v if v >= 1018 => 8,
            _ => return None,
        };
        Some(Self::new(5, minor))
    }

    /// Representative `FileVersionUE5` for testing and header synthesis.
    pub fn representative_ue5_file_version(&self) -> i32 {
        match (self.major, self.minor) {
            (5, 0) => 1004,
            (5, 1) => 1008,
            (5, 2) => 1009,
            (5, 3) => 1010,
            (5, 4) => 1012,
            (5, 5) => 1013,
            (5, 6) => 1014,
            (5, 7) => 1016,
            (5, 8) => 1018,
            _ => 0,
        }
    }
}

/// Complete detection result for an installed Fortnite build.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedBuild {
    /// Canonical validated build string matching `^\d{1,3}\.\d{2}$` (e.g. "44.00").
    pub build: String,
    /// Full raw version string when available (e.g. "++Fortnite+Release-44.00-CL-61384392-Windows").
    pub raw_version: String,
    pub source: BuildSource,
    pub source_path: PathBuf,
    pub game_dir: PathBuf,
    pub paks_dir: PathBuf,
    pub manifest_path: Option<PathBuf>,
    pub expected_ue_version: UeVersion,
}

/// Optional search overrides so unit tests remain completely isolated from host state.
#[derive(Debug, Clone, Default)]
pub struct BuildDetectionOverrides {
    pub game_dir: Option<PathBuf>,
    pub manifest_files: Vec<PathBuf>,
    pub log_dirs: Vec<PathBuf>,
    pub disable_host_discovery: bool,
}

/// Strict validation against `^\d{1,3}\.\d{2}$`.
pub fn is_valid_build_version(candidate: &str) -> bool {
    let mut parts = candidate.split('.');
    let major = match parts.next() {
        Some(m) => m,
        None => return false,
    };
    let minor = match parts.next() {
        Some(m) => m,
        None => return false,
    };
    if parts.next().is_some() {
        return false;
    }
    (1..=3).contains(&major.len())
        && minor.len() == 2
        && major.bytes().all(|b| b.is_ascii_digit())
        && minor.bytes().all(|b| b.is_ascii_digit())
}

/// Extracts a validated `^\d{1,3}\.\d{2}$` Fortnite build version from raw metadata strings
/// such as `++Fortnite+Release-44.00-CL-61384392-Windows`, `Release-39.10`, or `44.00`.
pub fn extract_build_version(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if is_valid_build_version(trimmed) {
        return Some(trimmed.to_string());
    }

    // Prioritize explicit `Release-<build>` tokens first to avoid matching engine versions.
    let lower = trimmed.to_ascii_lowercase();
    for marker in ["release-", "fortnite-", "fortnite_", "build-", "build_", "v"] {
        let mut search_from = 0usize;
        while let Some(pos) = lower[search_from..].find(marker) {
            let start = search_from + pos + marker.len();
            if let Some(found) = scan_build_token_at(trimmed, start) {
                if marker != "v" || is_likely_fortnite_major(&found) {
                    return Some(found);
                }
            }
            search_from = start;
        }
    }

    // Fallback scan for any isolated token matching `^\d{1,3}\.\d{2}$`.
    let bytes = trimmed.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok {
                if let Some(found) = scan_build_token_at(trimmed, i) {
                    return Some(found);
                }
            }
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
        } else {
            i += 1;
        }
    }

    None
}

fn scan_build_token_at(input: &str, start: usize) -> Option<String> {
    let bytes = input.as_bytes();
    let mut end = start;
    let mut dots = 0usize;
    while end < bytes.len() {
        let b = bytes[end];
        if b.is_ascii_digit() {
            end += 1;
        } else if b == b'.' && dots == 0 {
            dots += 1;
            end += 1;
        } else {
            break;
        }
    }
    // Reject if immediately followed by another dot + digit (e.g. semver `5.5.1`).
    if end < bytes.len() && bytes[end] == b'.' {
        return None;
    }
    // Reject if immediately followed by another digit/letter that makes it part of a larger number.
    if end < bytes.len() && bytes[end].is_ascii_digit() {
        return None;
    }

    let token = &input[start..end];
    if is_valid_build_version(token) {
        Some(token.to_string())
    } else {
        None
    }
}

fn is_likely_fortnite_major(build: &str) -> bool {
    build
        .split('.')
        .next()
        .and_then(|m| m.parse::<u32>().ok())
        .map(|major| major >= 1)
        .unwrap_or(false)
}

/// Infers expected Unreal Engine version from a canonical Fortnite build string (`XX.YY`).
pub fn expected_ue_version_for_build(build: &str) -> UeVersion {
    let major = build
        .split('.')
        .next()
        .and_then(|m| m.parse::<u32>().ok())
        .unwrap_or(30);
    match major {
        0..=18 => UeVersion::new(4, 27),
        19..=22 => UeVersion::new(5, 0),
        23 => UeVersion::new(5, 1),
        24..=25 => UeVersion::new(5, 2),
        26..=28 => UeVersion::new(5, 3),
        29..=32 => UeVersion::new(5, 4),
        33..=35 => UeVersion::new(5, 5),
        36..=39 => UeVersion::new(5, 6),
        40..=43 => UeVersion::new(5, 7),
        _ => UeVersion::new(5, 8),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct UeBuildVersionFile {
    #[serde(default)]
    major_version: Option<u32>,
    #[serde(default)]
    minor_version: Option<u32>,
    #[serde(default)]
    branch_name: Option<String>,
    #[serde(default)]
    build_id: Option<String>,
    #[serde(default)]
    build_version: Option<String>,
    #[serde(default)]
    fortnite_build: Option<String>,
}

pub struct BuildDetector {
    logger: PipelineLogger,
}

impl BuildDetector {
    pub fn new(logger: PipelineLogger) -> Self {
        Self { logger }
    }

    /// Detects the installed Fortnite build following strict precedence:
    /// 1) `Build.version`
    /// 2) Launcher manifest (`installations.jsonl` / `.item` / `.egstore` / `Cloud/cloudcontent.json`)
    /// 3) `.pak` / `.utoc` filename
    /// 4) Launcher logs
    pub fn detect(&self, overrides: &BuildDetectionOverrides) -> Option<DetectedBuild> {
        let (game_dir, discovered_manifest) = self.resolve_game_dir(overrides);
        let paks_dir = resolve_paks_dir(&game_dir);

        // Optional UE engine version hint from Build.version (even if Build.version only holds engine major/minor)
        let mut engine_ue_hint: Option<UeVersion> = None;

        // Precedence 1: Build.version
        if let Some((found, _ue_hint)) = self.try_build_version(&game_dir, &paks_dir) {
            self.logger.info(
                "build_detected",
                Some(&found.build),
                Some(found.source.as_str()),
                Some(&found.source_path.to_string_lossy()),
                Some("Detected installed Fortnite build from Build.version"),
            );
            return Some(found);
        } else if let Some(ue_hint) = self.read_ue_version_hint_from_build_version(&game_dir) {
            engine_ue_hint = Some(ue_hint);
        }

        // Precedence 2: Launcher manifest
        if let Some(mut found) =
            self.try_launcher_manifest(&game_dir, &paks_dir, overrides, discovered_manifest.as_ref())
        {
            if let Some(ue) = engine_ue_hint {
                found.expected_ue_version = ue;
            }
            self.logger.info(
                "build_detected",
                Some(&found.build),
                Some(found.source.as_str()),
                Some(&found.source_path.to_string_lossy()),
                Some("Detected installed Fortnite build from launcher manifest"),
            );
            return Some(found);
        }

        // Precedence 3: .pak / .utoc filename
        if let Some(mut found) = self.try_pak_or_utoc_names(&game_dir, &paks_dir) {
            if let Some(ue) = engine_ue_hint {
                found.expected_ue_version = ue;
            }
            self.logger.info(
                "build_detected",
                Some(&found.build),
                Some(found.source.as_str()),
                Some(&found.source_path.to_string_lossy()),
                Some("Detected installed Fortnite build from pak/utoc filename"),
            );
            return Some(found);
        }

        // Precedence 4: Launcher logs
        if let Some(mut found) = self.try_launcher_logs(&game_dir, &paks_dir, overrides) {
            if let Some(ue) = engine_ue_hint {
                found.expected_ue_version = ue;
            }
            self.logger.info(
                "build_detected",
                Some(&found.build),
                Some(found.source.as_str()),
                Some(&found.source_path.to_string_lossy()),
                Some("Detected installed Fortnite build from launcher log"),
            );
            return Some(found);
        }

        self.logger.warn(
            "build_detection_failed",
            None,
            None,
            Some(&game_dir.to_string_lossy()),
            Some("No valid Fortnite build matching ^\\d{1,3}\\.\\d{2}$ found across all 4 precedence sources"),
        );
        None
    }

    fn resolve_game_dir(&self, overrides: &BuildDetectionOverrides) -> (PathBuf, Option<PathBuf>) {
        if let Some(ref gd) = overrides.game_dir {
            return (gd.clone(), None);
        }
        if !overrides.disable_host_discovery {
            let detected = detect_fortnite_full(None, None);
            if detected.detected && !detected.install_location.trim().is_empty() {
                return (
                    PathBuf::from(&detected.install_location),
                    detected.manifest_path.map(PathBuf::from),
                );
            }
        }
        (PathBuf::new(), None)
    }

    fn build_version_candidates(game_dir: &Path) -> Vec<PathBuf> {
        if game_dir.as_os_str().is_empty() {
            return vec![];
        }
        vec![
            game_dir.join("Engine").join("Build").join("Build.version"),
            game_dir
                .join("FortniteGame")
                .join("Build")
                .join("Build.version"),
            game_dir.join("Build.version"),
            game_dir
                .join("FortniteGame")
                .join("Binaries")
                .join("Win64")
                .join("Build.version"),
        ]
    }

    fn read_ue_version_hint_from_build_version(&self, game_dir: &Path) -> Option<UeVersion> {
        for path in Self::build_version_candidates(game_dir) {
            if !path.is_file() {
                continue;
            }
            let content = read_file_string_shared(&path).ok()?;
            let clean = content.trim_start_matches('\u{feff}');
            if let Ok(parsed) = serde_json::from_str::<UeBuildVersionFile>(clean) {
                if let (Some(maj), Some(min)) = (parsed.major_version, parsed.minor_version) {
                    if (4..=6).contains(&maj) {
                        return Some(UeVersion::new(maj, min));
                    }
                }
            }
        }
        None
    }

    fn try_build_version(
        &self,
        game_dir: &Path,
        paks_dir: &Path,
    ) -> Option<(DetectedBuild, Option<UeVersion>)> {
        for path in Self::build_version_candidates(game_dir) {
            if !path.is_file() {
                continue;
            }
            let content = match read_file_string_shared(&path) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let clean = content.trim_start_matches('\u{feff}');
            let parsed: UeBuildVersionFile = match serde_json::from_str(clean) {
                Ok(p) => p,
                Err(_) => {
                    // Also allow plain-text Build.version containing a release string
                    if let Some(build) = extract_build_version(clean) {
                        let expected_ue = expected_ue_version_for_build(&build);
                        return Some((
                            DetectedBuild {
                                build,
                                raw_version: clean.trim().to_string(),
                                source: BuildSource::BuildVersion,
                                source_path: path,
                                game_dir: game_dir.to_path_buf(),
                                paks_dir: paks_dir.to_path_buf(),
                                manifest_path: None,
                                expected_ue_version: expected_ue,
                            },
                            None,
                        ));
                    }
                    continue;
                }
            };

            let ue_hint = match (parsed.major_version, parsed.minor_version) {
                (Some(maj), Some(min)) if (4..=6).contains(&maj) => Some(UeVersion::new(maj, min)),
                _ => None,
            };

            // Search explicit Fortnite build fields inside Build.version JSON
            let candidate_fields = [
                parsed.fortnite_build.as_deref(),
                parsed.build_version.as_deref(),
                parsed.branch_name.as_deref(),
                parsed.build_id.as_deref(),
            ];

            for raw in candidate_fields.into_iter().flatten() {
                // Skip pure UE branch strings like "++UE5+Release-5.5" that don't denote Fortnite
                let lower = raw.to_ascii_lowercase();
                if lower.contains("++ue5+") || lower.contains("++ue4+") {
                    continue;
                }
                if let Some(build) = extract_build_version(raw) {
                    let expected_ue = ue_hint.unwrap_or_else(|| expected_ue_version_for_build(&build));
                    return Some((
                        DetectedBuild {
                            build,
                            raw_version: raw.to_string(),
                            source: BuildSource::BuildVersion,
                            source_path: path,
                            game_dir: game_dir.to_path_buf(),
                            paks_dir: paks_dir.to_path_buf(),
                            manifest_path: None,
                            expected_ue_version: expected_ue,
                        },
                        ue_hint,
                    ));
                }
            }
        }
        None
    }

    fn try_launcher_manifest(
        &self,
        game_dir: &Path,
        paks_dir: &Path,
        overrides: &BuildDetectionOverrides,
        discovered_manifest: Option<&PathBuf>,
    ) -> Option<DetectedBuild> {
        let diag = collect_epic_diagnostics();

        // 2a. Explicit override manifests (for tests or custom layouts)
        for manifest_path in &overrides.manifest_files {
            if let Some(found) = self.parse_manifest_file(manifest_path, game_dir, paks_dir, &diag) {
                return Some(found);
            }
        }

        // 2b. Cloud/cloudcontent.json inside game_dir (written by Epic Launcher alongside install)
        if !game_dir.as_os_str().is_empty() {
            let cloud_manifest = game_dir.join("Cloud").join("cloudcontent.json");
            if cloud_manifest.is_file() {
                if let Ok(text) = read_file_string_shared(&cloud_manifest) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}')) {
                        if let Some(raw) = val.get("BuildVersion").and_then(|v| v.as_str()) {
                            if let Some(build) = extract_build_version(raw) {
                                let expected_ue = expected_ue_version_for_build(&build);
                                return Some(DetectedBuild {
                                    build,
                                    raw_version: raw.to_string(),
                                    source: BuildSource::LauncherManifest,
                                    source_path: cloud_manifest.clone(),
                                    game_dir: game_dir.to_path_buf(),
                                    paks_dir: paks_dir.to_path_buf(),
                                    manifest_path: discovered_manifest
                                        .cloned()
                                        .or(Some(cloud_manifest)),
                                    expected_ue_version: expected_ue,
                                });
                            }
                        }
                    }
                }
            }
        }

        if overrides.disable_host_discovery {
            return None;
        }

        // 2c. Host Epic Launcher v2 `installations.jsonl` & legacy `.item` manifests
        if let Some(ref reg_str) = diag.registry_app_data_path {
            let reg_path = PathBuf::from(reg_str);
            let reg_jsonl = reg_path.join("installations.jsonl");
            if let Some(inst) =
                detect_fortnite_from_installations_jsonl(&reg_jsonl, "registry_eglv2", &diag)
            {
                if let Some(build) = extract_build_version(&inst.app_version) {
                    let gdir = if game_dir.as_os_str().is_empty() {
                        PathBuf::from(&inst.install_location)
                    } else {
                        game_dir.to_path_buf()
                    };
                    let pdir = resolve_paks_dir(&gdir);
                    let expected_ue = expected_ue_version_for_build(&build);
                    return Some(DetectedBuild {
                        build,
                        raw_version: inst.app_version,
                        source: BuildSource::LauncherManifest,
                        source_path: reg_jsonl.clone(),
                        game_dir: gdir,
                        paks_dir: pdir,
                        manifest_path: Some(reg_jsonl),
                        expected_ue_version: expected_ue,
                    });
                }
            }
        }

        if let Some(eglv2_dir) = get_localappdata_eglv2_dir() {
            let jsonl_path = eglv2_dir.join("installations.jsonl");
            if let Some(inst) = detect_fortnite_from_installations_jsonl(
                &jsonl_path,
                "eglv2_installations_jsonl",
                &diag,
            ) {
                if let Some(build) = extract_build_version(&inst.app_version) {
                    let gdir = if game_dir.as_os_str().is_empty() {
                        PathBuf::from(&inst.install_location)
                    } else {
                        game_dir.to_path_buf()
                    };
                    let pdir = resolve_paks_dir(&gdir);
                    let expected_ue = expected_ue_version_for_build(&build);
                    return Some(DetectedBuild {
                        build,
                        raw_version: inst.app_version,
                        source: BuildSource::LauncherManifest,
                        source_path: jsonl_path.clone(),
                        game_dir: gdir,
                        paks_dir: pdir,
                        manifest_path: Some(jsonl_path),
                        expected_ue_version: expected_ue,
                    });
                }
            }
        }

        let reg_path = diag.registry_app_data_path.as_deref().map(PathBuf::from);
        let legacy_dirs = get_legacy_epic_manifest_directories(reg_path.as_deref());
        if let Some(inst) = detect_fortnite_in_manifest_dirs(&legacy_dirs, &diag) {
            if let Some(build) = extract_build_version(&inst.app_version) {
                let gdir = if game_dir.as_os_str().is_empty() {
                    PathBuf::from(&inst.install_location)
                } else {
                    game_dir.to_path_buf()
                };
                let pdir = resolve_paks_dir(&gdir);
                let src_path = inst
                    .manifest_path
                    .as_deref()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| gdir.clone());
                let expected_ue = expected_ue_version_for_build(&build);
                return Some(DetectedBuild {
                    build,
                    raw_version: inst.app_version,
                    source: BuildSource::LauncherManifest,
                    source_path: src_path.clone(),
                    game_dir: gdir,
                    paks_dir: pdir,
                    manifest_path: Some(src_path),
                    expected_ue_version: expected_ue,
                });
            }
        }

        None
    }

    fn parse_manifest_file(
        &self,
        path: &Path,
        game_dir: &Path,
        paks_dir: &Path,
        diag: &crate::epic_detector::EpicEnvironmentDiagnostics,
    ) -> Option<DetectedBuild> {
        if !path.is_file() {
            return None;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if ext == "jsonl" {
            let inst =
                detect_fortnite_from_installations_jsonl(path, "eglv2_installations_jsonl", diag)?;
            let build = extract_build_version(&inst.app_version)?;
            let gdir = if game_dir.as_os_str().is_empty() {
                PathBuf::from(&inst.install_location)
            } else {
                game_dir.to_path_buf()
            };
            let pdir = resolve_paks_dir(&gdir);
            let expected_ue = expected_ue_version_for_build(&build);
            return Some(DetectedBuild {
                build,
                raw_version: inst.app_version,
                source: BuildSource::LauncherManifest,
                source_path: path.to_path_buf(),
                game_dir: gdir,
                paks_dir: pdir,
                manifest_path: Some(path.to_path_buf()),
                expected_ue_version: expected_ue,
            });
        }

        let content = read_file_string_shared(path).ok()?;
        let clean = content.trim_start_matches('\u{feff}');
        let val: serde_json::Value = serde_json::from_str(clean).ok()?;
        for key in ["AppVersionString", "BuildVersion", "version", "pendingVersion"] {
            if let Some(raw) = val.get(key).and_then(|v| v.as_str()) {
                if let Some(build) = extract_build_version(raw) {
                    let gdir = if game_dir.as_os_str().is_empty() {
                        val.get("InstallLocation")
                            .and_then(|v| v.as_str())
                            .map(PathBuf::from)
                            .unwrap_or_default()
                    } else {
                        game_dir.to_path_buf()
                    };
                    let pdir = if paks_dir.as_os_str().is_empty() {
                        resolve_paks_dir(&gdir)
                    } else {
                        paks_dir.to_path_buf()
                    };
                    let expected_ue = expected_ue_version_for_build(&build);
                    return Some(DetectedBuild {
                        build,
                        raw_version: raw.to_string(),
                        source: BuildSource::LauncherManifest,
                        source_path: path.to_path_buf(),
                        game_dir: gdir,
                        paks_dir: pdir,
                        manifest_path: Some(path.to_path_buf()),
                        expected_ue_version: expected_ue,
                    });
                }
            }
        }
        None
    }

    fn try_pak_or_utoc_names(&self, game_dir: &Path, paks_dir: &Path) -> Option<DetectedBuild> {
        if !paks_dir.is_dir() {
            return None;
        }
        let mut names: Vec<PathBuf> = fs::read_dir(paks_dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                matches!(
                    p.extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .as_deref(),
                    Some("pak") | Some("utoc")
                )
            })
            .collect();
        names.sort();

        for path in names {
            let file_name = match path.file_stem().and_then(|s| s.to_str()) {
                Some(n) => n,
                None => continue,
            };
            if let Some(build) = extract_build_version(file_name) {
                let expected_ue = expected_ue_version_for_build(&build);
                return Some(DetectedBuild {
                    build,
                    raw_version: file_name.to_string(),
                    source: BuildSource::PakOrUtocName,
                    source_path: path,
                    game_dir: game_dir.to_path_buf(),
                    paks_dir: paks_dir.to_path_buf(),
                    manifest_path: None,
                    expected_ue_version: expected_ue,
                });
            }
        }
        None
    }

    fn try_launcher_logs(
        &self,
        game_dir: &Path,
        paks_dir: &Path,
        overrides: &BuildDetectionOverrides,
    ) -> Option<DetectedBuild> {
        let mut log_dirs: Vec<PathBuf> = overrides.log_dirs.clone();
        if !overrides.disable_host_discovery {
            if let Some(eglv2) = get_localappdata_eglv2_dir() {
                log_dirs.push(eglv2.join("logs"));
            }
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                log_dirs.push(
                    PathBuf::from(&local)
                        .join("EpicGamesLauncher")
                        .join("Saved")
                        .join("Logs"),
                );
            }
            if !game_dir.as_os_str().is_empty() {
                log_dirs.push(game_dir.join("FortniteGame").join("Saved").join("Logs"));
            }
        }

        let mut log_files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for dir in log_dirs {
            if !dir.is_dir() {
                continue;
            }
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    let ext = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if !matches!(ext.as_str(), "log" | "txt") {
                        continue;
                    }
                    let mtime = fs::metadata(&p)
                        .and_then(|m| m.modified())
                        .unwrap_or(std::time::UNIX_EPOCH);
                    log_files.push((mtime, p));
                }
            }
        }

        // Newest log first
        log_files.sort_by(|a, b| b.0.cmp(&a.0));

        for (_, path) in log_files.into_iter().take(12) {
            let content = match read_file_string_shared(&path) {
                Ok(c) => c,
                Err(_) => continue,
            };
            // Scan from end of log (most recent entries first)
            for line in content.lines().rev() {
                let lower = line.to_ascii_lowercase();
                if !(lower.contains("fortnite") || lower.contains("release-")) {
                    continue;
                }
                if let Some(build) = extract_build_version(line) {
                    let expected_ue = expected_ue_version_for_build(&build);
                    return Some(DetectedBuild {
                        build,
                        raw_version: line.trim().chars().take(160).collect(),
                        source: BuildSource::LauncherLog,
                        source_path: path,
                        game_dir: game_dir.to_path_buf(),
                        paks_dir: paks_dir.to_path_buf(),
                        manifest_path: None,
                        expected_ue_version: expected_ue,
                    });
                }
            }
        }

        None
    }
}

pub fn resolve_paks_dir(game_dir: &Path) -> PathBuf {
    if game_dir.as_os_str().is_empty() {
        return PathBuf::new();
    }
    let std_paks = game_dir.join("FortniteGame").join("Content").join("Paks");
    if std_paks.is_dir() {
        return std_paks;
    }
    let alt_paks = game_dir.join("Content").join("Paks");
    if alt_paks.is_dir() {
        return alt_paks;
    }
    if game_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("Paks"))
        .unwrap_or(false)
    {
        return game_dir.to_path_buf();
    }
    std_paks
}
