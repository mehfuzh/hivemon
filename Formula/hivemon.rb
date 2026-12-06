class Hivemon < Formula
  desc "Hivemon — an agentic process monitor: tiled system monitor TUI with live AI-agent sessions"
  homepage "https://github.com/mehfuzh/hivemon"
  url "https://github.com/mehfuzh/hivemon/archive/refs/tags/v0.5.0.tar.gz"
  sha256 "4f6a827eb6d2c29d1437a04ce12dc2829d5aca3df55398dc99a0ded23a9afc7f"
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

    # Append the Claude Code OTLP telemetry exports to the user's shell rc so
    # `claude` reports to hivemon's loopback receiver. Skips when already
    # configured, or when the user opts out with HIVEMON_SETUP_TELEMETRY=no.
    def post_install
      return if %w[no No NO false FALSE 0].include?(ENV["HIVEMON_SETUP_TELEMETRY"])

      shell = ENV.fetch("SHELL", ENV["shell"].to_s)
      rc = case shell
      when %r{/zsh\b} then "#{Dir.home}/.zshrc"
      when %r{/bash\b} then "#{Dir.home}/.bashrc"
      else nil
      end

      block = <<~EXPORTS

        # hivemon agents tile — Claude Code OTLP telemetry → hivemon receiver
        export CLAUDE_CODE_ENABLE_TELEMETRY=1
        export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp
        export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
        export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
        export OTEL_METRIC_EXPORT_INTERVAL=10000
      EXPORTS

      if rc.nil?
        ohai "Add these exports to the shell you run claude from:#{block}"
        return
      end
      if File.exist?(rc) && File.read(rc).include?("CLAUDE_CODE_ENABLE_TELEMETRY")
        ohai "Agents tile: telemetry already configured in #{rc}."
        return
      end

      File.open(rc, "a") { |f| f.write(block) }
      ohai "✔ Telemetry exports added to #{rc} — open a new shell, then run claude."
    rescue SystemCallError => e
      opoo "Couldn't write your shell rc (#{e.message}); add the exports by hand:"
      puts block
    end

    def caveats
      <<~EOS
        hivemon discovers running claude/opencode/docent sessions with zero
        configuration. For richer Claude Code telemetry (cost, commits/PRs),
        `brew install` appends these exports to your shell rc (~/.zshrc /
        ~/.bashrc) automatically; skip that with HIVEMON_SETUP_TELEMETRY=no.

          export CLAUDE_CODE_ENABLE_TELEMETRY=1
          export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp
          export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
          export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
          export OTEL_METRIC_EXPORT_INTERVAL=10000

        hivemon listens on loopback OTLP/JSON (port 4318, override with
        HIVEMON_OTLP_PORT). The Agents tile shows the same snippet until
        it is configured.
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
