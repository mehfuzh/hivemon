# hivemon

**hivemon — an agentic process monitor.** A btop-like tiled system monitor for
your terminal that watches your machine *and* your AI agents in one view:
CPU, GPU, memory, network, disk and processes as interlocking hexagon
hives — plus a live **Agents** tile for every `claude`, `opencode`,
`docent` and `antigravity` (`agy`) session on the box, with `copilot`,
`codex`, `gemini` and `cursor-agent` listed from the process table.
Built with TypeScript, Ink, and systeminformation.

**Website:** [hivemon.dev](https://hivemon.dev) · **Install:** `brew install mehfuzh/tap/hivemon`
or, without Homebrew, `curl -fsSL https://hivemon.dev/install.sh | bash`

hivemon (**hive** + **mon**itor) was previously called atop, and qtop
before that; it's one tool, one command: `hivemon`, with `hmon` as a
short alias. The name is unclaimed on npm, GitHub and Homebrew, so the
package, repo, formula and binary all share it — no `-tui` suffix, and no
clash with the distro's Advanced TOP (`atop`) on Linux.

![hivemon screenshot](docs/screenshot.png)

The capture above is a fresh start: the Agents tile (top-left, slot `1`)
prints the exact `export` lines to paste into the shell you run `claude`
from. That snippet *is* the setup —
hivemon listens on loopback OTLP/JSON (`127.0.0.1:4318`), and the moment a
session exports, the snippet is replaced by one row per session: status
glyph, agent, session id, model, state and tokens. No exports? No
problem — hivemon still discovers running agents from
the process table and reads Claude's transcripts and opencode's local
server directly, so state and tokens fill in with zero configuration.

## Hive style
hivemon's style is a **hive**: every monitored unit is a hexagon **node**, packed
into interlocking offset rows and coloured by health — green `⬢` <60%,
amber `⬢` <85%, red `⬢` ≥85%, grey `⬡` idle/unknown. The header rolls the whole
cluster up: `⬢ healthy ⬢ warning ⬢ critical`. The hive style applies in both
display modes (auto, color).

## Tiles
- **CPU** — Datadog-style hive blocks: one hexagon per core in a dense hexmap,
  coloured by load, plus a health legend, busy-core count and per-core
  honeycomb bars (`⬢⬢⬢⬡⬡`) when there's room
- **GPU** — utilization over time: a chart of the last samples (one column
  per second, newest on the right) with avg/peak (macOS via `ioreg`, NVIDIA
  via `nvidia-smi`), VRAM when available
- **Memory** — RAM + swap honeycomb bars
- **Network** — interface hive: one node per interface, lit by traffic; rates for the default iface
- **Disk** — root filesystem honeycomb bar + read/write throughput
- **Agent activity** — the last 7 days as a dense hive: one connected row
  of hexagons per day (today at the bottom), each hexagon a slice of the day
  sized so the row fills the tile, brighter for more tokens, with each day's
  total on the right — when your agents worked, at a glance. Filled from the
  usage history (see [Usage over time](#usage-over-time)), including past
  Claude transcripts; on a short terminal it becomes one row for the week
- **Processes** — instance list, each row with a health hexagon, process name
  and full command line in separate columns, top by CPU; press `f` to filter
  (by command, name, PID or user), `↑`/`↓` to pick a row and `k` to kill it
  (SIGTERM, after a `y/n` confirmation)
- **Agents** — live AI-agent sessions (claude, opencode, docent, antigravity)
  from process discovery, native transcript/server reads, or their
  OpenTelemetry export: one row per session with a status glyph
  (`⬢` working, `⬡` idle, `✓` done, `!` blocked/needs you), model and tokens.
  copilot, codex and cursor-agent rows come from their local session files,
  and gemini and antigravity are listed from the process table with no state
  yet. Every agent's facts live in one table, `src/lib/known-agents.ts`.
  The tile title rolls up the fleet — sessions, how many are blocked, total
  cost and commits/PRs created (`Agents · 2 sessions · 1 blocked · $2.46 ·
  2 commits · 1 PR`). Cost shows only when non-zero; commits/PRs come from
  Claude Code telemetry (`claude_code.commit.count` / `pull_request.count`).
  When an agent becomes blocked, hivemon rings the terminal bell (at most once
  every 3 s), so you hear it while you work in another window. Your terminal's
  bell setting decides the sound; `--no-sound` or `HIVEMON_SOUND=0` turns it off.
  On macOS, `HIVEMON_SOUND=Glass` plays that system sound instead (any name in
  `/System/Library/Sounds`, such as `Ping` or `Submarine`, or a path to a sound
  file). Elsewhere, or if the sound isn't found, it falls back to the bell.
  Model names are compacted to fit (`claude-sonnet-4-5-20250929` →
  `sonnet-4.5`); only genuinely long names get an ellipsis.
     Each known tool gets its own colour in color mode — claude in its brand orange,
     docent cyan, opencode green, antigravity blue (auto/mono collapses them like every slot).
   The rows themselves are the hive: each session's leading hexagon is
   filled in its agent's colour while it's working (`⬢`), amber when
   blocked, hollow grey (`⬡`) when quiet. The Agent activity hive uses the
   same colours: each hexagon in the colour of the agent that used the most
   tokens in it.
  hivemon runs its own loopback OTLP/JSON receiver (port 4318; change it
  with `hivemon setup --port N`, or `HIVEMON_OTLP_PORT` for one run) — no
  external collector needed. hivemon also scans
  local processes every few seconds, so every running `claude` (and
  `docent`/`opencode`) shows up as an idle row even without telemetry;
  tokens fill in once it exports. Helper processes (Claude's browser
  bridge, docent's daemon/workers) are ignored, and a session that exports
  telemetry is shown once, not twice.
  opencode rows go further when opencode runs with `--port N`: hivemon polls
  that server's `GET /session/status`, `/permission` and `/question`
  (override the port with `HIVEMON_OPENCODE_PORT`) so they show ⬢ working,
  and ! blocked while an approval or question waits on you, in real time —
  no telemetry needed. A plain `opencode` serves nothing over TCP, so its
  row stays idle. Auth-gated servers fall back to idle-only rows too.
  opencode has no telemetry switch: it sends its own logs and traces to
  whatever `OTEL_EXPORTER_OTLP_ENDPOINT` is set, including hivemon's receiver
  from the snippet below. Nothing in them is shown, and its row always comes
  from the process scan and status poll.
  claude rows likewise read Claude Code's own files without any telemetry
  setup. Claude writes a per-process file, `~/.claude/sessions/<pid>.json`,
  that names the session and reports whether it is busy, idle or waiting on
  you, so the row shows ! blocked the moment a permission prompt opens. That
  file also points at the exact transcript
  (`~/.claude/projects/…/<session>.jsonl`), which fills in tokens and model.
  Telemetry, when configured, still takes over with its own richer session
  row.
  copilot rows read `~/.copilot/session-state/<id>/events.jsonl`, found
  through the `inuse.<pid>.lock` copilot keeps beside it. They show ! blocked
  while an approval or a plan review waits on you, plus the model and tokens.
  Add this to your
  `~/.zshrc` (or export it in the shell you run `claude` from):
  ```sh
  export CLAUDE_CODE_ENABLE_TELEMETRY=1
  export DOCENT_ENABLE_TELEMETRY=1
  export ANTIGRAVITY_ENABLE_TELEMETRY=1
  export OTEL_METRICS_EXPORTER=otlp OTEL_LOGS_EXPORTER=otlp
  export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
  export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
  export OTEL_METRIC_EXPORT_INTERVAL=10000   # faster metric updates
  export OTEL_LOGS_EXPORT_INTERVAL=1000      # faster event updates
  claude
  ```
  With the vars set, the tile reads **no telemetry data yet** and waits for
  the first agent, like a fresh analytics setup; without them it shows the
  snippet above.
  Antigravity CLI (`agy`) does not emit `antigravity.*` OTLP natively;
  `hivemon setup` installs a `hivemon` hook entry in
  `~/.gemini/config/hooks.json` that runs `hivemon hook antigravity` to
  POST lifecycle `agent_state` events and cumulative transcript token totals
  to the same loopback receiver. `hivemon setup --remove` removes it.
  hivemon's receiver accepts OTLP over `http/protobuf` (the snippet's
  default) or `http/json`. Both reach the same tile. Other agents that
  export OTLP with `session.id` attributes can join in a later release.

Tiles are movable: `Tab` selects a tile (white border, ◆ marker) and the arrow
keys swap it with the neighbouring tile in that direction. The slot sizes stay
fixed, so any tile can live in any slot and the layout still reflows on resize.
The screen is two columns, each sized by the tiles in it. Left: 1 Agents,
4 Agent activity, 6 Processes. Right: 2 CPU, 3 GPU, 5 Disk, 8 Memory,
7 Network. Agents takes only the rows its sessions need (up to about a third
of the column) and scrolls beyond that; CPU grows until every core has its
own bar; GPU, Disk, Memory and Network stay compact, and GPU's usage chart
takes any rows left over.

## What hivemon shows without setup
Every running agent shows up as a row. These also show their state with no
telemetry configured:

| Agent | Without setup |
| --- | --- |
| Claude | state including blocked (reported by Claude), model, tokens, cost |
| Copilot | state including blocked on approvals and plan review (reported), model, tokens |
| opencode | state including blocked on approvals and questions (reported), only when started with `--port` |
| Docent | listed as running. State including blocked once `hivemon setup` turns on its telemetry |
| Codex | state including blocked on escalated commands (inferred from its rollout), model, tokens |
| Cursor | working or idle, from the Grok agent host's log or, on older installs, its chat transcript. Blocked is not shown |
| gemini, antigravity | listed as running, with no state yet |

`hivemon setup` turns on telemetry for Claude Code and Docent.

## Install with Homebrew (macOS / Linux)
The recommended way.
```sh
brew install mehfuzh/tap/hivemon
```
Builds from the tagged release with Homebrew's own Node — nothing else
needed. Installs `hivemon` (and its short alias `hmon`) on your PATH. Upgrade with `brew upgrade hivemon`,
remove with `brew uninstall hivemon`, sanity-check with
`brew test mehfuzh/tap/hivemon`.
For the optional Claude Code telemetry, run `hivemon setup` once after
installing. It writes the exports to `~/.config/hivemon/env.sh` and adds one
line to your `~/.zshrc`/`~/.bashrc` that loads it. zsh uses `$ZDOTDIR` when
set. bash also gets the line in `~/.bash_profile` (or whichever login file
bash reads), since macOS terminals start login shells. Setup removes any older
copies of the same exports from the rc (ones set to other values stay, and
are listed). hivemon keeps `env.sh` up to date itself when you upgrade, so
the rc line never changes. Pick another
receiver port with `hivemon setup --port 5555` (saved to
`~/.config/hivemon/config.json`); override any single variable by exporting
it in your rc; undo it all with `hivemon setup --remove`.
Homebrew can't do this for you: it runs formula install hooks in a sandbox
with a temporary `HOME`, so a formula can't edit your shell rc. The snippet
is also in the caveats, on `brew info hivemon`. No telemetry, no problem — everything else works with
zero configuration.
The formula lives in [`Formula/hivemon.rb`](Formula/hivemon.rb) and is published
through the [mehfuzh/homebrew-tap](https://github.com/mehfuzh/homebrew-tap)
tap. The `hivemon` name is unique — it doesn't clash with the distro's
Advanced TOP (`atop`) or anything else, on any platform.

## Install with the script (no Homebrew)
For machines without Homebrew. Downloads the release source, builds it, and installs
the `hivemon` and `hmon` commands with npm. Works on macOS and Linux (Arch,
Debian/Ubuntu, Fedora, openSUSE, Alpine):
```sh
curl -fsSL https://hivemon.dev/install.sh | bash
```
If Node.js 18+ or npm is missing, it installs them with your package manager
(`pacman`, `apt-get`, `dnf`, `zypper`, `apk`, or Homebrew on macOS), using
`sudo` when you aren't root. It asks first when it can; pre-answer with
`HIVEMON_INSTALL_DEPS=yes` (or `no` to only print the command).

Pick a specific release with `HIVEMON_VERSION` (defaults to `v0.11.1`):
```sh
curl -fsSL https://hivemon.dev/install.sh | HIVEMON_VERSION=v0.2.0 bash
```
The installer also asks whether to enable **agent telemetry** for the Agents
tile — answering `y` runs `hivemon setup` (see above). If you already opted
in, re-running the installer refreshes the setup without asking. Pre-answer it with
`HIVEMON_TELEMETRY=yes` (or `no` to skip the prompt):
```sh
curl -fsSL https://hivemon.dev/install.sh | HIVEMON_TELEMETRY=yes bash
```
It installs into npm's global folder when you can write to it (Homebrew or
nvm Node). When Node comes from your distro (Arch, Debian, Fedora), that
folder is root-owned `/usr`, so it installs for your user into `~/.local`
instead, with no `sudo`, and tells you if `~/.local/bin` isn't on your `PATH`.

Then run `hivemon` (or `hmon`) from any terminal (at least 80×24). To
uninstall: `npm uninstall -g hivemon`, or
`npm uninstall -g --prefix ~/.local hivemon` for a `~/.local` install.

## Install with npm
Requires Node.js 18+:
```sh
npm install -g hivemon
```
Installs the `hivemon` command — the package and the binary share the name —
plus `hmon`, a short alias for it.

## Run from source
```sh
npm install
npm run dev
```

## Modes
Two display modes, both in the hive style: `color` (the default — btop-like
colours with green/amber/red node health, claude in its brand orange) and `auto`
(monochrome black/white/gray matched to your terminal's background). Both draw bars with
block/hex glyphs.

In **auto** mode hivemon asks your terminal for its background colour (OSC 11),
falling back to `COLORFGBG` and then the macOS light/dark appearance, and
draws **monochrome** — only black, white and gray slots, no hues. Dark text
on a light terminal, light text on a dark one; node health is encoded by
intensity (grey healthy → white warning → bright critical on dark terminals).
  Neither mode paints its own background, so your terminal's colour (dark,
  white, sepia, solarized, …) shows through and every text slot stays readable
on it. Pick a mode explicitly at launch to
override:
```sh
hivemon --theme=auto      # or: hivemon --theme auto / hivemon -t auto
HIVEMON_THEME=auto hivemon
hivemon --theme=color     # same as the default
```
Press `t` at runtime to switch modes (color ↔ auto), or `a` to re-detect the
terminal's background and re-sync the monochrome palette to it (switches
back to auto).

All colours are **terminal colour slots**: themes only name the terminal's 16
ANSI colours (`green`, `cyan`, `magenta`, `gray`, …), so your terminal's palette
decides how hivemon looks. The one exception is Claude's brand orange (`#d97757`),
used for claude, the Agents tile and the hivemon name in color mode, so it looks
the same in every terminal. The drawing code asks for a
semantic slot (`ok`, `warn`, `crit`, `rx`, `tx`, `brand`, or a tile name) and
`src/lib/theme.ts` maps it to a colour.

(The pre-rename `ATOP_*` and `QTOP_*` environment variables —
`ATOP_THEME`/`QTOP_THEME`, `ATOP_OTLP_PORT`/`QTOP_OTLP_PORT` and
`ATOP_OPENCODE_PORT`/`QTOP_OPENCODE_PORT` — still work as fallbacks.)

## Keys
- `q` / `Ctrl+C` — quit
- `Esc` — deselect the selected tile (never quits)
- `space` — pause/resume sampling
- `t` — switch mode (auto ↔ color)
- `a` — re-sync the monochrome palette to the terminal's background
- `Tab` / `Shift+Tab` — select next/previous tile
- `Ctrl+1`…`Ctrl+8` (plain `1`…`8` also works) — turn the tile in that slot
  off/on; slot numbers are shown in the tile titles (`1·Agents …`). A hidden
  tile disappears entirely and its neighbours take over the space — e.g.
  hiding `5` (Disk) gives its rows to the other tiles in that column; press the number
  again to bring it back to its old slot. `f` turns the Processes tile back
  on automatically
- `←` `↑` `↓` `→` — move the selected tile (swaps with its neighbour);
  with the Processes or Agents tile selected, `↑`/`↓` (and `PgUp`/`PgDn`)
  scroll its list instead
- `f` — filter processes (matches command line, name, PID or user; Enter keeps the filter,
  Esc clears it); `↑`/`↓` navigate the filtered list even while typing, and
  the pick stays on the same process as the list re-sorts
- `k` — kill the highlighted process (sends SIGTERM after `y/n` confirmation);
  the picked row is shown inverted with a `❯` marker
- `u` — open the Usage view (below); `u` / `Esc` goes back

## Usage over time
While it runs, hivemon keeps a small local history in SQLite, so you can see
usage over days, not just this second. Press `u` for the Usage view:

- **Tokens over time** — a bar chart for the last 24 hours (hourly), 7 days
  or 30 days (daily); switch with `1` `2` `3` or `←` `→`
- **By agent** — tokens, time spent working and session count per tool
- **By model** — tokens and sessions per model (cost columns appear when
  agents report cost; rows from agents that report none, such as docent,
  show `—`)
- **Machine** — average CPU and memory load over the same buckets, plus
  token totals for today, 7 days, 30 days and all time

Claude usage comes from Claude Code's transcripts (`~/.claude/projects`),
using their own timestamps: on first run hivemon imports the transcripts
already on disk in the background (a few seconds for ~1 GB), then picks up
new and changed ones every 5 minutes, so the Agent activity tile and this view
show past days right away. Re-reading a transcript never double counts.
Telemetry sessions are recorded as they report.

The history stays on your machine at `~/.local/share/hivemon/usage.db`
(`$XDG_DATA_HOME/hivemon/usage.db` when set). `HIVEMON_DB=/path/to/file.db`
moves it; `HIVEMON_HISTORY=0` turns recording off. Rows older than 180 days are
pruned. It uses Node's built-in `node:sqlite` (Node 22.5+); on older Node the
Usage view says history is off and everything else works as before.

## Build
```sh
npm run build
npm start
```

## Launch as `hivemon`
Install the `bin` entries globally so you can type `hivemon` (or `hmon`) in any terminal:
```sh
npm run build
chmod +x dist/index.js
npm link
```
Then run `hivemon` from anywhere (needs a real terminal at least 80×24). The
link points at this folder's `dist/`, so after changing the source just
re-run `npm run build` — no relink needed. To remove the global command:
```sh
npm unlink -g hivemon
```

## Test
Automated tests (Node's built-in test runner via tsx — no extra dependencies):
```sh
npm test
```
- `tests/format.test.ts` / `tests/graph.test.ts` — unit tests for formatting and graph rendering
- `tests/hive.test.ts` — unit tests for the interlocking hive layout
- `tests/layout.test.ts` — unit tests for tile moving/selection
- `tests/stats.test.ts` — smoke test that collects real stats from this machine and checks they're sane

Type-check without emitting:
```sh
npm run typecheck
```

Manual test of the TUI (needs a real terminal at least 80×24):
1. `npm start` (built) or `npm run dev` (source)
2. Check each tile updates ~once per second; sparklines grow over time
3. Generate load (e.g. a download or `yes > /dev/null`) and watch CPU/network/process tiles react
4. `space` pauses sampling (header shows ⏸ PAUSED), `space` again resumes
5. Resize the terminal — layout should reflow; below 80×24 a warning is shown
6. `Tab` cycles the selected tile (white border); arrow keys swap it with its
   neighbour; moving back restores the original arrangement
7. `Esc` deselects the tile; `q` quits cleanly

## Screenshot
  The README image (`docs/screenshot.png`) is generated from real system
  metrics: the actual tiles are rendered off-screen (with a couple of
  representative agent sessions in the Agents tile) and the ANSI frame is
  converted to an image — in the sepia auto-mode look, the same warm
  monochrome the Pages site wears:
```sh
npm run screenshot                                   # writes docs/screenshot.svg
rsvg-convert --zoom=2 -o docs/screenshot.png docs/screenshot.svg   # brew install librsvg
```

## Release
Tagged releases live at https://github.com/mehfuzh/hivemon/releases.
To cut a new one: bump `version` in `package.json`, update `HIVEMON_VERSION`'s
default in `install.sh`, commit, then push the tag:

```sh
git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z
```

CI takes it from there (`.github/workflows/homebrew.yml`, macOS runner):
it checks the tag matches `package.json`, bumps `Formula/hivemon.rb`'s `url`
and `sha256` to the tag tarball, **builds the formula with Homebrew**
(`brew install --build-from-source` + `brew test`, all runtime deps
bundled), commits the bumped formula back to `main`, and creates the
GitHub release. It also pushes the formula to
[mehfuzh/homebrew-tap](https://github.com/mehfuzh/homebrew-tap) so
`brew upgrade hivemon` picks it up — that step needs the repo secret
`HOMEBREW_TAP_TOKEN` (a fine-grained PAT with Contents read/write on the
tap repo); without it the workflow warns and skips the tap push. The old
`atop`/`qtop` formulas and the `Aliases/atop` alias are removed from the
tap on publish. Ordinary pushes and PRs run typecheck + tests + build on macOS
and Linux via `.github/workflows/ci.yml`.

The npm package is published separately: `npm publish` (publishes
`hivemon`; runs the build via `prepack`; needs `npm login` once). Once a
release includes `--version`, the formula's PTY smoke test can shrink to
`assert_match version.to_s, shell_output("#{bin}/hivemon --version")`.

## Contributing
Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for setup,
testing expectations, and pull request guidelines.

## License
[Apache-2.0](LICENSE) © mehfuzh
