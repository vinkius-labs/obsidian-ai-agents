/* The stylesheet's compile check: styles.css is the single plugin stylesheet
 * (the official Obsidian route: the directory ships it and Plugin.loadCSS
 * loads it before the snippet element, so snippet CSS still wins). Since the
 * no-forbidden-elements ruling, the A2UI panel styles ride in this one file
 * under layer markers, in the order the old a2ui-*.css files loaded. The
 * assertions below lock the shipped facts, layer by layer.
 * Run: node test-harness/css-check.cjs */
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const tmp = path.join(os.tmpdir(), 'a2ui-check');

const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');

// Compile check: esbuild parses the stylesheet the same tool the old bundle
 // pipeline used, so a syntax error fails here instead of in the app.
esbuild.buildSync({
  entryPoints: [path.join(root, 'styles.css')],
  outfile: path.join(tmp, 'styles-min.css'),
  logLevel: 'warning',
});

// The layer split: each a2ui layer rides under its own marker, the vink
 // prefix stays free of panel rules (the WP E6 law, inverted by the merge:
 // the panel law ships in styles.css, the host law never touches it).
const MARKER = /\n\/\* ---- (a2ui-[a-z]+)\.css ---- \*\//g;
const banner = styles.indexOf('A2UI panel styles');
assert.ok(banner > 0, 'the A2UI section marker ships');
const prefix = styles.slice(0, banner);
assert.ok(!/a2ui/i.test(prefix), 'no a2ui rule lives in the vink prefix (WP E6)');

const sections = new Map();
const marks = [];
MARKER.lastIndex = 0;
while ((match = MARKER.exec(styles)) !== null) {
  marks.push({ name: match[1], from: match.index + match[0].length, at: match.index });
}
for (const [i, mark] of marks.entries()) {
  const next = i + 1 < marks.length ? marks[i + 1].at : styles.length;
  sections.set(mark.name, styles.slice(mark.from, next));
}
assert.ok(sections.size === 7, `the seven layers ship (${sections.size})`);

const core = sections.get('a2ui-core') ?? '';
const controls = sections.get('a2ui-controls') ?? '';
const table = sections.get('a2ui-table') ?? '';
const layout = sections.get('a2ui-layout') ?? '';
const chart = sections.get('a2ui-chart') ?? '';
const map = sections.get('a2ui-map') ?? '';
const timeline = sections.get('a2ui-timeline') ?? '';

assert.ok(core.includes('a2ui-surface'), 'the surface class ships in the core layer');
assert.ok(controls.includes('a2ui-button'), 'the control layer ships in the controls layer');
assert.ok(controls.includes('--a2ui-primary-foreground'), 'the primary-foreground token ships in the controls layer');
// Decision 9 (product law): the button row lands right,
// the action arm rides the layout layer.
assert.ok(/\.a2ui-row-actions\s*\{[^}]*justify-content:\s*flex-end/.test(layout), 'the action lane right-aligns its buttons (decision 9)');
assert.ok(chart.includes('a2ui-series-11'), 'the series ramp ships to 11 in the chart layer');
assert.ok(chart.includes('a2ui-chart-line'), 'the chart rules ship in the chart layer');
assert.ok(core.includes('#dfff4f'), 'the brand token ships (gold L218 --vinkius-brand)');
assert.ok(core.includes('--a2ui-s11'), 'the series tokens ship to s11 in the core layer');

// The map layer: the frame, the pin, the Leaflet base, and the mixed ink all
// ship in the map layer (portal map-renderer.tsx + leaflet.css).
assert.ok(map.includes('a2ui-map-frame'), 'the map frame ships in the map layer');
assert.ok(map.includes('a2ui-map-pin'), 'the map pin ships in the map layer');
assert.ok(map.includes('leaflet-pane'), 'the Leaflet base ships with the map');
assert.ok(map.includes('--a2ui-map-ink'), 'the mixed brand ink token ships in the map layer');

// The timeline layer: the rail, the brand node and the event rows all ship in
// the timeline layer (cloud rich-timeline, index.css:972-993), scoped to the
// surface and reading tokens only.
assert.ok(timeline.includes('.a2ui-surface .a2ui-timeline'), 'the timeline list ships in the timeline layer');
assert.ok(timeline.includes('border-left'), 'the timeline rail ships');
assert.ok(timeline.includes('.a2ui-surface .a2ui-timeline .a2ui-timeline-item::before'), 'the brand node ships');
assert.ok(/\.a2ui-surface \.a2ui-timeline-row \.a2ui-timeline-label/.test(timeline), 'the event label ships');

// D5 child law: a frame inside a card is frameless — the card stays the
// only blocked level. Regression lock (round 6, the card-in-card verdict).
assert.ok(/\.a2ui-card \.a2ui-chart\s*{[^}]*border:\s*0/.test(chart), 'the nested chart arm keeps the card the only frame (D5 child law)');
assert.ok(/\.a2ui-card \.a2ui-table-panel\s*{[^}]*border:\s*0/.test(table), 'the nested panel arm keeps the card the only frame (D5 child law)');

// D6 host bridge: control chrome resolves to Obsidian theme variables
// (the button/input/select/stepper verdict of 2026-12-22). The bridge
// lives in the token layer, so the lock reads the token values.
assert.ok(core.includes('--a2ui-interactive: var(--interactive-normal)'), 'the interactive surface bridges to the host theme (D6)');
assert.ok(core.includes('--a2ui-border: var(--background-modifier-border)'), 'the border bridge resolves to the theme border (D6)');
assert.ok(core.includes('--a2ui-shadow-raised: var(--input-shadow)'), 'elevation bridges to the native input shadow (D6)');
assert.ok(controls.includes('--a2ui-accent: var(--interactive-hover)'), 'the control hover rebinds to the host hover surface (D6)');

// No gold chrome hex may come back: outside comments the a2ui layers
// (besides the token layer) carry no hardcoded surface colour (the D5+D6
// sweeps, codified).
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
for (const [name, css] of [['a2ui-controls', controls], ['a2ui-table', table], ['a2ui-chart', chart], ['a2ui-layout', layout], ['a2ui-map', map], ['a2ui-timeline', timeline]]) {
  assert.ok(!/#[0-9a-fA-F]{6}\b/.test(noComments(css)), `${name} ships no hardcoded chrome hex (D5/D6)`);
}
console.log('CSS CHECK: parse OK, assertions passed');