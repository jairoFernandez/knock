use knock_core::updates;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: String,
    pub latest: String,
    pub tag: String,
    pub newer: bool,
    pub published_at: Option<String>,
    pub body: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedAsset {
    pub path: String,
    pub name: String,
    pub kind: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded: u64,
    total: Option<u64>,
}

/// Outcome of applying a downloaded asset. `handed_off` means the OS package
/// manager took over and the UI must not promise a restart.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedUpdate {
    pub installed_to: String,
    pub needs_restart: bool,
    pub handed_off: bool,
}

pub const DOWNLOAD_PROGRESS_EVENT: &str = "update://download-progress";
pub const STATUS_EVENT: &str = "update://status";

/// How often the watcher asks GitHub, and how soon it retries after a failure.
const DEFAULT_POLL_SECS: u64 = 30 * 60;
const RETRY_SECS: u64 = 5 * 60;
/// Wall-clock is re-read this often, so a machine that slept through its turn
/// checks right after it wakes instead of waiting out the remaining timer.
const TICK: Duration = Duration::from_secs(60);

fn repo() -> String {
    std::env::var("KNOCK_REPO").unwrap_or_else(|_| updates::DEFAULT_REPO.to_string())
}

fn current_version() -> String {
    env!("KNOCK_VERSION").trim_start_matches('v').to_string()
}

fn err_to_string<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
pub async fn check_update(refresh: bool) -> Result<UpdateStatus, String> {
    status_now(refresh).await.map_err(err_to_string)
}

async fn status_now(refresh: bool) -> anyhow::Result<UpdateStatus> {
    let repo = repo();
    let mut release = if refresh {
        let r = updates::fetch_latest(&repo).await?;
        let _ = updates::save_cache(&r);
        r
    } else {
        updates::fetch_latest_cached(&repo, false).await?
    };
    // A cached release may predate its uploads; look again before judging.
    if !refresh && !app_asset_ready(&release) {
        release = updates::fetch_latest(&repo).await?;
        let _ = updates::save_cache(&release);
    }
    let current = current_version();
    // The release is published before CI uploads its installers. Announcing it
    // then makes the download fail with "no matching asset", so it only counts
    // as an update once this machine's installer exists.
    let newer = updates::is_newer(&current, &release.version) && app_asset_ready(&release);
    Ok(UpdateStatus {
        current,
        latest: release.version.clone(),
        tag: release.tag,
        newer,
        published_at: release.published_at,
        body: release.body,
    })
}

/// Whether the release already carries an app installer this host can use.
fn app_asset_ready(release: &updates::ReleaseInfo) -> bool {
    let Ok(host) = updates::detect_host() else {
        return false;
    };
    ["appimage", "deb", "rpm"]
        .iter()
        .any(|fmt| updates::pick_asset(release, updates::Kind::App, host, fmt).is_ok())
}

fn poll_interval() -> Duration {
    let secs = std::env::var("KNOCK_UPDATE_POLL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_POLL_SECS);
    Duration::from_secs(secs)
}

/// Poll GitHub for the whole life of the process and push every change to the
/// UI. A timer inside the webview is throttled while the window is in the
/// background and does not run at all while the machine sleeps, so a long
/// session used to learn about a release only on the next launch.
pub fn start_update_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // The UI checks once itself when it mounts; start counting from there.
        let mut last_check = SystemTime::now();
        let mut wait = poll_interval();
        let mut last_seen: Option<(String, bool)> = None;
        loop {
            tokio::time::sleep(TICK).await;
            if last_check.elapsed().unwrap_or(Duration::ZERO) < wait {
                continue;
            }
            last_check = SystemTime::now();
            match status_now(true).await {
                Ok(status) => {
                    // Release out but installers still uploading: look again soon.
                    let pending =
                        updates::is_newer(&status.current, &status.latest) && !status.newer;
                    wait = if pending {
                        Duration::from_secs(RETRY_SECS).min(poll_interval())
                    } else {
                        poll_interval()
                    };
                    let key = (status.latest.clone(), status.newer);
                    if last_seen.as_ref() != Some(&key) {
                        last_seen = Some(key);
                        let _ = app.emit(STATUS_EVENT, &status);
                    }
                }
                // Offline, rate-limited or GitHub having a bad day: come back
                // sooner than a full interval, but do not hammer it.
                Err(_) => wait = Duration::from_secs(RETRY_SECS).min(poll_interval()),
            }
        }
    });
}

