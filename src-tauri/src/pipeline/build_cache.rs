use crate::pipeline::key_resolver::normalize_pak_guid;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

pub const DEFAULT_CACHE_WARN_LIMIT_BYTES: u64 = 5 * 1024 * 1024 * 1024; // 5 GiB configurable warning threshold (NEVER auto-deleted)
pub const MANIFEST_FILENAME: &str = "manifest.json";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CachedAssetStatus {
    Ok,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedAssetEntry {
    pub pak_guid: String,
    pub relative_path: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub source_hash: Option<String>,
    pub status: CachedAssetStatus,
    pub error: Option<String>,
    pub cached_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildCacheManifest {
    pub build: String,
    pub key_hash_short: String,
    pub created_at: String,
    pub updated_at: String,
    pub pak_guids: Vec<String>,
    pub assets: Vec<CachedAssetEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildCacheSummary {
    pub build: String,
    pub manifest_valid: bool,
    pub validation_reason: Option<String>,
    pub key_hash_short: Option<String>,
    pub updated_at: Option<String>,
    pub ok_assets: usize,
    pub failed_assets: usize,
    pub total_size_bytes: u64,
    pub pak_guids: Vec<String>,
    pub exceeds_warn_limit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildCacheVerification {
    Valid(BuildCacheManifest),
    Missing,
    Invalid(String),
}

/// Optional fault-injection hook for tests simulating interrupted mid-write failures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheWriteFault {
    InterruptAssetTmpWrite,
    InterruptManifestTmpWrite,
}

pub fn sanitize_build_segment(build: &str) -> String {
    let cleaned: String = build
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

pub fn sanitize_relative_asset_path(raw: &str) -> PathBuf {
    let normalized = raw.replace('\\', "/");
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        if let Component::Normal(seg) = comp {
            let s = seg.to_string_lossy();
            let safe: String = s
                .chars()
                .map(|c| match c {
                    '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
                    _ => c,
                })
                .collect();
            if !safe.is_empty() && safe != "." && safe != ".." {
                out.push(safe);
            }
        }
    }
    if out.as_os_str().is_empty() {
        out.push("asset.bin");
    }
    out
}

pub fn short_key_hash(raw_key: Option<&str>) -> String {
    let Some(k) = raw_key.map(str::trim).filter(|s| !s.is_empty()) else {
        return "none".to_string();
    };
    let mut h = Sha256::new();
    h.update(k.to_ascii_lowercase().as_bytes());
    let d = h.finalize();
    d.iter().take(4).map(|b| format!("{:02x}", b)).collect()
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    let d = h.finalize();
    d.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("open {}: {}", path.display(), e))?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {}: {}", path.display(), e))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let d = h.finalize();
    Ok(d.iter().map(|b| format!("{:02x}", b)).collect())
}

/// Manages `<appData>/cache/<build>/<pakGuid>/<relative asset path>` and its atomic `manifest.json`.
/// Never deletes cache automatically; cleanup is strictly manual via explicit methods.
#[derive(Debug, Clone)]
pub struct BuildAssetCache {
    cache_root: PathBuf,
    warn_limit_bytes: u64,
}

impl BuildAssetCache {
    pub fn new(cache_root: PathBuf) -> Self {
        Self {
            cache_root,
            warn_limit_bytes: DEFAULT_CACHE_WARN_LIMIT_BYTES,
        }
    }

    pub fn with_warn_limit(mut self, warn_limit_bytes: u64) -> Self {
        self.warn_limit_bytes = warn_limit_bytes;
        self
    }

    pub fn cache_root(&self) -> &Path {
        &self.cache_root
    }

    pub fn warn_limit_bytes(&self) -> u64 {
        self.warn_limit_bytes
    }

    pub fn build_dir(&self, build: &str) -> PathBuf {
        self.cache_root.join(sanitize_build_segment(build))
    }

    pub fn manifest_path(&self, build: &str) -> PathBuf {
        self.build_dir(build).join(MANIFEST_FILENAME)
    }

    /// Exact cache path: `<appData>/cache/<build>/<pakGuid>/<relative asset path>`
    pub fn asset_disk_path(&self, build: &str, pak_guid: &str, relative_path: &str) -> PathBuf {
        let norm_guid = normalize_pak_guid(pak_guid);
        let rel = sanitize_relative_asset_path(relative_path);
        self.build_dir(build).join(norm_guid).join(rel)
    }

    /// Loads `manifest.json` for a build without checking individual asset hashes yet.
    pub fn read_manifest(&self, build: &str) -> Result<Option<BuildCacheManifest>, String> {
        let path = self.manifest_path(build);
        if !path.is_file() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed reading build cache manifest: {}", e))?;
        let manifest: BuildCacheManifest = serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupt build cache manifest JSON: {}", e))?;
        Ok(Some(manifest))
    }

    /// Verifies a build's cache manifest AND checks that every `OK` asset exists on disk
    /// with matching file size and SHA-256 hash.
    /// If valid, the caller can serve cached 3D assets WITHOUT asking for an AES key!
    pub fn verify_build_cache(&self, build: &str) -> BuildCacheVerification {
        let manifest = match self.read_manifest(build) {
            Ok(Some(m)) => m,
            Ok(None) => return BuildCacheVerification::Missing,
            Err(err) => return BuildCacheVerification::Invalid(err),
        };

        if sanitize_build_segment(&manifest.build) != sanitize_build_segment(build) {
            return BuildCacheVerification::Invalid(format!(
                "Manifest build '{}' does not match requested build '{}'",
                manifest.build, build
            ));
        }

        let mut ok_count = 0usize;
        for entry in &manifest.assets {
            if entry.status != CachedAssetStatus::Ok {
                continue;
            }
            ok_count += 1;
            let disk_path = self.asset_disk_path(build, &entry.pak_guid, &entry.relative_path);
            let meta = match fs::metadata(&disk_path) {
                Ok(m) if m.is_file() => m,
                _ => {
                    return BuildCacheVerification::Invalid(format!(
                        "Cached asset missing on disk: {}/{}",
                        entry.pak_guid, entry.relative_path
                    ));
                }
            };
            if meta.len() != entry.size_bytes {
                return BuildCacheVerification::Invalid(format!(
                    "Cached asset size mismatch for {}/{} (disk={} vs manifest={})",
                    entry.pak_guid,
                    entry.relative_path,
                    meta.len(),
                    entry.size_bytes
                ));
            }
            match sha256_file(&disk_path) {
                Ok(actual_hash) if actual_hash.eq_ignore_ascii_case(&entry.sha256) => {}
                Ok(actual_hash) => {
                    return BuildCacheVerification::Invalid(format!(
                        "Cached asset hash mismatch for {}/{} (disk={} vs manifest={})",
                        entry.pak_guid, entry.relative_path, actual_hash, entry.sha256
                    ));
                }
                Err(err) => return BuildCacheVerification::Invalid(err),
            }
        }

        if ok_count == 0 {
            return BuildCacheVerification::Invalid(
                "Manifest contains zero valid cached assets".to_string(),
            );
        }

        BuildCacheVerification::Valid(manifest)
    }

    /// Returns true if the build has a verified cache that does NOT need an AES key to view.
    pub fn has_valid_cache_for_build(&self, build: &str) -> bool {
        matches!(self.verify_build_cache(build), BuildCacheVerification::Valid(_))
    }

    /// Looks up a single verified cached asset without requiring any AES key.
    /// Invalidates ONLY if the build differs, the file hash mismatches, or `expected_source_hash`
    /// is provided and differs from the cached `source_hash`.
    pub fn get_verified_asset(
        &self,
        build: &str,
        pak_guid: Option<&str>,
        relative_path: &str,
        expected_source_hash: Option<&str>,
    ) -> Option<PathBuf> {
        let BuildCacheVerification::Valid(manifest) = self.verify_build_cache(build) else {
            return None;
        };
        let norm_rel = sanitize_relative_asset_path(relative_path)
            .to_string_lossy()
            .replace('\\', "/");
        let norm_guid = pak_guid.map(normalize_pak_guid);

        let entry = manifest.assets.iter().find(|a| {
            a.status == CachedAssetStatus::Ok
                && a.relative_path.eq_ignore_ascii_case(&norm_rel)
                && match &norm_guid {
                    Some(g) => a.pak_guid.eq_ignore_ascii_case(g),
                    None => true,
                }
        })?;

        if let Some(exp_src) = expected_source_hash {
            match entry.source_hash.as_deref() {
                Some(cur_src) if cur_src.eq_ignore_ascii_case(exp_src) => {}
                _ => return None,
            }
        }

        let path = self.asset_disk_path(build, &entry.pak_guid, &entry.relative_path);
        if path.is_file() {
            Some(path)
        } else {
            None
        }
    }

    /// Atomically writes an extracted asset to `<appData>/cache/<build>/<pakGuid>/<relativePath>`
    /// (`.tmp` + `rename`) and atomically updates `manifest.json`.
    pub fn store_asset_bytes(
        &self,
        build: &str,
        pak_guid: &str,
        relative_path: &str,
        bytes: &[u8],
        key_for_short_hash: Option<&str>,
        source_hash: Option<&str>,
    ) -> Result<PathBuf, String> {
        self.store_asset_bytes_with_fault(
            build,
            pak_guid,
            relative_path,
            bytes,
            key_for_short_hash,
            source_hash,
            None,
        )
    }

    /// Atomically copies an extracted asset file (e.g. a `.glb` produced by CUE4Parse) into
    /// the build cache and records it in `manifest.json`.
    pub fn store_asset_from_file(
        &self,
        build: &str,
        pak_guid: &str,
        relative_path: &str,
        src_file: &Path,
        key_for_short_hash: Option<&str>,
        source_hash: Option<&str>,
    ) -> Result<PathBuf, String> {
        let bytes = fs::read(src_file)
            .map_err(|e| format!("Failed reading extracted asset {}: {}", src_file.display(), e))?;
        self.store_asset_bytes(
            build,
            pak_guid,
            relative_path,
            &bytes,
            key_for_short_hash,
            source_hash,
        )
    }

    pub fn store_asset_bytes_with_fault(
        &self,
        build: &str,
        pak_guid: &str,
        relative_path: &str,
        bytes: &[u8],
        key_for_short_hash: Option<&str>,
        source_hash: Option<&str>,
        fault: Option<CacheWriteFault>,
    ) -> Result<PathBuf, String> {
        let norm_guid = normalize_pak_guid(pak_guid);
        let rel_clean = sanitize_relative_asset_path(relative_path)
            .to_string_lossy()
            .replace('\\', "/");
        let dest = self.asset_disk_path(build, &norm_guid, &rel_clean);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating cache dir {}: {}", parent.display(), e))?;
        }

        let tmp_path = dest.with_extension(format!("tmp.{}", Uuid::new_v4()));
        {
            let mut f = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp_path)
                .map_err(|e| format!("Failed opening tmp asset {}: {}", tmp_path.display(), e))?;

            if fault == Some(CacheWriteFault::InterruptAssetTmpWrite) {
                let half = bytes.len() / 2;
                let _ = f.write_all(&bytes[..half]);
                drop(f);
                let _ = fs::remove_file(&tmp_path);
                return Err("Simulated interrupted asset write before atomic rename".to_string());
            }

            f.write_all(bytes)
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp_path);
                    format!("Failed writing tmp asset {}: {}", tmp_path.display(), e)
                })?;
            let _ = f.sync_all();
        }

        // Atomic rename into final path
        if let Err(e) = atomic_replace_file(&tmp_path, &dest) {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }

        let hash = sha256_bytes(bytes);
        let entry = CachedAssetEntry {
            pak_guid: norm_guid,
            relative_path: rel_clean,
            size_bytes: bytes.len() as u64,
            sha256: hash,
            source_hash: source_hash.map(|s| s.to_string()),
            status: CachedAssetStatus::Ok,
            error: None,
            cached_at: Utc::now().to_rfc3339(),
        };

        if let Err(err) = self.upsert_manifest_entry(build, key_for_short_hash, entry, fault) {
            // If manifest update failed mid-write, remove the newly staged file so cache stays consistent
            let _ = fs::remove_file(&dest);
            return Err(err);
        }

        Ok(dest)
    }

    /// Records a failed asset extraction in `manifest.json` WITHOUT leaving any partial file on disk.
    pub fn record_failed_asset(
        &self,
        build: &str,
        pak_guid: &str,
        relative_path: &str,
        key_for_short_hash: Option<&str>,
        error_msg: &str,
    ) -> Result<(), String> {
        let norm_guid = normalize_pak_guid(pak_guid);
        let rel_clean = sanitize_relative_asset_path(relative_path)
            .to_string_lossy()
            .replace('\\', "/");
        let dest = self.asset_disk_path(build, &norm_guid, &rel_clean);
        if dest.exists() {
            let _ = fs::remove_file(&dest);
        }
        let entry = CachedAssetEntry {
            pak_guid: norm_guid,
            relative_path: rel_clean,
            size_bytes: 0,
            sha256: String::new(),
            source_hash: None,
            status: CachedAssetStatus::Failed,
            error: Some(error_msg.to_string()),
            cached_at: Utc::now().to_rfc3339(),
        };
        self.upsert_manifest_entry(build, key_for_short_hash, entry, None)
    }

    fn upsert_manifest_entry(
        &self,
        build: &str,
        key_for_short_hash: Option<&str>,
        entry: CachedAssetEntry,
        fault: Option<CacheWriteFault>,
    ) -> Result<(), String> {
        let bdir = self.build_dir(build);
        fs::create_dir_all(&bdir)
            .map_err(|e| format!("Failed creating build cache dir {}: {}", bdir.display(), e))?;
        let now = Utc::now().to_rfc3339();

        let mut manifest = match self.read_manifest(build) {
            Ok(Some(m)) => m,
            _ => BuildCacheManifest {
                build: build.to_string(),
                key_hash_short: short_key_hash(key_for_short_hash),
                created_at: now.clone(),
                updated_at: now.clone(),
                pak_guids: Vec::new(),
                assets: Vec::new(),
            },
        };

        if let Some(k) = key_for_short_hash.filter(|s| !s.trim().is_empty()) {
            manifest.key_hash_short = short_key_hash(Some(k));
        }
        manifest.updated_at = now;

        if let Some(pos) = manifest.assets.iter().position(|a| {
            a.pak_guid.eq_ignore_ascii_case(&entry.pak_guid)
                && a.relative_path.eq_ignore_ascii_case(&entry.relative_path)
        }) {
            manifest.assets[pos] = entry;
        } else {
            manifest.assets.push(entry);
        }

        let guid_set: BTreeSet<String> = manifest
            .assets
            .iter()
            .map(|a| a.pak_guid.clone())
            .collect();
        manifest.pak_guids = guid_set.into_iter().collect();

        let json_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| format!("Failed serializing build manifest: {}", e))?;
        let mpath = self.manifest_path(build);
        let tmp = mpath.with_extension(format!("json.tmp.{}", Uuid::new_v4()));
        {
            let mut f = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp)
                .map_err(|e| format!("Failed creating tmp manifest: {}", e))?;

            if fault == Some(CacheWriteFault::InterruptManifestTmpWrite) {
                let half = json_bytes.len() / 2;
                let _ = f.write_all(&json_bytes[..half]);
                drop(f);
                let _ = fs::remove_file(&tmp);
                return Err("Simulated interrupted manifest write before atomic rename".to_string());
            }

            f.write_all(&json_bytes)
                .map_err(|e| {
                    let _ = fs::remove_file(&tmp);
                    format!("Failed writing tmp manifest: {}", e)
                })?;
            let _ = f.sync_all();
        }

        if let Err(e) = atomic_replace_file(&tmp, &mpath) {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        Ok(())
    }

    /// Manual cleanup: removes cached assets & manifest for ONE specific build.
    pub fn clear_build(&self, build: &str) -> Result<u64, String> {
        let dir = self.build_dir(build);
        if !dir.exists() {
            return Ok(0);
        }
        let freed = dir_size_bytes(&dir);
        fs::remove_dir_all(&dir)
            .map_err(|e| format!("Failed clearing cache for build {}: {}", build, e))?;
        Ok(freed)
    }

    /// Manual cleanup: removes ALL build caches under `<appData>/cache/<build>` (preserves non-build dirs like `mappings`/`models`/`audio`).
    pub fn clear_all_builds(&self) -> Result<(usize, u64), String> {
        let summaries = self.list_builds();
        let mut count = 0usize;
        let mut freed = 0u64;
        for s in summaries {
            freed += self.clear_build(&s.build)?;
            count += 1;
        }
        Ok((count, freed))
    }

    /// Lists all cached builds under `<appData>/cache/` that contain a `manifest.json`.
    pub fn list_builds(&self) -> Vec<BuildCacheSummary> {
        let mut out = Vec::new();
        let Ok(entries) = fs::read_dir(&self.cache_root) else {
            return out;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            // Skip internal sibling cache directories that are not build asset caches
            if matches!(
                name.to_ascii_lowercase().as_str(),
                "mappings" | "models" | "audio" | "thumbnails"
            ) {
                continue;
            }
            if !path.join(MANIFEST_FILENAME).is_file() {
                continue;
            }
            out.push(self.summarize_build(name));
        }
        out.sort_by(|a, b| b.build.cmp(&a.build));
        out
    }

    pub fn summarize_build(&self, build: &str) -> BuildCacheSummary {
        let bdir = self.build_dir(build);
        let total_size_bytes = dir_size_bytes(&bdir);
        match self.verify_build_cache(build) {
            BuildCacheVerification::Valid(m) => {
                let ok_assets = m
                    .assets
                    .iter()
                    .filter(|a| a.status == CachedAssetStatus::Ok)
                    .count();
                let failed_assets = m
                    .assets
                    .iter()
                    .filter(|a| a.status == CachedAssetStatus::Failed)
                    .count();
                BuildCacheSummary {
                    build: m.build,
                    manifest_valid: true,
                    validation_reason: None,
                    key_hash_short: Some(m.key_hash_short),
                    updated_at: Some(m.updated_at),
                    ok_assets,
                    failed_assets,
                    total_size_bytes,
                    pak_guids: m.pak_guids,
                    exceeds_warn_limit: total_size_bytes > self.warn_limit_bytes,
                }
            }
            BuildCacheVerification::Missing => BuildCacheSummary {
                build: build.to_string(),
                manifest_valid: false,
                validation_reason: Some("No existe manifest.json para esta build".to_string()),
                key_hash_short: None,
                updated_at: None,
                ok_assets: 0,
                failed_assets: 0,
                total_size_bytes,
                pak_guids: Vec::new(),
                exceeds_warn_limit: total_size_bytes > self.warn_limit_bytes,
            },
            BuildCacheVerification::Invalid(reason) => {
                let raw = self.read_manifest(build).ok().flatten();
                BuildCacheSummary {
                    build: build.to_string(),
                    manifest_valid: false,
                    validation_reason: Some(reason),
                    key_hash_short: raw.as_ref().map(|m| m.key_hash_short.clone()),
                    updated_at: raw.as_ref().map(|m| m.updated_at.clone()),
                    ok_assets: 0,
                    failed_assets: raw
                        .as_ref()
                        .map(|m| {
                            m.assets
                                .iter()
                                .filter(|a| a.status == CachedAssetStatus::Failed)
                                .count()
                        })
                        .unwrap_or(0),
                    total_size_bytes,
                    pak_guids: raw.map(|m| m.pak_guids).unwrap_or_default(),
                    exceeds_warn_limit: total_size_bytes > self.warn_limit_bytes,
                }
            }
        }
    }
}

