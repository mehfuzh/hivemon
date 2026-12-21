import type { TileId } from './layout.js';

/** Character set used to draw bars and waves. */
export interface Glyphs {
  /** eight-level ramp, low → high */
  ramp: string;
  /** solid "full" cell */
  full: string;
  /** empty cell */
  empty: string;
  /** back-wall shading, far → near */
  wall: [string, string];
}

/** Box-drawing/block glyphs used by the colour theme. */
export const UNICODE_GLYPHS: Glyphs = {
  ramp: '▁▂▃▄▅▆▇█',
  full: '█',
  empty: '░',
  wall: ['░', '▒'],
};

/** The two display modes; the hive style is shared by both. */
export type ThemeName = 'auto' | 'color';

/**
 * The terminal's 16 named colour slots (ANSI 0–7 and their bright variants).
 * Themes name these slots instead of hard-coded hex/rgb values, so the
 * terminal's own palette decides what "green" or "cyan" actually looks like.
 * `gray` is chalk's alias for `blackBright`.
 */
export type AnsiColor =
  | 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white'
  | 'gray' | 'redBright' | 'greenBright' | 'yellowBright'
  | 'blueBright' | 'magentaBright' | 'cyanBright' | 'whiteBright';

/** Every terminal colour name a theme may use, as a runtime list. */
export const ANSI_COLORS: AnsiColor[] = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'gray', 'redBright', 'greenBright', 'yellowBright',
  'blueBright', 'magentaBright', 'cyanBright', 'whiteBright',
];

export function isAnsiColor(value: string): value is AnsiColor {
  return (ANSI_COLORS as string[]).includes(value);
}

/** A fixed truecolor value, `#rrggbb`. */
export type HexColor = `#${string}`;

/**
 * What a theme slot may hold: a terminal colour name, or — only for brand
 * colours that must look the same in every terminal — a fixed hex value.
 */
export type ThemeColor = AnsiColor | HexColor;

