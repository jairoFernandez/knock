//! Notes as coding agents see them (MCP and `knock note`).
//!
//! Encrypted notes show only their name and declared relations. Secrets come
//! out as `[redacted:secret-N]` and go back in from the stored note when an
//! agent rewrites it, so a value is neither shown nor lost. Global notes need
//! the user's opt-in.

use crate::catalog;
use crate::note_graph::{self, Backlink, Entry, Graph, Link, NoteId, Stores};
use crate::note_refs;
use crate::notes::{self, NoteError, Scope};
use crate::redact::Redactor;
use crate::workspace::Workspace;
use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::ops::Range;
use std::path::{Path, PathBuf};

const MAX_HITS: usize = 50;
const MAX_SNIPPETS: usize = 3;
const MAX_SNIPPET_CHARS: usize = 200;

pub const GLOBAL_DENIED: &str =
    "global notes are not shared with agents; the user can allow it in \
the Knock app (Agents) or by running `knock note access global on` in a terminal";

#[derive(Debug, Serialize)]
pub struct Summary {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    pub modified: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Document {
    pub scope: Scope,
    pub name: String,
    /// Pass it back when rewriting the note.
    pub version: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    /// `line: text` of the first matching lines.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub matches: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Links {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    pub links: Vec<Link>,
    pub backlinks: Vec<Backlink>,
}

#[derive(Debug, Serialize)]
pub struct Written {
    pub scope: Scope,
    pub name: String,
    pub created: bool,
    pub version: String,
}

#[derive(Debug, Serialize)]
pub struct RenamedNote {
    pub scope: Scope,
    pub name: String,
    pub updated: Vec<NoteId>,
}

pub struct Vault {
    stores: Stores,
    redactor: Redactor,
}

fn invalid<T>(msg: impl Into<String>) -> Result<T, NoteError> {
    Err(NoteError::Invalid(msg.into()))
}

impl Vault {
    /// The stores the user's settings allow.
    pub fn open(workspace: Option<Workspace>) -> Result<Self, NoteError> {
        let allowed = notes::read_settings(&notes::settings_path()?).agents_global;
        let global = if allowed {
            Some(notes::global_dir()?)
        } else {
            None
        };
        Self::new(workspace, global)
    }

    pub fn new(workspace: Option<Workspace>, global: Option<PathBuf>) -> Result<Self, NoteError> {
        let mut redactor = Redactor::new();
        if let Some(ws) = &workspace {
            // A symlinked store would reach notes outside the workspace.
            let dir = notes::workspace_dir(&ws.root);
            if let (Ok(dir), Ok(root)) = (dir.canonicalize(), ws.root.canonicalize()) {
                if !dir.starts_with(root) {
                    return invalid("the workspace notes folder points outside the workspace");
                }
            }
            for env in catalog::catalog(ws).environments {
                // Unreadable values could not be masked, so do not go on.
                redactor.extend(
                    Redactor::for_env(ws, Some(&env))
                        .map_err(|e| NoteError::Invalid(format!("environment \"{env}\": {e}")))?,
                );
            }
            reject_symlinks(&dir)?;
        }
        Ok(Self {
            stores: Stores { global, workspace },
            redactor,
        })
    }

    fn dir(&self, scope: Scope) -> Result<PathBuf, NoteError> {
        match (self.stores.dir(scope), scope) {
            (Some(d), _) => Ok(d),
            (None, Scope::Global) => invalid(GLOBAL_DENIED),
            (None, Scope::Workspace) => {
                invalid("no knock workspace here; only global notes are available")
            }
        }
    }

    /// Fails with the reason when the caller asked for a scope that is off.
    fn check_scope(&self, scope: Option<Scope>) -> Result<(), NoteError> {
        match scope {
            Some(s) => self.dir(s).map(drop),
            None if self.stores.workspace.is_none() && self.stores.global.is_none() => {
                invalid(format!("no knock workspace here, and {GLOBAL_DENIED}"))
            }
            None => Ok(()),
        }
    }

    fn secret_ranges(&self, text: &str) -> Vec<Range<usize>> {
        let mut r = note_refs::secret_ranges(text);
        r.extend(self.redactor.ranges(text));
        note_refs::merge_ranges(r)
    }

