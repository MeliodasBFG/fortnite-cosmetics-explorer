use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const SETTING_GITHUB_UPDATE_REPO: &str = "github_update_repo";

/// Optional build-time default GitHub repository (`owner/repo`), automatically injected
/// by GitHub Actions (`FN_GITHUB_REPO=${{ github.repository }}`) or local release scripts.
pub const BUILD_DEFAULT_GITHUB_REPO: &str = env!("FN_GITHUB_REPO");
pub const APP_BUILD_COMMIT: &str = env!("FN_BUILD_COMMIT");
/// Semantic crate version embedded into the portable binary for GitHub self-update checks.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateManifest {
    pub version: String,
    #[serde(default)]
    pub commit_sha: String,
    #[serde(default)]
    pub short_sha: String,
    #[serde(default)]
    pub commit_message: String,
    #[serde(default)]
    pub published_at: String,
    pub exe_url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub configured: bool,
    pub repo: String,
    pub current_version: String,
    pub current_commit: String,
    pub current_exe_sha256: Option<String>,
    pub update_available: bool,
    pub ci_building: bool,
    pub remote_version: Option<String>,
    pub remote_commit: Option<String>,
    pub remote_short_commit: Option<String>,
    pub commit_message: Option<String>,
    pub published_at: Option<String>,
    pub download_url: Option<String>,
    pub release_url: Option<String>,
    pub expected_sha256: Option<String>,
    pub size_bytes: Option<u64>,
    pub checked_at: String,
    pub status_message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub message: String,
}

/// Normalizes user-supplied GitHub repository input (`owner/repo`, full HTTPS URL, `.git` suffix)
/// into a strictly validated `"owner/repo"` identifier.
pub fn normalize_github_repo(raw: &str) -> Option<String> {
    let mut s = raw.trim();
    if s.is_empty() {
        return None;
    }
    for prefix in [
        "https://github.com/",
        "http://github.com/",
        "https://www.github.com/",
        "http://www.github.com/",
        "github.com/",
        "www.github.com/",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest;
            break;
        }
    }
    s = s.trim_matches('/');
    if let Some(stripped) = s.strip_suffix(".git") {
        s = stripped;
    }

    let parts: Vec<&str> = s.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let owner = parts[0];
    let repo = parts[1];

    let valid_part = |p: &str| {
        !p.is_empty()
            && p.len() <= 100
            && !p.contains("..")
            && p.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
    };
    if valid_part(owner) && valid_part(repo) {
        Some(format!("{}/{}", owner, repo))
    } else {
        None
    }
}

/// Restricts update binary downloads strictly to official GitHub release asset HTTPS origins.
pub fn is_trusted_github_download_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("https://github.com/")
        || lower.starts_with("https://objects.githubusercontent.com/")
        || lower.starts_with("https://release-assets.githubusercontent.com/")
        || lower.starts_with("https://github-releases.githubusercontent.com/")
}