export function isHexColor(value: string): value is HexColor {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * Claude's brand orange. A terminal's magenta can be pink, purple or lavender,
 * so the claude slots use the brand colour itself instead of an ANSI slot.
 * The darker tone keeps it readable on light terminals.
 */
export const CLAUDE_ORANGE: HexColor = '#d97757';
export const CLAUDE_ORANGE_DARK: HexColor = '#c15f3c';

/** Semantic colour slots — what a colour *means*, never which one it is. */
export type ColorSlot =
  /** normal text */
  | 'fg'
  /** secondary text: hints, units, unavailable data */
  | 'muted'
  /** selected tile / emphasis */
  | 'accent'
  /** load below the warning threshold */
  | 'ok'
  /** load approaching saturation, and the paused indicator */
  | 'warn'
  /** load at/over the saturation threshold */
  | 'crit'
  /** inbound traffic: network download, disk read */
  | 'rx'
  /** outbound traffic: network upload, disk write */
  | 'tx'
  /** the hivemon name in the header */
  | 'brand'
  /** per-agent-kind slots: every known tool gets its own colour */
  | 'claude' | 'docent' | 'opencode' | 'antigravity'
  /** per-tile slots */
  | TileId;

export const COLOR_SLOTS: ColorSlot[] = [
  'fg', 'muted', 'accent', 'ok', 'warn', 'crit', 'rx', 'tx', 'brand',
  'claude', 'docent', 'opencode', 'antigravity',
  'cpu', 'gpu', 'mem', 'net', 'disk', 'proc', 'agents', 'activity',
];

export interface Theme {
  name: ThemeName;
  label: string;
  /** terminal colour name (or brand hex) behind every semantic slot */
  colors: Record<ColorSlot, ThemeColor>;
  /** main foreground colour */
  fg: ThemeColor;
  /** dimmed text colour */
  muted: ThemeColor;
  /** colour of the selected tile */
  accent: ThemeColor;
  /** per-tile colours */
  tileColors: Record<TileId, ThemeColor>;
  /** border style for the tiles */
  borderStyle: 'single' | 'round' | 'bold' | 'double' | 'classic' | 'arrow';
  glyphs: Glyphs;
  /** marker drawn in front of the selected tile title */
  marker: string;
}

/** Fill a theme's slots, keeping fg/muted/accent and the tile slots in sync. */
function withSlots(
  theme: Omit<Theme, 'colors' | 'fg' | 'muted' | 'accent' | 'tileColors'>,
  colors: Record<ColorSlot, ThemeColor>
): Theme {
  return {
    ...theme,
    colors,
    fg: colors.fg,
    muted: colors.muted,
    accent: colors.accent,
    tileColors: {
      cpu: colors.cpu,
      gpu: colors.gpu,
      mem: colors.mem,
      net: colors.net,
      disk: colors.disk,
      proc: colors.proc,
      agents: colors.agents,
      activity: colors.activity,
    },
  };
}

/** btop-like colours with block glyphs, all from terminal slots — the default mode. */
export const COLOR_THEME: Theme = withSlots(
  {
    name: 'color',
    label: 'color',
    borderStyle: 'round',
    glyphs: UNICODE_GLYPHS,
    marker: '⬢ ',
  },
  {
    fg: 'white',
    muted: 'gray',
    accent: 'white',
    ok: 'green',
    warn: 'yellow',
    crit: 'red',
    rx: 'cyan',
    tx: 'magenta',
    brand: CLAUDE_ORANGE,
    claude: CLAUDE_ORANGE,
    docent: 'cyanBright',
    opencode: 'greenBright',
    antigravity: 'blueBright',
    cpu: 'green',
    gpu: 'magenta',
    mem: 'yellow',
    net: 'blue',
    disk: 'red',
    proc: 'cyan',
    agents: CLAUDE_ORANGE,
    activity: 'greenBright',
  }
);

  /**
   * Color mode for light terminals (white, sepia, solarized-light, …): the same
   * semantic slots as COLOR_THEME but with dark text slots, so every colour
   * stays readable on a light background. No `bg` is painted — the terminal's
   * own background colour shows through.
   */
export const LIGHT_COLOR_THEME: Theme = withSlots(
  {
    name: 'color',
    label: 'color',
    borderStyle: 'round',
    glyphs: UNICODE_GLYPHS,
    marker: '⬢ ',
  },
  {
    fg: 'black',
    muted: 'gray',
    accent: 'black',
    ok: 'green',
    warn: 'yellow',
    crit: 'red',
    rx: 'cyan',
    tx: 'magenta',
    brand: CLAUDE_ORANGE_DARK,
    claude: CLAUDE_ORANGE_DARK,
    docent: 'cyan',
    opencode: 'green',
    antigravity: 'blue',
    cpu: 'green',
    gpu: 'magenta',
    mem: 'yellow',
    net: 'blue',
    disk: 'red',
    proc: 'cyan',
    agents: CLAUDE_ORANGE_DARK,
    activity: 'green',
  }
);

/** The color theme whose text slots suit the terminal's background. */
export function colorThemeFor(bg: 'light' | 'dark'): Theme {
  return bg === 'light' ? LIGHT_COLOR_THEME : COLOR_THEME;
}

  /**
   * Auto mode for dark terminals: monochrome ("sepia") — only the terminal's
   * black/white/gray slots, no hues. Health is encoded by intensity instead of
   * colour: grey = healthy, white = warning, bright white = critical. No `bg`
   * is painted, so the terminal's own tint (sepia, solarized, …) shows through.
   */
export const MONO_THEME: Theme = withSlots(
  {
    name: 'auto',
    label: 'auto',
    borderStyle: 'round',
    glyphs: UNICODE_GLYPHS,
    marker: '⬢ ',
  },
  {
    fg: 'white',
    muted: 'gray',
    accent: 'whiteBright',
    ok: 'gray',
    warn: 'white',
    crit: 'whiteBright',
    rx: 'white',
    tx: 'gray',
    brand: 'white',
    claude: 'white',
    docent: 'white',
    opencode: 'white',
    antigravity: 'white',
    cpu: 'white',
    gpu: 'white',
    mem: 'white',
    net: 'white',
    disk: 'white',
    proc: 'white',
    agents: 'white',
    activity: 'white',
  }
);

  /**
   * Auto mode for light terminals (white, sepia, solarized-light, …): the same
   * monochrome slots flipped to dark text — black/gray only, still no hues and
   * no painted background.
   */
export const LIGHT_MONO_THEME: Theme = withSlots(
  {
    name: 'auto',
    label: 'auto',
    borderStyle: 'round',
    glyphs: UNICODE_GLYPHS,
    marker: '⬢ ',
  },
  {
    fg: 'black',
    muted: 'gray',
    accent: 'black',
    ok: 'gray',
    warn: 'black',
    crit: 'black',
    rx: 'black',
    tx: 'gray',
    brand: 'black',
    claude: 'black',
    docent: 'black',
    opencode: 'black',
    antigravity: 'black',
    cpu: 'black',
    gpu: 'black',
    mem: 'black',
    net: 'black',
    disk: 'black',
    proc: 'black',
    agents: 'black',
    activity: 'black',
  }
);

/** The monochrome theme whose text slots suit the terminal's background. */
export function monoThemeFor(bg: 'light' | 'dark'): Theme {
  return bg === 'light' ? LIGHT_MONO_THEME : MONO_THEME;
}

/** Every mode, in cycle order. */
export const THEME_NAMES: ThemeName[] = ['auto', 'color'];

export function isThemeName(value: string): value is ThemeName {
  return (THEME_NAMES as string[]).includes(value);
}

/**
 * The base theme for a mode. `auto` starts from the dark monochrome palette;
 * at runtime it is adapted to the terminal's background via monoThemeFor.
 */
export function getTheme(name: ThemeName): Theme {
  return name === 'auto' ? MONO_THEME : COLOR_THEME;
}

/** The theme after `name` in the cycle (used by the `t` key). */
export function nextTheme(name: ThemeName): ThemeName {
  const i = THEME_NAMES.indexOf(name);
  return THEME_NAMES[(i + 1) % THEME_NAMES.length];
}

/** A theme choice from the command line / environment. */
export type ThemeRequest = ThemeName;

/**
 * Like parseTheme, but returns the requested *mode*: `color` (the default) or
 * `auto`; either palette is then matched to the terminal's background.
 * Unknown values fall back to color; argv wins over the environment.
 */
export function parseThemeRequest(argv: string[] = [], env?: string): ThemeRequest {
  const asRequest = (value: string | undefined): ThemeRequest | null => {
    if (value === 'auto') return 'auto';
    if (value && isThemeName(value)) return value;
    return null;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--theme' || arg === '-t') {
      const request = asRequest(argv[i + 1]);
      if (request) return request;
      i++;
    } else if (arg.startsWith('--theme=')) {
      const request = asRequest(arg.slice('--theme='.length));
      if (request) return request;
    }
  }
  return asRequest(env) ?? 'color';
}

  /**
   * Auto mode: monochrome (black/white/gray only) with text slots matched to
   * the terminal's background — no hues and no painted background, so
   * sepia/white/dark terminals keep their own colour and hivemon's text stays
   * readable on it.
   */
