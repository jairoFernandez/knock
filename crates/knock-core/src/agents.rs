//! Instructions for coding agents, written into a workspace so tools like
//! Claude Code, Codex or Cursor know how to read, write and run knock files.

use serde::Serialize;
use std::path::Path;

pub const AGENTS_MD: &str = r#"# Knock workspace — notes for coding agents

This folder is a [knock](https://github.com/jairoFernandez/knock) workspace: HTTP
requests, flows and environments stored as TOML and versioned with git.

## Prefer the tools over guessing

- MCP: if a `knock` MCP server is connected, use its tools (`knock_list`,
  `knock_run_request`, `knock_run_flow`, `knock_create_request`,
  `knock_import_curl`, `knock_recall`, `knock_remember`, ...). Register it with `claude mcp add knock -- knock mcp`.
- CLI (always available):
  - `knock list --json` — requests, flows and environments.
  - `knock run requests/<path>.toml --json` — send a request; `--dry-run` resolves without sending; `--fail` exits 1 on 4xx/5xx.
  - `knock flow <name> --json` — run `flows/<name>.toml`; exits 1 if an expectation fails.
  - `knock new <url> -X POST --name "Create user"` — create a request file.
  - `knock import curl '<curl command>'` — turn a curl into a request file.
  - `knock env use <name>` / `knock env show` — switch environment.
  - `knock mock serve` — serve the `[mock]` responses as a local API.
  - `knock note recall|remember|list|tags|read|search|links|write|append|rename|attach|image` — the user's notes.

Output is redacted: tokens, passwords, cookies and values that only exist in
`environments/*.local.toml` show as `[redacted:<name>]`. Do not try to read or
print `*.local.toml` files, and never write secrets into tracked files —
reference them as `{{var}}` instead (`knock new` / `knock import curl` do this
for you).

## Layout

```
knock.toml                 workspace config (default_env, [mock])
requests/<folder>/<x>.toml one request per file; folder ≈ collection/host
flows/<name>.toml          ordered steps with expectations and captures
fragments/<name>.toml      reusable headers/query, pulled in with use = [...]
environments/<env>.toml    shared vars; <env>.local.toml (gitignored) replaces it locally
.knock/                    local state (active env, run history, notes) — never commit
```

## Request file

```toml
name = "Create user"
method = "POST"
url = "{{base_url}}/users"
use = ["auth"]                 # fragments/auth.toml

[headers]
Accept = "application/json"

[query]
page = "1"

[path]                         # fills {{id}} in the url
id = "42"

[body.json]                    # or: [body] text = "...", [body.form], [body] file = "x.json"
name = "Ann"
```

Only one body kind per request. `{{var}}` resolves from the active environment.

## Flow file

```toml
name = "signup"

[[steps]]
name = "create"
request = "users/create"       # requests/users/create.toml
[steps.expect]
status = 201
body_contains = "id"
[steps.capture]
user_id = "id"                 # dot path into the JSON response, available as {{user_id}} next

[[steps]]
request = "users/get"
[steps.expect]
status = 200
```

## Notes

Markdown notes kept by the user, per workspace and global (global ones only if
the user allows it). Use the tools, not the files under `.knock/notes`: they
mask secrets and refuse edits that would lose one.

They are the user's memory across projects and agents. Recall before starting
work that may have been done before; remember what was hard to find out, when
the user asks or agrees. Agent changes wait in the user's inbox: until approved
they show as `unreviewed`, so verify them before relying on them.

- `[[Note]]`, `[[Note#Heading]]`, `[[Note|alias]]` link notes; `[[global:Note]]`
  and `[[workspace:Note]]` force a scope; `![[Note]]` embeds one.
- `[[request:users/create]]` and `[[flow:signup]]` link to workspace files.
- `||value||` and ```` ```secret ```` blocks are secrets, shown as
  `[redacted:secret-N]`. Keep those placeholders when rewriting a note.
- Encrypted notes cannot be read or changed; they only have declared relations
  (`knock note relate`).

The user reads notes rendered in the Knock app, as GitHub-flavored markdown:
headings, tables, `- [ ]` task lists, fenced code with a language and `#tags`
all display properly, so use them where they help.

Notes can draw diagrams and show kanban boards from plain text, so write the
text instead of attaching an image. Knock draws them itself (no external tool):

- ```` ```mermaid ````: `graph`/`flowchart` (`TD`, `LR`; shapes `[ ]` `( )` `{ }`
  `(( ))` `[( )]` `[[ ]]`; arrows `-->` `---` `-.->` `==>` with `|label|`;
  `subgraph … end`; `classDef`/`class`/`style`), `sequenceDiagram`
  (`participant`/`actor`, `->>` `-->>` `-x` `-)`, `activate`, `+`/`-`, `Note over
  A,B:`, `loop`/`alt`/`else`/`opt`/`par`/`critical`/`break … end`, `autonumber`),
  `classDiagram`, `stateDiagram-v2`, `erDiagram` and `pie`. Other types (gantt,
  journey, gitGraph, mindmap…) are not drawn: the user would see the source
  with an error, so do not use them.
- ```` ```uml ```` (or `plantuml`): the PlantUML subset for sequence, class and
  state diagrams (`@startuml`/`@enduml` optional). Prefer mermaid when both work.
