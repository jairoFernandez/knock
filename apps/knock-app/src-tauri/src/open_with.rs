//! Markdown files opened from outside the app: "Open with Knock" in the file
//! manager, a path given to the app binary, or a drop on the dock icon.
//!
//! macOS delivers them as `RunEvent::Opened` whenever the app is running; the
//! other platforms pass them as arguments to a fresh process. Either way the
//! paths land here, and the webview gets them once it is listening.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const OPEN_EVENT: &str = "markdown://open";

/// Big enough for any hand-written document; a stray multi-megabyte file is
/// better refused than rendered.
const MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Kept in step with `bundle.fileAssociations` in tauri.conf.json.
const EXTENSIONS: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

/// Paths the OS handed over before the webview was ready to hear about them.
#[derive(Default)]
pub struct PendingOpen {
    paths: Mutex<Vec<PathBuf>>,
    listening: AtomicBool,
}

impl PendingOpen {
    /// Queues `path`, or reports that the webview can be told about it now.
    fn accept(&self, path: PathBuf) -> bool {
        if self.listening.load(Ordering::SeqCst) {
            return true;
        }
        let mut queued = self.paths.lock().unwrap();
        if !queued.contains(&path) {
            queued.push(path);
        }
        false
    }

    fn take(&self) -> Vec<PathBuf> {
        self.listening.store(true, Ordering::SeqCst);
        std::mem::take(&mut *self.paths.lock().unwrap())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownFile {
    pub path: String,
    /// File name without the extension: the title the document is shown under.
    pub name: String,
    pub content: String,
    /// Seconds since the epoch, to notice edits made elsewhere before saving.
    pub modified: u64,
}

pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .map(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// The markdown files named on a command line, flags and the program ignored.
pub fn markdown_args<I: IntoIterator<Item = String>>(args: I) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(PathBuf::from)
        .filter(|p| is_markdown(p))
        .collect()
}

fn modified_secs(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read(path: &Path) -> Result<MarkdownFile, String> {
    if !is_markdown(path) {
        return Err("not a markdown file".into());
    }
    let path = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > MAX_BYTES {
        return Err(format!(
            "the file is larger than {} MB",
            MAX_BYTES / 1_048_576
        ));
    }
    let content = std::fs::read(&path).map_err(|e| e.to_string())?;
    let content =
        String::from_utf8(content).map_err(|_| "the file is not UTF-8 text".to_string())?;
    let name = path
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or("Untitled")
        .to_string();
    Ok(MarkdownFile {
        path: path.to_string_lossy().into_owned(),
        name,
        content,
        modified: modified_secs(&meta),
    })
}

/// Hands `paths` to the webview, queueing them while it is still starting up.
pub fn offer<R: Runtime, I: IntoIterator<Item = PathBuf>>(app: &AppHandle<R>, paths: I) {
    let pending = app.state::<PendingOpen>();
    let mut offered = false;
    for path in paths {
        if !is_markdown(&path) {
            continue;
        }
        offered = true;
        if pending.accept(path.clone()) {
            let _ = app.emit(OPEN_EVENT, path.to_string_lossy().into_owned());
        }
    }
    if offered {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

/// The files that arrived before the webview was listening. Calling this marks
/// it as listening, so later ones come through [`OPEN_EVENT`] instead.
#[tauri::command]
pub fn markdown_pending(pending: tauri::State<'_, PendingOpen>) -> Vec<MarkdownFile> {
    pending
        .take()
        .into_iter()
        .filter_map(|p| read(&p).ok())
        .collect()
}

#[tauri::command]
pub fn markdown_read(path: String) -> Result<MarkdownFile, String> {
    read(Path::new(&path))
}

/// Writes the file back. With `modified` (what [`read`] reported when the
/// editing started) the save is refused if the file changed on disk meanwhile.
#[tauri::command]
pub fn markdown_write(
    path: String,
    content: String,
    modified: Option<u64>,
) -> Result<MarkdownFile, String> {
    let path = PathBuf::from(&path);
    if !is_markdown(&path) {
        return Err("not a markdown file".into());
    }
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if let Some(seen) = modified {
        let on_disk = modified_secs(&meta);
        if on_disk > seen {
            return Err("the file changed on disk".into());
        }
    }
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    read(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_is_recognised_by_extension_whatever_the_case() {
        assert!(is_markdown(Path::new("/tmp/notes.md")));
        assert!(is_markdown(Path::new("/tmp/NOTES.MD")));
        assert!(is_markdown(Path::new("/tmp/notes.markdown")));
        assert!(!is_markdown(Path::new("/tmp/notes.txt")));
        assert!(!is_markdown(Path::new("/tmp/md")));
    }

    #[test]
    fn only_the_markdown_arguments_are_taken_from_a_command_line() {
        let args = [
            "/Applications/Knock.app/Contents/MacOS/knock",
            "--flag",
            "/tmp/a.md",
            "/tmp/b.png",
            "/tmp/c.markdown",
        ]
        .map(String::from);
        assert_eq!(
            markdown_args(args),
            vec![PathBuf::from("/tmp/a.md"), PathBuf::from("/tmp/c.markdown")]
        );
    }

    #[test]
    fn a_file_is_read_with_its_name_and_refused_when_too_big() {
        let dir = std::env::temp_dir().join(format!("knock-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Design notes.md");
        std::fs::write(&path, "# Hi\n").unwrap();
        let file = read(&path).unwrap();
        assert_eq!(file.name, "Design notes");
        assert_eq!(file.content, "# Hi\n");
        assert!(file.modified > 0);

        let big = dir.join("big.md");
        std::fs::write(&big, vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        assert!(read(&big).unwrap_err().contains("larger than"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_is_refused_when_the_file_changed_on_disk() {
        let dir = std::env::temp_dir().join(format!("knock-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.md");
        std::fs::write(&path, "one").unwrap();
        let before = read(&path).unwrap();

        let err = markdown_write(
            before.path.clone(),
            "mine".into(),
            Some(before.modified - 10),
        )
        .unwrap_err();
        assert!(err.contains("changed on disk"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "one");

        let saved = markdown_write(before.path, "two".into(), Some(before.modified)).unwrap();
        assert_eq!(saved.content, "two");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
