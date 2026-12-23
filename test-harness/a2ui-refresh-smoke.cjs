/* Smoke for the refresh wiring end-to-end (the blind spot the audit found:
 * every old suite called the refresh runner directly, never through the
 * render path). Locked here: recorded-first renders without a network round,
 * a live run fires exactly one POST with clean args (no source contamination),
 * the settle redraws once and stays stable (no repaint storm), and a failure
 * never hammers the runtime. Run: node test-harness/a2ui-refresh-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Element, install, findAll } = require('./dom-shim.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const writes = [];
install(globalThis, writes);
const render = requireFromPlugin(path.join(tmp, 'a2ui-check', 'render-bundle.js'));

const actions = { onPrompt: () => {}, onOpen: () => {} };
const flush = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
/* The refresh smoke draws its Text through the plain-text branch (markdownHost
 * left undefined), so the renderer stores app and never dereferences it. The
 * placeholder keeps the renderA2ui signature honest: a wiring test carries no
 * real App on the stack. */
const app = undefined;

function surface(components, dataModel) {
  return JSON.stringify({ createSurface: { surfaceId: 'answer', components, dataModel } });
}

function refreshText(source, args) {
  return { id: 'head', component: 'Text', text: { '@call': 'refresh', args: { source, args } } };
}

async function main() {
  // 1. Recorded-first: the recorded result renders, the client never fires.
  {
    const calls = [];
    const client = { a2uiRefresh: (source, args) => { calls.push([source, args]); return Promise.resolve({ data: 'LIVE', args }); } };
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['head'] },
      refreshText('inv', { month: '2026-12' }),
    ], { _results: { inv: { args: { month: '2026-12' }, data: 'RECORDED' } } }), actions, app, undefined, client);
    await flush();
    assert.deepStrictEqual(calls, [], 'recorded-first: no network');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'RECORDED').length, 1, 'the recorded result renders through the paint');
  }

  // 2. Live: one POST, overrides only (no source contamination), the value
  //    renders once and stays stable — no repaint storm.
  {
    const calls = [];
    const client = { a2uiRefresh: (source, args) => { calls.push([source, args]); return Promise.resolve({ data: 'LIVE', args }); } };
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['head'] },
      refreshText('inv', { month: '2026-12' }),
    ], {}), actions, app, undefined, client);
    await flush(450);
    assert.strictEqual(calls.length, 1, 'exactly one POST');
    assert.strictEqual(calls[0][0], 'inv', 'the source routes');
    assert.deepStrictEqual(calls[0][1], { month: '2026-12' }, 'overrides only: no source contamination');
    assert.strictEqual(calls[0][1].source, undefined, 'the source key never rides the args');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'LIVE').length, 1, 'the live value renders');
    const headCell = findAll(host, (el) => el.classList.contains('a2ui-cell'))[1];
    const childBefore = headCell.children[0];
    await flush(150);
    assert.strictEqual(calls.length, 1, 'no further POSTs after the settle');
    assert.strictEqual(headCell.children[0], childBefore, 'the cell is stable: no repaint storm');
  }

  // 3. Two sources settle independently.
  {
    const calls = [];
    const client = { a2uiRefresh: (source, args) => { calls.push([source, args]); return Promise.resolve({ data: `DATA:${source}`, args }); } };
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['first', 'second'] },
      { id: 'first', component: 'Text', text: { '@call': 'refresh', args: { source: 'inv', args: { month: '2026-12' } } } },
      { id: 'second', component: 'Text', text: { '@call': 'refresh', args: { source: 'tax', args: { month: '2026-12' } } } },
    ], { _results: { inv: { args: { month: '2026-12' }, data: 'RECORDED-INV' } } }), actions, app, undefined, client);
    await flush(450);
    assert.strictEqual(calls.length, 1, 'only the unrecorded source goes to the wire');
    assert.strictEqual(calls[0][0], 'tax');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'RECORDED-INV').length, 1, 'the recorded source renders from the delivery');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'DATA:tax').length, 1, 'the live source renders');
  }

  // 4. A failure never hammers the runtime: one POST, then the retry cools down.
  {
    let posts = 0;
    const client = { a2uiRefresh: () => { posts++; return Promise.reject(new Error('504')); } };
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['head'] },
      refreshText('inv', { month: '2026-12' }),
    ], {}), actions, app, undefined, client);
    await flush(450);
    assert.strictEqual(posts, 1, 'the first run reached the wire');
    await flush(150);
    assert.strictEqual(posts, 1, 'a failure does not re-fire the wire');
  }

  console.log('REFRESH SMOKE: all assertions passed');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});