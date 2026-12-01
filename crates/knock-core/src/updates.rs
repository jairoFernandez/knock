use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DEFAULT_REPO: &str = "jairoFernandez/knock";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const CACHE_TTL_SECS: u64 = 60 * 60 * 24;
const USER_AGENT: &str = concat!("knock/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetRef {
    pub name: String,
    pub url: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseInfo {
    pub tag: String,
    pub version: String,
    pub body: String,
    pub assets: Vec<AssetRef>,
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Cli,
    App,
}

#[derive(Debug, Clone, Copy)]
pub struct HostTarget {
    pub os: &'static str,
    pub arch: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheEntry {
    fetched_at: u64,
    release: ReleaseInfo,
}

pub fn current_version() -> &'static str {
    CURRENT_VERSION
}

pub fn detect_host() -> Result<HostTarget> {
    let os = match std::env::consts::OS {
        "macos" => "macos",
        "linux" => "linux",
        "windows" => "windows",
        other => bail!("unsupported OS: {other}"),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "aarch64",
        other => bail!("unsupported arch: {other}"),
    };
    Ok(HostTarget { os, arch })
}

pub fn is_newer(current: &str, latest: &str) -> bool {
    let cur = parse_semver(current.trim_start_matches('v'));
    let lat = parse_semver(latest.trim_start_matches('v'));
    lat > cur
}

fn parse_semver(s: &str) -> (u64, u64, u64) {
    let mut it = s.split(|c: char| c == '.' || c == '-' || c == '+');
    let major = it.next().and_then(|x| x.parse().ok()).unwrap_or(0);
    let minor = it.next().and_then(|x| x.parse().ok()).unwrap_or(0);
    let patch = it.next().and_then(|x| x.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

fn cache_path() -> Result<PathBuf> {
    let base = dirs::config_dir().ok_or_else(|| anyhow!("no config dir"))?;
    let dir = base.join("knock");
    std::fs::create_dir_all(&dir).ok();
    Ok(dir.join("update-cache.json"))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn load_cached() -> Option<ReleaseInfo> {
    let path = cache_path().ok()?;
    let raw = std::fs::read_to_string(&path).ok()?;
    let entry: CacheEntry = serde_json::from_str(&raw).ok()?;
    if now_secs().saturating_sub(entry.fetched_at) > CACHE_TTL_SECS {
        return None;
    }
    Some(entry.release)
}

pub fn save_cache(release: &ReleaseInfo) -> Result<()> {
    let path = cache_path()?;
    let entry = CacheEntry {
        fetched_at: now_secs(),
        release: release.clone(),
    };
    let raw = serde_json::to_string_pretty(&entry)?;
    std::fs::write(&path, raw).context("write update cache")
}

pub fn invalidate_cache() {
    if let Ok(p) = cache_path() {
        let _ = std::fs::remove_file(p);
    }
}

pub async fn fetch_latest(repo: &str) -> Result<ReleaseInfo> {
    fetch_release(&format!(
        "https://api.github.com/repos/{repo}/releases/latest"
    ))
    .await
}

pub async fn fetch_tag(repo: &str, tag: &str) -> Result<ReleaseInfo> {
    fetch_release(&format!(
        "https://api.github.com/repos/{repo}/releases/tags/{tag}"
    ))
    .await
}

async fn fetch_release(url: &str) -> Result<ReleaseInfo> {
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(15))
        .build()?;
    let resp = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .with_context(|| format!("GET {url}"))?;
    if !resp.status().is_success() {
        bail!("GitHub API returned {}", resp.status());
    }
    let json: serde_json::Value = resp.json().await.context("parse releases JSON")?;
    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("no tag_name in response"))?
        .to_string();
    let body = json
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let published_at = json
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let assets = json
        .get("assets")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    Some(AssetRef {
                        name: a.get("name")?.as_str()?.to_string(),
                        url: a.get("browser_download_url")?.as_str()?.to_string(),
                        size: a.get("size").and_then(|s| s.as_u64()).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let version = tag.trim_start_matches('v').to_string();
    Ok(ReleaseInfo {
        tag,
        version,
        body,
        assets,
        published_at,
    })
}

pub async fn fetch_latest_cached(repo: &str, force: bool) -> Result<ReleaseInfo> {
    if !force {
        if let Some(cached) = load_cached() {
            return Ok(cached);
        }
    }
    let info = fetch_latest(repo).await?;
    save_cache(&info)?;
    Ok(info)
}

pub fn pick_asset<'a>(
    release: &'a ReleaseInfo,
    kind: Kind,
    host: HostTarget,
    linux_format: &str,
) -> Result<&'a AssetRef> {
    let candidates: Vec<&AssetRef> = release
        .assets
        .iter()
        .filter(|a| !a.name.ends_with(".sha256"))
        .collect();
    let pick = match (kind, host.os) {
        (Kind::Cli, os) => {
            let ext = if os == "windows" { "zip" } else { "tar.gz" };
            let needle = format!("knock-{}-{}-{}.{}", release.version, os, host.arch, ext);
            candidates.iter().find(|a| a.name == needle).copied()
        }
        (Kind::App, "macos") => {
            let arch_pat = if host.arch == "aarch64" {
                "aarch64"
            } else {
                "x64"
            };
            candidates
                .iter()
                .find(|a| {
                    a.name.starts_with("Knock_")
                        && a.name.ends_with(".dmg")
                        && a.name.contains(arch_pat)
                })
                .copied()
        }
        (Kind::App, "linux") => {
            let ext = match linux_format {
                "deb" => ".deb",
                "rpm" => ".rpm",
                _ => ".AppImage",
            };
            candidates.iter().find(|a| a.name.ends_with(ext)).copied()
        }
        (Kind::App, "windows") => candidates
            .iter()
            .find(|a| a.name.ends_with(".msi") || a.name.ends_with(".exe"))
            .copied(),
        _ => None,
    };
    pick.ok_or_else(|| {
        anyhow!(
            "no matching {:?} asset for {}/{} in {}",
            kind,
            host.os,
            host.arch,
            release.tag
        )
    })
}

pub fn find_sha_asset<'a>(release: &'a ReleaseInfo, asset_name: &str) -> Option<&'a AssetRef> {
    let needle = format!("{asset_name}.sha256");
    release.assets.iter().find(|a| a.name == needle)
}

