//! Copy a notes store out of Knock: plain notes as `<name>.md` (so any
//! Markdown tool, Obsidian included, can open them with their `[[links]]`),
//! secrets masked unless asked for, encrypted notes copied still sealed or
//! left out.

use crate::note_attachments;
use crate::note_refs;
use crate::notes::{self, NoteError};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

pub const MASK: &str = "••••••••";

#[derive(Debug, Clone, Copy, Default)]
pub struct ExportOptions {
    /// Keep `||value||` and ```` ```secret ```` contents as written.
    pub include_secrets: bool,
    /// Copy encrypted notes as they are (`.knote`, still sealed).
    pub include_encrypted: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub notes: usize,
    pub encrypted_copied: usize,
    pub encrypted_skipped: usize,
    pub images: usize,
}

impl std::ops::AddAssign for ExportSummary {
    fn add_assign(&mut self, o: Self) {
        self.notes += o.notes;
        self.encrypted_copied += o.encrypted_copied;
        self.encrypted_skipped += o.encrypted_skipped;
        self.images += o.images;
    }
}

/// `text` with every secret value replaced by [`MASK`].
pub fn mask_secrets(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for r in note_refs::secret_ranges(text) {
        out.push_str(&text[last..r.start]);
        // A secret block keeps its line count out of the export too.
        out.push_str(MASK);
        last = r.end;
    }
    out.push_str(&text[last..]);
    out
}

/// Every note of the store in `src` written into `dest` (created if needed).
pub fn export_store(
    src: &Path,
    dest: &Path,
    opts: ExportOptions,
) -> Result<ExportSummary, NoteError> {
    let mut summary = ExportSummary::default();
    let list = notes::list(src)?;
    if list.is_empty() {
        return Ok(summary);
    }
    fs::create_dir_all(dest)?;
    for meta in list {
        if meta.encrypted {
            if opts.include_encrypted {
                let file = format!("{}.knote", meta.name);
                fs::copy(src.join(&file), dest.join(&file))?;
                summary.encrypted_copied += 1;
            } else {
                summary.encrypted_skipped += 1;
            }
            continue;
        }
        let text = notes::read(src, &meta.name, None)?;
        let text = if opts.include_secrets {
            text
        } else {
            mask_secrets(&text)
        };
        fs::write(dest.join(format!("{}.md", meta.name)), text)?;
        summary.notes += 1;
    }
    if summary.notes > 0 {
        summary.images = note_attachments::copy_all(src, dest)?;
    }
    Ok(summary)
}

/// `parent/name`, or `parent/name-2`, `-3`… whichever does not exist yet.
pub fn unique_dir(parent: &Path, name: &str) -> PathBuf {
    let first = parent.join(name);
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|i| parent.join(format!("{name}-{i}")))
        .find(|p| !p.exists())
        .expect("an unused name")
}

/// A folder name from free text (a workspace name): no separators or
/// characters file systems reject, never empty.
pub fn folder_name(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() {
        "workspace".to_string()
    } else {
        cleaned.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_inline_and_block_secrets() {
        let src = "token ||abc123|| here\n```secret\nline1\nline2\n```\nafter";
        let out = mask_secrets(src);
        assert!(!out.contains("abc123"));
        assert!(!out.contains("line1"));
        assert!(out.contains("token ||"));
        assert!(out.contains(MASK));
        assert!(out.ends_with("after"));
    }

    #[test]
    fn exports_plain_notes_and_handles_encrypted_ones() {
        let src = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        notes::save(src.path(), "Plain", "see [[Other]] ||pw||", None).unwrap();
        notes::save(src.path(), "Sealed", "hidden", Some("passphrase")).unwrap();

        let dest = out.path().join("a");
        let s = export_store(src.path(), &dest, ExportOptions::default()).unwrap();
        assert_eq!(
            s,
            ExportSummary {
                notes: 1,
                encrypted_copied: 0,
                encrypted_skipped: 1,
                images: 0
            }
        );
        let text = fs::read_to_string(dest.join("Plain.md")).unwrap();
        assert!(text.contains("[[Other]]"));
        assert!(!text.contains("pw||"));
        assert!(!dest.join("Sealed.knote").exists());

        let dest = out.path().join("b");
        let opts = ExportOptions {
            include_secrets: true,
            include_encrypted: true,
        };
        let s = export_store(src.path(), &dest, opts).unwrap();
        assert_eq!(
            s,
            ExportSummary {
                notes: 1,
                encrypted_copied: 1,
                encrypted_skipped: 0,
                images: 0
            }
        );
        assert!(fs::read_to_string(dest.join("Plain.md"))
            .unwrap()
            .contains("||pw||"));
        let sealed = fs::read(dest.join("Sealed.knote")).unwrap();
        assert!(!sealed.windows(6).any(|w| w == b"hidden"));
    }

    #[test]
    fn empty_store_creates_nothing() {
        let src = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let dest = out.path().join("x");
        assert_eq!(
            export_store(src.path(), &dest, ExportOptions::default()).unwrap(),
            ExportSummary::default()
        );
        assert!(!dest.exists());
    }

    #[test]
    fn unique_dir_and_folder_name() {
        let out = tempfile::tempdir().unwrap();
        fs::create_dir(out.path().join("n")).unwrap();
        assert_eq!(unique_dir(out.path(), "n"), out.path().join("n-2"));
        assert_eq!(folder_name("a/b: c"), "a-b- c");
        assert_eq!(folder_name(" .. "), "workspace");
    }
}
