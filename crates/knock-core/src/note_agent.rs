//! Notes as coding agents see them (MCP and `knock note`).
//!
//! Encrypted notes show only their name and declared relations. Secrets come
//! out as `[redacted:secret-N]` and go back in from the stored note when an
//! agent rewrites it, so a value is neither shown nor lost. Global notes need
//! the user's opt-in.

use crate::catalog;
use crate::note_attachments;
use crate::note_graph::{self, Backlink, Entry, Graph, Link, NoteId, Stores};
use crate::note_history::{self, Author, Pending};
use crate::note_refs;
use crate::note_search;
use crate::notes::{self, NoteError, Scope};
use crate::redact::Redactor;
use crate::secrets;
use crate::workspace::Workspace;
use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ops::Range;
use std::path::{Path, PathBuf};

const MAX_HITS: usize = 50;
const MAX_SNIPPETS: usize = 3;
const MAX_SNIPPET_CHARS: usize = 200;

pub const GLOBAL_DENIED: &str =
    "global notes are not shared with agents; the user can allow it in \
the Knock app (Agents) or by running `knock note access global on` in a terminal";

#[derive(Debug, Serialize, PartialEq)]
pub struct TagCount {
    pub tag: String,
    pub notes: usize,
}

#[derive(Debug, Serialize)]
pub struct Summary {
    pub scope: Scope,
    pub name: String,
    pub encrypted: bool,
    pub modified: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Holds agent changes the user has not approved.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unreviewed: bool,
}

#[derive(Debug, Serialize)]
pub struct Document {
    pub scope: Scope,
    pub name: String,
    /// Pass it back when rewriting the note.
    pub version: String,
    pub content: String,
    /// Agent changes the user has not approved: do not take them as fact.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unreviewed: Option<Pending>,
}

#[derive(Debug, Serialize)]
pub struct Recalled {
    pub scope: Scope,
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub encrypted: bool,
    pub score: f64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub excerpt: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Came along because it is linked with this other note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<NoteId>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unreviewed: bool,
}

