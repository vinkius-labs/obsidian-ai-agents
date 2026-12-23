/* The A2UI stylesheets, inlined into the bundle as strings. The official
 * Obsidian directory installer downloads only main.js, manifest.json and
 * styles.css, so the panel styling rides inside main.js instead of
 * shipping as separate files the directory never fetches. The source of
 * truth is the plugin-root a2ui-*.css files; esbuild inlines them through
 * its text loader, so editing one changes the shipped CSS on the next
 * build. Order matters: a2ui-core.css defines the tokens the others read. */
import a2uiCore from '../../a2ui-core.css';
import a2uiControls from '../../a2ui-controls.css';
import a2uiTable from '../../a2ui-table.css';
import a2uiLayout from '../../a2ui-layout.css';
import a2uiChart from '../../a2ui-chart.css';
import a2uiMap from '../../a2ui-map.css';
import a2uiTimeline from '../../a2ui-timeline.css';

export const A2UI_STYLES: readonly string[] = [
  a2uiCore,
  a2uiControls,
  a2uiTable,
  a2uiLayout,
  a2uiChart,
  a2uiMap,
  a2uiTimeline,
];