fn asset_kind(name: &str) -> &'static str {
    for (ext, kind) in [
        (".dmg", "dmg"),
        (".AppImage", "appimage"),
        (".deb", "deb"),
        (".rpm", "rpm"),
        (".msi", "msi"),
        (".exe", "exe"),
    ] {
        if name.ends_with(ext) {
            return kind;
        }
    }
    "unknown"
}

#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
    linux_format: Option<String>,
) -> Result<DownloadedAsset, String> {
    let repo = repo();
    let release = updates::fetch_latest(&repo).await.map_err(err_to_string)?;
    let host = updates::detect_host().map_err(err_to_string)?;
    let fmt = linux_format.as_deref().unwrap_or("appimage");
    let asset =
        updates::pick_asset(&release, updates::Kind::App, host, fmt).map_err(err_to_string)?;
    let tmp = std::env::temp_dir().join(format!("knock-app-update-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).map_err(err_to_string)?;
    let dest = tmp.join(&asset.name);

    // One event per chunk saturates the IPC channel on a fast link; throttle to
    // ~10/s and always let the final byte count through.
    let mut last = Instant::now() - Duration::from_secs(1);
    updates::download_to_with_progress(&asset.url, &dest, |downloaded, total| {
        let done = total.map(|t| downloaded >= t).unwrap_or(false);
        if done || last.elapsed() >= Duration::from_millis(100) {
            last = Instant::now();
            let _ = app.emit(
                DOWNLOAD_PROGRESS_EVENT,
                DownloadProgress { downloaded, total },
            );
        }
    })
    .await
    .map_err(err_to_string)?;

    if let Some(expected) = updates::fetch_sha_for(&release, &asset.name)
        .await
        .map_err(err_to_string)?
    {
        updates::verify_sha256(&dest, &expected).map_err(err_to_string)?;
    }
    Ok(DownloadedAsset {
        path: dest.display().to_string(),
        name: asset.name.clone(),
        kind: asset_kind(&asset.name).to_string(),
    })
}

#[derive(serde::Deserialize)]
pub struct DownloadedAssetInput {
    pub path: String,
    #[allow(dead_code)]
    pub name: String,
    pub kind: String,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".knock-write-probe-{}", std::process::id()));
    match std::fs::File::create(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Install the downloaded asset in place. Runs on a blocking thread: a plain
/// `#[tauri::command] fn` would block the main thread and freeze the UI, which
/// is exactly what made the badge look stuck forever.
#[tauri::command]
pub async fn apply_app_update(asset: DownloadedAssetInput) -> Result<AppliedUpdate, String> {
    tauri::async_runtime::spawn_blocking(move || apply_blocking(asset))
        .await
        .map_err(err_to_string)?
}

fn apply_blocking(asset: DownloadedAssetInput) -> Result<AppliedUpdate, String> {
    let path = PathBuf::from(&asset.path);
    if !path.is_file() {
        return Err(format!("asset not found: {}", asset.path));
    }
    let applied = install_asset(&asset, &path);
    // Keep the asset around when the OS installer still needs it.
    if matches!(&applied, Ok(a) if !a.handed_off) {
        discard_download(&path);
    }
    applied
}

/// Remove the staging directory `download_app_update` created for this asset.
fn discard_download(asset: &Path) {
    let _ = std::fs::remove_file(asset);
    if let Some(dir) = asset.parent() {
        let ours = dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.starts_with("knock-app-update-"))
            .unwrap_or(false);
        if ours {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

fn install_asset(asset: &DownloadedAssetInput, path: &Path) -> Result<AppliedUpdate, String> {
    match asset.kind.as_str() {
        #[cfg(target_os = "macos")]
        "dmg" => {
            let dest = install_dmg(path)?;
            Ok(AppliedUpdate {
                installed_to: dest.display().to_string(),
                needs_restart: true,
                handed_off: false,
            })
        }
        #[cfg(target_os = "linux")]
        "appimage" => {
            let dest = install_appimage(path)?;
            Ok(AppliedUpdate {
                installed_to: dest.display().to_string(),
                needs_restart: true,
                handed_off: false,
            })
        }
        // Root-owned package formats: hand the file to the OS installer.
        "deb" | "rpm" | "msi" | "exe" => {
            open_with_os(path)?;
            Ok(AppliedUpdate {
                installed_to: asset.path.clone(),
                needs_restart: false,
                handed_off: true,
            })
        }
        other => Err(format!("unsupported asset kind: {other}")),
    }
}

fn open_with_os(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let mut cmd = host_command("xdg-open");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]);
        c
    };
    cmd.arg(path).spawn().map(|_| ()).map_err(err_to_string)
}

#[cfg(target_os = "macos")]
fn macos_bundle_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(Path::to_path_buf)
}

