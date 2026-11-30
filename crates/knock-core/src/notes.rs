//! Markdown notes, plain (`<name>.md`) or passphrase-encrypted (`<name>.knote`).
//!
//! Two stores share this code: global notes in the user config dir and
//! per-workspace notes under `<root>/.knock/notes`. The note name is the file
//! name, so an encrypted note's title stays visible; only its body is sealed.
//! The relations declared for an encrypted note live outside its body, in
//! clear, so they work while it is locked.

use crate::crypto::{self, CryptoError};
use crate::note_history;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAGIC: &[u8; 4] = b"KNT1";
const VERSION: u8 = 1;
const PLAIN_EXT: &str = "md";
const ENCRYPTED_EXT: &str = "knote";
const RELATIONS_FILE: &str = ".relations.json";
const SETTINGS_FILE: &str = "notes-settings.json";
const MAX_NAME_CHARS: usize = 80;

#[derive(Debug, thiserror::Error)]
pub enum NoteError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("note \"{0}\" already exists")]
    AlreadyExists(String),
    #[error("note \"{0}\" not found")]
    NotFound(String),
    #[error("invalid note name: {0}")]
    InvalidName(&'static str),
    #[error("note is encrypted; passphrase required")]
    PassphraseRequired,
    #[error("note changed on disk since it was opened")]
    Changed,
    #[error("{0}")]
    Invalid(String),
    #[error("note is not valid UTF-8")]
    NotText,
    #[error(transparent)]
    Crypto(#[from] CryptoError),
    #[error("config directory not found")]
    NoHome,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Workspace,
    Global,
}

impl Scope {
    pub fn parse(s: &str) -> Result<Self, NoteError> {
        match s {
            "global" => Ok(Scope::Global),
            "workspace" => Ok(Scope::Workspace),
            _ => Err(NoteError::Invalid(format!("unknown notes scope: {s}"))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Scope::Global => "global",
            Scope::Workspace => "workspace",
        }
    }

    pub fn other(self) -> Self {
        match self {
            Scope::Global => Scope::Workspace,
            Scope::Workspace => Scope::Global,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct NotesSettings {
    /// Let coding agents read and write global notes.
    pub agents_global: bool,
}

pub fn settings_path() -> Result<PathBuf, NoteError> {
    let base = dirs::config_dir().ok_or(NoteError::NoHome)?;
    Ok(base.join("knock").join(SETTINGS_FILE))
}

/// A missing or unreadable file means the (restrictive) defaults.
pub fn read_settings(path: &Path) -> NotesSettings {
    fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

pub fn write_settings(path: &Path, settings: &NotesSettings) -> Result<(), NoteError> {
    let raw = serde_json::to_vec_pretty(settings).map_err(std::io::Error::from)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(fs::write(path, raw)?)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NoteMeta {
    pub name: String,
    pub encrypted: bool,
    /// Last modification, milliseconds since the Unix epoch.
    pub modified: u64,
    pub size_bytes: u64,
}

pub fn global_dir() -> Result<PathBuf, NoteError> {
    let base = dirs::config_dir().ok_or(NoteError::NoHome)?;
    Ok(base.join("knock").join("notes"))
}

pub fn workspace_dir(root: &Path) -> PathBuf {
    root.join(".knock").join("notes")
}

pub fn validate_name(name: &str) -> Result<(), NoteError> {
    if name.trim().is_empty() {
        return Err(NoteError::InvalidName("empty"));
    }
    if name != name.trim() || name.ends_with('.') {
        return Err(NoteError::InvalidName(
            "leading/trailing spaces or trailing dot",
        ));
    }
    if name.starts_with('.') {
        return Err(NoteError::InvalidName("cannot start with a dot"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(NoteError::InvalidName("too long"));
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err(NoteError::InvalidName(
            "contains / \\ : * ? \" < > | or control characters",
        ));
    }
    Ok(())
}

fn plain_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.{PLAIN_EXT}"))
}

fn encrypted_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.{ENCRYPTED_EXT}"))
}

/// Existing file for `name` and whether it is encrypted.
fn find(dir: &Path, name: &str) -> Result<(PathBuf, bool), NoteError> {
    validate_name(name)?;
    let enc = encrypted_path(dir, name);
    if enc.is_file() {
        return Ok((enc, true));
    }
    let plain = plain_path(dir, name);
    if plain.is_file() {
        return Ok((plain, false));
    }
    Err(NoteError::NotFound(name.to_string()))
}

fn exists(dir: &Path, name: &str) -> bool {
    encrypted_path(dir, name).is_file() || plain_path(dir, name).is_file()
}

fn meta_of(path: &Path, name: String, encrypted: bool) -> Result<NoteMeta, NoteError> {
    let md = fs::metadata(path)?;
    let modified = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(NoteMeta {
        name,
        encrypted,
        modified,
        size_bytes: md.len(),
    })
}

/// Notes in `dir`, most recently modified first. A missing dir is empty.
pub fn list(dir: &Path) -> Result<Vec<NoteMeta>, NoteError> {
    let mut out = Vec::new();
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(e.into()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let (Some(stem), Some(ext)) = (
            path.file_stem().and_then(|s| s.to_str()),
            path.extension().and_then(|s| s.to_str()),
        ) else {
            continue;
        };
        let encrypted = match ext {
            ENCRYPTED_EXT => true,
            PLAIN_EXT => false,
            _ => continue,
        };
        if validate_name(stem).is_err() {
            continue;
        }
        out.push(meta_of(&path, stem.to_string(), encrypted)?);
    }
    out.sort_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(out)
}

pub fn read(dir: &Path, name: &str, passphrase: Option<&str>) -> Result<String, NoteError> {
    let (path, encrypted) = find(dir, name)?;
    let raw = fs::read(&path)?;
    let bytes = if encrypted {
        let pass = passphrase.ok_or(NoteError::PassphraseRequired)?;
        crypto::open(MAGIC, VERSION, &[], &raw, pass)?
    } else {
        raw
    };
    String::from_utf8(bytes).map_err(|_| NoteError::NotText)
}

/// Create an empty plain note.
pub fn create(dir: &Path, name: &str) -> Result<NoteMeta, NoteError> {
    validate_name(name)?;
    if exists(dir, name) {
        return Err(NoteError::AlreadyExists(name.to_string()));
    }
    // Left by a note removed from outside knock.
    note_history::purge(dir, name)?;
    let path = plain_path(dir, name);
    crypto::write_private_atomic(&path, b"")?;
    meta_of(&path, name.to_string(), false)
}

/// Write a note's content. `passphrase = Some` stores it encrypted, `None`
/// plain; switching mode replaces the old file so only one copy remains.
pub fn save(
    dir: &Path,
    name: &str,
    content: &str,
    passphrase: Option<&str>,
) -> Result<NoteMeta, NoteError> {
    validate_name(name)?;
    let (path, other, data) = match passphrase {
        Some(pass) => (
            encrypted_path(dir, name),
            plain_path(dir, name),
            crypto::seal(MAGIC, VERSION, &[], content.as_bytes(), pass)?,
        ),
        None => (
            plain_path(dir, name),
            encrypted_path(dir, name),
            content.as_bytes().to_vec(),
        ),
    };
    crypto::write_private_atomic(&path, &data)?;
    if other.is_file() {
        fs::remove_file(&other)?;
    }
    if passphrase.is_some() {
        note_history::purge(dir, name)?;
    }
    meta_of(&path, name.to_string(), passphrase.is_some())
}

/// Like [`save`], but only over the version the caller started from: `previous`
/// must still be the content of a plain note. Never changes how the note is
/// stored, so a plain save cannot replace a note that is now encrypted.
pub fn save_over(
    dir: &Path,
    name: &str,
    content: &str,
    passphrase: Option<&str>,
    previous: &str,
) -> Result<NoteMeta, NoteError> {
    let (path, encrypted) = match find(dir, name) {
        Err(NoteError::NotFound(_)) => return Err(NoteError::Changed),
        other => other?,
    };
    if encrypted != passphrase.is_some() {
        return Err(NoteError::Changed);
    }
    if !encrypted && fs::read(&path)? != previous.as_bytes() {
        return Err(NoteError::Changed);
    }
    save(dir, name, content, passphrase)
}

/// Relations declared for encrypted notes: note name → reference targets.
pub fn relations(dir: &Path) -> Result<BTreeMap<String, Vec<String>>, NoteError> {
    match fs::read(dir.join(RELATIONS_FILE)) {
        Ok(raw) => serde_json::from_slice(&raw)
            .map_err(|e| NoteError::Invalid(format!("{RELATIONS_FILE}: {e}"))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn write_relations(
    dir: &Path,
    relations: &BTreeMap<String, Vec<String>>,
) -> Result<(), NoteError> {
    let raw = serde_json::to_vec_pretty(relations).map_err(std::io::Error::from)?;
    Ok(crypto::write_private_atomic(
        &dir.join(RELATIONS_FILE),
        &raw,
    )?)
}

fn move_relations(dir: &Path, from: &str, to: Option<&str>) -> Result<(), NoteError> {
    let mut all = relations(dir)?;
    if let Some(list) = all.remove(from) {
        if let Some(to) = to {
            all.insert(to.to_string(), list);
        }
        write_relations(dir, &all)?;
    }
    Ok(())
}

pub fn rename(dir: &Path, from: &str, to: &str) -> Result<NoteMeta, NoteError> {
    validate_name(to)?;
    let (path, encrypted) = find(dir, from)?;
    if from == to {
        return meta_of(&path, to.to_string(), encrypted);
    }
    // Case-only renames on case-insensitive filesystems hit the same file.
    if exists(dir, to) && !from.eq_ignore_ascii_case(to) {
        return Err(NoteError::AlreadyExists(to.to_string()));
    }
    let target = if encrypted {
        encrypted_path(dir, to)
    } else {
        plain_path(dir, to)
    };
    fs::rename(&path, &target)?;
    move_relations(dir, from, Some(to))?;
    note_history::rename(dir, from, to)?;
    meta_of(&target, to.to_string(), encrypted)
}

pub fn remove(dir: &Path, name: &str) -> Result<(), NoteError> {
    let (path, _) = find(dir, name)?;
    fs::remove_file(path)?;
    note_history::purge(dir, name)?;
    move_relations(dir, name, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn plain_roundtrip_and_list() {
        let d = tmp();
        create(d.path(), "ideas").unwrap();
        save(d.path(), "ideas", "# Hola\n- uno", None).unwrap();
        assert_eq!(read(d.path(), "ideas", None).unwrap(), "# Hola\n- uno");
        let l = list(d.path()).unwrap();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].name, "ideas");
        assert!(!l[0].encrypted);
    }

    #[test]
    fn encrypted_roundtrip_needs_passphrase() {
        let d = tmp();
        save(d.path(), "secreto", "token: abc", Some("pw")).unwrap();
        let raw = fs::read(encrypted_path(d.path(), "secreto")).unwrap();
        assert!(!raw.windows(5).any(|w| w == b"token"));
        assert!(matches!(
            read(d.path(), "secreto", None),
            Err(NoteError::PassphraseRequired)
        ));
        assert!(matches!(
            read(d.path(), "secreto", Some("mal")),
            Err(NoteError::Crypto(CryptoError::Decrypt))
        ));
        assert_eq!(read(d.path(), "secreto", Some("pw")).unwrap(), "token: abc");
    }

    #[test]
    fn switching_mode_keeps_a_single_file() {
        let d = tmp();
        save(d.path(), "n", "a", None).unwrap();
        save(d.path(), "n", "b", Some("pw")).unwrap();
        assert!(!plain_path(d.path(), "n").exists());
        let l = list(d.path()).unwrap();
        assert_eq!(l.len(), 1);
        assert!(l[0].encrypted);
        save(d.path(), "n", "c", None).unwrap();
        assert!(!encrypted_path(d.path(), "n").exists());
        assert_eq!(read(d.path(), "n", None).unwrap(), "c");
    }

    #[test]
    fn rename_keeps_encryption_and_rejects_clash() {
        let d = tmp();
        save(d.path(), "a", "x", Some("pw")).unwrap();
        create(d.path(), "b").unwrap();
        assert!(matches!(
            rename(d.path(), "a", "b"),
            Err(NoteError::AlreadyExists(_))
        ));
        let m = rename(d.path(), "a", "c").unwrap();
        assert!(m.encrypted);
        assert_eq!(read(d.path(), "c", Some("pw")).unwrap(), "x");
    }

    #[test]
    fn create_rejects_duplicates_and_bad_names() {
        let d = tmp();
        create(d.path(), "Notas de día").unwrap();
        assert!(matches!(
            create(d.path(), "Notas de día"),
            Err(NoteError::AlreadyExists(_))
        ));
        for bad in ["", " x", "x ", ".hidden", "a/b", "a\\b", "..", "x."] {
            assert!(create(d.path(), bad).is_err(), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn list_ignores_other_files_and_missing_dir() {
        let d = tmp();
        assert!(list(&d.path().join("nope")).unwrap().is_empty());
        fs::write(d.path().join("x.txt"), "a").unwrap();
        fs::write(d.path().join(".hidden.md"), "a").unwrap();
        create(d.path(), "ok").unwrap();
        let names: Vec<_> = list(d.path())
            .unwrap()
            .into_iter()
            .map(|m| m.name)
            .collect();
        assert_eq!(names, vec!["ok"]);
    }

    #[test]
    fn remove_deletes() {
        let d = tmp();
        create(d.path(), "x").unwrap();
        remove(d.path(), "x").unwrap();
        assert!(matches!(
            read(d.path(), "x", None),
            Err(NoteError::NotFound(_))
        ));
    }

    #[test]
    fn save_over_detects_external_changes() {
        let d = tmp();
        save(d.path(), "n", "one", None).unwrap();
        save_over(d.path(), "n", "two", None, "one").unwrap();
        assert!(matches!(
            save_over(d.path(), "n", "three", None, "one"),
            Err(NoteError::Changed)
        ));
        assert_eq!(read(d.path(), "n", None).unwrap(), "two");
        assert!(matches!(
            save_over(d.path(), "gone", "x", None, ""),
            Err(NoteError::Changed)
        ));
    }

    #[test]
    fn save_over_never_replaces_an_encrypted_note() {
        let d = tmp();
        save(d.path(), "n", "x", Some("pw")).unwrap();
        assert!(matches!(
            save_over(d.path(), "n", "y", None, "x"),
            Err(NoteError::Changed)
        ));
        assert_eq!(read(d.path(), "n", Some("pw")).unwrap(), "x");
    }

    #[test]
    fn relations_follow_rename_and_remove() {
        let d = tmp();
        save(d.path(), "a", "x", Some("pw")).unwrap();
        let rel = BTreeMap::from([("a".to_string(), vec!["b".to_string()])]);
        write_relations(d.path(), &rel).unwrap();
        rename(d.path(), "a", "c").unwrap();
        assert_eq!(relations(d.path()).unwrap()["c"], ["b"]);
        remove(d.path(), "c").unwrap();
        assert!(relations(d.path()).unwrap().is_empty());
    }

    #[test]
    fn settings_default_to_restrictive() {
        let d = tmp();
        let path = d.path().join("s.json");
        assert!(!read_settings(&path).agents_global);
        fs::write(&path, "not json").unwrap();
        assert!(!read_settings(&path).agents_global);
        write_settings(
            &path,
            &NotesSettings {
                agents_global: true,
            },
        )
        .unwrap();
        assert!(read_settings(&path).agents_global);
    }
}
