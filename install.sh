#!/usr/bin/env bash
# hivemon installer: fetch a release tarball from GitHub, build, and install `hivemon`.
#   curl -fsSL https://hivemon.dev/install.sh | bash
# Override the release with HIVEMON_VERSION=v0.9.0 (ATOP_VERSION/QTOP_VERSION still work).
# Installs Node.js 18+ and npm with your package manager if missing (asks first;
# HIVEMON_INSTALL_DEPS=yes|no pre-answers).
# Pre-answer the agent-telemetry prompt with HIVEMON_TELEMETRY=yes|no.
set -euo pipefail

REPO="mehfuzh/hivemon"
VERSION="${HIVEMON_VERSION:-${ATOP_VERSION:-${QTOP_VERSION:-v0.9.0}}}"

die() { echo "hivemon install: $*" >&2; exit 1; }

# Is there a terminal to ask? /dev/tty can exist yet fail to open (no
# controlling terminal: CI, docker build), so try opening it.
has_tty() { { : </dev/tty; } 2>/dev/null; }

banner() {
  local y='' c='' d='' r=''
  if [ -t 1 ]; then
    y=$'\033[1;33m'   # pacman yellow
    c=$'\033[1;36m'   # logo cyan
    d=$'\033[2;37m'   # dim dots
    r=$'\033[0m'
  fi
  printf '%s' "$y"
  cat <<'ASCII'
     ⬡ ⬢ ⬡
    ⬢ ⬡ ⬢ ⬡
     ⬡ ⬢ ⬡
ASCII
  printf '%s' "$r"
  printf '  %s·  ·  ·  ·  ·%s  MIND THE HIVE\n' "$d" "$r"
  printf '%s' "$c"
  cat <<'ASCII'
   _     _
  | |__ (_)_   _____ _ __ ___   ___  _ __
  | '_ \| \ \ / / _ \ '_ ` _ \ / _ \| '_ \
  | | | | |\ V /  __/ | | | | | (_) | | | |
  |_| |_|_| \_/ \___|_| |_| |_|\___/|_| |_|
ASCII
  printf '%s' "$r"
  printf '  an agentic process monitor · buzz buzz\n\n'
}

banner

# --- Dependencies: Node.js 18+ and npm -----------------------------------------
# Installed with the system's package manager when missing. Asks first when a
# terminal is available; HIVEMON_INSTALL_DEPS=yes|no pre-answers.

# The package-manager command that installs Node.js and npm, or nothing.
node_install_cmd() {
  if [ "$(uname -s)" = Darwin ]; then
    command -v brew >/dev/null 2>&1 && echo "brew install node"
  elif command -v pacman  >/dev/null 2>&1; then echo "pacman -S --needed --noconfirm nodejs npm"
  elif command -v apt-get >/dev/null 2>&1; then echo "apt-get install -y nodejs npm"
  elif command -v dnf     >/dev/null 2>&1; then echo "dnf install -y nodejs npm"
  elif command -v zypper  >/dev/null 2>&1; then echo "zypper --non-interactive install nodejs npm"
  elif command -v apk     >/dev/null 2>&1; then echo "apk add nodejs npm"
  fi
}

# Run a package-manager command, as root (sudo when needed; never for brew).
as_root() {
  if [ "$1" = brew ] || [ "$(id -u)" -eq 0 ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then sudo "$@"
  else die "need root to run '$*' (no sudo found) — run it as root, then re-run this installer"
  fi
}

install_node() {
  local cmd; cmd="$(node_install_cmd)"
  [ -n "$cmd" ] || die "Node.js 18+ and npm are required — install them from https://nodejs.org, then re-run this installer"

  local answer="${HIVEMON_INSTALL_DEPS:-}"
  if [ -z "$answer" ]; then
    if has_tty; then
      printf 'hivemon needs Node.js 18+ and npm. Install them now with: %s? [Y/n] ' "$cmd"
      read -r answer </dev/tty || answer=n
      answer="${answer:-y}"
    else
      answer=y   # piped with no terminal to ask: go ahead, as the user ran the installer
    fi
  fi
  case "$answer" in
    y|Y|yes|YES|Yes) ;;
    *) die "Node.js 18+ and npm are required — install them with: $cmd" ;;
  esac

  echo "Installing Node.js and npm: $cmd"
  case "$cmd" in
    apt-get*) as_root apt-get update -qq ;;
    pacman*)  as_root pacman -Sy --noconfirm >/dev/null ;;
  esac
  # shellcheck disable=SC2086
  as_root $cmd || die "installing Node.js failed: $cmd"
  hash -r
}

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  install_node
  command -v node >/dev/null 2>&1 || die "node is still not on PATH after installing it — open a new shell and re-run"
  command -v npm  >/dev/null 2>&1 || die "npm is still not on PATH after installing it — open a new shell and re-run"
fi
command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar  >/dev/null 2>&1 || die "tar is required"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node.js 18+ required, found $(node --version) — your distro's Node is too old; install a current one from https://nodejs.org (or with nvm), then re-run"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

url="https://codeload.github.com/$REPO/tar.gz/refs/tags/$VERSION"
echo "Downloading hivemon ${VERSION}…"
curl -fsSL "$url" -o "$tmp/hivemon.tar.gz" || die "download failed: $url (does the tag exist?)"
tar -xzf "$tmp/hivemon.tar.gz" -C "$tmp"

src="$tmp/hivemon-${VERSION#v}"
[ -d "$src" ] || die "unexpected archive layout"
cd "$src"

echo "Installing dependencies…"
npm install --no-fund --no-audit
echo "Building…"
npm run build
chmod +x dist/index.js

# Pack the build and install the tarball, so the files are copied into npm's
# global folder. (`npm link` would point at $tmp, which is deleted on exit.)
echo "Packing…"
tgz="$src/$(npm pack --silent | tail -n 1)"
[ -f "$tgz" ] || die "npm pack did not produce a tarball"

# npm's global folder is root-owned when Node comes from the OS (Arch, Debian,
# Fedora: /usr). Install for this user under ~/.local then, no sudo needed.
# A folder that doesn't exist yet is writable if its nearest existing parent is.
can_write() {
  local d="$1"
  while [ ! -e "$d" ]; do d="$(dirname "$d")"; done
  [ -w "$d" ]
}
global="$(npm prefix -g)"
if can_write "$global/lib" && can_write "$global/bin"; then
  prefix="$global"
  echo "Installing into ${prefix}…"
  npm install -g --no-fund --no-audit "$tgz" || die "npm install -g failed"
else
  prefix="$HOME/.local"
  echo "$global isn't writable — installing for this user into ${prefix}…"
  mkdir -p "$prefix/bin" "$prefix/lib"
  npm install -g --prefix "$prefix" --no-fund --no-audit "$tgz" || die "npm install -g --prefix $prefix failed"
fi

echo "✔ Installed hivemon ${VERSION} — run 'hivemon' (or 'hmon') in a terminal at least 80×24."
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *)
    echo "  Note: $prefix/bin is not on your PATH. Add this to your shell rc:"
    echo "    export PATH=\"$prefix/bin:\$PATH\""
    ;;
esac

# --- Agents tile: opt-in Claude Code telemetry -------------------------------
# hivemon's Agents tile shows live Claude Code sessions when the shell exports
# OTLP pointed at hivemon's loopback receiver. Ask once; append to the shell rc.

telemetry_block() {
  cat <<'BLOCK'

# hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export DOCENT_ENABLE_TELEMETRY=1
export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
export OTEL_METRIC_EXPORT_INTERVAL=10000
BLOCK
}

setup_telemetry() {
  local rc
  case "${SHELL:-}" in
    */zsh)  rc="$HOME/.zshrc" ;;
    */bash) rc="$HOME/.bashrc" ;;
    *)      rc="" ;;
  esac

  if [ -n "$rc" ] && [ -f "$rc" ] && grep -q 'CLAUDE_CODE_ENABLE_TELEMETRY' "$rc"; then
    echo "Agents tile: telemetry already configured in $rc."
    return 0
  fi

  local answer="${HIVEMON_TELEMETRY:-${ATOP_TELEMETRY:-${QTOP_TELEMETRY:-}}}"
  if [ -z "$answer" ]; then
    echo
    echo "hivemon's Agents tile shows live Claude Code sessions (status, tokens, cost)."
    echo "Enable Claude Code telemetry? Adds OTLP exports to your shell rc so"
    echo "'claude' reports to hivemon's local receiver (127.0.0.1:4318, loopback only)."
    if has_tty; then
      printf 'Enable agent telemetry? [y/N] '
      read -r answer </dev/tty || answer=''
    else
      answer=''
    fi
  fi

  case "$answer" in
    y|Y|yes|YES|Yes) ;;
    *)
      echo "Skipped — enable it later; the Agents tile shows the exact exports."
      return 0
      ;;
  esac

  if [ -z "$rc" ]; then
    echo "Couldn't tell your shell from \$SHELL — add this to your shell rc yourself:"
    telemetry_block
    return 0
  fi

  telemetry_block >>"$rc"
  echo "✔ Telemetry exports added to $rc — open a new shell (or: source $rc), then run claude."
}

setup_telemetry
