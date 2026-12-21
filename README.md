# Knock

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/jairofernandez)
[![GitHub Sponsors](https://img.shields.io/badge/Sponsor-jairoFernandez-ea4aaa?logo=github-sponsors&logoColor=white)](https://github.com/sponsors/jairoFernandez)

### Your whole developer workspace in one fast, local app. No account. No cloud. No lock-in.

Send requests, take notes your AI agents can read, juggle kubeconfigs, run 28 dev tools and train your fingers on real code. Everything lives in plain files you own, next to your git repo. Native Rust core, tiny Tauri app, scriptable CLI.

https://github.com/user-attachments/assets/040faf8b-1b0e-4e9a-8083-8d787347ab30

**[Install in one line](#install)** · macOS · Linux · Windows

![Knock: a request, its response and your workspace in one window](docs/screenshots/requests.png)

---

## Why Knock

| | |
|---|---|
| **Git-native** | Requests, flows, environments and notes are TOML and Markdown files. Review them in a PR, diff them, share them with the team. |
| **Local-first** | No sign-up, no sync service, no telemetry. Your data never leaves your machine. |
| **Secrets stay secret** | Tokens and cookies are pulled out into `*.local.toml`, masked in output, and a built-in scanner flags anything that would leak into git. |
| **Agent-ready** | A built-in MCP server turns your notes into shared memory for Claude Code, Codex, Cursor and friends. |
| **One tool, not ten** | HTTP client, notes, kubeconfigs, mock server, crypto toolbox and typing trainer, instead of five apps and a dozen browser tabs. |
| **Light** | Rust + Tauri. Starts instantly, idles quietly, ships as a single small binary. |

## What you get

### Send requests and chain them into flows

A fast HTTP client where every request is a readable TOML file. Environments with local-only secrets, history, search palette, and **flows**: sequences of requests with extracted values and assertions, runnable from the app or from CI.

- **Import anything**: paste a `curl` command, or load an **OpenAPI** spec (URL or file) and get a request per endpoint. Re-import later and pick which changes to apply.
- **Mock server**: `knock mock serve` spins up an HTTP server from your workspace requests, so the front end can move before the back end exists.
- **Format and check**: `knock fmt` keeps TOML tidy, `knock check` scans tracked files for secrets.

```bash
knock run users/create --env staging      # one request
knock flow signup --json                  # a whole flow, machine-readable
knock mock serve --port 3000              # mock API from your requests
```

### Notes that become a knowledge graph

Markdown notes with `[[wiki links]]`, nested `#tags/like/this`, and links straight to your requests and flows (`[[request:users/create]]`). The **knowledge graph** draws how it all connects so you see what you know, what is orphaned and where to go next.

![Knock knowledge graph with notes, nested tags and links](docs/articles/img/grafo-de-conocimiento.png)

![A note with a Mermaid sequence diagram rendered inline](docs/screenshots/note-diagram.png)

- **Diagrams without leaving the note**: write `mermaid` (flowchart, sequence, class, state, ER, pie) or PlantUML-style `uml` blocks and get crisp SVG that follows your theme. No external renderer.
- **Kanban boards in plain text**: a ` ```kanban ` block becomes a board; move cards with a click and the Markdown rewrites itself.
![A kanban board that lives in a Markdown note](docs/screenshots/kanban.png)

- **Rich editing**: split / preview modes, formatting bar, tables you can actually edit, images by paste, drag or pick, note tabs, favorites, peek previews, backlinks panel, review mode and full-text search.
- **Encrypted notes** and secret-aware fields, plus **export** to Markdown or HTML with images (one note or all of them).
- **Global notes** that follow you across projects, and project notes that live in the repo.

### Shared memory for your AI agents

Every agent session starts from zero. Knock fixes that. Run the MCP server once and your agents can search, read, write and link the same notes you do, ask for your approval before saving, and never see your secrets.

```bash
claude mcp add --scope user knock -- knock mcp     # Claude Code
codex mcp add knock -- knock mcp                   # Codex
knock agents init                                  # AGENTS.md, CLAUDE.md and the knock-notes skill
```

Works with Cursor, Claude Desktop, Windsurf and any MCP client; the **Agents** panel in the app gives you the exact config to paste. Agents also know how to draw diagrams and kanban boards in your notes.

![The Agents panel: install, connect, teach the workspace, share notes](docs/screenshots/agents.png)

### Kubeconfigs, encrypted and organized

Store kubeconfigs per project, encrypted with a passphrase, edit them in the app and open terminals pre-wired with the right `KUBECONFIG`. From the CLI: `knock kube add`, `knock kube list`, `eval "$(knock kube shell prod)"`.

### 28 developer tools, offline

Base64, URL, hex, JWT, hash, HMAC, JWK/PEM, key pairs, TOTP, password strength, JSON, diff, regex, cron, GraphQL, cURL converter, IP/CIDR, dates, number bases, units, colors, mock data and more. Pin favorites to the rail.

### Security toolbox, including post-quantum

- **Post-quantum crypto**: generate keys, encapsulate and sign/verify with **ML-KEM, ML-DSA, SLH-DSA** and the **X-Wing** hybrid. Implemented in-house (no third-party crypto code) and checked byte for byte against OpenSSL 3.6.
- **Quantum readiness audit**: paste keys, certificates, JWTs or TLS/SSH config and see what a quantum computer would break.
- **Secret scanner**, **security headers** analyzer, and an SSH/key inspector.

### Train: learn code by typing it

A built-in trainer for the code you already understand. Ghost text, live WPM and accuracy, streaks, a practice dashboard, an AI **coach** and generated problems, lessons and system-design briefs (bring your own model: Ollama locally or an OpenAI-compatible API). Run tests against your answers.

### Make it yours

Dark, light or follow-the-system, six themes, English or Spanish, adjustable text size, a reorderable sidebar, project/workspace colors and terminals docked at the bottom with your own order and layout. Workspace Git panel and file browser included.

![Preferences: themes, accent colors and language](docs/screenshots/themes.png)

![The Paper theme, easy on the eyes for long notes](docs/screenshots/paper-theme.png)

## Install

Pick your target and OS. Installers fetch the latest release, verify SHA256, and (on macOS) strip the Gatekeeper quarantine attribute.

| Target  | OS              | Command                                                                                                |
|---------|-----------------|--------------------------------------------------------------------------------------------------------|
| CLI     | macOS / Linux   | `curl -fsSL https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install.sh \| bash`     |
| CLI     | Windows         | `iwr https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install.ps1 \| iex`            |
| Desktop | macOS / Linux   | `curl -fsSL https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install-app.sh \| bash` |
| Desktop | Windows         | `iwr https://raw.githubusercontent.com/jairoFernandez/knock/main/scripts/install-app.ps1 \| iex`        |

Install locations: CLI → `~/.local/bin` (unix) or `%LOCALAPPDATA%\Knock\bin` (Windows). Desktop → `/Applications`, `~/Applications`, or system path per OS.

If `~/.local/bin` is not in `PATH`: `export PATH="$HOME/.local/bin:$PATH"`. On Windows, open a new terminal for PATH to refresh.

<details>
<summary><strong>Advanced options</strong> — pin version, custom prefix, Linux format, silent install, SHA override</summary>

**Pin a version**

| Platform   | Command                                                                                                                          |
|------------|----------------------------------------------------------------------------------------------------------------------------------|
| Unix       | `curl -fsSL .../install.sh \| bash -s -- --version v0.1.0`                                                                        |
| PowerShell | `$env:KNOCK_VERSION = "v0.1.0"; iwr .../install.ps1 \| iex`                                                                       |

**Other knobs**

| Knob                       | Where           | Example                                                                                |
|----------------------------|-----------------|----------------------------------------------------------------------------------------|
| Custom CLI prefix          | Unix env        | `KNOCK_PREFIX=/usr/local/bin`                                                          |
| Linux desktop format       | Unix env        | `KNOCK_APP_FORMAT=deb` (also `rpm`; default `AppImage`)                                |
| Windows silent install     | PowerShell env  | `$env:KNOCK_SILENT = "1"`                                                              |
| Pin SHA256 manually        | Unix env        | `KNOCK_SHA256=<expected_sha256>`                                                       |
| Skip verification (unsafe) | Unix env        | `KNOCK_SKIP_VERIFY=1`                                                                  |

</details>

<details>
<summary><strong>Manual download</strong> — verify SHA256, bypass Gatekeeper</summary>

Grab assets from [Releases](https://github.com/jairoFernandez/knock/releases). Naming:

```
knock-<version>-<os>-<arch>.<ext>          # CLI
Knock_<version>_<arch>.<ext>                # Desktop

os:   macos | linux | windows
arch: x86_64 | aarch64
ext:  tar.gz (unix) | zip (windows) | dmg | AppImage | deb | rpm | msi
```

Verify:

```bash
sha256sum -c knock-0.1.0-linux-x86_64.tar.gz.sha256   # Linux
shasum -a 256 -c knock-0.1.0-macos-aarch64.tar.gz.sha256  # macOS
```

macOS unsigned binary/bundle — strip quarantine:

```bash
xattr -dr com.apple.quarantine ./knock                # CLI
xattr -dr com.apple.quarantine "/Applications/Knock.app"  # Desktop
```

</details>

## Sponsor

Knock is built in spare time. If it saves you some, consider chipping in:

- ☕ [Buy Me A Coffee](https://buymeacoffee.com/jairofernandez)
- 💖 [GitHub Sponsors](https://github.com/sponsors/jairoFernandez)

## Development

<details>
<summary><strong>Workspace layout</strong></summary>

```
apps/knock-app    Tauri 2 desktop app (React + Vite frontend)
crates/knock-cli  knock CLI binary
crates/knock-core Shared core library
```

</details>

<details>
<summary><strong>Build from source</strong></summary>

Prereqs: Rust (stable), Node 20+, pnpm 9+. Linux desktop build also needs `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev`.

```bash
make help          # list targets
make dev           # run Tauri app in dev mode
make build-cli     # release CLI binary -> dist/
make build-app     # release Tauri bundle -> dist/
make build         # both
make package       # tar.gz/zip the host CLI
make clean
```

Cross-build CLI:

```bash
make cross TARGET=aarch64-apple-darwin
make package-cross TARGET=aarch64-apple-darwin OS=macos ARCH=aarch64
```

</details>

<details>
<summary><strong>Release</strong></summary>

Tag-driven. Pushing a `v*` tag triggers `.github/workflows/release.yml`, which:

1. Creates the GitHub Release.
2. Builds the `knock` CLI for: macOS x86_64/aarch64, Linux x86_64/aarch64, Windows x86_64/aarch64.
3. Builds Tauri bundles for macOS (x86_64/aarch64), Linux x86_64, Windows x86_64.
4. Uploads all artifacts to the Release.

Cut a release:

```bash
# 1. bump version in Cargo.toml ([workspace.package].version) and apps/knock-app/src-tauri/tauri.conf.json
# 2. commit
git commit -am "chore: release v0.2.0"

# 3. tag + push
make tag           # uses version from Cargo.toml
# or manually:
git tag -a v0.2.0 -m "Release v0.2.0"
git push origin v0.2.0
```

Manual trigger is also available via the workflow's `workflow_dispatch` input.

</details>
