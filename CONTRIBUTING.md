# Contributing to hivemon

Thanks for your interest in improving hivemon! This guide covers how to set up,
make changes, and get them merged.

## License

hivemon is released under the [MIT License](LICENSE). By contributing, you agree
that your contributions will be licensed under the same terms. All runtime
dependencies (Ink, React, systeminformation) are MIT-licensed as well — please
keep new dependencies compatible with MIT.

## Getting started

Requirements: Node.js 18+ and npm (the same floor the `install.sh` installer
enforces).

```sh
git clone git@github.com:mehfuzh/hivemon.git
cd hivemon
npm install
npm run dev        # run the TUI from source (needs a real terminal ≥ 80×24)
```

## Project layout

- `src/lib/` — pure logic: stats collection (`stats.ts`), formatting
  (`format.ts`), graph rendering (`graph.ts`), tile layout (`layout.ts`).
  Keep logic here testable and free of React/Ink imports.
- `src/components/` — one file per tile, plus the shared `Tile` frame.
- `src/hooks/` — sampling loop and terminal size.
- `src/App.tsx` — `Dashboard` is a pure layout component (no hooks or I/O);
  `App` wires up input and state.
- `tests/` — Node's built-in test runner via tsx, no extra test dependencies.
- `scripts/` — screenshot generation (ANSI → SVG).

## Before you open a pull request

1. **Type-check:** `npm run typecheck` must pass (strict mode, no emit).
2. **Tests:** `npm test` must pass. Notes:
   - Unit tests use `node:test` and `node:assert/strict` — follow the existing
     style in `tests/graph.test.ts` (small focused `test()` blocks, exact
     `assert.equal` on rendered strings, edge cases like clamping and empty
     input).
   - `tests/stats.test.ts` is a smoke test against the real machine; it checks
     ranges and invariants, not exact values. Keep it platform-tolerant.
   - Add tests for any new logic in `src/lib/` or new tile behaviour.
3. **Manual TUI check** (real terminal ≥ 80×24), per the README checklist:
   tiles update ~1/s, `space` pauses/resumes, resize reflows the layout,
   `Tab` + arrows move tiles, `Esc` deselects, `q` quits cleanly.
4. If your change affects the UI, regenerate the screenshot:
   ```sh
   npm run screenshot
   rsvg-convert --zoom=2 -o docs/screenshot.png docs/screenshot.svg   # brew install librsvg
   ```

## Pull request guidelines

- Branch off `main`; keep PRs focused — one feature or fix per PR.
- Write a clear description: what changed, why, and how you tested it
  (include your OS/terminal, since stats collection is platform-specific:
  macOS via `ioreg`, NVIDIA via `nvidia-smi`).
- Match the existing code style: TypeScript strict, ESM (`.js` import
  specifiers), functional components, no new dependencies without discussion.
- Don't commit build output (`dist/`) or `node_modules/`.

## Reporting bugs

Open an issue at https://github.com/mehfuzh/hivemon/issues with:
- OS and version, Node version (`node --version`), terminal emulator and size
- Steps to reproduce, expected vs. actual behaviour
- Which tile(s) are affected, and whether `npm test` passes on your machine

## Releases (maintainers)

Run the **Cut release** workflow — pick **patch**, **minor** or **major**
from the Actions tab, or:

```sh
gh workflow run release.yml -f bump=patch   # or minor / major
```

It computes the next version from `package.json`, bumps `version` there
and in `package-lock.json`, the
`HIVEMON_VERSION` default in `install.sh`, copies it to `docs/install.sh`
(that copy is what `https://hivemon.dev/install.sh` serves; a test fails if
they differ), updates the website's `softwareVersion` and the README
default, runs typecheck + tests, commits, tags `vX.Y.Z` and pushes — then
runs the Homebrew release workflow, which bumps `Formula/hivemon.rb`,
builds and tests it with Homebrew, creates the GitHub release and publishes
the formula to `mehfuzh/homebrew-tap`.

Manual fallback: keep the tag, `package.json` version and `install.sh`
default in sync (the curl installer downloads the tagged tarball), then
push a tag — that triggers the Homebrew release workflow directly:

```sh
git tag -a vX.Y.Z -m "…" && git push origin vX.Y.Z
```
