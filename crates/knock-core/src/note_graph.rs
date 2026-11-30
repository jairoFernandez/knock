//! How notes reference each other across the global and workspace stores.
//!
//! The graph is rebuilt on every call from the files. The body of an encrypted
//! note is never part of it: such a note only takes part by name, as a target,
//! and through the relations declared for it.

use crate::note_refs::{self, NoteRef, RefKind};
use crate::notes::{self, NoteError, NoteMeta, Scope};
use crate::workspace::Workspace;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// The stores in play; `None` when a store is missing or off limits.
#[derive(Debug, Clone, Default)]
pub struct Stores {
    pub global: Option<PathBuf>,
    pub workspace: Option<Workspace>,
}

impl Stores {
    pub fn dir(&self, scope: Scope) -> Option<PathBuf> {
        match scope {
            Scope::Global => self.global.clone(),
            Scope::Workspace => self
                .workspace
                .as_ref()
                .map(|w| notes::workspace_dir(&w.root)),
        }
    }

    fn all(&self) -> Vec<(Scope, PathBuf)> {
        [Scope::Workspace, Scope::Global]
            .into_iter()
            .filter_map(|s| Some((s, self.dir(s)?)))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
pub struct NoteId {
    pub scope: Scope,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub id: NoteId,
    pub meta: NoteMeta,
    /// `None` for encrypted notes.
    pub text: Option<String>,
    pub tags: Vec<String>,
    pub headings: Vec<String>,
    refs: Vec<(NoteRef, Option<usize>)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Link {
    /// The reference as written, or the declared relation.
    pub raw: String,
    /// `note`, `request`, `flow` or `broken`.
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<Scope>,
    /// Note name, or path of the request/flow file.
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading: Option<String>,
    /// Only for headings of plain notes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading_found: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub encrypted: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub embed: bool,
    /// 1-based line; absent for declared relations.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Backlink {
    pub scope: Scope,
    pub name: String,
    pub raw: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

pub struct Graph {
    entries: Vec<Entry>,
    workspace: Option<Workspace>,
}

/// Match `name` in a scope: exact first, then case-insensitive.
fn lookup(ids: &[NoteId], scope: Scope, name: &str) -> Option<NoteId> {
    let in_scope = || ids.iter().filter(|id| id.scope == scope);
    in_scope()
        .find(|id| id.name == name)
        .or_else(|| {
            let lower = name.to_lowercase();
            in_scope().find(|id| id.name.to_lowercase() == lower)
        })
        .cloned()
}

fn resolve_note(ids: &[NoteId], from: Scope, r: &NoteRef) -> Option<(NoteId, Option<String>)> {
    let scopes = match r.scope {
        Some(s) => vec![s],
        None => vec![from, from.other()],
    };
    for (name, heading) in note_refs::name_candidates(&r.target) {
        for scope in &scopes {
            if let Some(id) = lookup(ids, *scope, name) {
                return Some((id, heading.map(str::to_string)));
            }
        }
    }
    None
}

/// A declared relation, parsed as if it were written `[[relation]]`.
pub fn parse_relation(relation: &str) -> Result<NoteRef, NoteError> {
    let src = format!("[[{relation}]]");
    match note_refs::parse_refs(&src).pop() {
        Some(r) if r.range == (0..src.len()) => Ok(r),
        _ => Err(NoteError::Invalid(format!(
            "\"{relation}\" is not a valid reference"
        ))),
    }
}

/// Replace the relations declared for an encrypted note.
pub fn set_relations(dir: &Path, name: &str, relations: &[String]) -> Result<(), NoteError> {
    let mut list: Vec<String> = Vec::new();
    for r in relations {
        parse_relation(r)?;
        if !list.contains(r) {
            list.push(r.clone());
        }
    }
    let mut all = notes::relations(dir)?;
    if list.is_empty() {
        all.remove(name);
    } else {
        all.insert(name.to_string(), list);
    }
    notes::write_relations(dir, &all)
}

impl Graph {
    /// `view` turns the raw text of a plain note into what gets indexed.
    pub fn load(stores: &Stores, view: impl Fn(String) -> String) -> Result<Self, NoteError> {
        let mut entries: Vec<Entry> = Vec::new();
        for (scope, dir) in stores.all() {
            let relations = notes::relations(&dir)?;
            for meta in notes::list(&dir)? {
                let id = NoteId {
                    scope,
                    name: meta.name.clone(),
                };
                let text = if meta.encrypted {
                    None
                } else {
                    match notes::read(&dir, &meta.name, None) {
                        Ok(t) => Some(view(t)),
                        // A sealed copy with the same name wins.
                        Err(NoteError::PassphraseRequired) | Err(NoteError::NotText) => continue,
                        Err(NoteError::NotFound(_)) => continue,
                        Err(e) => return Err(e),
                    }
                };
                let (refs, tags, headings) = match &text {
                    Some(t) => (
                        note_refs::parse_refs(t)
                            .into_iter()
                            .map(|r| {
                                let line = t[..r.range.start].matches('\n').count() + 1;
                                (r, Some(line))
                            })
                            .collect(),
                        note_refs::tags(t),
                        note_refs::headings(t),
                    ),
                    None => (
                        relations
                            .get(&meta.name)
                            .into_iter()
                            .flatten()
                            .filter_map(|r| Some((parse_relation(r).ok()?, None)))
                            .collect(),
                        Vec::new(),
                        Vec::new(),
                    ),
                };
                entries.push(Entry {
                    id,
                    meta,
                    text,
                    tags,
                    headings,
                    refs,
                });
            }
        }
        Ok(Graph {
            entries,
            workspace: stores.workspace.clone(),
        })
    }

    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    fn ids(&self) -> Vec<NoteId> {
        self.entries.iter().map(|e| e.id.clone()).collect()
    }

    pub fn get(&self, id: &NoteId) -> Option<&Entry> {
        self.entries.iter().find(|e| e.id == *id)
    }

    /// Find a note by name; without a scope, the workspace goes first.
    pub fn find(&self, name: &str, scope: Option<Scope>) -> Option<&Entry> {
        let ids = self.ids();
        let id = match scope {
            Some(s) => lookup(&ids, s, name),
            None => {
                lookup(&ids, Scope::Workspace, name).or_else(|| lookup(&ids, Scope::Global, name))
            }
        }?;
        self.get(&id)
    }

    pub fn links(&self, entry: &Entry) -> Vec<Link> {
        let ids = self.ids();
        entry
            .refs
            .iter()
            .map(|(r, line)| self.link(&ids, entry, r, *line))
            .collect()
    }

    fn link(&self, ids: &[NoteId], entry: &Entry, r: &NoteRef, line: Option<usize>) -> Link {
        let raw = match &entry.text {
            Some(t) => t[r.range.clone()].to_string(),
            None => format!(
                "[[{}{}]]",
                r.scope
                    .map(|s| format!("{}:", s.as_str()))
                    .unwrap_or_default(),
                r.target
            ),
        };
        let mut link = Link {
            raw,
            kind: "broken",
            scope: None,
            target: r.target.clone(),
            heading: None,
            heading_found: None,
            encrypted: false,
            embed: r.embed,
            line,
        };
        match r.kind {
            RefKind::Note => {
                if let Some((id, heading)) = resolve_note(ids, entry.id.scope, r) {
                    let target = self.get(&id);
                    link.kind = "note";
                    link.encrypted = target.is_some_and(|t| t.meta.encrypted);
                    link.heading_found = match (&heading, target) {
                        (Some(h), Some(t)) if !t.meta.encrypted => {
                            let last = h.rsplit('#').next().unwrap_or(h).trim().to_lowercase();
                            Some(t.headings.iter().any(|x| x.to_lowercase() == last))
                        }
                        _ => None,
                    };
                    link.heading = heading;
                    link.scope = Some(id.scope);
                    link.target = id.name;
                }
            }
            RefKind::Request | RefKind::Flow => {
                let inside = !Path::new(&r.target).is_absolute()
                    && !r.target.split(['/', '\\']).any(|s| s == "..");
                let found = self.workspace.as_ref().filter(|_| inside).and_then(|w| {
                    let p = match r.kind {
                        RefKind::Flow => w.find_flow(&r.target),
                        _ => w.find_request(&r.target),
                    }?;
                    Some(w.rel(&p))
                });
                if let Some(path) = found {
                    link.kind = match r.kind {
                        RefKind::Flow => "flow",
                        _ => "request",
                    };
                    link.target = path;
                }
            }
        }
        link
    }

    pub fn backlinks(&self, id: &NoteId) -> Vec<Backlink> {
        let mut out = Vec::new();
        for e in self.entries.iter().filter(|e| e.id != *id) {
            for l in self.links(e) {
                if l.kind == "note" && l.scope == Some(id.scope) && l.target == id.name {
                    out.push(Backlink {
                        scope: e.id.scope,
                        name: e.id.name.clone(),
                        raw: l.raw,
                        line: l.line,
                    });
                }
            }
        }
        out
    }

    /// Links that lead nowhere, with the note they are in.
    pub fn broken(&self) -> Vec<Backlink> {
        let mut out = Vec::new();
        for e in &self.entries {
            for l in self.links(e) {
                if l.kind == "broken" {
                    out.push(Backlink {
                        scope: e.id.scope,
                        name: e.id.name.clone(),
                        raw: l.raw,
                        line: l.line,
                    });
                }
            }
        }
        out
    }
}

#[derive(Debug)]
pub struct Renamed {
    pub meta: NoteMeta,
    /// Notes whose references were rewritten.
    pub updated: Vec<NoteId>,
}

/// Rename a note and rewrite every reference (and declared relation) in the
/// given stores so that each one keeps its target. References inside encrypted
/// notes cannot be seen and stay as they are.
pub fn rename(stores: &Stores, scope: Scope, from: &str, to: &str) -> Result<Renamed, NoteError> {
    let dir = stores
        .dir(scope)
        .ok_or_else(|| NoteError::NotFound(from.to_string()))?;
    let graph = Graph::load(stores, |t| t)?;
    let before = graph.ids();
    let old = NoteId {
        scope,
        name: from.to_string(),
    };
    let new = NoteId {
        scope,
        name: to.to_string(),
    };
    let after: Vec<NoteId> = before
        .iter()
        .map(|id| if *id == old { new.clone() } else { id.clone() })
        .collect();

    // Everything is computed before touching any file.
    let mut texts: Vec<(NoteId, String, String)> = Vec::new();
    let mut relations: Vec<(PathBuf, NoteId, Vec<String>)> = Vec::new();
    for e in &graph.entries {
        let id = if e.id == old {
            new.clone()
        } else {
            e.id.clone()
        };
        let mut edits: Vec<(NoteRef, String)> = Vec::new();
        for (r, _) in e.refs.iter().filter(|(r, _)| r.kind == RefKind::Note) {
            let Some((target, heading)) = resolve_note(&before, e.id.scope, r) else {
                continue;
            };
            let want = (if target == old { new.clone() } else { target }, heading);
            if resolve_note(&after, e.id.scope, r).as_ref() != Some(&want) {
                edits.push((r.clone(), rewrite(&after, e.id.scope, r, &want)?));
            }
        }
        if edits.is_empty() {
            continue;
        }
        match &e.text {
            Some(text) => {
                let mut out = text.clone();
                for (r, inner) in edits.iter().rev() {
                    let bang = if r.embed { "!" } else { "" };
                    out.replace_range(r.range.clone(), &format!("{bang}[[{inner}]]"));
                }
                texts.push((id, text.clone(), out));
            }
            None => {
                let Some(d) = stores.dir(e.id.scope) else {
                    continue;
                };
                let list = notes::relations(&d)?
                    .remove(&e.id.name)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|rel| {
                        let parsed = parse_relation(&rel).ok();
                        edits
                            .iter()
                            .find(|(r, _)| Some(r) == parsed.as_ref())
                            .map(|(_, inner)| inner.clone())
                            .unwrap_or(rel)
                    })
                    .collect();
                relations.push((d, id, list));
            }
        }
    }

    let meta = notes::rename(&dir, from, to)?;
    let mut updated = Vec::new();
    for (id, previous, text) in texts {
        if let Some(d) = stores.dir(id.scope) {
            notes::save_over(&d, &id.name, &text, None, &previous)?;
            updated.push(id);
        }
    }
    for (d, id, list) in relations {
        let mut all = notes::relations(&d)?;
        all.insert(id.name.clone(), list);
        notes::write_relations(&d, &all)?;
        updated.push(id);
    }
    Ok(Renamed { meta, updated })
}

/// Inner text for `r` so that it resolves to `want`, keeping heading and alias.
fn rewrite(
    ids: &[NoteId],
    from: Scope,
    r: &NoteRef,
    want: &(NoteId, Option<String>),
) -> Result<String, NoteError> {
    let (id, heading) = want;
    let heading = heading
        .as_ref()
        .map(|h| format!("#{h}"))
        .unwrap_or_default();
    let plain = format!("{}{heading}{}", id.name, r.alias_suffix);
    let scoped = format!("{}:{plain}", id.scope.as_str());
    let forms = if r.scope.is_some() {
        [scoped, plain]
    } else {
        [plain, scoped]
    };
    forms
        .into_iter()
        .find(|f| {
            parse_relation(f)
                .ok()
                .and_then(|p| resolve_note(ids, from, &p))
                .as_ref()
                == Some(want)
        })
        .ok_or_else(|| {
            NoteError::Invalid(format!(
                "\"{}\" cannot be written as a [[reference]] and other notes link to it",
                id.name
            ))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fx {
        _d: tempfile::TempDir,
        s: Stores,
    }

    fn fx() -> Fx {
        let d = tempfile::tempdir().unwrap();
        let root = crate::init_at(d.path(), "ws", false).unwrap();
        let s = Stores {
            global: Some(d.path().join("global")),
            workspace: Some(Workspace::load(root).unwrap()),
        };
        Fx { _d: d, s }
    }

    impl Fx {
        fn put(&self, scope: Scope, name: &str, text: &str) {
            notes::save(&self.s.dir(scope).unwrap(), name, text, None).unwrap();
        }
        fn get(&self, scope: Scope, name: &str) -> String {
            notes::read(&self.s.dir(scope).unwrap(), name, None).unwrap()
        }
        fn seal(&self, scope: Scope, name: &str, text: &str) {
            notes::save(&self.s.dir(scope).unwrap(), name, text, Some("pw")).unwrap();
        }
        fn graph(&self) -> Graph {
            Graph::load(&self.s, |t| t).unwrap()
        }
        fn id(&self, scope: Scope, name: &str) -> NoteId {
            NoteId {
                scope,
                name: name.into(),
            }
        }
    }

    use Scope::{Global, Workspace as Ws};

    #[test]
    fn resolves_own_scope_first_then_the_other() {
        let f = fx();
        f.put(Ws, "A", "[[both]] [[global:Both]] [[onlyg#Intro]] [[nope]]");
        f.put(Ws, "Both", "");
        f.put(Global, "Both", "");
        f.put(Global, "OnlyG", "# intro");
        let g = f.graph();
        let l = g.links(g.find("A", None).unwrap());
        assert_eq!((l[0].scope, l[0].target.as_str()), (Some(Ws), "Both"));
        assert_eq!(l[1].scope, Some(Global));
        assert_eq!((l[2].scope, l[2].heading_found), (Some(Global), Some(true)));
        assert_eq!(l[3].kind, "broken");
        assert_eq!(g.broken().len(), 1);
        assert_eq!(g.backlinks(&f.id(Global, "OnlyG"))[0].name, "A");
    }

    #[test]
    fn links_to_requests_and_flows() {
        let f = fx();
        let root = f.s.workspace.as_ref().unwrap().root.clone();
        std::fs::write(root.join("flows/signup.toml"), "name = \"signup\"").unwrap();
        f.put(Ws, "A", "[[flow:signup]] [[request:../../x]]");
        let g = f.graph();
        let l = g.links(g.find("A", None).unwrap());
        assert_eq!(
            (l[0].kind, l[0].target.as_str()),
            ("flow", "flows/signup.toml")
        );
        assert_eq!(l[1].kind, "broken");
    }

    #[test]
    fn encrypted_notes_only_have_declared_relations() {
        let f = fx();
        f.seal(Ws, "Secreto", "[[A]] #tag");
        f.put(Ws, "A", "[[Secreto]]");
        f.put(Ws, "B", "");
        let dir = f.s.dir(Ws).unwrap();
        notes::write_relations(
            &dir,
            &[("Secreto".to_string(), vec!["B".to_string()])].into(),
        )
        .unwrap();
        let g = f.graph();
        let e = g.find("secreto", None).unwrap();
        assert!(e.text.is_none() && e.tags.is_empty());
        let l = g.links(e);
        assert_eq!(l.len(), 1);
        assert_eq!((l[0].target.as_str(), l[0].line), ("B", None));
        assert!(g.backlinks(&f.id(Ws, "A")).is_empty());
        assert_eq!(g.backlinks(&f.id(Ws, "Secreto"))[0].name, "A");

        rename(&f.s, Ws, "B", "C").unwrap();
        assert_eq!(notes::relations(&dir).unwrap()["Secreto"], ["C"]);
    }

    #[test]
    fn rename_updates_references_everywhere() {
        let f = fx();
        f.put(Ws, "Old", "self [[old]]");
        f.put(
            Ws,
            "A",
            "![[Old#Sec]] [[old|alias]] `[[Old]]` [[workspace:Old]] ||[[Old]]||",
        );
        f.put(Global, "G", "[[Old]]");
        let r = rename(&f.s, Ws, "Old", "New").unwrap();
        assert_eq!(r.updated.len(), 3);
        assert_eq!(
            f.get(Ws, "A"),
            "![[New#Sec]] [[New|alias]] `[[Old]]` [[workspace:New]] ||[[Old]]||"
        );
        assert_eq!(f.get(Ws, "New"), "self [[New]]");
        assert_eq!(f.get(Global, "G"), "[[New]]");
    }

    #[test]
    fn rename_does_not_capture_links_to_the_other_scope() {
        let f = fx();
        f.put(Ws, "A", "[[Todo]]");
        f.put(Ws, "Draft", "");
        f.put(Global, "Todo", "");
        rename(&f.s, Ws, "Draft", "Todo").unwrap();
        assert_eq!(f.get(Ws, "A"), "[[global:Todo]]");
    }

    #[test]
    fn rename_to_an_unlinkable_name_changes_nothing() {
        let f = fx();
        f.put(Ws, "Old", "");
        f.put(Ws, "A", "[[Old]]");
        assert!(rename(&f.s, Ws, "Old", "a]]b").is_err());
        assert_eq!(f.get(Ws, "A"), "[[Old]]");
        f.get(Ws, "Old");
    }
}
