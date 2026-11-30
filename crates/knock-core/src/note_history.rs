//! What agents changed in plain notes, until the user reviews it.
//!
//! Each note has `.history/<name>/`: an append-only `log.jsonl` plus the text
//! before and after every change. A note is *unreviewed* while its log has
//! changes after the last approval. Encrypting or removing a note deletes its
//! history, so no readable copy outlives it.

use crate::crypto;
use crate::notes::{self, NoteError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const HISTORY_DIR: &str = ".history";
const LOG_FILE: &str = "log.jsonl";

/// Who writes: the agent and where it was working.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Author {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Created,
    Updated,
    Approved,
    Discarded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    /// 1-based, in log order.
    pub seq: u64,
    /// Milliseconds since the Unix epoch.
    pub at: u64,
    pub action: Action,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<Author>,
    /// For approvals: the last change the user saw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upto: Option<u64>,
}

/// Changes waiting for review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pending {
    /// The note did not exist before these changes.
    pub created: bool,
    pub changes: usize,
    pub by: Vec<Author>,
    pub last_at: u64,
    /// Last change included; pass it back to approve exactly these.
    pub upto: u64,
}

fn note_dir(dir: &Path, name: &str) -> PathBuf {
    dir.join(HISTORY_DIR).join(name)
}

fn before_file(dir: &Path, name: &str, seq: u64) -> PathBuf {
    note_dir(dir, name).join(format!("{seq}.before.md"))
}

