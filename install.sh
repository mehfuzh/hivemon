#!/usr/bin/env bash
# hivemon installer: fetch a release tarball from GitHub, build, and link `hivemon`.
#   curl -fsSL https://raw.githubusercontent.com/mehfuzh/hivemon/main/install.sh | bash
# Override the release with HIVEMON_VERSION=v0.6.0 (ATOP_VERSION/QTOP_VERSION still work).
# Pre-answer the agent-telemetry prompt with HIVEMON_TELEMETRY=yes|no.
set -euo pipefail

REPO="mehfuzh/hivemon"
VERSION="${HIVEMON_VERSION:-${ATOP_VERSION:-${QTOP_VERSION:-v0.6.0}}}"

die() { echo "hivemon install: $*" >&2; exit 1; }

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

command -v node >/dev/null 2>&1 || die "Node.js 18+ is required (https://nodejs.org or: brew install node)"
command -v npm  >/dev/null 2>&1 || die "npm is required (ships with Node.js)"
command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar  >/dev/null 2>&1 || die "tar is required"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node.js 18+ required (found $(node --version))"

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

echo "Linking hivemon globally…"
if ! npm link 2>/dev/null; then
  die "npm link failed (permissions?). Try: sudo bash install.sh, or run 'npm start' inside $src"
fi

echo "✔ Installed hivemon ${VERSION} — run 'hivemon' (or 'hmon') in a terminal at least 80×24."

# --- Agents tile: opt-in Claude Code telemetry -------------------------------
# hivemon's Agents tile shows live Claude Code sessions when the shell exports
# OTLP pointed at hivemon's loopback receiver. Ask once; append to the shell rc.

telemetry_block() {
  cat <<'BLOCK'

# hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver
export CLAUDE_CODE_ENABLE_TELEMETRY=1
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
    if [ -r /dev/tty ]; then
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
