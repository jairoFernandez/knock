//! Keeps the `knock` CLI at the app's version. Agents run the CLI, so an old
//! one next to a new app lacks tools and may not know the app's file formats.
//!
//! It runs when the app starts rather than when it updates itself, so it also
//! covers updates made by package managers or by an older app.

use crate::agents_cmd::{run_with_timeout, search_dirs};
use knock_core::updates::{self, Kind, ReleaseInfo};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CliState {
    /// Same version as the app, or newer.
    Current,
    Updated,
    Outdated,
    /// Another tool owns it; `command` updates it.
    Managed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub path: String,
    pub version: String,
    pub state: CliState,
    pub command: Option<String>,
    pub error: Option<String>,
}

fn app_version() -> &'static str {
    env!("KNOCK_VERSION").trim_start_matches('v')
}

fn command(bin: &Path) -> Command {
    #[cfg(target_os = "linux")]
    return crate::updates_cmd::host_command(&bin.to_string_lossy());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(bin);
        cmd.creation_flags(CREATE_NO_WINDOW);
        return cmd;
    }
    #[cfg(target_os = "macos")]
    Command::new(bin)
}

fn output(bin: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = command(bin);
    cmd.args(args).stdin(std::process::Stdio::null());
    let out = run_with_timeout(cmd, PROBE_TIMEOUT)?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// `knock 1.2.3` → `1.2.3`. Other tools are called knock too (knockd).
fn parse_version(out: &str) -> Option<String> {
    let v = out.trim().strip_prefix("knock ")?;
    let numbers = v.split(['-', '+']).next()?;
    let parts: Vec<&str> = numbers.split('.').collect();
    let ok = parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    ok.then(|| v.to_string())
}

fn version_of(bin: &Path) -> Option<String> {
    let version = parse_version(&output(bin, &["--version"])?)?;
    output(bin, &["--help"])?
        .contains("git-native")
        .then_some(version)
}

/// How to update a binary that is not ours to replace.
fn managed_by(path: &Path) -> Option<&'static str> {
    let p = path.to_string_lossy().replace('\\', "/");
    if p.contains("/Cellar/") {
        Some("brew upgrade knock")
    } else if p.contains("/nix/store/") {
        Some("nix profile upgrade knock")
    } else if p.contains("/target/debug/") || p.contains("/target/release/") {
        Some("cargo build -p knock-cli")
    } else {
        None
    }
}

/// Every installed CLI, symlinks resolved.
fn installed() -> Vec<(PathBuf, String)> {
    let exe = if cfg!(windows) { "knock.exe" } else { "knock" };
    let mut seen: Vec<PathBuf> = Vec::new();
    for dir in search_dirs() {
        let path = dir.join(exe);
        if !path.is_file() {
            continue;
        }
        let path = plain(path.canonicalize().unwrap_or(path));
        if !seen.contains(&path) {
            seen.push(path);
        }
    }
    seen.into_iter()
        .filter_map(|p| version_of(&p).map(|v| (p, v)))
        .collect()
}

/// Without the `\\?\` prefix `canonicalize` adds on Windows.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_string_lossy().strip_prefix(r"\\?\") {
        Some(p) if !p.starts_with("UNC") => PathBuf::from(p),
        _ => path,
    }
}

fn classify(path: &Path, version: &str, app: &str) -> CliStatus {
    let outdated = updates::is_newer(version, app);
    let command = managed_by(path).filter(|_| outdated);
    CliStatus {
        path: path.display().to_string(),
        version: version.to_string(),
        state: match (outdated, command) {
            (false, _) => CliState::Current,
            (true, Some(_)) => CliState::Managed,
            (true, None) => CliState::Outdated,
        },
        command: command.map(str::to_string),
        error: None,
    }
}

fn status_list() -> Vec<CliStatus> {
    installed()
        .iter()
        .map(|(p, v)| classify(p, v, app_version()))
        .collect()
}