fn after_file(dir: &Path, name: &str, seq: u64) -> PathBuf {
    note_dir(dir, name).join(format!("{seq}.after.md"))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn log(dir: &Path, name: &str) -> Result<Vec<Event>, NoteError> {
    notes::validate_name(name)?;
    let raw = match fs::read_to_string(note_dir(dir, name).join(LOG_FILE)) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    // A torn last line (crash while writing) is ignored.
    Ok(raw
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect())
}

fn append(
    dir: &Path,
    name: &str,
    action: Action,
    by: Option<Author>,
    upto: Option<u64>,
    texts: Option<(Option<&str>, &str)>,
) -> Result<Event, NoteError> {
    let seq = log(dir, name)?.last().map_or(1, |e| e.seq + 1);
    if let Some((before, after)) = texts {
        if let Some(before) = before {
            crypto::write_private_atomic(&before_file(dir, name, seq), before.as_bytes())?;
        }
        crypto::write_private_atomic(&after_file(dir, name, seq), after.as_bytes())?;
    }
    let event = Event {
        seq,
        at: now(),
        action,
        by,
        upto,
    };
    let folder = note_dir(dir, name);
    fs::create_dir_all(&folder)?;
    let mut line = serde_json::to_string(&event).map_err(std::io::Error::from)?;
    line.push('\n');
    let mut open = fs::OpenOptions::new();
    open.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    open.open(folder.join(LOG_FILE))?
        .write_all(line.as_bytes())?;
    Ok(event)
}

/// Log a change made by an agent. `before` is `None` when it created the note.
pub fn record(
    dir: &Path,
    name: &str,
    by: &Author,
    before: Option<&str>,
    after: &str,
) -> Result<(), NoteError> {
    let action = match before {
        None => Action::Created,
        Some(_) => Action::Updated,
    };
    append(
        dir,
        name,
        action,
        Some(by.clone()),
        None,
        Some((before, after)),
    )?;
    Ok(())
}

fn unreviewed(events: &[Event]) -> Vec<&Event> {
    let seen = events.iter().filter_map(|e| e.upto).max().unwrap_or(0);
    events
        .iter()
        .filter(|e| e.seq > seen && matches!(e.action, Action::Created | Action::Updated))
        .collect()
}

pub fn pending(dir: &Path, name: &str) -> Result<Option<Pending>, NoteError> {
    let events = log(dir, name)?;
    let open = unreviewed(&events);
    let (Some(first), Some(last)) = (open.first(), open.last()) else {
        return Ok(None);
    };
    let mut by: Vec<Author> = Vec::new();
    for a in open.iter().filter_map(|e| e.by.clone()) {
        if !by.contains(&a) {
            by.push(a);
        }
    }
    Ok(Some(Pending {
        created: first.action == Action::Created,
        changes: open.len(),
        by,
        last_at: last.at,
        upto: last.seq,
    }))
}

/// Text before the unreviewed changes; `None` when they created the note.
pub fn base(dir: &Path, name: &str) -> Result<Option<String>, NoteError> {
    let events = log(dir, name)?;
    match unreviewed(&events).first() {
        Some(e) if e.action == Action::Updated => {
            Ok(Some(fs::read_to_string(before_file(dir, name, e.seq))?))
        }
        Some(_) => Ok(None),
        None => Err(NoteError::Invalid("nothing to review".into())),
    }
}

/// The note no longer is what the last agent left: the user edited it since.
pub fn edited_since(dir: &Path, name: &str) -> Result<bool, NoteError> {
    let events = log(dir, name)?;
    let Some(last) = unreviewed(&events).last().map(|e| e.seq) else {
        return Ok(false);
    };
    let left = fs::read(after_file(dir, name, last))?;
    Ok(notes::read(dir, name, None)?.as_bytes() != left)
}

fn check_current(dir: &Path, name: &str, upto: u64) -> Result<(), NoteError> {
    match pending(dir, name)? {
        None => Err(NoteError::Invalid("nothing to review".into())),
        Some(p) if p.upto != upto => Err(NoteError::Changed),
        Some(_) => Ok(()),
    }
}

/// Accept the changes up to `upto`; fails if there are newer ones.
pub fn approve(dir: &Path, name: &str, upto: u64) -> Result<(), NoteError> {
    check_current(dir, name, upto)?;
    append(dir, name, Action::Approved, None, Some(upto), None)?;
    Ok(())
}

/// Go back to the text before the unreviewed changes, or remove the note if
/// they created it. `expected` is the current text, as the user saw it.
pub fn discard(dir: &Path, name: &str, upto: u64, expected: &str) -> Result<(), NoteError> {
    check_current(dir, name, upto)?;
    match base(dir, name)? {
        Some(before) => {
            notes::save_over(dir, name, &before, None, expected)?;
            append(
                dir,
                name,
                Action::Discarded,
                None,
                Some(upto),
                Some((Some(expected), &before)),
            )?;
            Ok(())
        }
        None if notes::read(dir, name, None)? != expected => Err(NoteError::Changed),
        None => notes::remove(dir, name),
    }
}

pub(crate) fn purge(dir: &Path, name: &str) -> Result<(), NoteError> {
    match fs::remove_dir_all(note_dir(dir, name)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

pub(crate) fn rename(dir: &Path, from: &str, to: &str) -> Result<(), NoteError> {
    let source = note_dir(dir, from);
    if !from.eq_ignore_ascii_case(to) {
        purge(dir, to)?;
    }
    if source.is_dir() {
        fs::rename(source, note_dir(dir, to))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn author() -> Author {
        Author {
            agent: "claude-code".into(),
            project: Some("p".into()),
        }
    }

    /// An agent change, as the vault does it.
    fn agent_writes(dir: &Path, name: &str, text: &str) {
        let before = notes::read(dir, name, None).ok();
        notes::save(dir, name, text, None).unwrap();
        record(dir, name, &author(), before.as_deref(), text).unwrap();
    }

    #[test]
    fn pending_until_approved() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        agent_writes(d, "n", "one");
        agent_writes(d, "n", "two");
        let p = pending(d, "n").unwrap().unwrap();
        assert!(p.created);
        assert_eq!((p.changes, p.by.len(), p.upto), (2, 1, 2));
        approve(d, "n", p.upto).unwrap();
        assert!(pending(d, "n").unwrap().is_none());

        agent_writes(d, "n", "three");
        let p = pending(d, "n").unwrap().unwrap();
        assert!(!p.created);
        assert_eq!(base(d, "n").unwrap().as_deref(), Some("two"));
        assert_eq!(log(d, "n").unwrap().len(), 4);
    }

    #[test]
    fn approving_does_not_cover_changes_that_were_not_seen() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        agent_writes(d, "n", "one");
        let seen = pending(d, "n").unwrap().unwrap().upto;
        agent_writes(d, "n", "two");
        assert!(matches!(approve(d, "n", seen), Err(NoteError::Changed)));
        assert!(matches!(
            discard(d, "n", seen, "two"),
            Err(NoteError::Changed)
        ));
    }

    #[test]
    fn discard_restores_the_text_before_the_agent() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        notes::save(d, "n", "mine", None).unwrap();
        agent_writes(d, "n", "a");
        agent_writes(d, "n", "b");
        let upto = pending(d, "n").unwrap().unwrap().upto;
        notes::save(d, "n", "b plus mine", None).unwrap();
        assert!(edited_since(d, "n").unwrap());
        assert!(discard(d, "n", upto, "b").is_err());
        discard(d, "n", upto, "b plus mine").unwrap();
        assert_eq!(notes::read(d, "n", None).unwrap(), "mine");
        assert!(pending(d, "n").unwrap().is_none());
        // What was discarded stays in the history.
        let last = log(d, "n").unwrap().pop().unwrap().seq;
        assert_eq!(
            fs::read_to_string(before_file(d, "n", last)).unwrap(),
            "b plus mine"
        );
    }

    #[test]
    fn discarding_a_created_note_removes_it() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        agent_writes(d, "n", "one");
        assert!(discard(d, "n", 1, "other").is_err());
        discard(d, "n", 1, "one").unwrap();
        assert!(notes::list(d).unwrap().is_empty());
        assert!(!note_dir(d, "n").exists());
    }

    #[test]
    fn history_follows_renames_and_dies_with_encryption_or_removal() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        agent_writes(d, "a", "x");
        notes::rename(d, "a", "b").unwrap();
        assert!(pending(d, "b").unwrap().is_some());
        assert!(pending(d, "a").unwrap().is_none());
        notes::save(d, "b", "x", Some("pw")).unwrap();
        assert!(!note_dir(d, "b").exists());

        agent_writes(d, "c", "x");
        notes::remove(d, "c").unwrap();
        notes::create(d, "c").unwrap();
        assert!(pending(d, "c").unwrap().is_none());
    }

    #[test]
    fn a_torn_log_line_is_ignored() {
        let d = tempfile::tempdir().unwrap();
        let d = d.path();
        agent_writes(d, "n", "x");
        let path = note_dir(d, "n").join(LOG_FILE);
        let mut raw = fs::read_to_string(&path).unwrap();
        raw.push_str("{\"seq\":2,");
        fs::write(&path, raw).unwrap();
        assert_eq!(log(d, "n").unwrap().len(), 1);
    }
}