#[cfg(target_os = "macos")]
fn install_dmg(dmg: &Path) -> Result<PathBuf, String> {
    let out = std::process::Command::new("hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-noverify"])
        .arg(dmg)
        .output()
        .map_err(err_to_string)?;
    if !out.status.success() {
        return Err(format!(
            "hdiutil attach failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let mount = stdout
        .lines()
        .filter_map(|l| l.split('\t').next_back())
        .map(str::trim)
        .find(|p| p.starts_with("/Volumes/"))
        .map(PathBuf::from)
        .ok_or_else(|| "could not find the DMG mount point".to_string())?;
    let result = install_bundle_from(&mount);
    let _ = std::process::Command::new("hdiutil")
        .args(["detach", "-quiet"])
        .arg(&mount)
        .status();
    result
}

#[cfg(target_os = "macos")]
fn install_bundle_from(mount: &Path) -> Result<PathBuf, String> {
    let src = std::fs::read_dir(mount)
        .map_err(err_to_string)?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .ok_or_else(|| "no .app bundle inside the DMG".to_string())?;
    let dest_dir = macos_bundle_dir()
        .and_then(|b| b.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("/Applications"));
    if !dir_writable(&dest_dir) {
        return Err(format!(
            "{} is not writable by this user",
            dest_dir.display()
        ));
    }
    let name = src
        .file_name()
        .ok_or_else(|| "bad bundle name".to_string())?
        .to_owned();
    let dest = dest_dir.join(&name);
    let staged = dest_dir.join(format!(".knock-update-{}.app", std::process::id()));
    let _ = std::fs::remove_dir_all(&staged);
    // `cp -R` keeps symlinks and bundle metadata that a naive walk would flatten.
    let st = std::process::Command::new("cp")
        .arg("-R")
        .arg(&src)
        .arg(&staged)
        .status()
        .map_err(err_to_string)?;
    if !st.success() {
        let _ = std::fs::remove_dir_all(&staged);
        return Err("copying the new bundle out of the DMG failed".into());
    }
    // We downloaded over HTTP ourselves, so there is no quarantine flag to
    // strip in practice — but a stray one would make the relaunch fail
    // silently, and clearing our own file needs no sudo.
    let _ = std::process::Command::new("xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&staged)
        .status();
    let backup = dest_dir.join(format!(".knock-previous-{}.app", std::process::id()));
    let had_old = dest.exists();
    if had_old {
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&dest, &backup).map_err(|e| {
            let _ = std::fs::remove_dir_all(&staged);
            format!("could not move the running bundle aside: {e}")
        })?;
    }
    match std::fs::rename(&staged, &dest) {
        Ok(()) => {
            if had_old {
                let _ = std::fs::remove_dir_all(&backup);
            }
            Ok(dest)
        }
        Err(e) => {
            if had_old {
                let _ = std::fs::rename(&backup, &dest);
            }
            let _ = std::fs::remove_dir_all(&staged);
            Err(format!("installing the new bundle failed: {e}"))
        }
    }
}

#[cfg(target_os = "linux")]
fn appimage_path() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
}

/// Stage `src` next to `dest` and rename it over it. Copying straight onto a
/// running executable fails with ETXTBSY; a rename only swaps the directory
/// entry, so the live process keeps the old inode until it exits.
#[cfg(target_os = "linux")]
fn replace_executable(src: &Path, dest: &Path) -> Result<PathBuf, String> {
    use std::os::unix::fs::PermissionsExt;
    let staged = dest.with_file_name(format!(".knock-update-{}", std::process::id()));
    let _ = std::fs::remove_file(&staged);
    std::fs::copy(src, &staged).map_err(|e| format!("staging the update failed: {e}"))?;
    if let Ok(meta) = std::fs::metadata(&staged) {
        let mut perm = meta.permissions();
        perm.set_mode(0o755);
        let _ = std::fs::set_permissions(&staged, perm);
    }
    if let Err(e) = std::fs::rename(&staged, dest) {
        let _ = std::fs::remove_file(&staged);
        return Err(format!("installing the update failed: {e}"));
    }
    Ok(dest.to_path_buf())
}

/// Unpack the AppImage and return the executable inside it. `--appimage-extract`
/// is handled by the bundled runtime and needs no FUSE, which matters on hosts
/// that only ship libfuse3.
#[cfg(target_os = "linux")]
fn extract_appimage_binary(image: &Path, want: &str) -> Result<PathBuf, String> {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(image) {
        let mut perm = meta.permissions();
        perm.set_mode(0o755);
        let _ = std::fs::set_permissions(image, perm);
    }
    let work = image
        .parent()
        .unwrap_or_else(|| Path::new("/tmp"))
        .join("extract");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(err_to_string)?;
    let out = host_command(image.to_str().ok_or_else(|| "bad asset path".to_string())?)
        .arg("--appimage-extract")
        .current_dir(&work)
        .output()
        .map_err(|e| format!("could not run the AppImage: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "unpacking the AppImage failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let bin_dir = work.join("squashfs-root").join("usr").join("bin");
    let exact = bin_dir.join(want);
    if exact.is_file() {
        return Ok(exact);
    }
    std::fs::read_dir(&bin_dir)
        .map_err(|e| format!("no usr/bin inside the AppImage: {e}"))?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.is_file())
        .ok_or_else(|| "no executable inside the AppImage".to_string())
}

#[cfg(target_os = "linux")]
fn install_appimage(src: &Path) -> Result<PathBuf, String> {
    let writable = |p: &PathBuf| p.parent().map(dir_writable).unwrap_or(false);

    // Running from an AppImage: swap the image file itself.
    if let Some(running) = appimage_path().filter(writable) {
        return replace_executable(src, &running);
    }

    // Otherwise this is a plain binary (local build, or copied out of a
    // bundle). Replacing it with an AppImage would need libfuse2 at launch, so
    // unpack the image and swap just the executable.
    let exe = std::env::current_exe().map_err(err_to_string)?;
    if writable(&exe) {
        let name = exe
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("knock-app")
            .to_string();
        let unpacked = extract_appimage_binary(src, &name)?;
        let installed = replace_executable(&unpacked, &exe);
        if let Some(work) = unpacked.ancestors().nth(4) {
            let _ = std::fs::remove_dir_all(work);
        }
        return installed;
    }

    // Last resort: drop a fresh AppImage somewhere writable.
    let dir = dirs::executable_dir()
        .or_else(dirs::data_local_dir)
        .ok_or_else(|| "no writable install directory".to_string())?;
    std::fs::create_dir_all(&dir).map_err(err_to_string)?;
    replace_executable(src, &dir.join("Knock.AppImage"))
}

/// Restart into the freshly installed build. `path` is what `apply_app_update`
/// reported, which may differ from where the running copy lives.
#[tauri::command]
pub fn relaunch_app(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let target = path.map(PathBuf::from);
    #[cfg(target_os = "windows")]
    let _ = target;
    #[cfg(target_os = "macos")]
    {
        let bundle = target
            .filter(|p| p.extension().map(|e| e == "app").unwrap_or(false))
            .or_else(macos_bundle_dir);
        if let Some(bundle) = bundle {
            // Go through LaunchServices so the replaced bundle is re-registered.
            spawn_detached(&format!("open {}", shell_quote(&bundle)))?;
            app.exit(0);
            return Ok(());
        }
    }
    #[cfg(target_os = "linux")]
    {
        let image = target
            .filter(|p| p.is_file())
            .or_else(appimage_path)
            .or_else(|| std::env::current_exe().ok());
        if let Some(image) = image {
            spawn_detached(&format!("exec {}", shell_quote(&image)))?;
            app.exit(0);
            return Ok(());
        }
    }
    app.restart()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
}

/// Spawn `cmd` after a short delay so this process is gone before the new one
/// starts. The child is reparented to init once we exit.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn spawn_detached(cmd: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let mut shell = host_command("sh");
    #[cfg(target_os = "macos")]
    let mut shell = std::process::Command::new("sh");
    shell
        .args(["-c", &format!("sleep 1; {cmd}")])
        .spawn()
        .map(|_| ())
        .map_err(err_to_string)
}

const INSTALL_APP_URL: &str =
    "https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install-app.sh";
const INSTALL_CLI_URL: &str =
    "https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install.sh";

/// Fallback path: run the canonical install script in an interactive terminal.
/// Used for the CLI and for package formats the app cannot install itself.
#[tauri::command]
pub fn run_app_installer(target: Option<String>) -> Result<(), String> {
    let which = target.as_deref().unwrap_or("app");
    let url = match which {
        "cli" => INSTALL_CLI_URL,
        _ => INSTALL_APP_URL,
    };
    let cmd = format!("curl -fsSL {url} | bash");
    launch_in_terminal(&cmd)
}

#[cfg(target_os = "macos")]
fn launch_in_terminal(cmd: &str) -> Result<(), String> {
    // Escape for an AppleScript string literal.
    let escaped = cmd.replace('\\', "\\\\").replace('"', "\\\"");
    // `activate` on a cold Terminal already opens a window, and a bare
    // `do script` opens another one — hence the two windows. Reuse the window
    // `activate` just created instead.
    let script = format!(
        r#"tell application "Terminal"
    set wasRunning to running
    activate
    if wasRunning then
        do script "{escaped}"
    else
        repeat 50 times
            if (count of windows) > 0 then exit repeat
            delay 0.1
        end repeat
        if (count of windows) > 0 then
            do script "{escaped}" in front window
        else
            do script "{escaped}"
        end if
    end if
end tell"#
    );
    std::process::Command::new("osascript")
        .args(["-e", &script])
        .spawn()
        .map(|_| ())
        .map_err(err_to_string)
}

/// Terminal emulators and the flag that makes them run a command, in the order
/// we try them. `$TERMINAL` (set by Hyprland/Omarchy setups) wins when present.
#[cfg(target_os = "linux")]
const TERMINALS: &[(&str, &[&str])] = &[
    ("ghostty", &["-e"]),
    ("kitty", &[]),
    ("foot", &[]),
    ("wezterm", &["start", "--"]),
    ("alacritty", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("tilix", &["-e"]),
    ("x-terminal-emulator", &["-e"]),
    ("xterm", &["-e"]),
];

#[cfg(target_os = "linux")]
fn terminal_flags(bin: &str) -> &'static [&'static str] {
    let base = Path::new(bin)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(bin);
    TERMINALS
        .iter()
        .find(|(name, _)| *name == base)
        .map(|(_, flags)| *flags)
        .unwrap_or(&["-e"])
}

/// A command for a *host* binary. An AppImage injects its own loader and data
/// paths into the environment; host programs started with them either fail to
/// load libraries or pick up the bundle's resources, which is why spawning a
/// terminal from the AppImage silently did nothing.
#[cfg(target_os = "linux")]
pub(crate) fn host_command(bin: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(bin);
    for key in [
        "LD_LIBRARY_PATH",
        "LD_PRELOAD",
        "PYTHONPATH",
        "PYTHONHOME",
        "PERLLIB",
        "GTK_PATH",
        "GIO_MODULE_DIR",
        "GSETTINGS_SCHEMA_DIR",
        "GDK_PIXBUF_MODULE_FILE",
        "QT_PLUGIN_PATH",
        "XDG_DATA_DIRS",
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
    ] {
        cmd.env_remove(key);
    }
    cmd
}

#[cfg(target_os = "linux")]
fn has_bin(bin: &str) -> bool {
    host_command("sh")
        .args(["-c", &format!("command -v {bin} >/dev/null 2>&1")])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn launch_in_terminal(cmd: &str) -> Result<(), String> {
    let script = format!("{cmd}; echo; read -rp 'Press Enter to close…'");
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(preferred) = std::env::var("TERMINAL") {
        let preferred = preferred.trim();
        if !preferred.is_empty() {
            candidates.push(preferred.to_string());
        }
    }
    candidates.extend(TERMINALS.iter().map(|(bin, _)| bin.to_string()));

    let mut failures: Vec<String> = Vec::new();
    for bin in &candidates {
        if !has_bin(bin) {
            continue;
        }
        // Each flag takes the program and its arguments as separate argv
        // entries; passing one quoted string made every emulator try to exec a
        // binary literally named `bash -lc '…'`.
        let result = host_command(bin)
            .args(terminal_flags(bin))
            .args(["bash", "-lc", &script])
            .spawn();
        match result {
            Ok(_) => return Ok(()),
            Err(e) => failures.push(format!("{bin}: {e}")),
        }
    }
    if failures.is_empty() {
        Err(format!(
            "no terminal emulator found (tried {})",
            candidates.join(", ")
        ))
    } else {
        Err(format!(
            "could not start a terminal emulator ({})",
            failures.join("; ")
        ))
    }
}

#[cfg(target_os = "windows")]
fn launch_in_terminal(cmd: &str) -> Result<(), String> {
    // Windows uses install-app.ps1, not the bash script.
    let ps = "iwr https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install-app.ps1 | iex";
    let _ = cmd;
    std::process::Command::new("cmd")
        .args(["/C", "start", "", "powershell", "-NoExit", "-Command", ps])
        .spawn()
        .map(|_| ())
        .map_err(err_to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(names: &[&str]) -> updates::ReleaseInfo {
        updates::ReleaseInfo {
            tag: "v9.9.9".into(),
            version: "9.9.9".into(),
            body: String::new(),
            assets: names
                .iter()
                .map(|n| updates::AssetRef {
                    name: (*n).into(),
                    url: format!("https://example.test/{n}"),
                    size: 1,
                })
                .collect(),
            published_at: None,
        }
    }

    /// Installer name for the host running the test.
    fn host_installer() -> &'static str {
        match std::env::consts::OS {
            "macos" if std::env::consts::ARCH == "aarch64" => "Knock_9.9.9_aarch64.dmg",
            "macos" => "Knock_9.9.9_x64.dmg",
            "linux" => "Knock_9.9.9_amd64.AppImage",
            _ => "Knock_9.9.9_x64.msi",
        }
    }

    #[test]
    fn release_without_assets_is_not_ready() {
        assert!(!app_asset_ready(&release(&[])));
    }

    #[test]
    fn release_with_only_checksums_or_cli_is_not_ready() {
        let r = release(&[
            "knock-9.9.9-linux-x86_64.tar.gz",
            "Knock_9.9.9_amd64.AppImage.sha256",
        ]);
        assert!(!app_asset_ready(&r));
    }

    #[test]
    fn release_with_host_installer_is_ready() {
        assert!(app_asset_ready(&release(&[host_installer()])));
    }
}
