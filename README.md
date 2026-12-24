# tool

A small, imperative CLI for installing and updating your own GitHub-release
programs. Written in [Blood](https://github.com/anomalyco/blood).

`tool` is designed to grow into a cross-platform butler for package managers,
but this first cut deliberately only manages GitHub releases. The native
package-manager layer comes later.

## What it does

- Installs a project from its latest GitHub release, or a pinned tag.
- `tool update` checks every installed project and updates it.
- Keeps the last three installed versions and can roll back to any of them.
- Stores files under `~/.local/share/tool/packages/<name>/<version>/` and links
  the active binary into `~/.local/bin`.
- Queries GitHub Releases live on every install/update, so a release is
  available immediately without waiting for an index to rebuild.
- Pure Blood: HTTP/TLS, archive decoding, and file writes use Blood's own
  libraries and standard services. No external `curl`, `tar`, or `unzip`.

## Build

Requires Blood `0.0.20`.

```sh
blood check
blood test
blood build -o tool
install -Dm755 tool ~/.local/bin/tool
```

## Usage

```sh
export TOOL_GITHUB_OWNER=Coobyk   # lets you use bare repo names

tool install Coobyk/btree
tool install btree --version v0.2.1
tool install Coobyk/btree --asset linux-x86_64

tool list
tool info btree
tool versions btree
tool rollback btree
tool rollback btree v0.2.0
tool remove btree

tool update          # update every installed project
tool update btree    # update one project
```

### Environment

| Variable | Meaning |
| --- | --- |
| `TOOL_HOME` | Version store root (default `~/.local/share/tool`). |
| `TOOL_BIN_DIR` | Where shims are linked (default `~/.local/bin`). |
| `TOOL_GITHUB_OWNER` | Default owner for bare repo names. |
| `GITHUB_TOKEN` | Optional token for private repos and API rate limits. |

## Release asset selection

The tool looks for assets whose names contain the OS and architecture:

- Linux: `linux`
- macOS: `macos`, `darwin`, or `osx`
- Windows: `windows` or `win64`
- x86_64: `x86_64`, `x86-64`, `amd64`, or `x64`
- aarch64: `aarch64` or `arm64`

Archives (`.tar.gz`, `.tgz`, `.tar.xz`, `.zip`) are preferred over raw binaries.
If the naming is unusual, pass `--asset <substring>`.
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

`state.json` records the repo, current version, retained versions, and binary
name. Installing a fourth version drops the oldest one. Rollback only switches
the symlink; it does not re-download anything.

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

Right now, `tool install owner/repo` needs no index at all.

## Current limitations

- Linux/macOS first; Windows support is planned.
- Supported release shapes: `.tar.gz`, `.tgz`, `.tar.xz`, `.tar`, `.zip`, and raw binaries.
- No package-manager adapters yet (pacman, apt, winget, brew).
- Prebuilt assets are installed as-is; source builds are skipped.