- ```` ```kanban ````: one `## Column` per column and one `- card` per card
  (`- [x]` marks it done; indented lines under a card are its detail). The user
  moves cards between columns in the preview, which rewrites the block.

Keep diagrams small (one idea each, a dozen nodes), label edges, and put plain
text in labels (`<br>` is the only HTML). Name and link the note as usual.

Notes can show images. `knock_notes_attach` (or `knock note attach <file>`)
copies a screenshot or a diagram you rendered next to the notes of a scope and
returns the line to put in a note of that scope: `![alt](attachments/<file>)`;
`![alt|400](...)` sets the width. To look at an image a note shows, use
`knock_notes_image` (or `knock note image attachments/<file>`, which prints the
file's path). Encrypted notes cannot hold images.

## Verifying your changes

After changing an API, run the relevant request or flow and read the JSON:
`knock flow <name> --json` exits non-zero with the failed expectation and a body
excerpt, which is usually enough to fix the problem without asking the user.
"#;

pub const CLAUDE_MD: &str = "@AGENTS.md\n";

pub const SKILL_PATH: &str = ".claude/skills/knock-notes/SKILL.md";

pub const SKILL_MD: &str = r#"---
name: knock-notes
description: Write notes for the user's Knock app, including diagrams (mermaid, uml) and kanban boards. Use when saving, drafting or improving a note, or when a flow, architecture, schema, state machine or task list is clearer as a diagram or a board.
---

# Knock notes with diagrams and boards

Notes are markdown that the Knock app renders. Besides GitHub-flavored markdown
it draws three kinds of fenced blocks itself, from text. Use the `knock` MCP
tools (`knock_notes_write`, `knock_notes_append`, `knock_remember`) or
`knock note write|append`; never edit `.knock/notes` directly.

## When to draw

- Steps or decisions → flowchart. Calls between services or people → sequence.
- Types and relations → class diagram. Lifecycles → state diagram.
- Tables and keys → ER diagram. Shares of a whole → pie.
- Work to track → kanban board. Do not draw what a sentence says better.

## Mermaid (```` ```mermaid ````)

```mermaid
flowchart LR
  A[Request] --> B{Valid?}
  B -->|yes| C[(Save)]
  B -->|no| D[Reject]
```

```mermaid
sequenceDiagram
  participant W as Web
  participant A as API
  W->>+A: POST /login
  A-->>-W: 200 token
  Note over W,A: token expires in 1h
```

```mermaid
classDiagram
  class Animal {
    <<abstract>>
    +String name
    +eat() void
  }
  Animal <|-- Duck
  Duck "1" *-- "many" Egg
```

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Running : start
  Running --> [*] : done
```

```mermaid
erDiagram
  CUSTOMER ||--o{ ORDER : places
  CUSTOMER {
    string name PK
  }
```

```mermaid
pie title Traffic
  "Web" : 70
  "API" : 30
```

Supported: `graph`/`flowchart` (TD, LR, BT, RL; shapes `[ ]` `( )` `([ ])` `[[ ]]`
`[( )]` `(( ))` `{ }` `{{ }}` `>]`; `-->` `---` `-.->` `==>` `--x` `--o`, labels
`|text|` or `-- text -->`; `A & B --> C`; `subgraph id [Title] … end`;
`classDef`, `class`, `style`), `sequenceDiagram`, `classDiagram`,
`stateDiagram-v2`, `erDiagram`, `pie`. Not supported, shown as an error with the
source: gantt, journey, gitGraph, mindmap, timeline, quadrant, C4, sankey and
the rest. No click handlers, no `%%{init}%%` theming, no markdown in labels.

## UML (```` ```uml ````)

