#!/bin/sh
set -eu

repo="Coobyk/tool"
version="${TOOL_VERSION:-latest}"
bin_dir="${TOOL_BIN_DIR:-$HOME/.local/bin}"

say() { printf '%s\n' "$*"; }
fail() { printf 'tool installer: %s\n' "$*" >&2; exit 1; }

if [ -z "${HOME:-}" ]; then
  fail "HOME is not set"
fi

os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m)"
case "$os:$arch" in
  linux:x86_64|linux:amd64) target="linux-x86_64" ;;
  *) fail "unsupported platform $os/$arch (a Linux x86_64 release is currently available)" ;;
esac

asset="tool-$target.tar.gz"
if [ "$version" = "latest" ]; then
  base="https://github.com/$repo/releases/latest/download"
else
  base="https://github.com/$repo/releases/download/$version"
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/tool-install.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading $asset..."
curl -fsSL "$base/$asset" -o "$tmp/$asset" || fail "download failed"
curl -fsSL "$base/$asset.sha256" -o "$tmp/$asset.sha256" 2>/dev/null || true

if [ -s "$tmp/$asset.sha256" ]; then
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$tmp" && sha256sum -c "$asset.sha256") || fail "checksum verification failed"
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$tmp" && shasum -a 256 -c "$asset.sha256") || fail "checksum verification failed"
  fi
fi

tar -xzf "$tmp/$asset" -C "$tmp"
mkdir -p "$bin_dir"
install -m755 "$tmp/tool-$target/tool" "$bin_dir/tool"

say "Installed tool to $bin_dir/tool"
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *)
    say "Add $bin_dir to your PATH:"
    say "  export PATH=\"$bin_dir:\$PATH\""
    ;;
esac
say "Run 'tool --help' to get started."