pub async fn download_to(url: &str, dest: &Path) -> Result<()> {
    download_to_with_progress(url, dest, |_, _| {}).await
}

/// Stream `url` into `dest`, reporting `(downloaded, total)` as bytes arrive.
/// `total` is `None` when the server sends no `Content-Length`.
pub async fn download_to_with_progress<F>(url: &str, dest: &Path, mut on_progress: F) -> Result<()>
where
    F: FnMut(u64, Option<u64>),
{
    use std::io::Write;
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(600))
        .build()?;
    let mut resp = client
        .get(url)
        .send()
        .await
        .with_context(|| format!("GET {url}"))?;
    if !resp.status().is_success() {
        bail!("download failed: {}", resp.status());
    }
    let total = resp.content_length();
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    let mut file =
        std::fs::File::create(dest).with_context(|| format!("create {}", dest.display()))?;
    let mut downloaded = 0u64;
    on_progress(0, total);
    while let Some(chunk) = resp.chunk().await.context("read body")? {
        file.write_all(&chunk).context("write asset")?;
        downloaded += chunk.len() as u64;
        on_progress(downloaded, total);
    }
    file.flush().context("flush asset")?;
    Ok(())
}

pub fn sha256_hex(path: &Path) -> Result<String> {
    let bytes = std::fs::read(path).with_context(|| format!("read {}", path.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn verify_sha256(path: &Path, expected_hex: &str) -> Result<()> {
    let actual = sha256_hex(path)?;
    if !actual.eq_ignore_ascii_case(expected_hex.trim()) {
        bail!("checksum mismatch: expected {expected_hex}, got {actual}",);
    }
    Ok(())
}

pub async fn fetch_sha_for(release: &ReleaseInfo, asset_name: &str) -> Result<Option<String>> {
    let Some(sha_asset) = find_sha_asset(release, asset_name) else {
        return Ok(None);
    };
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(15))
        .build()?;
    let body = client
        .get(&sha_asset.url)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    let first = body
        .split_whitespace()
        .next()
        .map(str::to_string)
        .ok_or_else(|| anyhow!("empty sha256 file"))?;
    Ok(Some(first))
}

pub fn extract_cli_archive(archive: &Path, dest_dir: &Path) -> Result<PathBuf> {
    let name = archive
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| anyhow!("bad archive name"))?;
    std::fs::create_dir_all(dest_dir).ok();
    if name.ends_with(".zip") {
        let file = std::fs::File::open(archive)?;
        let mut zip = zip::ZipArchive::new(file).context("open zip")?;
        // Only the binary is written, under a fixed name: the names inside the
        // archive never decide where a file ends up.
        let found = (0..zip.len()).find(|&i| {
            zip.by_index(i).is_ok_and(|e| {
                e.is_file()
                    && e.name()
                        .is_ok_and(|n| n.trim_start_matches("./") == "knock.exe")
            })
        });
        if let Some(i) = found {
            let bin = dest_dir.join("knock.exe");
            let mut writer = std::fs::File::create(&bin)?;
            std::io::copy(&mut zip.by_index(i)?, &mut writer)?;
            return Ok(bin);
        }
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        let file = std::fs::File::open(archive)?;
        let gz = flate2::read::GzDecoder::new(file);
        let mut tar = tar::Archive::new(gz);
        tar.unpack(dest_dir).context("untar")?;
        let bin = dest_dir.join("knock");
        if bin.is_file() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perm = std::fs::metadata(&bin)?.permissions();
                perm.set_mode(0o755);
                std::fs::set_permissions(&bin, perm).ok();
            }
            return Ok(bin);
        }
    } else {
        bail!("unsupported archive format: {name}");
    }
    Err(anyhow!("knock binary not found inside archive"))
}