/// Download and check the CLI of the app's release; returns its binary.
async fn fetch_cli(work: &Path) -> Result<PathBuf, String> {
    let err = |e: anyhow::Error| format!("{e:#}");
    let repo = std::env::var("KNOCK_REPO").unwrap_or_else(|_| updates::DEFAULT_REPO.to_string());
    let release: ReleaseInfo = updates::fetch_tag(&repo, &format!("v{}", app_version()))
        .await
        .map_err(err)?;
    let host = updates::detect_host().map_err(err)?;
    let asset = updates::pick_asset(&release, Kind::Cli, host, "").map_err(err)?;
    // Nobody is asked before this replaces a binary: no checksum, no update.
    let expected = updates::fetch_sha_for(&release, &asset.name)
        .await
        .map_err(err)?
        .ok_or_else(|| format!("{} has no published checksum", asset.name))?;
    let archive = work.join(&asset.name);
    updates::download_to(&asset.url, &archive)
        .await
        .map_err(err)?;
    updates::verify_sha256(&archive, &expected).map_err(err)?;
    updates::extract_cli_archive(&archive, work).map_err(err)
}

/// Replace `target`, but only with a binary that runs and is the right version.
fn install(new: &Path, target: &Path) -> Result<(), String> {
    match version_of(new) {
        Some(v) if v == app_version() => {}
        Some(v) => return Err(format!("the download is {v}, not {}", app_version())),
        None => return Err("the downloaded CLI does not run here".into()),
    }
    updates::replace_binary(new, target).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn cli_status() -> Result<Vec<CliStatus>, String> {
    tauri::async_runtime::spawn_blocking(status_list)
        .await
        .map_err(|e| e.to_string())
}

/// Bring every outdated CLI to the app's version. Development builds only look.
#[tauri::command]
pub async fn cli_sync() -> Result<Vec<CliStatus>, String> {
    let mut list = cli_status().await?;
    if cfg!(debug_assertions) || list.iter().all(|c| c.state != CliState::Outdated) {
        return Ok(list);
    }
    let work = std::env::temp_dir().join(format!("knock-cli-sync-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let fetched = fetch_cli(&work).await;
    for cli in list.iter_mut().filter(|c| c.state == CliState::Outdated) {
        let result = match &fetched {
            Ok(new) => {
                let (new, target) = (new.clone(), PathBuf::from(&cli.path));
                tauri::async_runtime::spawn_blocking(move || install(&new, &target))
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|r| r)
            }
            Err(e) => Err(e.clone()),
        };
        match result {
            Ok(()) => {
                cli.state = CliState::Updated;
                cli.version = app_version().to_string();
            }
            Err(e) => cli.error = Some(e),
        }
    }
    let _ = std::fs::remove_dir_all(&work);
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_cli_is_recognized() {
        assert_eq!(parse_version("knock 0.0.31\n").as_deref(), Some("0.0.31"));
        assert_eq!(
            parse_version("knock 1.2.3-rc.1").as_deref(),
            Some("1.2.3-rc.1")
        );
        for other in ["knock 0.8", "knock", "knockd 1.2.3", "knock 1.x.3", ""] {
            assert_eq!(parse_version(other), None, "{other:?}");
        }
    }

    #[test]
    fn outdated_binaries_of_package_managers_are_left_alone() {
        let state = |p: &str, v: &str| classify(Path::new(p), v, "0.0.32").state;
        assert_eq!(state("/u/.local/bin/knock", "0.0.23"), CliState::Outdated);
        assert_eq!(state("/u/.local/bin/knock", "0.0.32"), CliState::Current);
        assert_eq!(state("/u/.local/bin/knock", "0.1.0"), CliState::Current);
        let brew = "/opt/homebrew/Cellar/knock/0.0.23/bin/knock";
        assert_eq!(state(brew, "0.0.23"), CliState::Managed);
        assert_eq!(state(brew, "0.0.32"), CliState::Current);
        assert_eq!(
            classify(Path::new(brew), "0.0.23", "0.0.32")
                .command
                .as_deref(),
            Some("brew upgrade knock")
        );
        assert_eq!(
            state("/w/knock/target/debug/knock", "0.0.23"),
            CliState::Managed
        );
    }
}