#[derive(Debug, Default)]
pub struct Memory {
    pub title: String,
    pub content: String,
    pub scope: Option<Scope>,
    pub tags: Vec<String>,
    /// Reference targets, without brackets.
    pub links: Vec<String>,
    /// Existing note to extend.
    pub into: Option<String>,
    /// Create a note even if there are similar ones.
    pub new: bool,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Remembered {
    Saved(Written),
    /// Nothing was saved: similar notes exist and the agent has to choose.
    Similar {
        candidates: Vec<Candidate>,
        next: &'static str,
    },
}

#[derive(Debug, Serialize)]
pub struct Candidate {
    pub scope: Scope,
    pub name: String,
    pub excerpt: String,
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
pub struct Attached {
    pub scope: Scope,
    /// Where the image is, relative to the notes of `scope`.
    pub path: String,
    /// Ready to paste into a note of the same scope.
    pub markdown: String,
}

/// An image a note shows (`attachments/<file>`).
#[derive(Debug)]
pub struct Image {
    pub scope: Scope,
    pub file: PathBuf,
    pub mime: &'static str,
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
    author: Option<Author>,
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
            author: None,
        })
    }

    /// Changes are logged under this author and wait for the user's review.
    pub fn with_author(mut self, author: Author) -> Self {
        self.author = Some(author);
        self
    }

    fn record(
        &self,
        dir: &Path,
        name: &str,
        before: Option<&str>,
        after: &str,
    ) -> Result<(), NoteError> {
        match &self.author {
            Some(by) => note_history::record(dir, name, by, before, after),
            None => Ok(()),
        }
    }

    fn pending(&self, e: &Entry) -> Result<Option<Pending>, NoteError> {
        if e.meta.encrypted {
            return Ok(None);
        }
        note_history::pending(&self.dir(e.id.scope)?, &e.id.name)
    }

    /// Refuse credentials in clear that were not in the note already.
    fn check_credentials(&self, before: &str, after: &str) -> Result<(), NoteError> {
        let found = |text: &str| -> Vec<(&'static str, String)> {
            secrets::scan_text(&self.redact(text).0)
                .into_iter()
                .filter(|(_, _, snippet)| !snippet.contains("[redacted:"))
                .map(|(_, kind, snippet)| (kind, snippet))
                .collect()
        };
        let known = found(before);
        match found(after).into_iter().find(|f| !known.contains(f)) {
            Some((kind, _)) => invalid(format!(
                "the text holds what looks like a credential ({kind}): leave it out, or wrap it as ||value|| if the user asked to keep it"
            )),
            None => Ok(()),
        }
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

    /// Tags in use, most used first, spelled as most notes spell them.
    pub fn tags(&self, scope: Option<Scope>) -> Result<Vec<TagCount>, NoteError> {
        self.check_scope(scope)?;
        let graph = self.graph()?;
        Ok(tag_counts(
            graph
                .entries()
                .iter()
                .filter(|e| scope.is_none_or(|s| s == e.id.scope))
                .flat_map(|e| e.tags.iter().map(String::as_str)),
        ))
    }

    pub fn list(&self, scope: Option<Scope>, tag: Option<&str>) -> Result<Vec<Summary>, NoteError> {
        self.check_scope(scope)?;
        self.graph()?
            .entries()
            .iter()
            .filter(|e| scope.is_none_or(|s| s == e.id.scope))
            .filter(|e| tag.is_none_or(|t| e.tags.iter().any(|x| note_refs::tag_matches(x, t))))
            .map(|e| {
                Ok(Summary {
                    scope: e.id.scope,
                    name: e.id.name.clone(),
                    encrypted: e.meta.encrypted,
                    modified: e.meta.modified,
                    tags: e.tags.clone(),
                    unreviewed: self.pending(e)?.is_some(),
                })
            })
            .collect()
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
            unreviewed: self.pending(e)?,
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

    /// Notes about a topic, the most relevant first.
    pub fn recall(
        &self,
        query: &str,
        scope: Option<Scope>,
        limit: usize,
    ) -> Result<Vec<Recalled>, NoteError> {
        self.check_scope(scope)?;
        if query.trim().is_empty() {
            return invalid("empty query");
        }
        let graph = self.graph()?;
        let accept = |e: &Entry| scope.is_none_or(|s| s == e.id.scope);
        note_search::search(&graph, query, accept, limit.clamp(1, MAX_HITS))
            .into_iter()
            .map(|m| {
                Ok(Recalled {
                    scope: m.entry.id.scope,
                    name: m.entry.id.name.clone(),
                    encrypted: m.entry.meta.encrypted,
                    score: (m.score * 100.0).round() / 100.0,
                    excerpt: m.excerpt,
                    tags: m.entry.tags.clone(),
                    via: m.via,
                    unreviewed: self.pending(m.entry)?.is_some(),
                })
            })
            .collect()
    }

    /// Save something learned: extend a note, or create one unless there are
    /// similar notes the agent did not know about. Global notes by default.
    pub fn remember(&self, m: &Memory) -> Result<Remembered, NoteError> {
        self.check_scope(m.scope)?;
        let scope = m.scope.unwrap_or(if self.stores.global.is_some() {
            Scope::Global
        } else {
            Scope::Workspace
        });
        if m.content.trim().is_empty() {
            return invalid("empty content");
        }
        let mut text = m.content.trim().to_string();
        let known = note_refs::tags(&text);
        // `Kubernetes` when the notes already say `kubernetes`: one tag, not two.
        let existing = self.tags(None)?;
        let spelled = |t: String| {
            existing
                .iter()
                .find(|e| e.tag.to_lowercase() == t.to_lowercase())
                .map_or(t, |e| e.tag.clone())
        };
        let tags: Vec<String> = m
            .tags
            .iter()
            .map(|t| spelled(t.trim().trim_start_matches('#').replace(' ', "-")))
            .filter(|t| !t.is_empty() && !known.iter().any(|k| k.eq_ignore_ascii_case(t)))
            .map(|t| format!("#{t}"))
            .collect();
        let mut links = Vec::new();
        for l in &m.links {
            let l = l.trim().trim_start_matches("[[").trim_end_matches("]]");
            note_graph::parse_relation(l)?;
            let link = format!("[[{l}]]");
            if !text.contains(&link) && !links.contains(&link) {
                links.push(link);
            }
        }
        for extra in [links.join(" "), tags.join(" ")] {
            if !extra.is_empty() {
                text.push_str("\n\n");
                text.push_str(&extra);
            }
        }
        text.push('\n');

        if let Some(into) = &m.into {
            let name = {
                let graph = self.graph()?;
                self.entry(&graph, into, Some(scope))?.id.name.clone()
            };
            return Ok(Remembered::Saved(self.extend(&name, scope, &text)?));
        }
        if !m.new {
            let graph = self.graph()?;
            let close = note_search::similar(&graph, &m.title, &m.content, |e| e.id.scope == scope);
            if !close.is_empty() {
                return Ok(Remembered::Similar {
                    candidates: close
                        .into_iter()
                        .take(5)
                        .map(|e| Candidate {
                            scope: e.id.scope,
                            name: e.id.name.clone(),
                            excerpt: e
                                .text
                                .as_deref()
                                .unwrap_or("[encrypted]")
                                .chars()
                                .take(MAX_SNIPPET_CHARS)
                                .collect(),
                        })
                        .collect(),
                    next: "Nothing was saved. Call again with `into` to extend one of these, rewrite it with knock_notes_write if it is outdated, or pass new=true if this is a different topic.",
                });
            }
        }
        Ok(Remembered::Saved(self.write(
            &note_name(&m.title),
            scope,
            &text,
            None,
        )?))
    }

    /// Append as a new paragraph.
    fn extend(&self, name: &str, scope: Scope, text: &str) -> Result<Written, NoteError> {
        let (_, existing) = self.writable(name, scope)?;
        let raw = existing.map(|(_, raw)| raw).unwrap_or_default();
        // `append` adds the line break that ends the last line.
        let gap = if raw.is_empty() || raw.ends_with("\n\n") {
            ""
        } else {
            "\n"
        };
        self.append(name, scope, &format!("{gap}{text}"))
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
                self.check_credentials("", &text)?;
                notes::create(&dir, name)?;
                notes::save_over(&dir, name, &text, None, "")?;
                self.record(&dir, name, None, &text)?;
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
                self.check_credentials(&raw, &text)?;
                notes::save_over(&dir, &name, &text, None, &raw)?;
                self.record(&dir, &name, Some(&raw), &text)?;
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

    /// Copy the image at `src` next to the notes of `scope`, for a note there
    /// to show with the returned markdown.
    pub fn attach(
        &self,
        scope: Scope,
        src: &Path,
        alt: Option<&str>,
    ) -> Result<Attached, NoteError> {
        let dir = self.dir(scope)?;
        let path = note_attachments::import(&dir, src)?;
        let alt = alt
            .map(str::to_string)
            .or_else(|| src.file_stem().and_then(|s| s.to_str()).map(str::to_string))
            .unwrap_or_default()
            .replace(['[', ']', '\n'], " ");
        Ok(Attached {
            scope,
            markdown: format!("![{}]({path})", alt.trim()),
            path,
        })
    }

    /// The file behind an `attachments/<file>` reference; without a scope,
    /// the workspace's first.
    pub fn image(&self, path: &str, scope: Option<Scope>) -> Result<Image, NoteError> {
        self.check_scope(scope)?;
        let scopes = match scope {
            Some(s) => vec![s],
            None => vec![Scope::Workspace, Scope::Global],
        };
        for scope in scopes {
            let Some(dir) = self.stores.dir(scope) else {
                continue;
            };
            let file = note_attachments::resolve(&dir, path)?;
            let Ok(meta) = std::fs::symlink_metadata(&file) else {
                continue;
            };
            if !meta.is_file() {
                return invalid(format!("{path} is not a regular file"));
            }
            let mime = file
                .extension()
                .and_then(|e| e.to_str())
                .and_then(note_attachments::mime_of)
                .ok_or_else(|| NoteError::Invalid(format!("not an image: {path}")))?;
            return Ok(Image { scope, file, mime });
        }
        Err(NoteError::NotFound(path.to_string()))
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
        self.check_credentials(&raw, &full)?;
        notes::save_over(&dir, &name, &full, None, &raw)?;
        self.record(&dir, &name, Some(&raw), &full)?;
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
        let mut list = notes::relations(&dir)?.remove(&id.name).unwrap_or_default();
        list.retain(|r| !remove.contains(r));
        list.extend(add.iter().cloned());
        note_graph::set_relations(&dir, &id.name, &list)?;
        self.links(&id.name, Some(id.scope))
    }
}

/// Titles come as prose: make them valid and linkable note names.
fn note_name(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '[' | ']' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let words: Vec<&str> = clean.split_whitespace().collect();
    words
        .join(" ")
        .chars()
        .take(80)
        .collect::<String>()
        .trim_matches(['.', ' '])
        .to_string()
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

fn tag_counts<'a>(tags: impl Iterator<Item = &'a str>) -> Vec<TagCount> {
    let mut by_key: HashMap<String, HashMap<&'a str, usize>> = HashMap::new();
    for t in tags {
        *by_key
            .entry(t.to_lowercase())
            .or_default()
            .entry(t)
            .or_default() += 1;
    }
    let mut out: Vec<TagCount> = by_key
        .into_values()
        .map(|spellings| {
            let notes = spellings.values().sum();
            let tag = spellings
                .into_iter()
                .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0)))
                .map(|(t, _)| t.to_string())
                .unwrap_or_default();
            TagCount { tag, notes }
        })
        .collect();
    out.sort_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.tag.cmp(&b.tag)));
    out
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
    fn images_are_attached_and_found_by_scope() {
        let (d, v) = vault(false);
        let src = d.path().join("Login flow.png");
        std::fs::write(&src, b"png").unwrap();
        let a = v.attach(Ws, &src, None).unwrap();
        assert!(a.path.starts_with("attachments/login-flow-"));
        assert_eq!(a.markdown, format!("![Login flow]({})", a.path));
        let img = v.image(&a.path, None).unwrap();
        assert_eq!((img.scope, img.mime), (Ws, "image/png"));
        assert_eq!(std::fs::read(img.file).unwrap(), b"png");
        assert!(v
            .attach(Global, &src, None)
            .unwrap_err()
            .to_string()
            .contains("not shared"));
        assert!(v.image("attachments/none.png", None).is_err());
        assert!(v.image("../knock.toml", None).is_err());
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

    fn agent(v: Vault) -> Vault {
        v.with_author(Author {
            agent: "claude-code".into(),
            project: None,
        })
    }

    fn memory(title: &str, content: &str) -> Memory {
        Memory {
            title: title.into(),
            content: content.into(),
            ..Default::default()
        }
    }

    #[test]
    fn agent_changes_wait_for_review_and_say_so() {
        let (_d, v) = vault(false);
        put(&v, "Mine", "by the user");
        let v = agent(v);
        let dir = v.dir(Ws).unwrap();
        assert!(v.read("Mine", None).unwrap().unreviewed.is_none());
        v.append("Mine", Ws, "by the agent").unwrap();
        v.write("New", Ws, "x", None).unwrap();
        let p = v.read("mine", None).unwrap().unreviewed.unwrap();
        assert_eq!((p.created, p.by[0].agent.as_str()), (false, "claude-code"));
        assert!(v.list(None, None).unwrap().iter().all(|n| n.unreviewed));
        assert!(v.recall("agent", None, 5).unwrap()[0].unreviewed);
        note_history::approve(&dir, "Mine", p.upto).unwrap();
        assert!(v.read("Mine", None).unwrap().unreviewed.is_none());
        // The history is not a note.
        assert_eq!(v.list(None, None).unwrap().len(), 2);
    }

    #[test]
    fn credentials_are_refused_unless_wrapped() {
        let (_d, v) = vault(false);
        let key = "AKIAIOSFODNN7EXAMPLE";
        assert!(v.write("N", Ws, &format!("key {key}"), None).is_err());
        assert!(v.append("N", Ws, &format!("key {key}")).is_err());
        v.write("N", Ws, &format!("key ||{key}||"), None).unwrap();
        // One the user left in clear does not block other edits.
        put(&v, "U", &format!("key {key}"));
        v.append("U", Ws, "more").unwrap();
    }

    #[test]
    fn remember_goes_to_global_and_does_not_duplicate() {
        let (_d, v) = vault(true);
        let mut m = memory("Pool de Postgres", "max 20 conexiones");
        m.tags = vec!["#db".into()];
        m.links = vec!["Personal".into()];
        let Remembered::Saved(w) = v.remember(&m).unwrap() else {
            panic!("expected a new note");
        };
        assert_eq!((w.scope, w.created), (Global, true));
        let text = v.read("Pool de Postgres", None).unwrap().content;
        assert_eq!(text, "max 20 conexiones\n\n[[Personal]]\n\n#db\n");

        let again = memory("Postgres pool", "subir a 30");
        let Remembered::Similar { candidates, .. } = v.remember(&again).unwrap() else {
            panic!("expected candidates");
        };
        assert_eq!(candidates[0].name, "Pool de Postgres");

        let into = Memory {
            into: Some("pool de postgres".into()),
            ..memory("", "subir a 30")
        };
        let Remembered::Saved(w) = v.remember(&into).unwrap() else {
            panic!("expected an extended note");
        };
        assert!(!w.created);
        assert!(v
            .read("Pool de Postgres", None)
            .unwrap()
            .content
            .ends_with("#db\n\nsubir a 30\n"));

        let forced = Memory {
            new: true,
            ..memory("Postgres pool", "otra cosa")
        };
        assert!(matches!(v.remember(&forced).unwrap(), Remembered::Saved(_)));
    }

    #[test]
    fn titles_become_valid_names() {
        assert_eq!(note_name(" CI/CD: cómo [falla]?. "), "CI CD cómo falla");
        assert_eq!(note_name(&"x".repeat(200)).len(), 80);
        let (_d, v) = vault(false);
        assert!(v.remember(&memory("???", "x")).is_err());
    }

    #[test]
    fn tags_are_counted_and_reused_with_their_spelling() {
        let (_d, v) = vault(true);
        put(&v, "A", "#kubernetes #infra/k8s");
        put(&v, "B", "#Kubernetes #kubernetes");
        put(&v, "C", "#kubernetes");
        let tags = v.tags(None).unwrap();
        assert_eq!(
            tags,
            [
                TagCount {
                    tag: "kubernetes".into(),
                    notes: 3
                },
                TagCount {
                    tag: "infra/k8s".into(),
                    notes: 1
                },
            ]
        );
        assert_eq!(v.list(None, Some("#INFRA")).unwrap()[0].name, "A");

        let mut m = memory("Pods", "notes on pods");
        m.tags = vec!["KUBERNETES".into(), "new tag".into()];
        m.new = true;
        let Remembered::Saved(w) = v.remember(&m).unwrap() else {
            panic!("expected a new note");
        };
        let text = v.read(&w.name, Some(w.scope)).unwrap().content;
        assert!(text.ends_with("#kubernetes #new-tag\n"), "{text}");
    }

    #[test]
    fn remember_falls_back_to_the_workspace() {
        let (_d, v) = vault(false);
        let Remembered::Saved(w) = v.remember(&memory("Cosa nueva", "x")).unwrap() else {
            panic!("expected a new note");
        };
        assert_eq!(w.scope, Ws);
        let mut m = memory("Otra", "x");
        m.scope = Some(Global);
        assert!(v.remember(&m).is_err());
    }

    #[test]
    fn recall_never_shows_encrypted_contents_or_secrets() {
        let (_d, v) = vault(false);
        let dir = v.dir(Ws).unwrap();
        notes::save(&dir, "Llaves banco", "clave maestra", Some("pw")).unwrap();
        put(&v, "Ops", "acceso ||hunter22|| del servidor");
        assert!(v.recall("maestra", None, 5).unwrap().is_empty());
        assert!(v.recall("hunter22", None, 5).unwrap().is_empty());
        let r = v.recall("llaves banco", None, 5).unwrap();
        assert!(r[0].encrypted && r[0].excerpt.is_empty());
        let r = v.recall("servidor", None, 5).unwrap();
        assert_eq!(r[0].excerpt, "acceso ||[redacted:secret-1]|| del servidor");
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
