import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANSI_COLORS, COLOR_SLOTS, COLOR_THEME, LIGHT_COLOR_THEME, LIGHT_MONO_THEME, MONO_THEME,
  THEME_NAMES, UNICODE_GLYPHS,
  getTheme, isAnsiColor, isHexColor, CLAUDE_ORANGE, CLAUDE_ORANGE_DARK, isThemeName, nextTheme, parseTheme, resolveColor, slotColor, tileColor,
} from '../src/lib/theme.js';

test('getTheme returns the mono palette for auto, color palette for color', () => {
  assert.equal(getTheme('color'), COLOR_THEME);
  assert.equal(getTheme('auto'), MONO_THEME); // auto adapts via monoThemeFor at runtime
});

test('isThemeName accepts auto and color only', () => {
  assert.deepEqual(THEME_NAMES, ['auto', 'color']);
  for (const n of THEME_NAMES) assert.ok(isThemeName(n));
  assert.ok(!isThemeName('white'));
  assert.ok(!isThemeName('dark'));
  assert.ok(!isThemeName(''));
});

test('nextTheme cycles auto → color and wraps', () => {
  assert.equal(nextTheme('auto'), 'color');
  assert.equal(nextTheme('color'), 'auto');
});

test('parseTheme reads --theme=, --theme, -t and HIVEMON_THEME', () => {
  assert.equal(parseTheme(['--theme=color']), COLOR_THEME);
  assert.equal(parseTheme(['--theme', 'auto']), MONO_THEME);
  assert.equal(parseTheme(['-t', 'color']), COLOR_THEME);
  assert.equal(parseTheme([], 'color'), COLOR_THEME);
});

test('parseTheme falls back to color for unknown/missing values', () => {
  assert.equal(parseTheme([], undefined), COLOR_THEME);
  assert.equal(parseTheme(['--theme=garbage']), COLOR_THEME);
  assert.equal(parseTheme(['--theme']), COLOR_THEME);
  assert.equal(parseTheme([], 'garbage'), COLOR_THEME);
});

test('argv wins over the environment', () => {
  assert.equal(parseTheme(['--theme=color'], 'auto'), COLOR_THEME);
});

test('tileColor uses per-tile colours', () => {
  assert.equal(tileColor(COLOR_THEME, 'cpu'), 'green');
  assert.equal(tileColor(LIGHT_COLOR_THEME, 'gpu'), 'magenta');
});

test('resolveColor maps semantic slots to terminal colours', () => {
  assert.equal(resolveColor(COLOR_THEME, 'crit'), 'red');
  assert.equal(resolveColor(LIGHT_COLOR_THEME, 'crit'), 'red');
  assert.equal(resolveColor(COLOR_THEME, undefined), undefined);
});

test('every theme fills every slot with a terminal colour name', () => {
  for (const t of [COLOR_THEME, LIGHT_COLOR_THEME, MONO_THEME, LIGHT_MONO_THEME]) {
    for (const slot of COLOR_SLOTS) {
      const c = slotColor(t, slot);
      // only the brand slots may carry a fixed hex — everything else follows the terminal palette
      if (isHexColor(c)) assert.ok(['brand', 'claude', 'agents'].includes(slot), `${t.name}/${slot} = ${c}`);
      else assert.ok(isAnsiColor(c) && ANSI_COLORS.includes(c), `${t.name}/${slot}`);
    }
    // fg/muted/accent and the tile slots stay in sync with the slot table
    assert.equal(t.fg, t.colors.fg);
    assert.equal(t.muted, t.colors.muted);
    assert.equal(t.accent, t.colors.accent);
    assert.equal(t.tileColors.cpu, t.colors.cpu);
  }
});

test('every theme draws with block glyphs and the hive marker', () => {
  for (const t of [COLOR_THEME, LIGHT_COLOR_THEME, MONO_THEME, LIGHT_MONO_THEME]) {
    assert.equal(t.glyphs, UNICODE_GLYPHS);
    assert.equal(t.marker, '⬢ ');
    assert.equal(t.borderStyle, 'round');
  }
  assert.equal(COLOR_THEME.glyphs.ramp, '▁▂▃▄▅▆▇█');
});

test('light palette uses dark text, dark palette light text', () => {
  assert.equal(COLOR_THEME.fg, 'white');
  assert.equal(LIGHT_COLOR_THEME.fg, 'black');
});

test('mono themes use only black/white/gray slots — no hues', () => {
  const mono = ['black', 'white', 'gray', 'whiteBright'];
  for (const t of [MONO_THEME, LIGHT_MONO_THEME]) {
    assert.equal(t.name, 'auto');
    for (const slot of COLOR_SLOTS) {
      assert.ok(mono.includes(slotColor(t, slot)), `${t.label}/${slot} = ${slotColor(t, slot)}`);
    }
  }
  assert.equal(MONO_THEME.fg, 'white');
  assert.equal(LIGHT_MONO_THEME.fg, 'black');
});

test('claude uses its brand orange in color mode, on dark and light terminals', () => {
  assert.equal(slotColor(COLOR_THEME, 'claude'), CLAUDE_ORANGE);
  assert.equal(tileColor(COLOR_THEME, 'agents'), CLAUDE_ORANGE);
  assert.equal(slotColor(COLOR_THEME, 'brand'), CLAUDE_ORANGE);
  assert.equal(slotColor(LIGHT_COLOR_THEME, 'claude'), CLAUDE_ORANGE_DARK);
});
