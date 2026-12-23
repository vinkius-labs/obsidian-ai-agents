/* Renders the model composer with the real drawModelComposer against the DOM
 * shim and asserts the context-window option list keeps a saved value even
 * when it falls outside MODEL_CONTEXT_WINDOW_OPTIONS (editing used to rewrite
 * it with the first option). Run: node test-harness/build-bundles.cjs &&
 * node test-harness/composer-smoke.cjs */
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const { install } = require('./dom-shim.cjs');

const target = globalThis;
install(target, []);

const mod = require(path.join(process.env.TMPDIR ?? os.tmpdir(), 'a2ui-check', 'composer-bundle.js'));
const { drawModelComposer, MODEL_CONTEXT_WINDOW_OPTIONS, DEFAULT_CONTEXT_WINDOW_TOKENS } = mod;

/** Collects every <select> under a node (the composer has exactly one). */
function findSelects(node, acc = []) {
  if (node.tagName === 'select') acc.push(node);
  for (const child of node.children) findSelects(child, acc);
  return acc;
}

/** Builds one composer for the given initial context window. */
function composerWith(contextWindowTokens) {
  const form = document.createElement('div');
  drawModelComposer(form, { name: 'Test', id: 'test-model', contextWindowTokens });
  const selects = findSelects(form);
  assert.strictEqual(selects.length, 1, 'the composer has one context select');
  return selects[0].children.filter((option) => option.tagName === 'option');
}

/* A saved window outside the list must survive as the selected option. */
function keepsSavedValueOutsideList() {
  const options = composerWith(65536);
  const kept = options.find((option) => option.value === '65536');
  assert.ok(kept !== undefined, 'the saved window stays an option');
  assert.strictEqual(kept.selected, true, 'the saved window is the selected one');
  assert.strictEqual(options.filter((option) => option.selected).length, 1, 'only one option selected');
  console.log('PASS keeps saved window outside the list');
}

/* A saved window inside the list keeps its own option selected. */
function keepsValueInsideList() {
  const target = MODEL_CONTEXT_WINDOW_OPTIONS[2].tokens;
  const options = composerWith(target);
  const match = options.find((option) => Number(option.value) === target);
  assert.ok(match !== undefined && match.selected === true, 'the listed window is selected');
  assert.strictEqual(options.filter((option) => option.selected).length, 1, 'only one option selected');
  console.log('PASS keeps saved window inside the list');
}

/* A blank composer starts on the default window. */
function defaultWhenBlank() {
  const options = composerWith(null);
  const selected = options.filter((option) => option.selected);
  assert.strictEqual(selected.length, 1, 'exactly one option selected');
  assert.strictEqual(Number(selected[0].value), DEFAULT_CONTEXT_WINDOW_TOKENS, 'the default window is selected');
  console.log('PASS default window when blank');
}

keepsSavedValueOutsideList();
keepsValueInsideList();
defaultWhenBlank();
console.log('COMPOSER SMOKE: all passed');