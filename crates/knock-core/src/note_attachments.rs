//! Images pasted or dropped into plain notes, kept next to them in
//! `attachments/` and referenced as `![alt](attachments/<file>)`: the same
//! relative path works in the preview, in an export and in any Markdown tool.
//! Encrypted notes do not use this folder (it is not encrypted).

use crate::notes::NoteError;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

pub const DIR: &str = "attachments";
pub const MAX_BYTES: u64 = 25 * 1024 * 1024;

const TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
];

pub fn mime_of(ext: &str) -> Option<&'static str> {
    let ext = ext.to_ascii_lowercase();
    TYPES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

/// Lowercase ASCII letters, digits and `-`, at most 40 chars; "image" if
/// nothing is left.
fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 40 {
            break;
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "image".into()
    } else {
        out
    }
}

/// Store `bytes` as an image of type `ext` and return the path to write in
/// the note. The same content saved twice gives the same file.
pub fn save(store: &Path, label: &str, ext: &str, bytes: &[u8]) -> Result<String, NoteError> {
    let ext = ext.to_ascii_lowercase();
    let ext = if ext == "jpeg" {
        "jpg".to_string()
    } else {
        ext
    };
    if mime_of(&ext).is_none() {
        return Err(NoteError::Invalid(format!(
            "not a supported image type: .{ext}"
        )));
    }
    if bytes.len() as u64 > MAX_BYTES {
        return Err(NoteError::Invalid("image larger than 25 MB".into()));
    }
    let hash = Sha256::digest(bytes);
    let short: String = hash.iter().take(5).map(|b| format!("{b:02x}")).collect();
    let file = format!("{}-{short}.{ext}", slug(label));
    let dir = store.join(DIR);
    fs::create_dir_all(&dir)?;
    let path = dir.join(&file);
    if !path.exists() {
        let tmp = dir.join(format!(".{file}.tmp"));
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, &path)?;
    }
    Ok(format!("{DIR}/{file}"))
}

/// Copy the image at `src` into the store (a file dropped from outside).
pub fn import(store: &Path, src: &Path) -> Result<String, NoteError> {
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
    if mime_of(ext).is_none() {
        return Err(NoteError::Invalid(format!(
            "not a supported image: {}",
            src.display()
        )));
    }
    if fs::metadata(src)?.len() > MAX_BYTES {
        return Err(NoteError::Invalid("image larger than 25 MB".into()));
    }
    let label = src.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    save(store, label, ext, &fs::read(src)?)
}

/// The file a note's `attachments/<file>` reference points to; nothing
/// outside that folder.
pub fn resolve(store: &Path, rel: &str) -> Result<PathBuf, NoteError> {
    let rel = rel.strip_prefix("./").unwrap_or(rel);
    let file = rel
        .strip_prefix(DIR)
        .and_then(|r| r.strip_prefix('/'))
        .filter(|f| !f.is_empty() && !f.contains(['/', '\\']) && !f.starts_with('.'))
        .ok_or_else(|| NoteError::Invalid(format!("not an attachment path: {rel}")))?;
    Ok(store.join(DIR).join(file))
}

/// Bytes and media type of an attachment.
pub fn read(store: &Path, rel: &str) -> Result<(Vec<u8>, &'static str), NoteError> {
    let path = resolve(store, rel)?;
    let mime = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(mime_of)
        .ok_or_else(|| NoteError::Invalid(format!("not an image: {rel}")))?;
    match fs::read(&path) {
        Ok(bytes) => Ok((bytes, mime)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(NoteError::NotFound(rel.into())),
        Err(e) => Err(e.into()),
    }
}

/// Copy the whole attachments folder of `store` into `dest`; how many files.
pub fn copy_all(store: &Path, dest: &Path) -> Result<usize, NoteError> {
    let entries = match fs::read_dir(store.join(DIR)) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e.into()),
    };
    let mut n = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !path.is_file() || name.starts_with('.') {
            continue;
        }
        fs::create_dir_all(dest.join(DIR))?;
        fs::copy(&path, dest.join(DIR).join(name))?;
        n += 1;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_once_per_content_and_reads_back() {
        let store = tempfile::tempdir().unwrap();
        let a = save(store.path(), "Captura de pantalla 2026", "PNG", b"abc").unwrap();
        assert!(a.starts_with("attachments/captura-de-pantalla-2026-"));
        assert!(a.ends_with(".png"));
        assert_eq!(
            save(store.path(), "Captura de pantalla 2026", "png", b"abc").unwrap(),
            a
        );
        let (bytes, mime) = read(store.path(), &a).unwrap();
        assert_eq!(bytes, b"abc");
        assert_eq!(mime, "image/png");
        assert!(save(store.path(), "x", "exe", b"abc").is_err());
        assert_eq!(slug("¡¡!!"), "image");
    }

    #[test]
    fn resolve_stays_inside_the_folder() {
        let store = Path::new("/s");
        assert_eq!(
            resolve(store, "attachments/a.png").unwrap(),
            store.join("attachments/a.png")
        );
        assert_eq!(
            resolve(store, "./attachments/a.png").unwrap(),
            store.join("attachments/a.png")
        );
        for bad in [
            "attachments/../x.png",
            "../a.png",
            "attachments/",
            "other/a.png",
            "attachments/sub/a.png",
            "attachments/.hidden",
        ] {
            assert!(resolve(store, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn imports_and_copies() {
        let store = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let src = out.path().join("diagram.svg");
        fs::write(&src, "<svg/>").unwrap();
        let rel = import(store.path(), &src).unwrap();
        assert!(rel.starts_with("attachments/diagram-"));
        assert!(import(store.path(), &out.path().join("notes.txt")).is_err());
        let dest = out.path().join("export");
        assert_eq!(copy_all(store.path(), &dest).unwrap(), 1);
        assert!(dest.join(&rel).is_file());
    }
}