/// Computes and caches the lowercase SHA-256 digest of the currently running executable.
pub fn current_executable_sha256() -> Option<String> {
    static CACHED: OnceLock<Option<String>> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            let exe = std::env::current_exe().ok()?;
            compute_file_sha256(&exe).ok()
        })
        .clone()
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("failed opening {}: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("failed reading {}: {}", path.display(), e))?;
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

/// Resolves the active GitHub `owner/repo`: SQLite setting takes precedence over build-time default.
pub fn resolve_configured_repo(db_setting: Option<&str>) -> Option<String> {
    if let Some(raw) = db_setting {
        if let Some(norm) = normalize_github_repo(raw) {
            return Some(norm);
        }
    }
    normalize_github_repo(BUILD_DEFAULT_GITHUB_REPO)
}

fn compare_semver_greater(remote: &str, local: &str) -> bool {
    let parse = |v: &str| -> Vec<u32> {
        v.trim()
            .trim_start_matches('v')
            .split('.')
            .map(|part| {
                part.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse::<u32>()
                    .unwrap_or(0)
            })
            .collect()
    };
    let r = parse(remote);
    let l = parse(local);
    let len = r.len().max(l.len());
    for i in 0..len {
        let rv = *r.get(i).unwrap_or(&0);
        let lv = *l.get(i).unwrap_or(&0);
        if rv > lv {
            return true;
        }
        if rv < lv {
            return false;
        }
    }
    false
}

/// Evaluates whether a parsed `AppUpdateManifest` represents a newer build than the running binary.
pub fn evaluate_manifest_update(
    manifest: &AppUpdateManifest,
    local_version: &str,
    local_commit: &str,
    local_exe_sha256: Option<&str>,
) -> bool {
    if !is_trusted_github_download_url(&manifest.exe_url) {
        return false;
    }

    let remote_sha = manifest.sha256.trim().to_ascii_lowercase();
    if remote_sha.len() == 64 {
        if let Some(local_sha) = local_exe_sha256 {
            if local_sha.eq_ignore_ascii_case(&remote_sha) {
                return false;
            }
            // Different binary digest: if build commits match exactly, avoid false positive
            if !manifest.commit_sha.is_empty()
                && local_commit != "local"
                && !local_commit.is_empty()
                && manifest.commit_sha.eq_ignore_ascii_case(local_commit)
            {
                return false;
            }
            return true;
        }
    }

    if compare_semver_greater(&manifest.version, local_version) {
        return true;
    }

    if !manifest.commit_sha.is_empty()
        && !local_commit.is_empty()
        && local_commit != "local"
        && !manifest.commit_sha.eq_ignore_ascii_case(local_commit)
    {
        return true;
    }

    false
}

/// Parses a GitHub Releases API JSON response into an `AppUpdateManifest` fallback when
/// `latest.json` is not attached to a manual release.
pub fn parse_github_release_json(raw: &str, repo: &str) -> Result<AppUpdateManifest, String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid GitHub release JSON: {}", e))?;

    let tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let name = val
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let body = val
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let published_at = val
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let release_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://github.com/{}/releases", repo));
    let commit_sha = val
        .get("target_commitish")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() >= 7 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or("")
        .to_string();

    let assets = val
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "GitHub release has no downloadable assets".to_string())?;

    let exe_asset = assets
        .iter()
        .find(|a| {
            a.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.eq_ignore_ascii_case("FortniteCosmeticsExplorer.exe"))
                .unwrap_or(false)
        })
        .or_else(|| {
            assets.iter().find(|a| {
                a.get("name")
                    .and_then(|n| n.as_str())
                    .map(|n| n.to_ascii_lowercase().ends_with(".exe"))
                    .unwrap_or(false)
            })
        })
        .ok_or_else(|| "GitHub release does not contain FortniteCosmeticsExplorer.exe".to_string())?;

    let exe_url = exe_asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "GitHub release asset missing browser_download_url".to_string())?
        .to_string();
    let size_bytes = exe_asset
        .get("size")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let version = if tag.starts_with('v') && tag.len() > 1 {
        tag.trim_start_matches('v').to_string()
    } else if !tag.is_empty() && tag != "latest" {
        tag.to_string()
    } else {
        APP_VERSION.to_string()
    };

    let commit_message = body
        .lines()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if !name.is_empty() {
                name.to_string()
            } else {
                format!("Actualización {}", tag)
            }
        });

    let short_sha = commit_sha.chars().take(7).collect();
    let sha256 = body
        .split(|c: char| !c.is_ascii_hexdigit())
        .find(|tok| tok.len() == 64 && tok.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    Ok(AppUpdateManifest {
        version,
        commit_sha,
        short_sha,
        commit_message,
        published_at,
        exe_url,
        sha256,
        size_bytes,
        release_url,
    })
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("FortniteCosmeticsExplorer/{}", APP_VERSION))
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("failed creating HTTP client: {}", e))
}

