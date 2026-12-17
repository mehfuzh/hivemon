class Hivemon < Formula
  desc "Agentic process monitor: tiled system monitor TUI with live AI-agent sessions"
  homepage "https://hivemon.dev"
  url "https://github.com/mehfuzh/hivemon/archive/refs/tags/v0.10.0.tar.gz"
  sha256 "de3e81f882ee36036867d1ae7a3d37fea2f042f8782ad82d4827981db6e06744"
  license "Apache-2.0"

  # Node ships npm; everything else (ink, react, cli-boxes,
  # systeminformation and their transitive deps) is bundled below.
  depends_on "node"

  def install
    # npm ci installs every locked package (dev tools included) exactly as
    # pinned in package-lock.json — reproducible, no network-side drift.
    system "npm", "ci", "--no-fund", "--no-audit"
    system "npm", "run", "build"
    # drop the build-only packages, keep the full runtime dependency tree
    system "npm", "prune", "--omit=dev", "--no-fund", "--no-audit"
    # fail loudly if any runtime dependency is missing from the bundle
    system "node", "-e", <<~JS
      const deps = Object.keys(require("./package.json").dependencies);
      const missing = deps.filter((d) => {
        try { require.resolve(d); return false; } catch { return true; }
      });
      if (missing.length) {
        console.error("missing runtime dependencies: " + missing.join(", "));
        process.exit(1);
      }
    JS
    # keep package.json + node_modules beside dist/: version.ts reads
    # package.json at runtime and the TUI imports its deps from node_modules
    libexec.install Dir["*"]
    chmod 0755, libexec/"dist/index.js"
    bin.install_symlink libexec/"dist/index.js" => "hivemon"
    bin.install_symlink libexec/"dist/index.js" => "hmon"
  end

  # No post_install: Homebrew runs it with HOME set to a throwaway temp
  # folder inside a sandbox that denies the real home, so it cannot edit
  # ~/.zshrc. `hivemon setup` does that from the user's own shell instead.
  def caveats
    <<~EOS
      hivemon discovers running claude/opencode/docent sessions with zero
      configuration. For richer Claude Code telemetry (cost, commits/PRs),
      add the OTLP exports to your shell rc once:

        hivemon setup

      It writes these to ~/.config/hivemon/env.sh (kept current by hivemon
      on upgrades) and adds one line to ~/.zshrc or ~/.bashrc that loads
      it; `hivemon setup --remove` undoes it. Open a new shell afterwards:

        export CLAUDE_CODE_ENABLE_TELEMETRY=1
        export DOCENT_ENABLE_TELEMETRY=1
        export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp
        export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
        export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
        export OTEL_METRIC_EXPORT_INTERVAL=10000

      hivemon listens on loopback OTLP/JSON (port 4318; change it with
      `hivemon setup --port N`). `hmon` is a short alias for `hivemon`.
    EOS
  end

  test do
    # hivemon is a full-screen TUI and needs a real ≥80x24 terminal, which
    # brew test's sandbox doesn't provide (a PTY smoke test hangs there).
    # --version exits before any TTY check and reads package.json at runtime,
    # so this also verifies node_modules/package.json landed beside dist/.
    assert_match version.to_s, shell_output("#{bin}/hivemon --version")
  end
end
