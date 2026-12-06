import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_THEME, LIGHT_COLOR_THEME, LIGHT_MONO_THEME, MONO_THEME,
  colorThemeFor, monoThemeFor, parseThemeRequest, themeForBackground,
} from '../src/lib/theme.js';
import { backgroundFromColorFgbg, isLightColor, parseOsc11 } from '../src/lib/terminal.js';

test('parseThemeRequest defaults to color and reads explicit modes', () => {
  assert.equal(parseThemeRequest([], undefined), 'color');
  assert.equal(parseThemeRequest(['--theme=auto']), 'auto');
  assert.equal(parseThemeRequest(['--theme', 'auto']), 'auto');
  assert.equal(parseThemeRequest(['-t', 'auto']), 'auto');
  assert.equal(parseThemeRequest([], 'auto'), 'auto');
  assert.equal(parseThemeRequest(['--theme=color']), 'color');
  assert.equal(parseThemeRequest(['--theme', 'color']), 'color');
  assert.equal(parseThemeRequest(['-t', 'color']), 'color');
  assert.equal(parseThemeRequest([], 'color'), 'color');
});

test('parseThemeRequest: unknown values fall back to color, argv wins over env', () => {
  assert.equal(parseThemeRequest(['--theme=garbage']), 'color');
  assert.equal(parseThemeRequest([], 'garbage'), 'color');
  assert.equal(parseThemeRequest(['--theme=dark']), 'color');   // removed mode
  assert.equal(parseThemeRequest(['--theme=white']), 'color');  // removed mode
  assert.equal(parseThemeRequest(['--theme=color'], 'auto'), 'color');
  assert.equal(parseThemeRequest(['--theme=auto'], 'color'), 'auto');
});

test('themeForBackground picks the monochrome palette for the terminal', () => {
  assert.equal(themeForBackground('dark'), MONO_THEME);
  assert.equal(themeForBackground('light'), LIGHT_MONO_THEME);
  assert.equal(themeForBackground('light'), monoThemeFor('light'));
  // auto is monochrome, distinct from the color mode's palettes
  assert.notEqual(themeForBackground('dark'), COLOR_THEME);
  assert.notEqual(themeForBackground('light'), LIGHT_COLOR_THEME);
});

test('auto color themes keep the terminal background and use readable text slots', () => {
  for (const bg of ['light', 'dark'] as const) {
    const t = colorThemeFor(bg);
    assert.equal(t.name, 'color'); // never paint over the terminal's own colour
  }
  assert.equal(colorThemeFor('light').fg, 'black');
  assert.equal(colorThemeFor('dark').fg, 'white');
  // semantic slots keep their meaning in both palettes
  assert.equal(colorThemeFor('light').colors.crit, 'red');
  assert.equal(colorThemeFor('dark').colors.crit, 'red');
});

test('parseOsc11 reads 1–4 digit hex components', () => {
  assert.deepEqual(parseOsc11('\x1b]11;rgb:0000/0000/0000\x07'), [0, 0, 0]);
  assert.deepEqual(parseOsc11('\x1b]11;rgb:ffff/ffff/ffff\x1b\\'), [1, 1, 1]);
  const mid = parseOsc11('\x1b]11;rgb:80/80/80');
  assert.ok(mid && Math.abs(mid[0] - 128 / 255) < 1e-9);
  assert.equal(parseOsc11('no colour here'), null);
  assert.equal(parseOsc11('\x1b]11;rgb:zzzz/0000/0000'), null);
});

test('isLightColor separates white from black backgrounds', () => {
  assert.equal(isLightColor([1, 1, 1]), true);
  assert.equal(isLightColor([0, 0, 0]), false);
  assert.equal(isLightColor([0.93, 0.93, 0.93]), true);   // typical light theme
  assert.equal(isLightColor([0.12, 0.12, 0.12]), false);  // typical dark theme
});

test('backgroundFromColorFgbg reads the last field', () => {
  assert.equal(backgroundFromColorFgbg('15;0'), 'dark');
  assert.equal(backgroundFromColorFgbg('0;15'), 'light');
  assert.equal(backgroundFromColorFgbg('7'), 'light');
  assert.equal(backgroundFromColorFgbg('8'), 'dark');
  assert.equal(backgroundFromColorFgbg(undefined), null);
  assert.equal(backgroundFromColorFgbg(''), null);
  assert.equal(backgroundFromColorFgbg('15;99'), null);
});

test('color mode matches the terminal background too', () => {
  assert.equal(colorThemeFor('dark').fg, 'white');
  assert.equal(colorThemeFor('light').fg, 'black');
});
