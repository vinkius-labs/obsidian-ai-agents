/* The stylesheet's compile check: parse styles.css and the A2UI
 * stylesheets through esbuild's CSS loader (the same tool the bundle runs
 * through), then assert the shipped facts. Since WP E6 the A2UI classes
 * live in the plugin-root a2ui-*.css files (core, controls, table, layout,
 * chart, map, timeline), not styles.css.
 * Run: node test-harness/css-check.cjs */
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const tmp = path.join(os.tmpdir(), 'a2ui-check');

const parse = (file) => {
  const out = path.join(tmp, file.replace(/[^a-z0-9]/gi, '-') + '-min.css');
  esbuild.buildSync({ entryPoints: [path.join(root, file)], outfile: out, logLevel: 'warning' });
  return fs.readFileSync(out, 'utf8');
};

const styles = parse('styles.css');
const core = parse('a2ui-core.css');
const controls = parse('a2ui-controls.css');
const table = parse('a2ui-table.css');
const layout = parse('a2ui-layout.css');
const chart = parse('a2ui-chart.css');
const map = parse('a2ui-map.css');
const timeline = parse('a2ui-timeline.css');
const a2ui = [core, controls, table, layout, chart, map, timeline].join('\n');

assert.ok(!/va2/.test(styles), 'no va2 class survives');
assert.ok(!/a2ui/i.test(styles), 'no a2ui rule survives in styles.css (WP E6)');
assert.ok(core.includes('a2ui-surface'), 'the surface class ships in a2ui-core.css');
assert.ok(controls.includes('a2ui-button'), 'the control layer ships in a2ui-controls.css');
assert.ok(controls.includes('--a2ui-primary-foreground'), 'the primary-foreground token ships in a2ui-controls.css');
// Decision 9 (product law): the button row lands right,
// the action arm rides the layout layer.
assert.ok(/\.a2ui-row-actions\s*\{[^}]*justify-content:\s*flex-end/.test(layout), 'the action lane right-aligns its buttons (decision 9)');
assert.ok(chart.includes('a2ui-series-11'), 'the series ramp ships to 11 in a2ui-chart.css');
assert.ok(chart.includes('a2ui-chart-line'), 'the chart rules ship in a2ui-chart.css');
assert.ok(core.includes('#dfff4f'), 'the brand token ships (gold L218 --vinkius-brand)');
assert.ok(core.includes('--a2ui-s11'), 'the series tokens ship to s11 in a2ui-core.css');

// The map layer: the frame, the pin, the Leaflet base, and the mixed ink all
// ship in a2ui-map.css (portal map-renderer.tsx + leaflet.css).
assert.ok(map.includes('a2ui-map-frame'), 'the map frame ships in a2ui-map.css');
assert.ok(map.includes('a2ui-map-pin'), 'the map pin ships in a2ui-map.css');
assert.ok(map.includes('leaflet-pane'), 'the Leaflet base ships with the map');
assert.ok(map.includes('--a2ui-map-ink'), 'the mixed brand ink token ships in a2ui-map.css');

// The timeline layer: the rail, the brand node and the event rows all ship in
// a2ui-timeline.css (cloud rich-timeline, index.css:972-993), scoped to the
// surface and reading tokens only.
assert.ok(timeline.includes('.a2ui-surface .a2ui-timeline'), 'the timeline list ships in a2ui-timeline.css');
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

// No gold chrome hex may come back: outside comments the control layer
// carries no hardcoded surface colour (the D5+D6 sweeps, codified).
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
for (const [file, css] of [['a2ui-controls.css', controls], ['a2ui-table.css', table], ['a2ui-chart.css', chart], ['a2ui-layout.css', layout], ['a2ui-map.css', map], ['a2ui-timeline.css', timeline]]) {
  assert.ok(!/#[0-9a-fA-F]{6}\b/.test(noComments(css)), `${file} ships no hardcoded chrome hex (D5/D6)`);
}
console.log('CSS CHECK: parse OK, assertions passed');