PlantUML subset: sequence (`participant`, `actor`, `A -> B : msg`, `A --> B`,
`note left of A : x`, `alt/else/end`, `loop`), class (`class`, `interface`,
`enum`, `abstract class`, members with `+ - #`, `<|--`, `<|..`, `*--`, `o--`,
`-->`, `..>`) and state (`[*] --> A`, `state X { … }`). Other PlantUML diagram
types are not drawn. If mermaid can say it, use mermaid.

## Kanban (```` ```kanban ````)

```kanban
## To do
- Write the spec
  - needs review by Ana
- [ ] Draft the API
## Doing
- Build the importer
## Done
- [x] Pick the stack
```

A column is a `##` heading (or `Name:`), a card is a list item, `- [x]` marks it
done, and indented lines under a card are its detail. Keep column names stable:
the user moves cards with ◀ ▶ in the preview, which edits this text. To move a
card yourself, cut its line (and its indented lines) and paste it under the
target column. Cards accept `[[Note]]` links, `#tags` and inline markdown.

## Rules

- Text only: no images of diagrams, no HTML besides `<br>` in labels.
- Keep each diagram to one idea (about a dozen nodes); split big ones.
- Secrets never go in diagrams or cards; `||value||` still works but diagrams
  show their text as written.
- After writing, read the note back (`knock_notes_read`) if the diagram is
  complex: a typo shows the user an error box instead of a drawing.
"#;

#[derive(Debug, Clone, Serialize)]
pub struct AgentDocs {
    pub written: Vec<String>,
    pub skipped: Vec<String>,
}

/// Writes AGENTS.md (and a CLAUDE.md that imports it) and the `knock-notes`
/// skill unless they already exist. `force` refreshes AGENTS.md and the skill;
/// a user's CLAUDE.md is never touched.
pub fn write_agent_docs(root: &Path, force: bool) -> std::io::Result<AgentDocs> {
    let mut docs = AgentDocs {
        written: Vec::new(),
        skipped: Vec::new(),
    };
    for (name, content, overwritable) in [
        ("AGENTS.md", AGENTS_MD, force),
        ("CLAUDE.md", CLAUDE_MD, false),
        (SKILL_PATH, SKILL_MD, force),
    ] {
        let path = root.join(name);
        if path.exists() && !overwritable {
            docs.skipped.push(name.to_string());
            continue;
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&path, content)?;
        docs.written.push(name.to_string());
    }
    Ok(docs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_docs_and_skill_and_keeps_existing_ones() {
        let dir = std::env::temp_dir().join(format!("knock-agents-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let first = write_agent_docs(&dir, false).unwrap();
        assert_eq!(first.written, vec!["AGENTS.md", "CLAUDE.md", SKILL_PATH]);
        let skill = std::fs::read_to_string(dir.join(SKILL_PATH)).unwrap();
        assert!(skill.starts_with("---\nname: knock-notes\n"));
        assert!(skill.contains("```kanban") && skill.contains("```mermaid"));
        assert!(AGENTS_MD.contains("```` ```kanban ````"));

        std::fs::write(dir.join(SKILL_PATH), "mine").unwrap();
        let second = write_agent_docs(&dir, false).unwrap();
        assert_eq!(second.skipped.len(), 3);
        assert_eq!(
            std::fs::read_to_string(dir.join(SKILL_PATH)).unwrap(),
            "mine"
        );

        let forced = write_agent_docs(&dir, true).unwrap();
        assert!(forced.written.contains(&SKILL_PATH.to_string()));
        assert_eq!(forced.skipped, vec!["CLAUDE.md"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
