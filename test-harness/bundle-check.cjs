/* The full-tree bundle gate: esbuild the plugin from src/main.ts to a temp
 * file (never to main.js — building the shipped artifact is the user's job),
 * proving every import resolves and the tree still compiles. Then read the
 * shipped stylesheets and assert what must ship: styles.css carries no A2UI
 * rules (WP E6), the A2UI classes ship from the plugin-root a2ui-*.css
 * files, and the a2ui CSS inlines into the bundle (the directory installer
 * downloads only main.js, manifest.json and styles.css). Run: node
 * test-harness/bundle-check.cjs */
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { builtinModules } = require('node:module');

const root = path.join(__dirname, '..');
const tmp = path.join(os.tmpdir(), 'a2ui-check');

esbuild.buildSync({
  entryPoints: [path.join(root, 'src', 'main.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2021',
  // Mirrors esbuild.config.mjs: node built-ins stay external for the runtime
  // (secrets.ts reaches Electron/fs on desktop and gates on isAvailable()).
  external: ['obsidian', 'electron', ...builtinModules],
  // Mirrors esbuild.config.mjs: the a2ui-*.css files inline as strings.
  loader: { '.css': 'text' },
  outfile: path.join(tmp, 'main-check.js'),
  logLevel: 'warning',
});

const css = (file) => {
  const out = path.join(tmp, file.replace(/[^a-z0-9]/gi, '-') + '-min2.css');
  esbuild.buildSync({ entryPoints: [path.join(root, file)], outfile: out, logLevel: 'warning' });
  return fs.readFileSync(out, 'utf8');
};

const styles = css('styles.css');
const a2ui = ['a2ui-core.css', 'a2ui-controls.css', 'a2ui-table.css', 'a2ui-layout.css', 'a2ui-chart.css', 'a2ui-map.css', 'a2ui-timeline.css'].map(css).join('\n');

assert.ok(!/va2/.test(styles), 'no va2 class survives');
assert.ok(!/a2ui/i.test(styles), 'no a2ui rule survives in styles.css (WP E6)');
assert.ok(a2ui.includes('a2ui-surface'), 'the surface class ships in the a2ui files');
assert.ok(a2ui.includes('a2ui-series-11'), 'the series ramp ships to 11 in the a2ui files');
assert.ok(a2ui.includes('#dfff4f'), 'the brand token ships in the a2ui files');
assert.ok(a2ui.includes('a2ui-button'), 'the control layer ships in the a2ui files');
assert.ok(a2ui.includes('a2ui-map-frame'), 'the map frame ships in the a2ui files');
assert.ok(a2ui.includes('leaflet-pane'), 'the Leaflet base ships with the map');

// The map's engine and tile source ride the shipped bundle: main.ts pulls the
// map renderer, which loads Leaflet lazily and reads the OSM tiles.
const mainCheck = fs.readFileSync(path.join(tmp, 'main-check.js'), 'utf8');
assert.ok(mainCheck.includes('openstreetmap'), 'the OSM tile source ships in the bundle');
assert.ok(mainCheck.includes('leaflet') && mainCheck.includes('requestAnimationFrame'), 'Leaflet ships in the bundle');

// The a2ui CSS inlines into the bundle: the directory installer downloads
// only main.js, manifest.json and styles.css, so the styles must ride in.
const inlineTokens = ['--a2ui-background', 'a2ui-surface', 'a2ui-timeline', 'a2ui-button', '#dfff4f'];
for (const token of inlineTokens) {
  assert.ok(mainCheck.includes(token), `the a2ui token "${token}" inlines into the bundle`);
}

// The brand wordmark rides inside the bundle for the same reason.
const wordmarkB64 = fs.readFileSync(path.join(root, 'src', 'views', 'brand-wordmark.ts'), 'utf8').match(/'([A-Za-z0-9+/=]{100,})'/)[1];
assert.ok(wordmarkB64.length > 27000, 'the wordmark base64 module carries the full image');
assert.ok(mainCheck.includes(wordmarkB64.slice(0, 200)), 'the brand wordmark inlines into the bundle');
console.log('BUNDLE CHECK: main.ts bundles, stylesheets parse, a2ui CSS and the wordmark inline into the bundle, assertions passed');
