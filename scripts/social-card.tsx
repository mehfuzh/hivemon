#!/usr/bin/env -S npx tsx
// Social card for OG / Twitter previews — 1200×630 SVG written to
// docs/social-card.svg, then rendered to docs/social-card.png by the
// `social` npm script.
//
// Style mirrors docs/index.html (dark sepia) and the TUI's hive
// marker, so the link preview reads as "the app", not as something
// else.  No JSX — pure template string.
import { readFileSync, writeFileSync } from "node:fs";
import { argv, exit } from "node:process";
import { Resvg } from "@resvg/resvg-js";

const W = 1200;
const H = 630;

// Page palette — kept in sync with --bg / --panel / --text / --dim /
// --honey / --border in docs/index.html so the card blends with the
// site rather than fighting it.
const BG     = "#0a0a0a";
const PANEL  = "#141414";
const BORDER = "#3a3a3a";
const TEXT   = "#ededed";
const DIM    = "#8c8c8c";
const HONEY  = "#f5f5f5";

// Hex hive glyphs — must match HIVE_FULL / HIVE_EMPTY in src/lib/graph.ts.
const FULL  = "\u2B22"; // ⬢
const EMPTY = "\u2B21"; // ⬡

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SANS = "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif";

// 11×4 hex grid; odd rows indented half a cell — a stylised Agents
// tile. The middle cluster lights up in HONEY, like a busy hive.
const COLS = 11;
const ROWS = 4;
const SIZE = 30;             // font-size in px
const ADV  = SIZE * 0.58;    // mono-cell advance
const LH   = SIZE * 0.92 + 4;

const LIT: ReadonlyArray<{ col: number; row: number }> = [
  { col: 5, row: 1 },
  { col: 5, row: 2 },
  { col: 6, row: 2 },
];
const isLit = (c: number, r: number) => LIT.some(l => l.col === c && l.row === r);

const gridW = COLS * ADV;
const hiveTop = (H - ROWS * LH) / 2 - 60;

let hive = "";
for (let r = 0; r < ROWS; r++) {
  const indent = r % 2 === 1 ? ADV / 2 : 0;
  const x = (W - gridW) / 2 + indent;
  const y = hiveTop + r * LH + SIZE;
  let row = "";
  for (let c = 0; c < COLS; c++) {
    const on = isLit(c, r);
    row += `<tspan fill="${on ? HONEY : DIM}">${on ? FULL : EMPTY}</tspan>`;
  }
  hive += `    <text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${SIZE}" font-family="${MONO}" xml:space="preserve">${row}</text>\n`;
}

// Title sits below the hive, tagline below that, URL at the very bottom
// of the panel. The whole panel is inset 40px on every side.
const PANEL_X = 40;
const PANEL_Y = 40;
const PANEL_W = W - 80;
const PANEL_H = H - 80;

const titleY = PANEL_Y + PANEL_H * 0.66;
const tagY   = titleY + 38;
const urlY   = PANEL_Y + PANEL_H - 32;

const svg =
`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" fill="${BG}"/>
  <rect x="${PANEL_X}" y="${PANEL_Y}" width="${PANEL_W}" height="${PANEL_H}" rx="14" fill="${PANEL}" stroke="${BORDER}" stroke-width="1"/>
  <text x="60" y="86" font-family="${MONO}" font-size="22" font-weight="700" fill="${HONEY}"><tspan>${FULL}</tspan><tspan dx="6">hivemon</tspan></text>
  <text x="${W - 60}" y="86" text-anchor="end" font-family="${MONO}" font-size="14" fill="${DIM}">agents &amp; machine \u00B7 one view</text>
${hive}
  <text x="${W / 2}" y="${titleY}" text-anchor="middle" font-family="${MONO}" font-size="68" font-weight="700" fill="${HONEY}" letter-spacing="-1.5">hivemon</text>
  <text x="${W / 2}" y="${tagY}" text-anchor="middle" font-family="${SANS}" font-size="22" fill="${TEXT}">Top-grade observability for coding agents, in your terminal</text>
  <text x="${W / 2}" y="${urlY}" text-anchor="middle" font-family="${MONO}" font-size="18" fill="${DIM}">hivemon.dev</text>
</svg>
`;

const svgPath  = argv[2] ?? "docs/social-card.svg";
const pngPath  = argv[3] ?? svgPath.replace(/\.svg$/, ".png");
writeFileSync(svgPath, svg);

// 2x zoom — sharp on retina link previews.
const png = new Resvg(svg, { fitTo: { mode: "width", value: 2400 } })
  .render()
  .asPng();
writeFileSync(pngPath, png);
console.log(`${svgPath} + ${pngPath} (${png.length} bytes)`);
exit(0);
