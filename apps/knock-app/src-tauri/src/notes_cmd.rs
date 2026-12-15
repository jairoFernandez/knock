use knock_core::catalog;
use knock_core::note_attachments;
use knock_core::note_export;
use knock_core::note_graph::{self, Graph, Link, Stores};
use knock_core::note_history::{self, Pending};
use knock_core::note_search;
use knock_core::notes::{self, NoteMeta, Scope};
use knock_core::Workspace;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDto {
    pub name: String,
    pub encrypted: bool,
    pub modified: u64,
    pub size_bytes: u64,
}

impl From<NoteMeta> for NoteDto {
    fn from(m: NoteMeta) -> Self {
        NoteDto {
            name: m.name,
            encrypted: m.encrypted,
            modified: m.modified,
            size_bytes: m.size_bytes,
        }
    }
}

/// Both stores, so references are followed across them.
fn stores(root: Option<&str>) -> Result<Stores, String> {
    let workspace = root
        .filter(|r| !r.is_empty())
        .map(|r| Workspace::load(PathBuf::from(r)))
        .transpose()
        .map_err(|e| e.to_string())?;
    Ok(Stores {
        global: Some(notes::global_dir().map_err(|e| e.to_string())?),
        workspace,
    })
}

/// `scope` is "global" or "workspace"; the latter needs the workspace `root`.
fn store_dir(scope: &str, root: Option<&str>) -> Result<PathBuf, String> {
    match scope {
        "global" => notes::global_dir().map_err(|e| e.to_string()),
        "workspace" => {
            let root = root
                .filter(|r| !r.is_empty())
                .ok_or("workspace root required")?;
            let root =
                std::fs::canonicalize(root).map_err(|e| format!("invalid workspace root: {e}"))?;
            if !root.is_dir() {
                return Err("workspace root is not a directory".into());
            }
            Ok(notes::workspace_dir(&root))
        }
        _ => Err(format!("unknown notes scope: {scope}")),
    }
}

fn pass_opt(p: Option<String>) -> Option<String> {
    p.filter(|s| !s.is_empty())
}

/// Argon2id takes a noticeable moment and memory: keep it off the IPC thread.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, notes::NoteError> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_list(scope: String, root: Option<String>) -> Result<Vec<NoteDto>, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || notes::list(&dir))
        .await
        .map(|v| v.into_iter().map(NoteDto::from).collect())
}

#[tauri::command]
pub async fn notes_read(
    scope: String,
    root: Option<String>,
    name: String,
    passphrase: Option<String>,
) -> Result<String, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    let pass = pass_opt(passphrase);
    blocking(move || notes::read(&dir, &name, pass.as_deref())).await
}

#[tauri::command]
pub async fn notes_create(
    scope: String,
    root: Option<String>,
    name: String,
) -> Result<NoteDto, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || notes::create(&dir, &name))
        .await
        .map(NoteDto::from)
}

/// With `previous` (the content the edit started from) the save fails if the
/// note changed on disk meanwhile. Without it the note is overwritten.
#[tauri::command]
pub async fn notes_save(
    scope: String,
    root: Option<String>,
    name: String,
    content: String,
    passphrase: Option<String>,
    previous: Option<String>,
) -> Result<NoteDto, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    let pass = pass_opt(passphrase);
    blocking(move || match previous {
        Some(prev) => notes::save_over(&dir, &name, &content, pass.as_deref(), &prev),
        None => notes::save(&dir, &name, &content, pass.as_deref()),
    })
    .await
    .map(NoteDto::from)
}

#[tauri::command]
pub async fn notes_rename(
    scope: String,
    root: Option<String>,
    from: String,
    to: String,
) -> Result<NoteDto, String> {
    let scope = Scope::parse(&scope).map_err(|e| e.to_string())?;
    let stores = stores(root.as_deref())?;
    blocking(move || note_graph::rename(&stores, scope, &from, &to))
        .await
        .map(|r| NoteDto::from(r.meta))
}

#[tauri::command]
pub async fn notes_remove(scope: String, root: Option<String>, name: String) -> Result<(), String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || notes::remove(&dir, &name)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedNote {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    pub tags: Vec<String>,
    pub headings: Vec<String>,
    pub links: Vec<Link>,
    /// Declared relations; only encrypted notes have them.
    pub relations: Vec<String>,
    /// Agent changes waiting for review.
    pub pending: Option<Pending>,
}

#[derive(Serialize)]
pub struct NotesIndex {
    pub notes: Vec<IndexedNote>,
    pub requests: Vec<String>,
    pub flows: Vec<String>,
}

