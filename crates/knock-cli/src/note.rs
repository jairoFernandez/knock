//! `knock note`: the notes as agents see them, plus the global-notes opt-in.

use anyhow::{anyhow, Result};
use clap::Subcommand;
use knock_core::note_agent::{Memory, Vault};
use knock_core::note_history::{self, Author};
use knock_core::notes::{self, Scope};
use knock_core::Workspace;
use serde::Serialize;
use std::io::{IsTerminal, Read};
use std::path::PathBuf;

#[derive(Subcommand)]
pub enum NoteCmd {
    /// List notes
    List {
        /// `workspace` or `global` (default: both)
        #[arg(long)]
        scope: Option<String>,
        /// Only notes with this #tag or one nested under it
        #[arg(long)]
        tag: Option<String>,
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Tags in use, with how many notes have each
    Tags {
        /// `workspace` or `global` (default: both)
        #[arg(long)]
        scope: Option<String>,
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Print a note (secrets masked)
    Read {
        name: String,
        #[arg(long)]
        scope: Option<String>,
        /// Machine-readable output, with the version `write` needs
        #[arg(long)]
        json: bool,
    },
    /// Search names and contents
    Search {
        query: String,
        #[arg(long)]
        scope: Option<String>,
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Find notes about a topic, the most relevant first
    Recall {
        query: String,
        #[arg(long)]
        scope: Option<String>,
        #[arg(long, default_value_t = 8)]
        limit: usize,
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Save something learned, read from stdin (global by default)
    Remember {
        title: String,
        #[arg(long)]
        scope: Option<String>,
        #[arg(long)]
        tag: Vec<String>,
        /// Related note
        #[arg(long)]
        link: Vec<String>,
        /// Extend this existing note
        #[arg(long)]
        into: Option<String>,
        /// Create a note even if there are similar ones
        #[arg(long)]
        new: bool,
    },
    /// List agent changes waiting for your review
    Inbox {
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Accept the agent changes of a note
    Approve {
        name: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Undo the agent changes of a note that you have not approved
    Discard {
        name: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Show a note's links and backlinks, or every broken link
    Links {
        /// Omit it to list broken links
        name: Option<String>,
        #[arg(long)]
        scope: Option<String>,
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Create a note, or replace it, with the content read from stdin
    Write {
        name: String,
        #[arg(long)]
        scope: Option<String>,
        /// Version being replaced (from `read --json`)
        #[arg(long)]
        version: Option<String>,
    },
    /// Add text at the end of a note (`-` reads it from stdin)
    Append {
        name: String,
        text: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Rename a note and update the references to it
    Rename {
        name: String,
        to: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Copy an image next to the notes and print the markdown that shows it
    Attach {
        /// Image file (png, jpg, gif, webp, avif, bmp, svg)
        file: PathBuf,
        /// What the image shows; defaults to the file name
        #[arg(long)]
        alt: Option<String>,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Print the file behind a note's `attachments/<file>` image, to open it
    Image {
        path: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Declare relations of an encrypted note, visible while it is locked
    Relate {
        name: String,
        /// Reference to add, e.g. "Deploy" or "request:users/create"
        #[arg(long)]
        add: Vec<String>,
        /// Reference to remove
        #[arg(long)]
        remove: Vec<String>,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Show or change what agents can access
    Access {
        #[command(subcommand)]
        action: AccessCmd,
    },
}

#[derive(Subcommand)]
pub enum AccessCmd {
    /// Global notes: `on`, `off`, or nothing to show the current value
    Global { state: Option<String> },
}

fn workspace() -> Result<Option<Workspace>> {
    Ok(Workspace::discover(&std::env::current_dir()?).ok())
}

/// What the author of a note was working on: workspace, or current folder.
pub fn project(ws: Option<&Workspace>) -> Option<String> {
    let folder = match ws {
        Some(w) => w.root.clone(),
        None => std::env::current_dir().ok()?,
    };
    ws.and_then(|w| w.config.name.clone())
        .or_else(|| Some(folder.file_name()?.to_string_lossy().into_owned()))
}

fn vault() -> Result<Vault> {
    let ws = workspace()?;
    let project = project(ws.as_ref());
    let vault = Vault::open(ws)?;
    // Typed by the user in a terminal: nothing to review.
    if std::io::stdout().is_terminal() {
        return Ok(vault);
    }
    Ok(vault.with_author(Author {
        agent: "knock-cli".into(),
        project,
    }))
}

/// Directory, name and last pending change of a note, for the user to review.
fn review(name: &str, scope: Option<String>) -> Result<(PathBuf, u64)> {
    if !std::io::stdin().is_terminal() {
        return Err(anyhow!("run this yourself in an interactive terminal"));
    }
    let scope = scope_opt(scope)?;
    for (s, dir) in stores()? {
        if scope.is_some_and(|x| x != s) {
            continue;
        }
        if let Some(p) = note_history::pending(&dir, name)? {
            return Ok((dir, p.upto));
        }
    }
    Err(anyhow!("\"{name}\" has nothing to review"))
}

fn stores() -> Result<Vec<(Scope, PathBuf)>> {
    let mut out = Vec::new();
    if let Some(ws) = workspace()? {
        out.push((Scope::Workspace, notes::workspace_dir(&ws.root)));
    }
    let shared = notes::read_settings(&notes::settings_path()?).agents_global;
    if shared || std::io::stdin().is_terminal() {
        out.push((Scope::Global, notes::global_dir()?));
    }
    Ok(out)
}

fn scope_opt(s: Option<String>) -> Result<Option<Scope>> {
    Ok(s.map(|s| Scope::parse(&s)).transpose()?)
}

fn scope_or_workspace(s: Option<String>) -> Result<Scope> {
    Ok(scope_opt(s)?.unwrap_or(Scope::Workspace))
}

fn stdin_text() -> Result<String> {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s)?;
    Ok(s)
}

fn print_json(v: &impl Serialize) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(v)?);
    Ok(())
}

fn label(scope: Scope, name: &str) -> String {
    format!("{}:{name}", scope.as_str())
}

pub fn run(cmd: NoteCmd) -> Result<()> {
    match cmd {
        NoteCmd::List { scope, tag, json } => {
            let list = vault()?.list(scope_opt(scope)?, tag.as_deref())?;
            if json {
                return print_json(&list);
            }
            for n in list {
                let mut line = label(n.scope, &n.name);
                if n.encrypted {
                    line.push_str("  [encrypted]");
                }
                for t in n.tags {
                    line.push_str(&format!("  #{t}"));
                }
                println!("{line}");
            }
        }
        NoteCmd::Tags { scope, json } => {
            let tags = vault()?.tags(scope_opt(scope)?)?;
            if json {
                return print_json(&tags);
            }
            for t in tags {
                println!("#{}  {}", t.tag, t.notes);
            }
        }
        NoteCmd::Read { name, scope, json } => {
            let doc = vault()?.read(&name, scope_opt(scope)?)?;
            if json {
                return print_json(&doc);
            }
            println!("{}", doc.content);
        }
        NoteCmd::Search { query, scope, json } => {
            let hits = vault()?.search(&query, scope_opt(scope)?)?;
            if json {
                return print_json(&hits);
            }
            for h in hits {
                println!("{}", label(h.scope, &h.name));
                for m in h.matches {
                    println!("  {m}");
                }
            }
        }
        NoteCmd::Recall {
            query,
            scope,
            limit,
            json,
        } => {
            let found = vault()?.recall(&query, scope_opt(scope)?, limit)?;
            if json {
                return print_json(&found);
            }
            for r in found {
                let mark = if r.unreviewed { "  [unreviewed]" } else { "" };
                println!("{}{mark}", label(r.scope, &r.name));
                for l in r.excerpt.lines() {
                    println!("  {l}");
                }
            }
        }
        NoteCmd::Remember {
            title,
            scope,
            tag,
            link,
            into,
            new,
        } => {
            let r = vault()?.remember(&Memory {
                title,
                content: stdin_text()?,
                scope: scope_opt(scope)?,
                tags: tag,
                links: link,
                into,
                new,
            })?;
            print_json(&r)?;
        }
        NoteCmd::Inbox { json } => {
            let mut items = Vec::new();
            for (scope, dir) in stores()? {
                for n in notes::list(&dir)?.into_iter().filter(|n| !n.encrypted) {
                    if let Some(p) = note_history::pending(&dir, &n.name)? {
                        items.push((scope, n.name, p));
                    }
                }
            }
            if json {
                let list: Vec<_> = items
                    .iter()
                    .map(|(s, n, p)| serde_json::json!({ "scope": s, "name": n, "pending": p }))
                    .collect();
                return print_json(&list);
            }
            for (scope, name, p) in items {
                let agents: Vec<&str> = p.by.iter().map(|a| a.agent.as_str()).collect();
                let what = if p.created { "new" } else { "changed" };
                println!("{}  {what} by {}", label(scope, &name), agents.join(", "));
            }
        }
        NoteCmd::Approve { name, scope } => {
            let (dir, upto) = review(&name, scope)?;
            note_history::approve(&dir, &name, upto)?;
            println!("approved {name}");
        }
        NoteCmd::Discard { name, scope } => {
            let (dir, upto) = review(&name, scope)?;
            let current = notes::read(&dir, &name, None)?;
            if note_history::edited_since(&dir, &name)? {
                return Err(anyhow!(
                    "you edited \"{name}\" after the agent: review it in the app"
                ));
            }
            note_history::discard(&dir, &name, upto, &current)?;
            println!("discarded the agent changes of {name}");
        }
        NoteCmd::Links { name, scope, json } => {
            let v = vault()?;
            let Some(name) = name else {
                let broken = v.broken_links()?;
                if json {
                    return print_json(&broken);
                }
                for b in broken {
                    println!("{}  {}", label(b.scope, &b.name), b.raw);
                }
                return Ok(());
            };
            let l = v.links(&name, scope_opt(scope)?)?;
            if json {
                return print_json(&l);
            }
            for x in l.links {
                println!("-> {}  {} {}", x.raw, x.kind, x.target);
            }
            for b in l.backlinks {
                println!("<- {}  {}", label(b.scope, &b.name), b.raw);
            }
        }
        NoteCmd::Write {
            name,
            scope,
            version,
        } => {
            let scope = scope_or_workspace(scope)?;
            let w = vault()?.write(&name, scope, &stdin_text()?, version.as_deref())?;
            print_json(&w)?;
        }
        NoteCmd::Append { name, text, scope } => {
            let text = if text == "-" { stdin_text()? } else { text };
            print_json(&vault()?.append(&name, scope_or_workspace(scope)?, &text)?)?;
        }
        NoteCmd::Rename { name, to, scope } => {
            print_json(&vault()?.rename(&name, scope_opt(scope)?, &to)?)?;
        }
        NoteCmd::Attach { file, alt, scope } => {
            let file = std::path::absolute(&file)?;
            print_json(&vault()?.attach(scope_or_workspace(scope)?, &file, alt.as_deref())?)?;
        }
        NoteCmd::Image { path, scope } => {
            println!(
                "{}",
                vault()?.image(&path, scope_opt(scope)?)?.file.display()
            );
        }
        NoteCmd::Relate {
            name,
            add,
            remove,
            scope,
        } => {
            print_json(&vault()?.relate(&name, scope_opt(scope)?, &add, &remove)?)?;
        }
        NoteCmd::Access {
            action: AccessCmd::Global { state },
        } => {
            let path = notes::settings_path()?;
            let mut settings = notes::read_settings(&path);
            match state.as_deref() {
                None => {}
                // Changing it is the user's call: not from an agent's shell.
                Some(_) if !std::io::stdin().is_terminal() => {
                    return Err(anyhow!("run this yourself in an interactive terminal"));
                }
                Some(s @ ("on" | "off")) => {
                    settings.agents_global = s == "on";
                    notes::write_settings(&path, &settings)?;
                }
                Some(other) => return Err(anyhow!("expected 'on' or 'off', got '{other}'")),
            }
            println!(
                "global notes: {}",
                if settings.agents_global {
                    "shared with agents"
                } else {
                    "private"
                }
            );
        }
    }
    Ok(())
}
