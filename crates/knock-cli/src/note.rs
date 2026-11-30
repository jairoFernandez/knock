//! `knock note`: the notes as agents see them, plus the global-notes opt-in.

use anyhow::{anyhow, Result};
use clap::Subcommand;
use knock_core::note_agent::Vault;
use knock_core::notes::{self, Scope};
use knock_core::Workspace;
use serde::Serialize;
use std::io::{IsTerminal, Read};

#[derive(Subcommand)]
pub enum NoteCmd {
    /// List notes
    List {
        /// `workspace` or `global` (default: both)
        #[arg(long)]
        scope: Option<String>,
        /// Only notes with this #tag
        #[arg(long)]
        tag: Option<String>,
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

fn vault() -> Result<Vault> {
    let ws = Workspace::discover(&std::env::current_dir()?).ok();
    Ok(Vault::open(ws)?)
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