/// Everything notes can reference and how they reference each other.
#[tauri::command]
pub async fn notes_index(root: Option<String>) -> Result<NotesIndex, String> {
    let stores = stores(root.as_deref())?;
    blocking(move || {
        let graph = Graph::load(&stores, |t| t)?;
        let mut relations = BTreeMap::new();
        for scope in [Scope::Workspace, Scope::Global] {
            if let Some(dir) = stores.dir(scope) {
                relations.insert(scope, notes::relations(&dir)?);
            }
        }
        let indexed = graph
            .entries()
            .iter()
            .map(|e| {
                let pending = match stores.dir(e.id.scope) {
                    Some(dir) if !e.meta.encrypted => note_history::pending(&dir, &e.id.name)?,
                    _ => None,
                };
                Ok(IndexedNote {
                    scope: e.id.scope,
                    name: e.id.name.clone(),
                    encrypted: e.meta.encrypted,
                    tags: e.tags.clone(),
                    headings: e.headings.clone(),
                    links: graph.links(e),
                    relations: if e.meta.encrypted {
                        relations
                            .get_mut(&e.id.scope)
                            .and_then(|r| r.remove(&e.id.name))
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    },
                    pending,
                })
            })
            .collect::<Result<_, notes::NoteError>>()?;
        let (requests, flows) = match &stores.workspace {
            Some(ws) => {
                let c = catalog::catalog(ws);
                (
                    c.requests.into_iter().map(|r| r.path).collect(),
                    c.flows.into_iter().map(|f| f.path).collect(),
                )
            }
            None => (Vec::new(), Vec::new()),
        };
        Ok(NotesIndex {
            notes: indexed,
            requests,
            flows,
        })
    })
    .await
}

#[derive(Serialize)]
pub struct NoteHit {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    /// Line of the text with the match; `None` if it is in the name or a tag.
    pub line: Option<usize>,
    pub snippet: Option<String>,
}

const MAX_SEARCH_HITS: usize = 100;

/// Notes with every word of `query` in their name, tags or text. The text of
/// encrypted notes can't be searched, and secrets are masked: a snippet would
/// put them on screen.
#[tauri::command]
pub async fn notes_search(root: Option<String>, query: String) -> Result<Vec<NoteHit>, String> {
    let stores = stores(root.as_deref())?;
    blocking(move || {
        let graph = Graph::load(&stores, |t| note_export::mask_secrets(&t))?;
        Ok(note_search::find(&graph, &query, MAX_SEARCH_HITS)
            .into_iter()
            .map(|f| {
                let (line, snippet) = f.line.unzip();
                NoteHit {
                    scope: f.entry.id.scope,
                    name: f.entry.id.name.clone(),
                    encrypted: f.entry.meta.encrypted,
                    line,
                    snippet,
                }
            })
            .collect())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteReview {
    /// `None` when the agent created the note.
    pub base: Option<String>,
    pub current: String,
    pub upto: u64,
    /// The user changed it after the agent did.
    pub edited_since: bool,
}

#[tauri::command]
pub async fn notes_review(
    scope: String,
    root: Option<String>,
    name: String,
) -> Result<NoteReview, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || {
        let pending = note_history::pending(&dir, &name)?
            .ok_or_else(|| notes::NoteError::Invalid("nothing to review".into()))?;
        Ok(NoteReview {
            base: note_history::base(&dir, &name)?,
            current: notes::read(&dir, &name, None)?,
            upto: pending.upto,
            edited_since: note_history::edited_since(&dir, &name)?,
        })
    })
    .await
}

/// Like discarding, it fails if an agent changed the note after the user saw it.
#[tauri::command]
pub async fn notes_approve(
    scope: String,
    root: Option<String>,
    name: String,
    upto: u64,
) -> Result<(), String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || note_history::approve(&dir, &name, upto)).await
}

#[tauri::command]
pub async fn notes_discard(
    scope: String,
    root: Option<String>,
    name: String,
    upto: u64,
    expected: String,
) -> Result<(), String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || note_history::discard(&dir, &name, upto, &expected)).await
}

/// Stored in clear, next to the note: see `notes::relations`.
#[tauri::command]
pub async fn notes_relations_set(
    scope: String,
    root: Option<String>,
    name: String,
    relations: Vec<String>,
) -> Result<(), String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || note_graph::set_relations(&dir, &name, &relations)).await
}

#[tauri::command]
pub fn notes_agents_global_get() -> Result<bool, String> {
    let path = notes::settings_path().map_err(|e| e.to_string())?;
    Ok(notes::read_settings(&path).agents_global)
}

