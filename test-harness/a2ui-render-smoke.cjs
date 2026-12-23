/* Behavioral smoke for the A2UI renderer: the whole path from delivered
 * messages to the host — buildSurface → SurfaceBinder → SurfaceRenderer →
 * the DOM, plus the two channels a surface owns (a prompt sends the
 * follow-up, an openUrl opens outside) and the live re-draw a control write
 * triggers. Run: node test-harness/a2ui-render-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Element, install, findAll } = require('./dom-shim.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const writes = [];
install(globalThis, writes);
const render = requireFromPlugin(path.join(tmp, 'a2ui-check', 'render-bundle.js'));

const prompts = [];
const opened = [];
const actions = { onPrompt: (text) => prompts.push(text), onOpen: (url) => opened.push(url) };

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function surface(components, dataModel) {
  return JSON.stringify({ createSurface: { surfaceId: 'answer', components, dataModel } });
}

async function main() {
  // 1. A fence the repair cannot rebuild draws the neutral state, never raw JSON.
  {
    const host = new Element('div');
    render.renderA2ui(host, 'not json at all', actions);
    const fallback = findAll(host, (el) => el.classList.contains('a2ui-fallback'));
    assert.strictEqual(fallback.length, 1, 'the fallback state renders');
    assert.strictEqual(fallback[0].textContent, 'Surface could not be displayed.');
    assert.strictEqual(prompts.length, 0);
  }

  // 2. A Button acts: the prompt follows the bound context, the acknowledgement stands.
  {
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['sw', 'go'] },
      { id: 'sw', component: 'Switch', label: 'Flag', value: { '@path': '/flag' } },
      { id: 'go', component: 'Button', label: 'Go', action: { event: { name: 'prompt', context: { text: 'Go', flag: { '@path': '/flag' } } } } },
    ], { flag: false }), actions);

    const buttons = () => findAll(host, (el) => el.classList.contains('a2ui-button'));
    assert.strictEqual(buttons().length, 1, 'the Button draws');
    buttons()[0].dispatch('click');
    assert.deepStrictEqual(prompts, ['Go\n\nflag: false'], 'the bound context resolved at the click');
    assert.strictEqual(buttons()[0].disabled, true, 'the acknowledgement stands after a send');

    // The switch writes the model; the read-only redraw resolves the same prop.
    const on = findAll(host, (el) => el.classList.contains('a2ui-switch') && el.classList.contains('is-on'));
    assert.strictEqual(on.length, 0, 'the switch starts off');
    findAll(host, (el) => el.classList.contains('a2ui-switch'))[0].dispatch('click');
    await flush();
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-switch') && el.classList.contains('is-on')).length, 1, 'the switched cell re-drew on');
    buttons()[0].dispatch('click');
    assert.strictEqual(prompts.length, 2, 'the reused button accepts the next action');
    assert.strictEqual(prompts[1], 'Go\n\nflag: true', 'the second click reads the written model');
    assert.deepStrictEqual(opened, [], 'no open rampaged');
  }

  // 3. A bound Table projects its source: no records is a No Matches, records draw the table.
  {
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['empty', 'full'] },
      { id: 'empty', component: 'Table', source: 'invoices', columns: ['number'] },
      { id: 'full', component: 'Table', source: 'paid', columns: ['number'] },
    ], { _sources: { invoices: [], paid: [{ number: 'A' }] } }), actions);

    assert.strictEqual(findAll(host, (el) => el.textContent === 'No matches.').length, 1, 'an empty source is a filtered-out view');
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-table-panel')).length, 1, 'the record-backed table draws');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'A').length >= 1, true, 'the row text renders');
  }

  // 4. openUrl as a literal is a link (the shipped law); a script URL is refused.
  {
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['link', 'bad'] },
      { id: 'link', component: 'Button', label: 'Pricing', action: { functionCall: { '@call': 'openUrl', args: { url: 'https://vinkius.com/pricing' } } } },
      { id: 'bad', component: 'Button', label: 'No', action: { functionCall: { '@call': 'openUrl', args: { url: 'javascript:alert(1)' } } } },
    ], {}), actions);

    const anchors = findAll(host, (el) => el.tagName === 'a');
    assert.strictEqual(anchors.length, 1, 'only the safe destination is a link');
    assert.strictEqual(anchors[0].attributes.href, 'https://vinkius.com/pricing');
    assert.strictEqual(anchors[0].attributes.rel, 'noopener noreferrer');
    assert.strictEqual(opened.length, 0, 'the anchor navigates itself, the host never fires');
    const buttons = findAll(host, (el) => el.tagName === 'button' && el.classList.contains('a2ui-button'));
    buttons[0].dispatch('click');
    assert.deepStrictEqual(opened, [], 'an unsafe URL never opens');
  }

  // 5. The action lane: a row of Buttons only draws the right-aligned arm;
  // a row that mixes buttons with another component keeps the base arm.
  {
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['acts', 'mixed'] },
      { id: 'acts', component: 'Row', children: ['b-redigir', 'b-repetir'] },
      { id: 'b-redigir', component: 'Button', label: 'Redigir a cláusula de success fee', action: { event: { name: 'prompt', context: { text: 'Redigir' } } } },
      { id: 'b-repetir', component: 'Button', label: 'Repetir a simulação', action: { event: { name: 'prompt', context: { text: 'Repetir' } } } },
      { id: 'mixed', component: 'Row', children: ['txt', 'b-ok'] },
      { id: 'txt', component: 'Text', text: 'Mixed row.' },
      { id: 'b-ok', component: 'Button', label: 'Ok', action: { event: { name: 'prompt', context: { text: 'Ok' } } } },
    ], {}), actions);

    const lanes = findAll(host, (el) => el.classList.contains('a2ui-row-actions'));
    assert.strictEqual(lanes.length, 1, 'the buttons-only row draws the action lane');
    const inLane = findAll(lanes[0], (el) => el.classList.contains('a2ui-button'));
    assert.strictEqual(inLane.length, 2, 'the lane holds exactly the two buttons');
    const plainRows = findAll(host, (el) => el.classList.contains('a2ui-row') && !el.classList.contains('a2ui-row-actions'));
    assert.strictEqual(plainRows.length, 1, 'the mixed row keeps the base arm');
    const mixedButtons = findAll(plainRows[0], (el) => el.classList.contains('a2ui-button'));
    assert.strictEqual(mixedButtons.length, 1, 'the mixed row draws its single button');
  }

  // 6. The 2026-12-22 live answer, end to end: record rows under display
  // columns (connector keys), a signed chart and a key-value card. The table
  // must fill every cell (project.ts recordRowsAsCells), the bars must span
  // the signed range (chart.ts), the key-value rows must carry data-layout.
  {
    const host = new Element('div');
    render.renderA2ui(host, surface([
      { id: 'root', component: 'Column', children: ['tbl', 'chart', 'kv'] },
      {
        id: 'tbl',
        component: 'Table',
        title: 'Top moedas',
        columns: ['#', 'Moeda', 'Preço (US$)'],
        rows: [
          { id: 'btc', symbol: 'BTC', current_price: 44808 },
          { id: 'eth', symbol: 'ETH', current_price: 3120 },
        ],
      },
      {
        id: 'chart',
        component: 'Chart',
        title: 'Variação 24 h',
        kind: 'horizontalBar',
        categories: ['BTC', 'ETH'],
        series: [{ name: 'Variação 24 h', values: [-1.79, -3.08] }],
      },
      {
        id: 'kv',
        component: 'KeyValue',
        entries: [{ key: 'Preço', value: 'US$ 44.808' }, { key: 'Variação 24 h', value: '-1.79%' }],
      },
    ], {}), actions);

    // textContent aggregates descendants in the DOM; the shim's does not.
    const textOf = (el) => el.textContent + el.children.map(textOf).join('');
    const table = findAll(host, (el) => el.classList.contains('a2ui-table'))[0];
    const cells = findAll(table, (el) => el.tagName === 'td' && !el.classList.contains('a2ui-table-rail'));
    const filled = cells.filter((el) => textOf(el) !== '');
    assert.strictEqual(cells.length, 6, 'two rows times three columns draw');
    assert.strictEqual(filled.length, 6, 'record rows fill every column');
    assert.ok(textOf(cells[1]).includes('BTC'), 'the row carries its record value');
    assert.strictEqual(findAll(host, (el) => el.textContent === 'No matches.').length, 0, 'records are rows, never an empty view');

    const bars = findAll(host, (el) => el.classList.contains('a2ui-chart-bar'));
    assert.strictEqual(bars.length, 2, 'the signed chart draws');
    assert.ok(bars.every((bar) => Number(bar.attributes.width) > 1), 'negative bars stay proportional');

    const kv = findAll(host, (el) => el.classList.contains('a2ui-keyvalue'))[0];
    assert.strictEqual(kv.attributes['data-layout'], 'inline', 'the key-value declares its layout');
    assert.strictEqual(kv.children.length, 2, 'the entries draw as rows');
  }

  console.log('RENDER SMOKE: all assertions passed');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});