export function themeForBackground(bg: 'light' | 'dark'): Theme {
  return monoThemeFor(bg);
}

/**
 * Resolve the theme from the command line and the environment.
 * Accepts `--theme=name`, `--theme name`, `-t name` and `HIVEMON_THEME`.
 * Defaults to the color mode; the hive style applies in every mode.
 */
export function parseTheme(argv: string[] = [], env?: string): Theme {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--theme' || arg === '-t') {
      const value = argv[i + 1];
      if (value && isThemeName(value)) return getTheme(value);
      i++;
    } else if (arg.startsWith('--theme=')) {
      const value = arg.slice('--theme='.length);
      if (isThemeName(value)) return getTheme(value);
    }
  }
  if (env && isThemeName(env)) return getTheme(env);
  return COLOR_THEME;
}

/** The terminal colour name behind a slot, ignoring the mono collapse. */
export function slotColor(theme: Theme, slot: ColorSlot): ThemeColor {
  return theme.colors[slot] ?? theme.colors.fg;
}

/** Colour of a tile in this theme. */
export function tileColor(theme: Theme, id: TileId): ThemeColor {
  return slotColor(theme, id);
}

/** Map a semantic slot (ok/warn/crit/rx/tx/…) onto a terminal colour. */
export function resolveColor(theme: Theme, slot?: ColorSlot): ThemeColor | undefined {
  if (!slot) return undefined;
  return slotColor(theme, slot);
}