pub fn replace_self(new_binary: &Path) -> Result<()> {
    let current = std::env::current_exe().context("locate current executable")?;
    replace_binary(new_binary, &current)
}

/// Put `new_binary` in place of `current`, which may be running.
pub fn replace_binary(new_binary: &Path, current: &Path) -> Result<()> {
    let parent = current
        .parent()
        .ok_or_else(|| anyhow!("no parent dir for {}", current.display()))?;
    let tmp = parent.join(format!(".knock-update-{}", std::process::id()));
    std::fs::copy(new_binary, &tmp).context("copy new binary alongside current")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = std::fs::metadata(&tmp)?.permissions();
        perm.set_mode(0o755);
        std::fs::set_permissions(&tmp, perm).ok();
    }
    // On Windows we cannot replace a running .exe; rename current aside then move.
    #[cfg(windows)]
    {
        let bak = current.with_extension("old");
        // Still in use by a process started before an earlier update.
        let bak = if std::fs::remove_file(&bak).is_err() && bak.exists() {
            current.with_extension(format!("old-{}", std::process::id()))
        } else {
            bak
        };
        std::fs::rename(current, &bak).context("move running exe aside")?;
        if let Err(e) = std::fs::rename(&tmp, current) {
            let _ = std::fs::rename(&bak, current);
            return Err(e).context("install new exe");
        }
    }
    #[cfg(unix)]
    {
        if let Err(e) = std::fs::rename(&tmp, current) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e).context("atomic replace");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_zip(path: &Path, files: &[(&str, &str)]) {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, body) in files {
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zip.start_file(*name, opts).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn extract_zip_writes_only_the_binary() {
        let d = tempfile::tempdir().unwrap();
        let (zip, dest) = (d.path().join("a.zip"), d.path().join("out"));
        write_zip(
            &zip,
            &[
                ("../evil.exe", "evil"),
                ("sub/x", "x"),
                ("knock.exe", "cli"),
            ],
        );
        let bin = extract_cli_archive(&zip, &dest).unwrap();
        assert_eq!(bin, dest.join("knock.exe"));
        assert_eq!(std::fs::read_to_string(&bin).unwrap(), "cli");
        assert!(!d.path().join("evil.exe").exists());
        assert_eq!(std::fs::read_dir(&dest).unwrap().count(), 1);
    }

    #[test]
    fn extract_zip_without_the_binary_fails() {
        let d = tempfile::tempdir().unwrap();
        let zip = d.path().join("a.zip");
        write_zip(&zip, &[("sub/../knock.exe", "cli")]);
        assert!(extract_cli_archive(&zip, &d.path().join("out")).is_err());
    }

    #[test]
    fn replace_binary_swaps_the_file_and_leaves_no_staging() {
        let d = tempfile::tempdir().unwrap();
        let (new, target) = (d.path().join("new"), d.path().join("bin/knock"));
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(&new, "new").unwrap();
        std::fs::write(&target, "old").unwrap();
        replace_binary(&new, &target).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                0o755
            );
            let left = std::fs::read_dir(target.parent().unwrap()).unwrap().count();
            assert_eq!(left, 1);
        }
        assert!(replace_binary(&new, &d.path().join("missing/knock")).is_err());
    }

    #[test]
    fn versions_compare_by_number() {
        assert!(is_newer("0.0.9", "v0.0.31"));
        assert!(!is_newer("0.0.31", "0.0.31"));
        assert!(!is_newer("0.1.0", "0.0.31"));
    }
}