    fn redact(&self, text: &str) -> (String, Vec<String>) {
        let mut out = String::with_capacity(text.len());
        let mut values = Vec::new();
        let mut pos = 0;
        for r in self.secret_ranges(text) {
            out.push_str(&text[pos..r.start]);
            values.push(text[r.clone()].to_string());
            out.push_str(&format!("[redacted:secret-{}]", values.len()));
            pos = r.end;
        }
        out.push_str(&text[pos..]);
        (out, values)
    }

    /// Put stored values back in place of their placeholders.
    fn restore(&self, content: &str, values: &[String]) -> Result<String, NoteError> {
        let re = Regex::new(r"\[redacted:secret-(\d+)\]").expect("static regex");
        let mut out = String::with_capacity(content.len());
        let mut placed: Vec<Range<usize>> = Vec::new();
        let mut used = vec![false; values.len()];
        let mut pos = 0;
        for c in re.captures_iter(content) {
            let m = c.get(0).expect("whole match");
            let n: usize = c[1].parse().unwrap_or(0);
            let Some(value) = n.checked_sub(1).and_then(|i| values.get(i)) else {
                return invalid(format!("{} does not match any secret of this note", &c[0]));
            };
            used[n - 1] = true;
            out.push_str(&content[pos..m.start()]);
            let start = out.len();
            out.push_str(value);
            placed.push(start..out.len());
            pos = m.end();
        }
        out.push_str(&content[pos..]);

        let missing: Vec<String> = used
            .iter()
            .enumerate()
            .filter(|(_, u)| !**u)
            .map(|(i, _)| format!("[redacted:secret-{}]", i + 1))
            .collect();
        if !missing.is_empty() {
            return invalid(format!(
                "this would delete secrets of the note: keep {} where they were, or ask the user to remove them in the app",
                missing.join(", ")
            ));
        }
        self.check_covered(&out, &placed)?;
        Ok(out)
    }

    /// A stored secret must stay masked in the new text too, or the next read
    /// would reveal it.
    fn check_covered(&self, text: &str, secrets: &[Range<usize>]) -> Result<(), NoteError> {
        let masked = self.secret_ranges(text);
        let ok = secrets
            .iter()
            .all(|s| masked.iter().any(|m| m.start <= s.start && s.end <= m.end));
        if ok {
            Ok(())
        } else {
            invalid("this would expose a secret of the note: keep each placeholder inside its ||...|| or ```secret block")
        }
    }

    fn graph(&self) -> Result<Graph, NoteError> {
        Graph::load(&self.stores, |t| self.redact(&t).0)
    }