/// Checks GitHub Releases (`latest.json` first for zero rate-limit, then Releases API fallback)
/// for any newly published version or commit of the application.
pub async fn check_github_app_update(repo_raw: Option<&str>) -> AppUpdateInfo {
    let checked_at = Utc::now().to_rfc3339();
    let local_sha = current_executable_sha256();
    let current_commit = APP_BUILD_COMMIT.to_string();

    let Some(repo) = resolve_configured_repo(repo_raw) else {
        return AppUpdateInfo {
            configured: false,
            repo: String::new(),
            current_version: APP_VERSION.to_string(),
            current_commit,
            current_exe_sha256: local_sha,
            update_available: false,
            ci_building: false,
            remote_version: None,
            remote_commit: None,
            remote_short_commit: None,
            commit_message: None,
            published_at: None,
            download_url: None,
            release_url: None,
            expected_sha256: None,
            size_bytes: None,
            checked_at,
            status_message: "Repositorio de GitHub no configurado todavía. Configúralo en Ajustes (ej. tu-usuario/fortnite-cosmetics-explorer)."
                .to_string(),
        };
    };

    let client = match build_http_client(12) {
        Ok(c) => c,
        Err(e) => {
            return AppUpdateInfo {
                configured: true,
                repo,
                current_version: APP_VERSION.to_string(),
                current_commit,
                current_exe_sha256: local_sha,
                update_available: false,
                ci_building: false,
                remote_version: None,
                remote_commit: None,
                remote_short_commit: None,
                commit_message: None,
                published_at: None,
                download_url: None,
                release_url: None,
                expected_sha256: None,
                size_bytes: None,
                checked_at,
                status_message: format!("Error de red preparando comprobación: {}", e),
            };
        }
    };

    // 1. Primary zero-rate-limit manifest: prefer the rolling CI `latest` tag first so older
    //    manual releases never shadow automated CI builds.
    let mut manifest: Option<AppUpdateManifest> = None;
    let manifest_urls = [
        format!("https://github.com/{}/releases/download/latest/latest.json", repo),
        format!("https://github.com/{}/releases/latest/download/latest.json", repo),
    ];

    for url in &manifest_urls {
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    let clean = text.trim_start_matches('\u{feff}');
                    if let Ok(parsed) = serde_json::from_str::<AppUpdateManifest>(clean) {
                        manifest = Some(parsed);
                        break;
                    }
                }
            }
        }
    }

    // 2. Fallback: GitHub Releases API (in case a manual release was uploaded without latest.json)
    if manifest.is_none() {
        let api_urls = [
            format!("https://api.github.com/repos/{}/releases/latest", repo),
            format!("https://api.github.com/repos/{}/releases/tags/latest", repo),
        ];
        for api_url in &api_urls {
            if let Ok(resp) = client
                .get(api_url)
                .header("Accept", "application/vnd.github+json")
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(text) = resp.text().await {
                        if let Ok(parsed) = parse_github_release_json(&text, &repo) {
                            manifest = Some(parsed);
                            break;
                        }
                    }
                }
            }
        }
    }

    // 3. Optional lightweight check of latest branch commit & CI run state
    let mut latest_branch_sha: Option<String> = None;
    let mut latest_branch_msg: Option<String> = None;
    let mut latest_run_active = false;
    let mut latest_run_failed = false;
    if let Ok(short_client) = build_http_client(4) {
        let commits_url = format!("https://api.github.com/repos/{}/commits?per_page=1", repo);
        if let Ok(resp) = short_client
            .get(&commits_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(first) = val.as_array().and_then(|a| a.first()) {
                        latest_branch_sha = first
                            .get("sha")
                            .and_then(|s| s.as_str())
                            .map(str::to_string);
                        latest_branch_msg = first
                            .get("commit")
                            .and_then(|c| c.get("message"))
                            .and_then(|m| m.as_str())
                            .and_then(|m| m.lines().next())
                            .map(|l| l.trim().to_string());
                    }
                }
            }
        }

        let runs_url = format!("https://api.github.com/repos/{}/actions/runs?per_page=1", repo);
        if let Ok(resp) = short_client
            .get(&runs_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(first) = val
                        .get("workflow_runs")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                    {
                        let st = first.get("status").and_then(|s| s.as_str()).unwrap_or("");
                        let conc = first.get("conclusion").and_then(|s| s.as_str()).unwrap_or("");
                        latest_run_active = st == "in_progress" || st == "queued" || st == "waiting";
                        latest_run_failed = st == "completed" && conc == "failure";
                    }
                }
            }
        }
    }

    let Some(m) = manifest else {
        let ci_building = latest_run_active || (!latest_run_failed && latest_branch_sha.is_some());
        let status_message = if latest_run_failed {
            format!(
                "La compilación automática en GitHub ({}) falló y aún no publicó el nuevo .exe en Releases.",
                latest_branch_msg.as_deref().unwrap_or(&repo)
            )
        } else if let Some(ref msg) = latest_branch_msg {
            format!(
                "Repositorio '{}' conectado (último cambio: \"{}\"). Aún no hay un ejecutable publicado en GitHub Releases (GitHub Actions puede estar compilándolo).",
                repo, msg
            )
        } else {
            format!(
                "No se encontró todavía ninguna versión publicada en https://github.com/{}/releases.",
                repo
            )
        };
        return AppUpdateInfo {
            configured: true,
            repo: repo.clone(),
            current_version: APP_VERSION.to_string(),
            current_commit,
            current_exe_sha256: local_sha,
            update_available: false,
            ci_building,
            remote_version: None,
            remote_commit: latest_branch_sha.clone(),
            remote_short_commit: latest_branch_sha.as_ref().map(|s| s.chars().take(7).collect()),
            commit_message: latest_branch_msg,
            published_at: None,
            download_url: None,
            release_url: Some(format!("https://github.com/{}/releases", repo)),
            expected_sha256: None,
            size_bytes: None,
            checked_at,
            status_message,
        };
    };

    let update_available =
        evaluate_manifest_update(&m, APP_VERSION, &current_commit, local_sha.as_deref());

    let branch_differs = latest_branch_sha
        .as_deref()
        .map(|bsha| {
            (m.commit_sha.is_empty() && !bsha.eq_ignore_ascii_case(&current_commit))
                || (!m.commit_sha.is_empty() && !bsha.eq_ignore_ascii_case(&m.commit_sha))
        })
        .unwrap_or(false);
    let ci_building = !update_available && (latest_run_active || (branch_differs && !latest_run_failed));

    let short_sha = if !m.short_sha.is_empty() {
        Some(m.short_sha.clone())
    } else if !m.commit_sha.is_empty() {
        Some(m.commit_sha.chars().take(7).collect())
    } else {
        None
    };

    let status_message = if update_available {
        format!(
            "¡Nueva versión disponible en GitHub ({}{})! {}",
            m.version,
            short_sha
                .as_deref()
                .map(|s| format!(" · {}", s))
                .unwrap_or_default(),
            m.commit_message
        )
    } else if ci_building {
        format!(
            "Nuevo cambio detectado en GitHub ({}). GitHub Actions está compilando la actualización...",
            latest_branch_msg.as_deref().unwrap_or("en curso")
        )
    } else {
        format!(
            "Tu aplicación está actualizada con la última versión de GitHub ({}{}).",
            m.version,
            short_sha
                .as_deref()
                .map(|s| format!(" · {}", s))
                .unwrap_or_default()
        )
    };

    AppUpdateInfo {
        configured: true,
        repo: repo.clone(),
        current_version: APP_VERSION.to_string(),
        current_commit,
        current_exe_sha256: local_sha,
        update_available,
        ci_building,
        remote_version: Some(m.version),
        remote_commit: if m.commit_sha.is_empty() {
            None
        } else {
            Some(m.commit_sha)
        },
        remote_short_commit: short_sha,
        commit_message: if m.commit_message.is_empty() {
            None
        } else {
            Some(m.commit_message)
        },
        published_at: if m.published_at.is_empty() {
            None
        } else {
            Some(m.published_at)
        },
        download_url: Some(m.exe_url),
        release_url: Some(if m.release_url.is_empty() {
            format!("https://github.com/{}/releases", repo)
        } else {
            m.release_url
        }),
        expected_sha256: if m.sha256.is_empty() {
            None
        } else {
            Some(m.sha256)
        },
        size_bytes: if m.size_bytes > 0 {
            Some(m.size_bytes)
        } else {
            None
        },
        checked_at,
        status_message,
    }
}

