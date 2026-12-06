import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// GitHub Pages serves docs/ at https://hivemon.dev, so the documented
// `curl -fsSL https://hivemon.dev/install.sh | bash` reads docs/install.sh.
// The root install.sh stays for the old raw.githubusercontent.com URL.
test('docs/install.sh (served at hivemon.dev) matches install.sh', () => {
  assert.equal(
    readFileSync('docs/install.sh', 'utf8'),
    readFileSync('install.sh', 'utf8'),
    'run: cp install.sh docs/install.sh',
  );
});

test('docs/CNAME points GitHub Pages at hivemon.dev', () => {
  assert.equal(readFileSync('docs/CNAME', 'utf8').trim(), 'hivemon.dev');
});