    fn entry<'a>(
        &self,
        graph: &'a Graph,
        name: &str,
        scope: Option<Scope>,
    ) -> Result<&'a Entry, NoteError> {
        self.check_scope(scope)?;
        graph
            .find(name, scope)
            .ok_or_else(|| NoteError::NotFound(name.to_string()))
    }

    pub fn list(&self, scope: Option<Scope>, tag: Option<&str>) -> Result<Vec<Summary>, NoteError> {
        self.check_scope(scope)?;
        let tag = tag.map(|t| t.trim_start_matches('#').to_lowercase());
        Ok(self
            .graph()?
            .entries()
            .iter()
            .filter(|e| scope.is_none_or(|s| s == e.id.scope))
            .filter(|e| {
                tag.as_ref()
                    .is_none_or(|t| e.tags.iter().any(|x| x.to_lowercase() == *t))
            })
            .map(|e| Summary {
                scope: e.id.scope,
                name: e.id.name.clone(),
                encrypted: e.meta.encrypted,
                modified: e.meta.modified,
                tags: e.tags.clone(),
            })
            .collect())
    }

    pub fn read(&self, name: &str, scope: Option<Scope>) -> Result<Document, NoteError> {
        let graph = self.graph()?;
        let e = self.entry(&graph, name, scope)?;
        let Some(content) = e.text.clone() else {
            return invalid(format!(
                "\"{}\" is encrypted: only the user can open it, in the Knock app",
                e.id.name
            ));
        };
        Ok(Document {
            scope: e.id.scope,
            name: e.id.name.clone(),
            version: version(&content),
            content,
        })
    }

    pub fn search(&self, query: &str, scope: Option<Scope>) -> Result<Vec<Hit>, NoteError> {
        self.check_scope(scope)?;
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return invalid("empty query");
        }
        let mut hits = Vec::new();
        for e in self.graph()?.entries() {
            if scope.is_some_and(|s| s != e.id.scope) {
                continue;
            }
            let matches: Vec<String> = e
                .text
                .as_deref()
                .unwrap_or("")
                .lines()
                .enumerate()
                .filter(|(_, l)| l.to_lowercase().contains(&q))
                .take(MAX_SNIPPETS)
                .map(|(i, l)| {
                    let l: String = l.trim().chars().take(MAX_SNIPPET_CHARS).collect();
                    format!("{}: {l}", i + 1)
                })
                .collect();
            if !matches.is_empty() || e.id.name.to_lowercase().contains(&q) {
                hits.push(Hit {
                    scope: e.id.scope,
                    name: e.id.name.clone(),
                    encrypted: e.meta.encrypted,
                    matches,
                });
            }
            if hits.len() == MAX_HITS {
                break;
            }
        }
        Ok(hits)
    }

    pub fn links(&self, name: &str, scope: Option<Scope>) -> Result<Links, NoteError> {
        let graph = self.graph()?;
        let e = self.entry(&graph, name, scope)?;
        Ok(Links {
            scope: e.id.scope,
            name: e.id.name.clone(),
            encrypted: e.meta.encrypted,
            links: graph.links(e),
            backlinks: graph.backlinks(&e.id),
        })
    }

    pub fn broken_links(&self) -> Result<Vec<Backlink>, NoteError> {
        self.check_scope(None)?;
        Ok(self.graph()?.broken())
    }

    /// Existing plain note with its raw text, or `None` if it does not exist.
    fn writable(
        &self,
        name: &str,
        scope: Scope,
    ) -> Result<(PathBuf, Option<(String, String)>), NoteError> {
        notes::validate_name(name)?;
        let dir = self.dir(scope)?;
        let graph = self.graph()?;
        let Some(e) = graph.find(name, Some(scope)) else {
            return Ok((dir, None));
        };
        if e.meta.encrypted {
            return invalid(format!(
                "\"{}\" is encrypted and cannot be changed from here",
                e.id.name
            ));
        }
        let raw = notes::read(&dir, &e.id.name, None)?;
        Ok((dir, Some((e.id.name.clone(), raw))))
    }

    /// Create a note, or replace one given the version that was read.
    pub fn write(
        &self,
        name: &str,
        scope: Scope,
        content: &str,
        expected: Option<&str>,
    ) -> Result<Written, NoteError> {
        let (dir, existing) = self.writable(name, scope)?;
        let (name, text, created) = match existing {
            None => {
                if expected.is_some() {
                    return Err(NoteError::NotFound(name.to_string()));
                }
                let text = self.restore(content, &[])?;
                notes::create(&dir, name)?;
                notes::save_over(&dir, name, &text, None, "")?;
                (name.to_string(), text, true)
            }
            Some((name, raw)) => {
                let (shown, values) = self.redact(&raw);
                let Some(expected) = expected else {
                    return invalid(format!(
                        "note \"{name}\" already exists: read it and pass its version to replace it"
                    ));
                };
                if expected != version(&shown) {
                    return invalid(format!(
                        "note \"{name}\" changed since you read it: read it again and reapply your edit"
                    ));
                }
                let text = self.restore(content, &values)?;
                notes::save_over(&dir, &name, &text, None, &raw)?;
                (name, text, false)
            }
        };
        Ok(Written {
            scope,
            name,
            created,
            version: version(&self.redact(&text).0),
        })
    }

    /// Add text at the end of a note, creating it if needed.
    pub fn append(&self, name: &str, scope: Scope, text: &str) -> Result<Written, NoteError> {
        let (dir, existing) = self.writable(name, scope)?;
        let Some((name, raw)) = existing else {
            return self.write(name, scope, text, None);
        };
        self.restore(text, &[])?;
        let gap = if raw.is_empty() || raw.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        let full = format!("{raw}{gap}{text}");
        self.check_covered(&full, &self.secret_ranges(&raw))?;
        notes::save_over(&dir, &name, &full, None, &raw)?;
        Ok(Written {
            scope,
            name,
            created: false,
            version: version(&self.redact(&full).0),
        })
    }

    pub fn rename(
        &self,
        name: &str,
        scope: Option<Scope>,
        to: &str,
    ) -> Result<RenamedNote, NoteError> {
        let id = {
            let graph = self.graph()?;
            let id = self.entry(&graph, name, scope)?.id.clone();
            // Fails for encrypted notes.
            self.writable(&id.name, id.scope)?;
            id
        };
        let r = note_graph::rename(&self.stores, id.scope, &id.name, to)?;
        Ok(RenamedNote {
            scope: id.scope,
            name: r.meta.name,
            updated: r.updated,
        })
    }

    /// Add or remove declared relations of an encrypted note.
    pub fn relate(
        &self,
        name: &str,
        scope: Option<Scope>,
        add: &[String],
        remove: &[String],
    ) -> Result<Links, NoteError> {
        let id = {
            let graph = self.graph()?;
            let e = self.entry(&graph, name, scope)?;
            if !e.meta.encrypted {
                return invalid(format!(
                    "\"{}\" is not encrypted: write [[references]] in the note itself",
                    e.id.name
                ));
            }
            e.id.clone()
        };
        let dir = self.dir(id.scope)?;
        let mut all = notes::relations(&dir)?;
        let list = all.entry(id.name.clone()).or_default();
        list.retain(|r| !remove.contains(r));
        for r in add {
            note_graph::parse_relation(r)?;
            if !list.contains(r) {
                list.push(r.clone());
            }
        }
        if list.is_empty() {
            all.remove(&id.name);
        }
        notes::write_relations(&dir, &all)?;
        self.links(&id.name, Some(id.scope))
    }
}

