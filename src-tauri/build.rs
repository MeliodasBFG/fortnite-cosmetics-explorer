use std::process::Command;

fn detect_git_commit() -> String {
    if let Ok(val) = std::env::var("FN_BUILD_COMMIT") {
        let trimmed = val.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Ok(val) = std::env::var("GITHUB_SHA") {
        let trimmed = val.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Ok(out) = Command::new("git").args(["rev-parse", "HEAD"]).output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if s.len() >= 7 {
                return s;
            }
        }
    }
    "local".to_string()
}

fn detect_github_repo() -> String {
    if let Ok(val) = std::env::var("FN_GITHUB_REPO") {
        let trimmed = val.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Ok(val) = std::env::var("GITHUB_REPOSITORY") {
        let trimmed = val.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Ok(out) = Command::new("git")
        .args(["remote", "get-url", "origin"])
        .output()
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stripped = raw
                .strip_prefix("https://github.com/")
                .or_else(|| raw.strip_prefix("http://github.com/"))
                .or_else(|| raw.strip_prefix("git@github.com:"))
                .unwrap_or("");
            let clean = stripped.trim_end_matches(".git").trim_matches('/');
            if clean.split('/').count() == 2 {
                return clean.to_string();
            }
        }
    }
    String::new()
}

fn main() {
    println!("cargo:rerun-if-env-changed=FN_GITHUB_REPO");
    println!("cargo:rerun-if-env-changed=GITHUB_REPOSITORY");
    println!("cargo:rerun-if-env-changed=FN_BUILD_COMMIT");
    println!("cargo:rerun-if-env-changed=GITHUB_SHA");

    println!("cargo:rustc-env=FN_GITHUB_REPO={}", detect_github_repo());
    println!("cargo:rustc-env=FN_BUILD_COMMIT={}", detect_git_commit());

    tauri_build::build()
}
