# tool

A small, imperative CLI for installing and updating your own GitHub-release
programs. Written in [Blood](https://github.com/anomalyco/blood).

`tool` is designed to grow into a cross-platform butler for package managers,
but this first cut deliberately only manages GitHub releases. The native
package-manager layer comes later.

## What it does

- Installs a project from its latest GitHub release, or a pinned tag.
- Registry desktop apps are unpacked as complete bundles with Linux `.desktop`
  entries and Windows Start Menu launchers.
- `tool update` checks every installed project and updates it.
- Keeps the last three installed versions and can roll back to any of them.
- Stores files under `~/.local/share/tool/packages/<name>/<version>/` and links
  the active binary into `~/.local/bin`.
- Queries GitHub Releases live on every install/update, so a release is
  available immediately without waiting for an index to rebuild.
- Pure Blood: HTTP/TLS, archive decoding, and file writes use Blood's own
  libraries and standard services. No external `curl`, `tar`, or `unzip`.

## Install

Linux:

```sh
curl -fsSL https://tool.coobyk.com/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://tool.coobyk.com/install.ps1 | iex
```

The installer downloads the latest release from GitHub, verifies its SHA-256
checksum, and installs `tool` to `~/.local/bin` on Linux or
`%LOCALAPPDATA%\tool\bin` on Windows. The Windows installer updates the user
`PATH` and the current session automatically.

The install page and cached GitHub API live in `web/` and [`src/worker.js`](src/worker.js),
and are deployed at `https://tool.coobyk.com` with:

```sh
wrangler deploy
wrangler secret put GITHUB_TOKEN
```

`GITHUB_TOKEN` is optional for public repos but avoids unauthenticated GitHub API
limits. The cache endpoint is available under `/github/repos/...`.

## Build

Requires Blood `0.0.20`.

```sh
blood check
blood test
blood build -o tool
install -Dm755 tool ~/.local/bin/tool
```

## Usage

On the first interactive run, `tool` asks for a default source and username and
saves them to `~/.config/tool/config.json`. Re-run the wizard anytime with
`tool setup`.

```sh
tool setup                              # choose default source + username
tool install btree                      # uses the configured default source
tool install someuser/someproject       # uses the default source with explicit owner
tool install gitlab:group/project       # GitLab
tool install tangled:owner/project      # Tangled
tool install gitcafe:owner/project      # GitCafe
tool install btree --version v0.2.1
tool install btree --asset linux-x86_64

tool list
tool browse                             # list the public registry
tool browse terminal                    # search names, repos, and descriptions
tool tui                                # browse and manage packages interactively
tool info btree
tool versions btree
tool rollback btree
tool rollback btree v0.2.0
tool remove btree

tool update          # update every installed project
tool update btree    # update one project
```

Bare package names first check the public registry at
`https://raw.githubusercontent.com/Coobyk/registry/main/registry.json`, then use
the configured default source and username. Registry entries pin a reviewed
release tag, which `tool install` and `tool update` use automatically; pass
`--version` to explicitly install another release. Entries also pin a blake3
digest for each platform asset; downloads whose digest does not match the
pinned value are rejected before anything is extracted or installed. Registry
entries can also
declare optional command aliases, so one package can provide multiple command
names. On install, `tool` lists those aliases and asks whether to add them. If both the registry and your
default resolve to different projects, `tool` prompts you to choose. `owner/repo`
uses the default source; prefix another source explicitly, e.g.
`gitlab:group/project`.

`tool update` also checks the registry's `tool` entry and replaces its own
executable when a newer release exists. Automatic updates never downgrade an
installed package; use an explicit `--version` to install an older release.

Registry contributions are made by PR to
[`Coobyk/registry`](https://github.com/Coobyk/registry).

## Agents and skills

`tool agents` keeps a shared GitHub repository of `AGENTS.md` and skill
directories in sync across machines. The repository (default name `agents`)
contains `AGENTS.md`, a `skills/` directory, and a `tool-agents.json` file that
says which local paths each file should be written to.

```sh
tool agents setup        # pick or create the GitHub repo, then seed it from this machine
tool agents sync "message"  # pull remote changes, push local ones, record a changelog line
tool agents status       # show the configured repo and targets
tool agents versions     # list tagged versions
tool agents rollback v2  # restore the local targets to an earlier version
```

`tool agents setup` asks for the repository owner and name (default: your
configured username and `agents`) and offers to create the repository on GitHub
if it does not exist yet. The repository is cloned under `$TOOL_HOME/agents/repo`,
with the repository metadata in `$TOOL_HOME/agents/state.json`. Each sync tags
new local changes (`v1`, `v2`, ...) so older states can be restored with
`tool agents rollback`.

### GitHub API cache

The Worker in [`src/worker.js`](src/worker.js) exposes a cached, read-only
release endpoint at `https://tool.coobyk.com/github/repos/...` and is used by
default for GitHub release metadata. Set `TOOL_GITHUB_API=https://api.github.com`
to bypass it. Set a Worker secret named `GITHUB_TOKEN` for authenticated
upstream requests.

### Sources

| Source | Syntax | Provider |
| --- | --- | --- |
| GitHub | `btree`, `owner/repo`, `github:owner/repo` | GitHub Releases API |
| GitLab | `gitlab:group/project` | GitLab Releases API |
| Tangled | `tangled:owner/project` | Tangled XRPC + tag artifacts |
| GitCafe | `gitcafe:owner/project` | GitCafe Releases API |

Known host URLs such as `https://gitlab.com/group/project`,
`https://tangled.org/owner/project`, or `https://git.cafe/owner/project` are
accepted too. Releases are always resolved live from the selected forge; there
is no registry lag.

### Environment

| Variable | Meaning |
| --- | --- |
| `TOOL_HOME` | Version store root (default `~/.local/share/tool`). |
| `TOOL_BIN_DIR` | Where shims are linked (default `~/.local/bin`). |
| `TOOL_GITHUB_OWNER` | GitHub owner override (defaults to the username in config). |
| `TOOL_REGISTRY_URL` | Override the package registry URL. |
| `TOOL_GITHUB_API` | Override the GitHub API base URL (defaults to `https://tool.coobyk.com/github`; use `https://api.github.com` to bypass the cache). |
| `GITHUB_TOKEN` | Optional token for GitHub private repos and higher API rate limits. |
| `GH_TOKEN` | Fallback for `GITHUB_TOKEN` on GitHub requests. |
| `GITLAB_TOKEN` | Optional token for GitLab private projects. |
| `GITCAFE_TOKEN` | Optional token for GitCafe private projects. |

## Release asset selection

The tool looks for assets whose names contain the OS and architecture:

- Linux: `linux`
- macOS: `macos`, `darwin`, or `osx`
- Windows: `windows` or `win64`
- x86_64: `x86_64`, `x86-64`, `amd64`, or `x64`
- aarch64: `aarch64` or `arm64`

Archives (`.tar.gz`, `.tgz`, `.tar.xz`, `.zip`) are preferred over raw binaries.
If the naming is unusual, pass `--asset <substring>`. If multiple assets tie and
the selector cannot decide, `tool` prints a numbered list and prompts you to
choose one interactively.
## Version store

Each package gets a directory per installed version:

```text
~/.local/share/tool/
  state.json
  packages/
    btree/
      v0.2.1/
        btree
      v0.2.0/
        btree
~/.local/bin/btree -> ~/.local/share/tool/packages/btree/v0.2.1/btree
```

`state.json` records the source, repo, current version, retained versions, and
binary name. Installing a fourth version drops the oldest one. Rollback only
switches the symlink; it does not re-download anything.

## Why no index yet?

The index question is separate from version discovery. A static index is useful
for **discovery and package metadata** (what exists, which asset convention to
use, descriptions). It should not be used to store latest versions, because that
introduces lag when you ship quickly.

The planned model is:

1. Keep a small JSON index repo for the catalogue, validated by CI.
2. Resolve versions directly from the GitHub Releases API at install/update time.
3. Optionally auto-discover repos under a GitHub owner when no index entry is
   present.

Right now, `tool install btree` needs no index at all.

## Current limitations

- Linux/macOS first; Windows support is planned.
- Supported release shapes: `.tar.gz`, `.tgz`, `.tar.xz`, `.tar`, `.zip`, and raw binaries.
- No package-manager adapters yet (pacman, apt, winget, brew).
- Prebuilt assets are installed as-is; source builds are skipped.