/// Of the redacted text, so it says nothing about the secrets themselves.
fn version(shown: &str) -> String {
    Sha256::digest(shown.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn reject_symlinks(dir: &Path) -> Result<(), NoteError> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(());
    };
    for e in entries.flatten() {
        if e.file_type().is_ok_and(|t| t.is_symlink()) {
            return invalid(format!(
                "{} is a symlink; notes must be regular files",
                e.path().display()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use Scope::{Global, Workspace as Ws};

    fn vault(global: bool) -> (tempfile::TempDir, Vault) {
        let d = tempfile::tempdir().unwrap();
        let root = crate::init_at(d.path(), "ws", false).unwrap();
        let g = d.path().join("global");
        notes::save(&g, "Personal", "mine", None).unwrap();
        std::fs::write(
            root.join("environments/local.local.toml"),
            "api_token = \"tok-123456789\"\n",
        )
        .unwrap();
        let ws = Workspace::load(root).unwrap();
        let v = Vault::new(Some(ws), global.then_some(g)).unwrap();
        (d, v)
    }

    fn put(v: &Vault, name: &str, text: &str) {
        notes::save(&v.dir(Ws).unwrap(), name, text, None).unwrap();
    }

    fn raw(v: &Vault, name: &str) -> String {
        notes::read(&v.dir(Ws).unwrap(), name, None).unwrap()
    }

    #[test]
    fn global_notes_need_opt_in() {
        let (_d, v) = vault(false);
        put(&v, "A", "[[Personal]]");
        assert!(v.list(None, None).unwrap().iter().all(|n| n.scope == Ws));
        assert_eq!(v.links("A", None).unwrap().links[0].kind, "broken");
        assert!(v.search("mine", None).unwrap().is_empty());
        for e in [
            v.read("Personal", Some(Global)).err(),
            v.write("x", Global, "y", None).err(),
            v.list(Some(Global), None).err(),
        ] {
            assert!(e.unwrap().to_string().contains("not shared with agents"));
        }
        let (_d, v) = vault(true);
        assert_eq!(v.read("personal", None).unwrap().content, "mine");
    }

    #[test]
    fn secrets_survive_a_rewrite_unseen() {
        let (_d, v) = vault(false);
        put(
            &v,
            "Ops",
            "pw ||hunter22||\n```secret\nl1\nl2\n```\ntok-123456789\n",
        );
        let doc = v.read("Ops", None).unwrap();
        assert_eq!(
            doc.content,
            "pw ||[redacted:secret-1]||\n```secret\n[redacted:secret-2]\n```\n[redacted:secret-3]\n"
        );
        let edited = format!("# Ops\n{}", doc.content);
        v.write("ops", Ws, &edited, Some(&doc.version)).unwrap();
        assert_eq!(
            raw(&v, "Ops"),
            "# Ops\npw ||hunter22||\n```secret\nl1\nl2\n```\ntok-123456789\n"
        );
        assert!(v.search("hunter22", None).unwrap().is_empty());
        assert!(v.search("tok-123", None).unwrap().is_empty());
    }

    #[test]
    fn rewrites_cannot_drop_expose_or_invent_secrets() {
        let (_d, v) = vault(false);
        put(&v, "N", "a ||hunter22||");
        let ver = v.read("N", None).unwrap().version;
        for bad in [
            "a",
            "a [redacted:secret-1]",
            "a ||[redacted:secret-1]",
            "||[redacted:secret-1]|| and [redacted:secret-1]",
            "||[redacted:secret-1]|| ||[redacted:secret-9]||",
        ] {
            assert!(v.write("N", Ws, bad, Some(&ver)).is_err(), "{bad}");
        }
        assert_eq!(raw(&v, "N"), "a ||hunter22||");

        put(&v, "Spaced", "|| hunter 22 ||");
        let ver = v.read("Spaced", None).unwrap().version;
        let in_code = "```\n||[redacted:secret-1]||\n```";
        assert!(v.write("Spaced", Ws, in_code, Some(&ver)).is_err());
    }

    #[test]
    fn append_cannot_expose_a_secret() {
        let (_d, v) = vault(false);
        put(&v, "N", "```\n|| s3cret ||");
        assert!(v.append("N", Ws, "```").is_err());
        v.append("N", Ws, "ok").unwrap();
        assert_eq!(raw(&v, "N"), "```\n|| s3cret ||\nok");
        assert!(v.append("New", Ws, "line").unwrap().created);
    }

    #[test]
    fn replacing_needs_the_current_version() {
        let (_d, v) = vault(false);
        let w = v.write("N", Ws, "one", None).unwrap();
        assert!(w.created);
        assert!(v.write("n", Ws, "two", None).is_err());
        put(&v, "N", "by the user");
        assert!(v.write("N", Ws, "two", Some(&w.version)).is_err());
        let ver = v.read("N", None).unwrap().version;
        let w = v.write("N", Ws, "two", Some(&ver)).unwrap();
        assert_eq!(w.version, v.read("N", None).unwrap().version);
    }

    #[test]
    fn encrypted_notes_stay_closed() {
        let (_d, v) = vault(false);
        let dir = v.dir(Ws).unwrap();
        notes::save(&dir, "Llaves", "[[A]] token", Some("pw")).unwrap();
        put(&v, "A", "");
        assert!(v.read("Llaves", None).is_err());
        assert!(v.write("llaves", Ws, "x", None).is_err());
        assert!(v.append("Llaves", Ws, "x").is_err());
        assert!(v.rename("Llaves", None, "y").is_err());
        assert!(v.search("token", None).unwrap().is_empty());
        assert!(v.links("Llaves", None).unwrap().links.is_empty());

        let l = v.relate("Llaves", None, &["A".into()], &[]).unwrap();
        assert_eq!(l.links[0].target, "A");
        assert!(v.relate("Llaves", None, &["a]]b".into()], &[]).is_err());
        assert!(v.relate("A", None, &["Llaves".into()], &[]).is_err());
        let l = v.relate("Llaves", None, &[], &["A".into()]).unwrap();
        assert!(l.links.is_empty());
        assert_eq!(
            notes::read(&dir, "Llaves", Some("pw")).unwrap(),
            "[[A]] token"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_reach_other_notes() {
        let (d, v) = vault(false);
        put(&v, "A", "");
        let ws = v.stores.workspace.clone();
        let target = d.path().join("global/Personal.md");
        std::os::unix::fs::symlink(target, v.dir(Ws).unwrap().join("P.md")).unwrap();
        assert!(Vault::new(ws.clone(), None).is_err());

        std::fs::remove_dir_all(v.dir(Ws).unwrap()).unwrap();
        std::os::unix::fs::symlink(d.path().join("global"), v.dir(Ws).unwrap()).unwrap();
        assert!(Vault::new(ws, None).is_err());
    }
}