fn atomic_replace_file(tmp: &Path, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(tmp, dest).map_err(|e| {
        format!(
            "Atomic rename {} -> {} failed: {}",
            tmp.display(),
            dest.display(),
            e
        )
    })
}

fn dir_size_bytes(dir: &Path) -> u64 {
    if !dir.exists() {
        return 0;
    }
    walkdir::WalkDir::new(dir)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_cache() -> (PathBuf, BuildAssetCache) {
        let root = std::env::temp_dir().join(format!("build_cache_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let cache = BuildAssetCache::new(root.clone());
        (root, cache)
    }

    #[test]
    fn valid_cache_works_without_key_and_creates_expected_path() {
        let (root, cache) = temp_cache();
        let guid = "0xF1A5BDB11026AE9AE4023FE9CD5A208D";
        let payload = b"glTF_binary_mock_mesh_44_00";

        // Extract with key -> writes atomically and creates manifest
        let stored = cache
            .store_asset_bytes(
                "44.00",
                guid,
                "Athena/Characters/CID_Test.glb",
                payload,
                Some("8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b"),
                Some("src_hash_v1"),
            )
            .expect("store_asset_bytes should succeed");

        let expected = root
            .join("44.00")
            .join("F1A5BDB11026AE9AE4023FE9CD5A208D")
            .join("Athena")
            .join("Characters")
            .join("CID_Test.glb");
        assert_eq!(stored, expected);
        assert!(cache.manifest_path("44.00").is_file());

        // Now verify & serve WITHOUT any key (degraded/offline viewing!)
        assert!(cache.has_valid_cache_for_build("44.00"));
        let hit = cache.get_verified_asset(
            "44.00",
            Some(guid),
            "Athena/Characters/CID_Test.glb",
            Some("src_hash_v1"),
        );
        assert_eq!(hit, Some(expected));

        // Changing source hash invalidates only that asset lookup
        let stale_hit = cache.get_verified_asset(
            "44.00",
            Some(guid),
            "Athena/Characters/CID_Test.glb",
            Some("src_hash_v2"),
        );
        assert!(stale_hit.is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn altered_manifest_hash_discards_cache() {
        let (root, cache) = temp_cache();
        cache
            .store_asset_bytes(
                "44.00",
                "00000000000000000000000000000000",
                "Meshes/Hero.glb",
                b"hero_mesh_bytes",
                Some("8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b"),
                None,
            )
            .unwrap();
        assert!(cache.has_valid_cache_for_build("44.00"));

        // Tamper with manifest hash
        let mpath = cache.manifest_path("44.00");
        let mut manifest: BuildCacheManifest =
            serde_json::from_str(&fs::read_to_string(&mpath).unwrap()).unwrap();
        manifest.assets[0].sha256 = "0".repeat(64);
        fs::write(&mpath, serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();

        assert!(matches!(
            cache.verify_build_cache("44.00"),
            BuildCacheVerification::Invalid(_)
        ));
        assert!(cache
            .get_verified_asset("44.00", None, "Meshes/Hero.glb", None)
            .is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn interrupted_write_leaves_no_partial_asset_and_preserves_manifest() {
        let (root, cache) = temp_cache();
        cache
            .store_asset_bytes(
                "44.00",
                "00000000000000000000000000000000",
                "Meshes/Existing.glb",
                b"existing_good_bytes",
                Some("8c4813bd5018a001142a2662f4d09267243bec69757fd076e0f4ffe63d5d117b"),
                None,
            )
            .unwrap();

        // Interrupt asset write mid-stream
        let err1 = cache.store_asset_bytes_with_fault(
            "44.00",
            "00000000000000000000000000000000",
            "Meshes/Broken.glb",
            b"partial_payload_data",
            None,
            None,
            Some(CacheWriteFault::InterruptAssetTmpWrite),
        );
        assert!(err1.is_err());
        assert!(!cache
            .asset_disk_path("44.00", "00000000000000000000000000000000", "Meshes/Broken.glb")
            .exists());
        assert!(cache.has_valid_cache_for_build("44.00"));

        // Interrupt manifest write mid-stream -> new asset rolled back and previous manifest intact!
        let err2 = cache.store_asset_bytes_with_fault(
            "44.00",
            "00000000000000000000000000000000",
            "Meshes/Broken2.glb",
            b"second_payload_data",
            None,
            None,
            Some(CacheWriteFault::InterruptManifestTmpWrite),
        );
        assert!(err2.is_err());
        assert!(!cache
            .asset_disk_path("44.00", "00000000000000000000000000000000", "Meshes/Broken2.glb")
            .exists());
        assert!(cache.has_valid_cache_for_build("44.00"));

        // Record failure explicitly in manifest without writing partial file
        cache
            .record_failed_asset(
                "44.00",
                "00000000000000000000000000000000",
                "Meshes/Failed.glb",
                None,
                "export timeout",
            )
            .unwrap();
        let sum = cache.summarize_build("44.00");
        assert!(sum.manifest_valid);
        assert_eq!(sum.ok_assets, 1);
        assert_eq!(sum.failed_assets, 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn manual_cleanup_and_size_warning_never_auto_delete() {
        let (root, mut cache) = temp_cache();
        cache = cache.with_warn_limit(10); // 10-byte limit -> warns only, never deletes
        cache
            .store_asset_bytes("44.00", "00000000000000000000000000000000", "a.glb", b"0123456789abcdef", None, None)
            .unwrap();
        cache
            .store_asset_bytes("44.10", "00000000000000000000000000000000", "b.glb", b"0123456789abcdef", None, None)
            .unwrap();

        let builds = cache.list_builds();
        assert_eq!(builds.len(), 2);
        assert!(builds.iter().all(|b| b.exceeds_warn_limit));

        // Clear single build manually
        cache.clear_build("44.00").unwrap();
        assert_eq!(cache.list_builds().len(), 1);
        assert!(cache.has_valid_cache_for_build("44.10"));

        // Clear all builds manually
        let (cleared, _) = cache.clear_all_builds().unwrap();
        assert_eq!(cleared, 1);
        assert!(cache.list_builds().is_empty());

        let _ = fs::remove_dir_all(&root);
    }
}