/// Strips Windows `\\?\` extended-length path prefix when present so PowerShell / Explorer
/// receive a clean standard Win32 path.
pub fn normalize_windows_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        s.into_owned()
    }
}

/// Escapes a string for safe embedding inside a PowerShell single-quoted literal `'...'`.
fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Builds the UTF-8 (with BOM) PowerShell self-replacement helper script for Windows.
/// Avoids `cmd.exe` + `timeout.exe` failures under `DETACHED_PROCESS`, handles spaces,
/// accented Unicode paths, OneDrive sync locks, and Windows Defender scans with retries.
pub fn build_windows_self_update_ps1(
    pid: u32,
    target_exe: &Path,
    new_exe: &Path,
    backup_exe: &Path,
    expected_size: u64,
    log_path: &Path,
    relaunch: bool,
) -> String {
    let target = ps_single_quote(&normalize_windows_path(target_exe));
    let newfile = ps_single_quote(&normalize_windows_path(new_exe));
    let backup = ps_single_quote(&normalize_windows_path(backup_exe));
    let workdir = ps_single_quote(
        &target_exe
            .parent()
            .map(normalize_windows_path)
            .unwrap_or_default(),
    );
    let logfile = ps_single_quote(&normalize_windows_path(log_path));
    let relaunch_flag = if relaunch { "$true" } else { "$false" };

    format!(
        "\u{feff}$ErrorActionPreference = 'Stop'\r\n\
$OldPid = {pid}\r\n\
$Target = {target}\r\n\
$NewFile = {newfile}\r\n\
$Backup = {backup}\r\n\
$WorkDir = {workdir}\r\n\
$ExpectedSize = [int64]{expected_size}\r\n\
$LogFile = {logfile}\r\n\
$DoRelaunch = {relaunch_flag}\r\n\
\r\n\
function Write-Log([string]$Msg) {{\r\n\
    try {{\r\n\
        $dir = Split-Path -Parent $LogFile\r\n\
        if ($dir -and -not (Test-Path -LiteralPath $dir)) {{ New-Item -ItemType Directory -Force -Path $dir | Out-Null }}\r\n\
        $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')\r\n\
        Add-Content -LiteralPath $LogFile -Value \"[$ts] $Msg\" -Encoding UTF8\r\n\
    }} catch {{}}\r\n\
}}\r\n\
\r\n\
Write-Log \"Self-update started (PID=$OldPid, Target=$Target, ExpectedSize=$ExpectedSize)\"\r\n\
\r\n\
# 1. Wait up to 15s for the previous app process to exit cleanly\r\n\
for ($i = 0; $i -lt 50; $i++) {{\r\n\
    $proc = Get-Process -Id $OldPid -ErrorAction SilentlyContinue\r\n\
    if (-not $proc) {{ break }}\r\n\
    Start-Sleep -Milliseconds 300\r\n\
}}\r\n\
$still = Get-Process -Id $OldPid -ErrorAction SilentlyContinue\r\n\
if ($still) {{\r\n\
    Write-Log \"Process $OldPid still alive after 15s; forcing exit.\"\r\n\
    try {{ Stop-Process -Id $OldPid -Force -ErrorAction SilentlyContinue }} catch {{}}\r\n\
    Start-Sleep -Milliseconds 600\r\n\
}}\r\n\
Start-Sleep -Milliseconds 350\r\n\
\r\n\
# 2. Retry atomic swap up to 30 times (handles OneDrive sync & Windows Defender AV locks)\r\n\
$swapped = $false\r\n\
$lastErr = ''\r\n\
for ($attempt = 1; $attempt -le 30; $attempt++) {{\r\n\
    try {{\r\n\
        if (-not (Test-Path -LiteralPath $NewFile)) {{\r\n\
            throw \"Downloaded update file missing: $NewFile\"\r\n\
        }}\r\n\
        if (Test-Path -LiteralPath $Backup) {{\r\n\
            Remove-Item -LiteralPath $Backup -Force -ErrorAction SilentlyContinue\r\n\
        }}\r\n\
        if (Test-Path -LiteralPath $Target) {{\r\n\
            Move-Item -LiteralPath $Target -Destination $Backup -Force\r\n\
        }}\r\n\
        try {{\r\n\
            Move-Item -LiteralPath $NewFile -Destination $Target -Force\r\n\
        }} catch {{\r\n\
            # Roll back backup if moving new file failed so the user never loses the exe\r\n\
            if ((Test-Path -LiteralPath $Backup) -and -not (Test-Path -LiteralPath $Target)) {{\r\n\
                Move-Item -LiteralPath $Backup -Destination $Target -Force -ErrorAction SilentlyContinue\r\n\
            }}\r\n\
            throw\r\n\
        }}\r\n\
        $finalSize = (Get-Item -LiteralPath $Target).Length\r\n\
        if ($ExpectedSize -gt 0 -and $finalSize -ne $ExpectedSize) {{\r\n\
            throw \"Size mismatch after swap: got $finalSize, expected $ExpectedSize\"\r\n\
        }}\r\n\
        try {{ Unblock-File -LiteralPath $Target -ErrorAction SilentlyContinue }} catch {{}}\r\n\
        $swapped = $true\r\n\
        Write-Log \"Atomic swap succeeded on attempt $attempt (size=$finalSize).\"\r\n\
        break\r\n\
    }} catch {{\r\n\
        $lastErr = $_.Exception.Message\r\n\
        Start-Sleep -Milliseconds 500\r\n\
    }}\r\n\
}}\r\n\
\r\n\
if (-not $swapped) {{\r\n\
    Write-Log \"ERROR: Self-update failed after 30 attempts: $lastErr\"\r\n\
    try {{ Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue }} catch {{}}\r\n\
    exit 1\r\n\
}}\r\n\
\r\n\
# 3. Relaunch updated executable cleanly\r\n\
if ($DoRelaunch) {{\r\n\
    try {{\r\n\
        if ($WorkDir -and (Test-Path -LiteralPath $WorkDir)) {{\r\n\
            Start-Process -FilePath $Target -WorkingDirectory $WorkDir\r\n\
        }} else {{\r\n\
            Start-Process -FilePath $Target\r\n\
        }}\r\n\
        Write-Log \"Relaunched $Target successfully.\"\r\n\
    }} catch {{\r\n\
        Write-Log (\"ERROR relaunching \" + $Target + \": \" + $_.Exception.Message)\r\n\
    }}\r\n\
}}\r\n\
\r\n\
# 4. Clean up backup & self script\r\n\
for ($c = 0; $c -lt 6; $c++) {{\r\n\
    if (-not (Test-Path -LiteralPath $Backup)) {{ break }}\r\n\
    Start-Sleep -Milliseconds 500\r\n\
    Remove-Item -LiteralPath $Backup -Force -ErrorAction SilentlyContinue\r\n\
}}\r\n\
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\r\n"
    )
}

