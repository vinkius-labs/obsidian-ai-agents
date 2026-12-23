/* Smoke for the A2UI controls: every two-way control writes the data model
 * with the right type, the writer's cell keeps the node it typed into when
 * its DOM carries the value (focus lives), neighbours re-draw with the new
 * value, and a delivered cycle never overflows the render. The regression
 * this locks: the repaint storm and the detached-input bugs the audit
 * reproduced (T4, T5, T6 in l2-audit-repro). Run: node
 * test-harness/a2ui-controls-smoke.cjs */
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

function mount(components, dataModel) {
  const host = new Element('div');
  const repair = render.buildSurface(JSON.stringify({ createSurface: { surfaceId: 'answer', components, dataModel } }));
  assert.ok(repair.document !== null, 'the surface builds');
  const renderer = new render.SurfaceRenderer(host, new render.SurfaceBinder(repair.document), repair.document, actions, {}, undefined);
  renderer.mount();
  return { host, renderer };
}

function chip(host, label) {
  return findAll(host, (el) => el.classList.contains('a2ui-choice') && el.textContent === label)[0];
}

async function main() {
  // 1. TextField: the write reaches the model, the typed input keeps its node,
  //    the neighbour re-draws.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['field', 'readout'] },
      { id: 'field', component: 'TextField', label: 'Search', value: { '@path': '/q' } },
      { id: 'readout', component: 'Text', text: { '@path': '/q' } },
    ], { q: '' });
    const input = findAll(host, (el) => el.tagName === 'input')[0];
    input.value = 'hermes';
    input.dispatch('input');
    assert.strictEqual(renderer.model.q, 'hermes', 'the write reached the model');
    assert.strictEqual(typeof renderer.model.q, 'string', 'a text control writes a string');
    assert.strictEqual(findAll(host, (el) => el.tagName === 'input')[0], input, 'the typed input keeps its node');
    const readout = findAll(host, (el) => el.classList.contains('a2ui-text'))[0];
    assert.strictEqual(readout.textContent, 'hermes', 'the neighbour re-drew with the new value');
  }

  // 2. ChoicePicker single: one scalar value, re-clicking clears it.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['pick'] },
      { id: 'pick', component: 'ChoicePicker', label: 'Kind', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }], value: { '@path': '/kind' } },
    ], { kind: '' });
    chip(host, 'A').dispatch('click');
    assert.strictEqual(renderer.model.kind, 'a', 'single writes the scalar, never an array');
    assert.strictEqual(findAll(host, (el) => el.classList.contains('is-selected')).length, 1, 'one chip shows selected');
    chip(host, 'A').dispatch('click');
    assert.strictEqual(renderer.model.kind, '', 're-clicking the picked chip clears it');
  }

  // 3. ChoicePicker multiple: the list toggles.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['pick'] },
      { id: 'pick', component: 'ChoicePicker', variant: 'multipleSelection', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }], value: { '@path': '/kind' } },
    ], { kind: [] });
    chip(host, 'A').dispatch('click');
    chip(host, 'B').dispatch('click');
    assert.deepStrictEqual(renderer.model.kind, ['a', 'b'], 'multiple writes the full list, in option order');
    chip(host, 'A').dispatch('click');
    assert.deepStrictEqual(renderer.model.kind, ['b'], 'toggling one out keeps the rest');
  }

  // 4. RangeSlider: the pair is numbers, not strings (a range filter reads a
  //    pair of numbers; strings degrade it to equality).
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['rs'] },
      { id: 'rs', component: 'RangeSlider', label: 'Range', min: 0, max: 100, value: { '@path': '/range' } },
    ], { range: [10, 90] });
    const low = findAll(host, (el) => el.classList.contains('a2ui-slider-low'))[0];
    low.value = '20';
    low.dispatch('input');
    assert.deepStrictEqual(renderer.model.range, [20, 90], 'the pair is numbers');
    assert.ok(renderer.model.range.every((value) => typeof value === 'number'), 'no string in the pair');
  }

  // 5. Slider: a single value, a number.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['sl'] },
      { id: 'sl', component: 'Slider', label: 'Amount', min: 0, max: 100, value: { '@path': '/n' } },
    ], { n: 5 });
    const input = findAll(host, (el) => el.classList.contains('a2ui-slider') && !el.classList.contains('a2ui-slider-low') && !el.classList.contains('a2ui-slider-high'))[0];
    input.value = '42';
    input.dispatch('input');
    assert.strictEqual(renderer.model.n, 42, 'a single slider writes a number');
  }

  // 6. Switch: the button control re-draws its own state class.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['sw'] },
      { id: 'sw', component: 'Switch', label: 'Flag', value: { '@path': '/flag' } },
    ], { flag: false });
    findAll(host, (el) => el.classList.contains('a2ui-switch'))[0].dispatch('click');
    assert.strictEqual(renderer.model.flag, true, 'the switch writes the model');
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-switch') && el.classList.contains('is-on')).length, 1, 'the switched cell re-drew on');
  }

  // 7. Select: change reaches the model as the value.
  {
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['sel'] },
      { id: 'sel', component: 'Select', label: 'Kind', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }], value: { '@path': '/kind' } },
    ], { kind: 'a' });
    const select = findAll(host, (el) => el.tagName === 'select')[0];
    select.value = 'b';
    select.dispatch('change');
    assert.strictEqual(renderer.model.kind, 'b', 'the select writes its value');
  }

  // 8. Stepper: Back and Next walk the deck.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['st'] },
      { id: 'st', component: 'Stepper', steps: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }] },
    ], {});
    const title = () => findAll(host, (el) => el.classList.contains('a2ui-stepper-title'))[0].textContent;
    const navButton = (label) => findAll(host, (el) => el.classList.contains('a2ui-stepper-nav-btn') && el.textContent === label)[0];
    assert.strictEqual(title(), 'One', 'the walk starts at the first step');
    navButton('Next').dispatch('click');
    assert.strictEqual(title(), 'Two', 'Next advances');
    navButton('Back').dispatch('click');
    assert.strictEqual(title(), 'One', 'Back returns');
  }

  // 9. Tabs: clicking a tab shows its panel and hides the others.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['tabs'] },
      { id: 'tabs', component: 'Tabs', tabs: [{ title: 'One', child: 'p1' }, { title: 'Two', child: 'p2' }] },
      { id: 'p1', component: 'Text', text: 'panel one' },
      { id: 'p2', component: 'Text', text: 'panel two' },
    ], {});
    const buttons = findAll(host, (el) => el.classList.contains('a2ui-tabs-tab'));
    buttons[1].dispatch('click');
    const panels = findAll(host, (el) => el.classList.contains('a2ui-tab-panel'));
    assert.strictEqual(panels[0].style.display, 'none', 'the first panel hides');
    assert.notStrictEqual(panels[1].style.display, 'none', 'the clicked panel shows');
    assert.strictEqual(buttons[1].attributes['aria-pressed'], 'true', 'the tab reports pressed');
  }

  // 10. Modal: children draw inside the modal box.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Modal', children: ['inner'] },
      { id: 'inner', component: 'Text', text: 'inside the modal' },
    ], {});
    const modal = findAll(host, (el) => el.classList.contains('a2ui-modal'))[0];
    assert.ok(modal !== undefined, 'the modal box draws');
    assert.strictEqual(findAll(modal, (el) => el.textContent === 'inside the modal').length, 1, 'the child draws inside');
  }

  // 11. A delivered cycle: the graph breaks, the render completes.
  {
    const repair = render.buildSurface(JSON.stringify({ createSurface: { surfaceId: 'answer', components: [
      { id: 'a', component: 'Column', child: 'b' },
      { id: 'b', component: 'Column', child: 'a' },
    ], dataModel: {} } }));
    assert.ok(repair.document !== null, 'the cyclic surface still builds');
    const host = new Element('div');
    const renderer = new render.SurfaceRenderer(host, new render.SurfaceBinder(repair.document), repair.document, actions, {}, undefined);
    renderer.mount();
    assert.ok(findAll(host, (el) => el.classList.contains('a2ui-cell')).length >= 2, 'both components drew, no stack overflow');
  }

  // 12. A self-cycle: the back-edge drops, the root draws.
  {
    const repair = render.buildSurface(JSON.stringify({ createSurface: { surfaceId: 'answer', components: [
      { id: 's', component: 'Column', child: 's' },
    ], dataModel: {} } }));
    assert.ok(repair.document !== null);
    const host = new Element('div');
    new render.SurfaceRenderer(host, new render.SurfaceBinder(repair.document), repair.document, actions, {}, undefined).mount();
    assert.ok(findAll(host, (el) => el.classList.contains('a2ui-cell')).length >= 1, 'the self-cycle draws its root');
  }

  console.log('CONTROLS SMOKE: all assertions passed');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});