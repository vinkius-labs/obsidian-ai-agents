/* The full-tree bundle gate: esbuild the plugin from src/main.ts to a temp
 * file (never to main.js — building the shipped artifact is the user's job),
 * proving every import resolves and the tree still compiles. Then assert what
 * ships on the directory route (main.js, manifest.json, styles.css): the
 * runtime the main bundle carries (Leaflet, the OSM tile source, the wordmark)
 * and the styles.css layer markers the panel styles ride in. css-check.cjs
 * owns the CSS content contract; this gate owns the bundle and the release
 * artifact layout. Run: node test-harness/bundle-check.cjs */
const assert = require('node:assert');
const esbuild = require('esbuild');
const { builtinModules } = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const root = path.join(__dirname, '..');
const tmp = path.join(os.tmpdir(), 'vinkius-bundle-check');

esbuild.buildSync({
  entryPoints: [path.join(root, 'src', 'main.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2021',
  treeShaking: true,
  // Mirrors esbuild.config.mts exactly: same externals, same flags, so what
  // resolves here resolves in the shipped build.
  external: [
    'obsidian',
    'electron',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr',
    ...builtinModules,
  ],
  outfile: path.join(tmp, 'main-check.js'),
  logLevel: 'warning',
});

const mainCheck = fs.readFileSync(path.join(tmp, 'main-check.js'), 'utf8');

// The map's engine and tile source ride the shipped bundle: main.ts pulls the
// map renderer, which loads Leaflet lazily and reads the OSM tiles.
assert.ok(mainCheck.includes('openstreetmap'), 'the OSM tile source ships in the bundle');
assert.ok(mainCheck.includes('leaflet') && mainCheck.includes('requestAnimationFrame'), 'Leaflet ships in the bundle');

// The brand wordmark rides inside the bundle: the directory installer
// downloads only main.js, manifest.json and styles.css.
const wordmarkB64 = fs.readFileSync(path.join(root, 'src', 'views', 'brand-wordmark.ts'), 'utf8').match(/'([A-Za-z0-9+/=]{100,})'/)[1];
assert.ok(wordmarkB64.length > 27000, 'the wordmark base64 module carries the full image');
assert.ok(mainCheck.includes(wordmarkB64.slice(0, 200)), 'the brand wordmark inlines into the bundle');

// The panel styles ride styles.css at the plugin root, as seven named layers
// in the order the old a2ui-*.css files loaded (z-order and tokens depend on
// it). Marker positions must be monotonic in that canonical sequence.
const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const layerOrder = ['core', 'controls', 'table', 'layout', 'chart', 'map', 'timeline'];
let cursor = -1;
for (const layer of layerOrder) {
  const at = styles.indexOf(`/* ---- a2ui-${layer}.css ---- */`);
  assert.ok(at !== -1, `the ${layer} layer marker ships in styles.css`);
  assert.ok(at > cursor, `the ${layer} layer marker keeps its position in the load order`);
  cursor = at;
}

console.log('BUNDLE CHECK: main.ts bundles, the runtime ships in the bundle, the wordmark inlines, the seven styles.css layers hold their order');