/// Removes leftover `<exe>.old` or `<exe>.new` files from completed or interrupted updates.
pub fn cleanup_stale_update_artifacts() {
    let Ok(current_exe) = std::env::current_exe() else {
        return;
    };
    let Some(parent_dir) = current_exe.parent() else {
        return;
    };
    let exe_name = current_exe
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("FortniteCosmeticsExplorer.exe");
    for suffix in [".old", ".new"] {
        let candidate = parent_dir.join(format!("{}{}", exe_name, suffix));
        if candidate.is_file() {
            let _ = fs::remove_file(candidate);
        }
    }
}

/// Downloads the updated portable `.exe` from GitHub, verifies its PE header and SHA-256 hash,
/// spawns an atomic Windows PowerShell self-replacement helper, and restarts the application cleanly.
pub async fn download_and_apply_github_update(
    app: AppHandle,
    repo_raw: Option<&str>,
) -> Result<String, String> {
    let info = check_github_app_update(repo_raw).await;
    if !info.configured {
        return Err(info.status_message);
    }
    let download_url = info
        .download_url
        .clone()
        .ok_or_else(|| "No hay ningún archivo ejecutable disponible para descargar en GitHub Releases.".to_string())?;

    if !is_trusted_github_download_url(&download_url) {
        return Err(format!(
            "URL de descarga bloqueada por seguridad (solo se permiten descargas HTTPS de GitHub): {}",
            download_url
        ));
    }

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("No se pudo localizar el ejecutable actual: {}", e))?;
    let exe_lower = current_exe.to_string_lossy().to_ascii_lowercase();
    if exe_lower.contains("\\target\\debug\\") {
        return Err(
            "Estás ejecutando la app en modo desarrollo (`tauri dev`). La auto-actualización reemplaza el ejecutable portátil `FortniteCosmeticsExplorer.exe`."
                .to_string(),
        );
    }

    let parent_dir = current_exe
        .parent()
        .ok_or_else(|| "No se pudo determinar la carpeta del ejecutable actual.".to_string())?;
    let new_exe_path: PathBuf = parent_dir.join(format!(
        "{}.new",
        current_exe
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("FortniteCosmeticsExplorer.exe")
    ));

    let _ = app.emit(
        "app-update-progress",
        AppUpdateProgressEvent {
            stage: "downloading".to_string(),
            downloaded_bytes: 0,
            total_bytes: info.size_bytes.unwrap_or(0),
            percent: 0.0,
            message: "Conectando con GitHub para descargar la nueva versión...".to_string(),
        },
    );

    let client = build_http_client(300)?;
    let mut resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Error conectando con GitHub: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub devolvió HTTP {} al descargar la actualización.",
            resp.status().as_u16()
        ));
    }

    let total_bytes = resp
        .content_length()
        .or(info.size_bytes)
        .unwrap_or(0);

    let mut out_file = File::create(&new_exe_path).map_err(|e| {
        format!(
            "No se pudo escribir en la carpeta del ejecutable ({}). Mueve el .exe a una carpeta con permisos de escritura (ej. Escritorio o Documentos): {}",
            parent_dir.display(),
            e
        )
    })?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emitted: u64 = 0;
    let mut first_two = [0u8; 2];
    let mut first_filled = 0usize;

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Descarga interrumpida: {}", e))?
    {
        if first_filled < 2 {
            let take = (2 - first_filled).min(chunk.len());
            first_two[first_filled..first_filled + take].copy_from_slice(&chunk[..take]);
            first_filled += take;
        }
        out_file
            .write_all(&chunk)
            .map_err(|e| format!("Error guardando actualización en disco: {}", e))?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        if downloaded.saturating_sub(last_emitted) >= 262_144 || downloaded == total_bytes {
            last_emitted = downloaded;
            let pct = if total_bytes > 0 {
                ((downloaded as f64 / total_bytes as f64) * 100.0).min(99.0)
            } else {
                0.0
            };
            let _ = app.emit(
                "app-update-progress",
                AppUpdateProgressEvent {
                    stage: "downloading".to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent: pct,
                    message: format!(
                        "Descargando actualización ({:.1} MB{})...",
                        downloaded as f64 / 1_048_576.0,
                        if total_bytes > 0 {
                            format!(" / {:.1} MB", total_bytes as f64 / 1_048_576.0)
                        } else {
                            String::new()
                        }
                    ),
                },
            );
        }
    }

    out_file
        .sync_all()
        .map_err(|e| format!("Error sincronizando archivo descargado: {}", e))?;
    drop(out_file);

    // Integrity verification
    let _ = app.emit(
        "app-update-progress",
        AppUpdateProgressEvent {
            stage: "verifying".to_string(),
            downloaded_bytes: downloaded,
            total_bytes: downloaded,
            percent: 99.5,
            message: "Verificando firma PE e integridad SHA-256...".to_string(),
        },
    );

    if first_filled < 2 || &first_two != b"MZ" || downloaded < 5_000_000 {
        let _ = fs::remove_file(&new_exe_path);
        return Err(
            "El archivo descargado no es un ejecutable Windows válido (comprueba la Release en GitHub)."
                .to_string(),
        );
    }

    let actual_sha: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect();

    if let Some(ref expected) = info.expected_sha256 {
        let exp = expected.trim();
        if exp.len() == 64 && !actual_sha.eq_ignore_ascii_case(exp) {
            let _ = fs::remove_file(&new_exe_path);
            return Err(format!(
                "Error de integridad SHA-256: esperado {}..., obtenido {}.... Actualización cancelada por seguridad.",
                &exp[..12],
                &actual_sha[..12]
            ));
        }
    }

    // Spawn atomic Windows PowerShell replacement & relaunch trampoline script
    #[cfg(windows)]
    {
        let pid = std::process::id();
        let backup_path = parent_dir.join(format!(
            "{}.old",
            current_exe
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("FortniteCosmeticsExplorer.exe")
        ));
        let log_path = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("FortniteCosmeticsExplorer")
            .join("self_update.log");
        let script_path = std::env::temp_dir().join(format!("fce_self_update_{}.ps1", pid));
        let script = build_windows_self_update_ps1(
            pid,
            &current_exe,
            &new_exe_path,
            &backup_path,
            downloaded,
            &log_path,
            true,
        );
        fs::write(&script_path, script.as_bytes())
            .map_err(|e| format!("No se pudo preparar el script de actualización: {}", e))?;

        let _ = app.emit(
            "app-update-progress",
            AppUpdateProgressEvent {
                stage: "restarting".to_string(),
                downloaded_bytes: downloaded,
                total_bytes: downloaded,
                percent: 100.0,
                message: "Actualización verificada. Reiniciando con la nueva versión...".to_string(),
            },
        );

        // IMPORTANT: Never combine CREATE_NO_WINDOW with DETACHED_PROCESS (mutually exclusive in Win32).
        // Use CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP + Stdio::null() so PowerShell runs cleanly
        // after our app exits without inheriting any file/console handles.
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        let ps_exe = std::env::var_os("SystemRoot")
            .map(|r| PathBuf::from(r).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("powershell.exe"));

        std::process::Command::new(ps_exe)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                &normalize_windows_path(&script_path),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .spawn()
            .map_err(|e| format!("No se pudo lanzar el actualizador: {}", e))?;

        let app_to_exit = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(450)).await;
            app_to_exit.exit(0);
        });

        Ok("Actualización descargada y verificada. Reiniciando aplicación...".to_string())
    }

    #[cfg(not(windows))]
    {
        Ok(format!(
            "Actualización descargada en {} (reemplaza manualmente el binario en plataformas no Windows).",
            new_exe_path.display()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_github_repo_formats_and_rejects_invalid() {
        assert_eq!(
            normalize_github_repo("mi-usuario/fortnite-cosmetics-explorer"),
            Some("mi-usuario/fortnite-cosmetics-explorer".to_string())
        );
        assert_eq!(
            normalize_github_repo("https://github.com/mi-usuario/fortnite-cosmetics-explorer.git"),
            Some("mi-usuario/fortnite-cosmetics-explorer".to_string())
        );
        assert_eq!(
            normalize_github_repo("https://github.com/mi-usuario/fortnite-cosmetics-explorer/releases"),
            Some("mi-usuario/fortnite-cosmetics-explorer".to_string())
        );
        assert_eq!(normalize_github_repo(""), None);
        assert_eq!(normalize_github_repo("only-one-part"), None);
        assert_eq!(normalize_github_repo("bad..user/repo"), None);
        assert_eq!(normalize_github_repo("owner/repo?evil=1"), None);
    }

    #[test]
    fn test_trusted_github_download_url_allowlist() {
        assert!(is_trusted_github_download_url(
            "https://github.com/user/repo/releases/download/latest/FortniteCosmeticsExplorer.exe"
        ));
        assert!(is_trusted_github_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/file"
        ));
        assert!(!is_trusted_github_download_url(
            "http://github.com/user/repo/releases/download/latest/app.exe"
        ));
        assert!(!is_trusted_github_download_url(
            "https://evil.example.com/FortniteCosmeticsExplorer.exe"
        ));
    }

    #[test]
    fn test_evaluate_manifest_update_by_sha256_and_commit() {
        let sha_a = "a".repeat(64);
        let sha_b = "b".repeat(64);
        let manifest = AppUpdateManifest {
            version: "1.1.0".to_string(),
            commit_sha: "1111111222222233333334444444555555566666".to_string(),
            short_sha: "1111111".to_string(),
            commit_message: "Fix HUD".to_string(),
            published_at: "2026-12-14T20:00:00Z".to_string(),
            exe_url: "https://github.com/u/r/releases/download/latest/FortniteCosmeticsExplorer.exe"
                .to_string(),
            sha256: sha_b.clone(),
            size_bytes: 64_000_000,
            release_url: "https://github.com/u/r/releases/tag/latest".to_string(),
        };

        // Identical binary SHA-256 -> already up to date (never loops!)
        assert!(!evaluate_manifest_update(
            &manifest,
            "1.1.0",
            "local",
            Some(&sha_b)
        ));

        // Different binary SHA-256 & different commit -> update available!
        assert!(evaluate_manifest_update(
            &manifest,
            "1.1.0",
            "0000000",
            Some(&sha_a)
        ));

        // Same commit -> already up to date
        assert!(!evaluate_manifest_update(
            &manifest,
            "1.1.0",
            "1111111222222233333334444444555555566666",
            Some(&sha_a)
        ));
    }

    #[test]
    fn test_parse_github_release_json_fallback() {
        let json = r#"{
            "tag_name": "v1.2.0",
            "name": "Actualización 1.2.0",
            "body": "Nuevos bailes y mejoras del visor",
            "target_commitish": "abcdef1234567890abcdef1234567890abcdef12",
            "published_at": "2026-12-15T12:00:00Z",
            "html_url": "https://github.com/demo/app/releases/tag/v1.2.0",
            "assets": [
                {
                    "name": "FortniteCosmeticsExplorer.exe",
                    "size": 65000000,
                    "browser_download_url": "https://github.com/demo/app/releases/download/v1.2.0/FortniteCosmeticsExplorer.exe"
                }
            ]
        }"#;
        let parsed = parse_github_release_json(json, "demo/app").unwrap();
        assert_eq!(parsed.version, "1.2.0");
        assert_eq!(parsed.short_sha, "abcdef1");
        assert_eq!(parsed.commit_message, "Nuevos bailes y mejoras del visor");
        assert_eq!(parsed.size_bytes, 65_000_000);
    }

    #[cfg(windows)]
    #[test]
    fn test_windows_powershell_self_update_replaces_exe_in_spaced_unicode_folder() {
        let unique = format!(
            "fce_updater_test_{}_{}",
            std::process::id(),
            Utc::now().timestamp_millis()
        );
        // Path intentionally contains spaces + Spanish accented chars (mirrors OneDrive/Documentos paths)
        let dir = std::env::temp_dir()
            .join(unique)
            .join("server joaka mods versión año");
        fs::create_dir_all(&dir).unwrap();

        let target = dir.join("FortniteCosmeticsExplorer.exe");
        let newfile = dir.join("FortniteCosmeticsExplorer.exe.new");
        let backup = dir.join("FortniteCosmeticsExplorer.exe.old");
        let logfile = dir.join("self_update.log");
        let script_path = dir.join("fce_test_update.ps1");

        let old_bytes = b"MZ_OLD_VERSION_PAYLOAD_12345";
        let new_bytes = b"MZ_NEW_VERSION_PAYLOAD_67890_UPDATED_OK";
        fs::write(&target, old_bytes).unwrap();
        fs::write(&newfile, new_bytes).unwrap();

        // Use a non-existent PID so the script swaps immediately without killing the test runner
        let script = build_windows_self_update_ps1(
            999_999,
            &target,
            &newfile,
            &backup,
            new_bytes.len() as u64,
            &logfile,
            false,
        );
        fs::write(&script_path, script.as_bytes()).unwrap();

        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        let ps_exe = std::env::var_os("SystemRoot")
            .map(|r| PathBuf::from(r).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("powershell.exe"));

        let status = std::process::Command::new(ps_exe)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                &normalize_windows_path(&script_path),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .status()
            .expect("PowerShell self-update script must run cleanly");

        assert!(
            status.success(),
            "PowerShell self-updater failed; log: {:?}",
            fs::read_to_string(&logfile)
        );
        assert_eq!(fs::read(&target).unwrap(), new_bytes);
        assert!(!newfile.exists(), ".new file must be moved into target");
        assert!(!backup.exists(), ".old backup must be cleaned up");
        assert!(!script_path.exists(), "self-update .ps1 must self-delete");

        let _ = fs::remove_dir_all(dir.parent().unwrap());
    }
}