#[tauri::command]
pub fn notes_agents_global_set(allowed: bool) -> Result<(), String> {
    let path = notes::settings_path().map_err(|e| e.to_string())?;
    let mut settings = notes::read_settings(&path);
    settings.agents_global = allowed;
    notes::write_settings(&path, &settings).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesExport {
    /// Folder created for the export; `None` when there was nothing to export.
    pub dir: Option<String>,
    #[serde(flatten)]
    pub summary: note_export::ExportSummary,
}

/// Every note of `scopes` into a new folder `folder` inside `dest`: the folder
/// gets a subfolder per store when both are exported.
#[tauri::command]
pub async fn notes_export(
    root: Option<String>,
    workspace_name: Option<String>,
    dest: String,
    folder: String,
    scopes: Vec<String>,
    include_secrets: bool,
    include_encrypted: bool,
) -> Result<NotesExport, String> {
    let dest = PathBuf::from(dest);
    if !dest.is_dir() {
        return Err("destination is not a folder".into());
    }
    let mut stores = Vec::new();
    for scope in &scopes {
        let dir = store_dir(scope, root.as_deref())?;
        let label = match scope.as_str() {
            "global" => "Global".to_string(),
            _ => note_export::folder_name(workspace_name.as_deref().unwrap_or("Workspace")),
        };
        stores.push((dir, label));
    }
    blocking(move || {
        let base = note_export::unique_dir(&dest, &note_export::folder_name(&folder));
        let opts = note_export::ExportOptions {
            include_secrets,
            include_encrypted,
        };
        let nested = stores.len() > 1;
        let mut summary = note_export::ExportSummary::default();
        for (dir, label) in &stores {
            let target = if nested {
                base.join(label)
            } else {
                base.clone()
            };
            summary += note_export::export_store(dir, &target, opts)?;
        }
        Ok(NotesExport {
            dir: base.exists().then(|| base.to_string_lossy().into_owned()),
            summary,
        })
    })
    .await
}

/// Writes one exported note to the path picked in the save dialog. Only text
/// formats the export produces, so this can't be used to drop other files.
/// `images` (attachment paths of the note in `scope`) are copied into an
/// `attachments` folder beside the file, so its relative links keep working.
#[tauri::command]
pub async fn notes_export_file(
    path: String,
    content: String,
    scope: Option<String>,
    root: Option<String>,
    images: Option<Vec<String>>,
) -> Result<(), String> {
    let path = PathBuf::from(path);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if !matches!(
        ext.as_deref(),
        Some("md" | "markdown" | "html" | "htm" | "txt")
    ) {
        return Err("only .md, .html or .txt files can be exported".into());
    }
    let images = images.unwrap_or_default();
    let store = if images.is_empty() {
        None
    } else {
        Some(store_dir(
            scope.as_deref().unwrap_or("global"),
            root.as_deref(),
        )?)
    };
    blocking(move || {
        std::fs::write(&path, content)?;
        let (Some(store), Some(parent)) = (store, path.parent()) else {
            return Ok(());
        };
        for rel in &images {
            let Ok(src) = note_attachments::resolve(&store, rel) else {
                continue;
            };
            if src.is_file() {
                let dest = note_attachments::resolve(parent, rel)?;
                std::fs::create_dir_all(parent.join(note_attachments::DIR))?;
                std::fs::copy(&src, dest)?;
            }
        }
        Ok(())
    })
    .await
}

/// Saves an image pasted into a note (base64 `data`) and returns the path to
/// write in it.
#[tauri::command]
pub async fn notes_attachment_save(
    scope: String,
    root: Option<String>,
    label: String,
    ext: String,
    data: String,
) -> Result<String, String> {
    use base64::Engine;
    let dir = store_dir(&scope, root.as_deref())?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("invalid image data: {e}"))?;
    blocking(move || note_attachments::save(&dir, &label, &ext, &bytes)).await
}

/// Copies an image file (dropped or picked) into the store.
#[tauri::command]
pub async fn notes_attachment_import(
    scope: String,
    root: Option<String>,
    path: String,
) -> Result<String, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    blocking(move || note_attachments::import(&dir, &PathBuf::from(path))).await
}

/// The bytes of an attachment, for the preview.
#[tauri::command]
pub async fn notes_attachment_read(
    scope: String,
    root: Option<String>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let dir = store_dir(&scope, root.as_deref())?;
    let (bytes, _) = blocking(move || note_attachments::read(&dir, &path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Shows an export folder in the file manager. Folders only.
#[tauri::command]
pub fn notes_open_folder(path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err("not a folder".into());
    }
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    #[cfg(target_os = "windows")]
    let program = "explorer";
    std::process::Command::new(program)
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to open folder: {e}"))
}
