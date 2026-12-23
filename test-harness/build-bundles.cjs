/* Builds the smoke bundles the suites require into the temp directory
 * (the smoke .cjs files read them from there). Run: node test-harness/build-bundles.cjs */
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
// The same directory the suites read from: TMPDIR when set (isolated audits),
// the OS temp dir otherwise.
const tmp = path.join(process.env.TMPDIR ?? os.tmpdir(), 'a2ui-check');
const renderFake = path.join(__dirname, 'fake-obsidian-render.ts');
const pluginFake = path.join(__dirname, 'fake-obsidian.ts');
const modalFake = path.join(__dirname, 'fake-obsidian-modal.ts');
const viewFake = path.join(__dirname, 'fake-obsidian-view.ts');
const commandsFake = path.join(__dirname, 'fake-obsidian-commands.ts');
const quickRunFake = path.join(__dirname, 'fake-obsidian-quickrun.ts');

/* Each bundle picks the slice of Obsidian it resolves: the renderers need the
 * markdown surface, the store needs the plugin surface it imports through. */
const bundles = [
  { outfile: 'model-bundle.js', entries: ['src/a2ui/model.ts'], obsidian: renderFake },
  { outfile: 'refresh-bundle.js', entries: ['src/a2ui/refresh.ts'], obsidian: renderFake },
  { outfile: 'functions-bundle.js', entries: ['src/a2ui/functions.ts'], obsidian: renderFake },
  { outfile: 'binding-bundle.js', entries: ['test-harness/binding-entry.ts'], obsidian: renderFake },
  { outfile: 'domain-bundle.js', entries: ['test-harness/domain-entry.ts'], obsidian: renderFake },
  { outfile: 'render-bundle.js', entries: ['test-harness/render-entry.ts'], obsidian: renderFake },
  { outfile: 'segments-bundle.js', entries: ['test-harness/segments-entry.ts'], obsidian: renderFake },
  { outfile: 'state-bundle.js', entries: ['test-harness/state-entry.ts'], obsidian: pluginFake },
  { outfile: 'context-meter-bundle.js', entries: ['src/context-meter.ts'], obsidian: pluginFake },
  { outfile: 'context-card-bundle.js', entries: ['src/views/context-card.ts'], obsidian: pluginFake },
  { outfile: 'projection-bundle.js', entries: ['src/projection.ts'], obsidian: pluginFake },
  { outfile: 'sidebar-view-bundle.js', entries: ['test-harness/sidebar-view-entry.ts'], obsidian: viewFake },
  { outfile: 'knowledge-view-bundle.js', entries: ['test-harness/knowledge-view-entry.ts'], obsidian: viewFake },
  { outfile: 'byok-bundle.js', entries: ['test-harness/byok-entry.ts'], obsidian: pluginFake },
  { outfile: 'composer-bundle.js', entries: ['test-harness/composer-entry.ts'], obsidian: modalFake },
  { outfile: 'key-guide-bundle.js', entries: ['test-harness/key-guide-entry.ts'], obsidian: modalFake },
  { outfile: 'knowledge-bundle.js', entries: ['test-harness/knowledge-entry.ts'], obsidian: pluginFake },
  { outfile: 'http-bundle.js', entries: ['test-harness/http-entry.ts'], obsidian: pluginFake },
  { outfile: 'commands-bundle.js', entries: ['test-harness/commands-entry.ts'], obsidian: commandsFake },
  { outfile: 'quick-run-bundle.js', entries: ['test-harness/quick-run-entry.ts'], obsidian: quickRunFake },
];

for (const { outfile, entries, obsidian } of bundles) {
  esbuild.buildSync({
    entryPoints: entries.map((entry) => path.join(root, entry)),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'es2021',
    alias: { obsidian },
    outfile: path.join(tmp, outfile),
    logLevel: 'warning',
  });
}
console.log('BUNDLES BUILT:', bundles.map((bundle) => bundle.outfile).join(', '));
