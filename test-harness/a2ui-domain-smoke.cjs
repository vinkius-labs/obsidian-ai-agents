/* Behavioral smoke for the A2UI domain layer (canonicalizers + DOM renderers).
 * Run: node test-harness/a2ui-domain-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Element, install, findAll } = require('./dom-shim.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const writes = [];
install(globalThis, writes);
const domain = requireFromPlugin(path.join(tmp, 'a2ui-check', 'domain-bundle.js'));

function context(overrides) {
  const calls = { ask: [], select: [], open: [] };
  const ctx = {
    ask: (text) => calls.ask.push(text),
    open: (url) => calls.open.push(url),
    select: (value) => calls.select.push(value),
    selected: '',
    pointPrompt: '',
    ...overrides,
  };
  return { ctx, calls };
}

function host() {
  return new Element('div');
}

// 1. Follow-up template law: placeholders fill, unmatched becomes context lines.
assert.strictEqual(domain.fillFollowUp('Show {name}', [{ names: ['name'], label: 'name', value: 'Ada' }]), 'Show Ada');
assert.strictEqual(domain.fillFollowUp('Show {name}', []), 'Show {name}', 'unmatched placeholder stays');
assert.strictEqual(
  domain.fillFollowUp('Ask', [{ names: ['plan'], label: 'plan', value: 'pro' }]),
  'Ask\n\nplan: pro',
  'context lines follow the text',
);
assert.strictEqual(
  domain.fillFollowUpWithChoices('Pick {size}', [{ names: ['size'], label: 'size', value: 'M' }], [{ names: ['party'], label: 'party', value: '4' }]),
  'Pick M\n\nparty: 4',
  'unnamed choices still ride along',
);

// 2. The chart's numeric law: "85%", "$1,234.50", "16.7 °C".
assert.strictEqual(domain.chartNumericValue('85%'), 85);
assert.strictEqual(domain.chartNumericValue('$1,234.50'), 1234.5);
assert.strictEqual(domain.chartNumericValue('16.7 °C'), 16.7);
assert.strictEqual(domain.chartNumericValue('1.234,5'), 1234.5, 'comma decimals');
assert.strictEqual(domain.chartNumericValue('abc'), null);

// 3. Table cells: status words tone themselves, bare URLs read as hosts.
assert.strictEqual(domain.cellToneOf('Past Due'), 'warn');
assert.strictEqual(domain.cellToneOf('nonsense'), undefined, 'closed vocabulary: unknown stays plain');
const cell = domain.coerceCell('https://stripe.com/abc');
assert.strictEqual(cell.kind, 'text');
assert.strictEqual(cell.text, 'stripe.com');

// 4. Canonicalizers reject what they cannot draw.
assert.strictEqual(domain.canonicalChartPayload({ data: [{ label: 'a', value: 1 }] }).kind, 'bar');
assert.strictEqual(domain.canonicalChartPayload({ kind: 'bar', data: [] }), null, 'nothing to plot');
assert.strictEqual(domain.canonicalQuizBlock({ title: 'T', questions: [{ prompt: 'p', options: ['a'], answer: 0 }] }).questions.length, 0);
assert.strictEqual(domain.canonicalDecisionTreeBlock({ title: 'T', start: 'a', nodes: [{ id: 'a', prompt: 'p', options: [{ label: 'l', next: 'ghost' }] }], outcomes: [{ id: 'o', title: 'O', detail: 'd' }] }), null, 'orphan walk is dropped');
const tree = domain.canonicalDecisionTreeBlock({ title: 'T', start: 'a', nodes: [{ id: 'a', prompt: 'p', options: [{ label: 'l', next: 'o' }], id2: 0 }], outcomes: [{ id: 'o', title: 'O', detail: 'd' }] });
assert.ok(tree !== null && tree.nodes[0].options[0].next === 'o');
assert.strictEqual(domain.coerceTableDrillSpec({ scope: 'id', anchors: ['x'] }, 2), undefined, 'anchor mismatch is fatal');

// 5. Chart drawing: bars, click → selection toggle; pointPrompt → ask.
{
  const { ctx, calls } = context({ select: (v) => calls.select.push(v) });
  const panel = host();
  domain.drawChart(panel, { kind: 'bar', data: [{ label: 'A', value: 3 }, { label: 'B', value: 7 }] }, ctx);
  const bars = findAll(panel, (el) => el.classList.contains('a2ui-chart-bar'));
  assert.strictEqual(bars.length, 2);
  assert.ok(bars[0].children.some((c) => c.tagName === 'title'), 'bars carry tooltips');
  bars[0].dispatch('click');
  assert.deepStrictEqual(calls.select, ['A'], 'first click selects the label');
  bars[1].dispatch('click');
  assert.deepStrictEqual(calls.select, ['A', 'B']);
  bars[0].dispatch('click');
  assert.deepStrictEqual(calls.select, ['A', 'B', 'A']);
}
{
  const { ctx, calls } = context({ select: null, pointPrompt: 'Tell me {label}: {value}' });
  const panel = host();
  domain.drawChart(panel, { kind: 'pie', data: [{ label: 'A', value: 1 }, { label: 'B', value: 3 }] }, ctx);
  const slices = findAll(panel, (el) => el.classList.contains('a2ui-chart-slice'));
  assert.strictEqual(slices.length, 2);
  slices[1].dispatch('click');
  assert.deepStrictEqual(calls.ask, ['Tell me B: 3'], 'point prompt fills label and value');
  assert.deepStrictEqual(calls.select, [], 'with no select bound, clicks ask, never select');
}
{
  const panel = host();
  domain.drawChart(panel, { kind: 'sankey', links: [] }, context({}));
  assert.strictEqual(findAll(panel, (el) => el.tagName === 'table').length, 1, 'unplottable families read as a table');
}
{
  const table = domain.chartTable({ kind: 'bar', categories: ['A', 'B'], series: [{ name: 'S', values: [1, 2] }] });
  assert.deepStrictEqual(table.header, ['', 'S']);
  assert.deepStrictEqual(table.rows, [['A', '1'], ['B', '2']]);
}
// 5b. Tick density (round 7, the ECharts `axisLabel.interval: 'auto'`
// law ported to SVG): dense category rows thin to non-colliding ticks
// instead of drawing every label. Regression lock for the label smear.
{
  const hours = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
  const ranges = hours.map((h, i) => `${h.slice(0, 5)}–${String(i + 1).padStart(2, '0')}:00`);
  const values = hours.map(() => 1);
  const countTicks = (panel) => findAll(panel, (el) => el.tagName === 'text' && el.classList.contains('a2ui-chart-label')).length;
  const bar = host();
  domain.drawChart(bar, { kind: 'bar', categories: hours, series: [{ name: 'S', values }] }, context({}).ctx);
  assert.strictEqual(countTicks(bar), 8, '24 short categories thin to 8 ticks');
  const wide = host();
  domain.drawChart(wide, { kind: 'bar', categories: ranges, series: [{ name: 'S', values }] }, context({}).ctx);
  assert.strictEqual(countTicks(wide), 5, '24 wide (9-char) categories thin to 5 ticks');
  const line = host();
  domain.drawChart(line, { kind: 'line', categories: hours, series: [{ name: 'S', values }] }, context({}).ctx);
  assert.strictEqual(countTicks(line), 8, 'the line family thins on point pitch');
}

// 5c. Signed domain (evidence 2026-12-22: negative bars drew flat at 1px
// because the scale floored at 1): every bar spans its share of the signed
// range, from the minimum below zero to the maximum above, and the zero line
// stands where the signs change.
{
  const panel = host();
  domain.drawChart(panel, { kind: 'horizontalBar', categories: ['A', 'B', 'C'], series: [{ name: 'S', values: [-1.79, -3.08, -1.48] }] }, context({}).ctx);
  const bars = findAll(panel, (el) => el.classList.contains('a2ui-chart-bar'));
  assert.strictEqual(bars.length, 3, 'a negative-only series draws every bar');
  const widths = bars.map((bar) => Number(bar.attributes.width));
  assert.ok(Math.min(...widths) > 1, 'no bar flattens to the 1px floor');
  assert.ok(widths[1] > widths[0] && widths[0] > widths[2], 'widths stay proportional to magnitude');
  // An all-negative series puts the zero at the RIGHT edge: every bar stays
  // inside the 360 viewBox (a left-edge zero drew them off-view).
  assert.ok(
    bars.every((bar) => Number(bar.attributes.x) >= 0 && Number(bar.attributes.x) + Number(bar.attributes.width) <= 360),
    'every bar stays inside the canvas',
  );
  assert.strictEqual(findAll(panel, (el) => el.classList.contains('a2ui-chart-baseline')).length, 1, 'the zero line stands');

  // Mixed signs: vertical bars grow by HEIGHT (width is the share), so the
  // farthest from zero on either side always wins.
  const mixed = host();
  domain.drawChart(mixed, { kind: 'bar', categories: ['A', 'B', 'C'], series: [{ name: 'S', values: [-4, 2, 6] }] }, context({}).ctx);
  const heights = findAll(mixed, (el) => el.classList.contains('a2ui-chart-bar')).map((bar) => Number(bar.attributes.height));
  assert.ok(heights[2] > heights[0] && heights[2] > heights[1], 'the 6 wins over the -4');
  assert.ok(heights[0] > heights[1], 'the -4 outranks the 2, signs do not exempt it');
}

// 5d. KeyValue layout (evidence 2026-12-22: entries drew as one untouched
// grid): a row per entry, inline for short values, stacked once one value is
// a sentence (the gold's rich-kv law: key-value-renderer.tsx SENTENCE_LENGTH).
{
  const renderKey = domain.DOMAIN_RENDERERS.keyValue;
  const short = host();
  renderKey.render(short, renderKey.coerce({ entries: [{ key: 'Preço', value: 'US$ 44.808' }, { key: 'Supply', value: '20.124.391 / 21.000.000 BTC' }] }), context({}).ctx);
  const grid = findAll(short, (el) => el.classList.contains('a2ui-keyvalue'))[0];
  assert.strictEqual(grid.attributes['data-layout'], 'inline', 'short values sit on their row');
  assert.strictEqual(grid.children.length, 2, 'one row per entry');
  const rows = findAll(short, (el) => el.classList.contains('a2ui-keyvalue-row'));
  assert.strictEqual(rows[0].children.length, 2, 'each row carries its key and its value');

  const stackedHost = host();
  const long = 'A comparação entre o plano Pro e o plano Business cobre faturamento, limites de uso e suporte.';
  renderKey.render(stackedHost, renderKey.coerce({ entries: [{ key: 'Planos', value: long }] }), context({}).ctx);
  const stacked = findAll(stackedHost, (el) => el.classList.contains('a2ui-keyvalue'))[0];
  assert.strictEqual(stacked.attributes['data-layout'], 'stacked', 'a sentence stacks the whole list');
}

// 6. Table drawing: pills, sort, row prompt, link opening.
{
  const block = domain.canonicalTableBlock({
    title: 'Invoices',
    columns: ['Name', 'Status'],
    rows: [['ACME', 'succeeded'], ['Globex', 'failed']],
    rowPrompt: 'Show the invoices of {Name}',
  });
  const { ctx, calls } = context({});
  const panel = host();
  domain.drawTable(panel, block, ctx);
  const pills = findAll(panel, (el) => el.classList.contains('a2ui-pill-ok'));
  assert.strictEqual(pills.length, 1, 'succeeded tones as an ok pill');
  const rows = findAll(panel, (el) => el.tagName === 'tr' && el.classList.contains('is-interactive'));
  assert.ok(rows.length >= 2, 'rows with a prompt are interactive');
  rows[0].dispatch('click');
  assert.deepStrictEqual(calls.ask, ['Show the invoices of ACME'], 'row prompt fills the column value');
  // Keyboard parity (gold table-renderer.tsx:197-201/321-327): rows are
  // focusable and Enter/Space activate them; other keys stay inert.
  assert.strictEqual(rows[0].getAttribute('tabindex'), '0', 'interactive rows carry tabindex=0');
  calls.ask.length = 0;
  rows[1].dispatch('keydown', { key: 'Enter' });
  assert.deepStrictEqual(calls.ask, ['Show the invoices of Globex'], 'Enter activates the focused row');
  calls.ask.length = 0;
  rows[1].dispatch('keydown', { key: ' ' });
  assert.deepStrictEqual(calls.ask, ['Show the invoices of Globex'], 'Space activates the focused row');
  calls.ask.length = 0;
  rows[0].dispatch('keydown', { key: 'a' });
  assert.deepStrictEqual(calls.ask, [], 'other keys do not activate');
  calls.ask.length = 0;
  const sortButton = findAll(panel, (el) => el.classList.contains('a2ui-table-sort'))[0];
  sortButton.dispatch('click');
  const active = findAll(panel, (el) => el.classList.contains('a2ui-table-sort') && el.classList.contains('is-active'))[0];
  assert.ok(active !== undefined, 'the clicked column is the active sort');
  assert.ok(
    active.children.some((el) => el.classList.contains('a2ui-sort-icon') && el.innerHTML.includes('m18 15-6-6-6 6')),
    'the active column shows its direction arrow',
  );
  assert.strictEqual(findAll(panel, (el) => el.classList.contains('a2ui-toolbar')).length, 1, 'the head band is the gold toolbar');
}
// 6b. Record rows: one object per data row, keyed by the column names —
// the model's natural shape (live 2026-12-22 session: all-empty rows).
{
  const block = domain.canonicalTableBlock({
    columns: ['Hora', 'Lisboa', 'Viseu', 'Paris'],
    rows: [
      { Hora: '13h', Lisboa: 15.5, Viseu: 11.5, Paris: 8.9 },
      { hora: '14h', lisboa: 15.3, viseu: 10.9, paris: 9.4 }, // case-insensitive match
      { a: '15h', b: 14.7 }, // names nothing declared: falls back to key order
    ],
  });
  assert.deepStrictEqual(
    block.rows.map((row) => row.map((cell) => cell.text)),
    [['13h', '15.5', '11.5', '8.9'], ['14h', '15.3', '10.9', '9.4'], ['15h', '14.7', '', '']],
    'record rows materialize in the declared column order (case-insensitive, key-order fallback)',
  );
  // A single-cell descriptor row keeps its shape: { value } is a bold stat cell.
  const single = domain.canonicalTableBlock({ columns: ['X'], rows: [{ value: 7 }] });
  assert.strictEqual(single.rows.length, 1, 'a descriptor row stays one cell');
  assert.strictEqual(single.rows[0][0].kind, 'stat', 'the { value } descriptor stays a stat cell');
}
{
  const block = domain.canonicalTableBlock({ columns: ['Link'], rows: [['https://vinkius.com']] });
  const { ctx, calls } = context({});
  const panel = host();
  domain.drawTable(panel, block, ctx);
  const link = findAll(panel, (el) => el.tagName === 'a')[0];
  link.dispatch('click');
  assert.deepStrictEqual(calls.open, ['https://vinkius.com/'], 'the row link opens outside');
}

// 7. Quiz flow: pick, answer everything, see the result.
{
  const block = domain.canonicalQuizBlock({
    title: 'Capitals',
    questions: [
      { prompt: 'France?', options: ['Paris', 'Lyon'], answer: 0, commentary: ['The capital.'] },
      { prompt: 'Spain?', options: ['Madrid', 'Porto'], answer: 0 },
    ],
    verdicts: ['Perfect.', 'Solid.', 'Review.'],
  });
  const { ctx, calls } = context({});
  const panel = host();
  domain.drawQuiz(panel, block, ctx);
  const options = findAll(panel, (el) => el.classList.contains('a2ui-quiz-option'));
  assert.strictEqual(options.length, 2);
  assert.strictEqual(options[0].getAttribute('aria-pressed'), 'false');
  options[0].dispatch('click');
  const picked = findAll(panel, (el) => el.classList.contains('is-selected'));
  assert.strictEqual(picked.length, 1, 'the choice holds');
  const next = findAll(panel, (el) => el.textContent === 'Next question')[0];
  next.dispatch('click');
  const second = findAll(panel, (el) => el.classList.contains('a2ui-quiz-option'))[0];
  second.dispatch('click');
  // Cloud law: the last answer flips onResults by itself; results appear at once.
  assert.strictEqual(findAll(panel, (el) => el.classList.contains('a2ui-quiz-option')).length, 0, 'answering the last question opens the result');
  assert.strictEqual(findAll(panel, (el) => el.textContent === 'See result').length, 0, 'no dead finish button on the result page');
  const results = findAll(panel, (el) => el.classList.contains('is-correct') || el.classList.contains('is-incorrect'));
  assert.strictEqual(results.length, 2);
  assert.ok(findAll(panel, (el) => el.textContent.includes('Perfect.')).length > 0, 'a perfect score earns the top verdict');
  const retake = findAll(panel, (el) => el.textContent === 'Retake')[0];
  retake.dispatch('click');
  assert.strictEqual(findAll(panel, (el) => el.classList.contains('a2ui-quiz-option')).length, 2, 'retake returns to question one');
  assert.deepStrictEqual(calls.ask, []);
}

// 8. Decision tree: the walk, the verdict, restart.
{
  const block = domain.canonicalDecisionTreeBlock({
    title: 'Plan',
    start: 'start',
    nodes: [{ id: 'start', prompt: 'Free or Pro?', options: [{ label: 'Pro', next: 'pro' }], id2: 0 }],
    outcomes: [{ id: 'pro', title: 'Pro fits', detail: 'You need the API.', tone: 'success' }],
  });
  const { ctx, calls } = context({});
  const panel = host();
  domain.drawDecisionTree(panel, block, ctx);
  const option = findAll(panel, (el) => el.classList.contains('a2ui-tree-option'))[0];
  option.dispatch('click');
  const outcome = findAll(panel, (el) => el.classList.contains('a2ui-tree-outcome'))[0];
  assert.ok(outcome !== undefined, 'the walk ends on the verdict');
  assert.ok(outcome.classList.contains('is-success'), 'the verdict carries its tone');
  const restart = findAll(panel, (el) => el.textContent === 'Start over')[0];
  restart.dispatch('click');
  assert.strictEqual(findAll(panel, (el) => el.classList.contains('a2ui-tree-option')).length, 1, 'restart returns to the root');
}

// 9. Flashcards: flip, grade, summary.
{
  const block = domain.canonicalFlashcardsBlock({
    title: 'Words',
    cards: [{ front: 'A', back: 'B' }, { front: 'C', back: 'D' }],
  });
  const { ctx } = context({});
  const panel = host();
  domain.drawFlashcards(panel, block, ctx);
  findAll(panel, (el) => el.textContent === 'Flip card')[0].dispatch('click');
  assert.ok(findAll(panel, (el) => el.classList.contains('is-back')).length > 0, 'the card flips to its answer');
  findAll(panel, (el) => el.textContent === "I knew it")[0].dispatch('click');
  assert.ok(findAll(panel, (el) => el.classList.contains('is-back')).length === 0, 'grading advances to the next card unflipped');
  findAll(panel, (el) => el.textContent === 'Flip card')[0].dispatch('click');
  findAll(panel, (el) => el.textContent === 'I knew it')[0].dispatch('click');
  assert.ok(findAll(panel, (el) => el.textContent.includes('Flawless')).length > 0, 'a perfect run scores flawless');
}

// 10. Media and panels render their structure, links open outside.
{
  const { ctx, calls } = context({});
  const gallery = host();
  const galleryBlock = domain.canonicalGalleryBlock({ images: [{ url: 'https://a.example/x.png', full: 'https://a.example/x-full.png' }] });
  domain.drawGallery(gallery, galleryBlock, ctx);
  assert.ok(findAll(gallery, (el) => el.tagName === 'img').length === 1);
  findAll(gallery, (el) => el.classList.contains('a2ui-gallery-open'))[0].dispatch('click');
  assert.deepStrictEqual(calls.open, ['https://a.example/x-full.png'], 'the full image opens');

  const map = host();
  const mapBlock = domain.canonicalMapBlock({ markers: [{ label: 'Lisbon', lat: 38.7, lng: -9.1 }], routes: [{ waypoints: [{ query: 'Lisbon' }, { query: 'Porto' }], mode: 'driving' }] });
  domain.drawMap(map, mapBlock, ctx);
  // The map loads Leaflet lazily (async guard: no DOM, no library): the
  // DOM-less fallback lands on the next microtask, so the map asserts read
  // the panel after a flush instead of synchronously.
  void (async () => {
    await new Promise((resolve) => setTimeout(resolve, 0)); // macrotask flush: the fallback lands after the load microtasks
    assert.ok(findAll(map, (el) => el.textContent.includes('Lisbon')).length > 0);
    assert.ok(findAll(map, (el) => el.textContent.includes('Lisbon → Porto')).length > 0, 'route waypoints read as a path');
    // No DOM in the harness: the map reads as its declared geography (the list).
    assert.strictEqual(findAll(map, (el) => el.classList.contains('a2ui-map-fallback')).length, 1, 'the DOM-less map falls back to the list');
  })();

  const refs = host();
  const refsBlock = domain.canonicalReferencesBlock({ items: [{ title: 'Docs', url: 'https://vinkius.com/docs' }] });
  domain.drawReferences(refs, refsBlock, ctx);
  findAll(refs, (el) => el.tagName === 'a')[0].dispatch('click');
  assert.deepStrictEqual(calls.open.at(-1), 'https://vinkius.com/docs');
}

// 10b. The map's geometry: the URL builders and openInMapsHref, pure and
// DOM-free (domain/map-geometry.ts), the same the host's lookups read.
{
  // A route opens as directions: origin, destination, travel mode, waypoints.
  const routeHref = domain.openInMapsHref(domain.canonicalMapBlock({
    routes: [{ waypoints: [{ lat: 38.7, lng: -9.1 }, { lat: 41.1, lng: -8.6 }, { lat: 12.0, lng: -2.0 }], mode: 'cycling' }],
  }));
  assert.ok(routeHref.startsWith('https://www.google.com/maps/dir/'), 'the route opens as directions');
  assert.ok(routeHref.includes('origin=38.7%2C-9.1'), 'origin is the first stop');
  assert.ok(routeHref.includes('destination=12%2C-2'), 'destination is the last stop');
  assert.ok(routeHref.includes('travelmode=bicycling'), 'cycling rides the bicycling mode');
  assert.ok(routeHref.includes('waypoints=41.1%2C-8.6'), 'the middle stop rides as a waypoint');

  // A single marker opens as a search.
  const single = domain.openInMapsHref(domain.canonicalMapBlock({ markers: [{ lat: 1, lng: 2 }] }));
  assert.ok(single.startsWith('https://www.google.com/maps/search/'), 'a single place opens as a search');
  assert.ok(single.includes('query=1%2C2'), 'the place is the query');

  // Several unrelated markers have no single destination.
  assert.strictEqual(domain.openInMapsHref(domain.canonicalMapBlock({ markers: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }] })), null, 'several markers give no link');

  // The geocode URL is Nominatim, the query encoded.
  assert.strictEqual(domain.buildGeocodeUrl('Lisbon'), 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=Lisbon');
  // The route URL is OSRM, the profile the mode reads, lng,lat order.
  assert.strictEqual(
    domain.buildRouteUrl({ waypoints: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }], mode: 'walking' }),
    'https://router.project-osrm.org/route/v1/foot/2,1;4,3?overview=full&geometries=geojson',
  );
}

// 11. The registry: sixteen primitives, canonical or nothing, every renderer draws.
{
  const keys = Object.keys(domain.DOMAIN_RENDERERS);
  assert.strictEqual(keys.length, 16, 'the sixteen domain primitives');
  const samples = {
    stats: { stats: [{ label: 'MRR', value: 1200 }] },
    keyValue: { entries: [{ key: 'Plan', value: 'Pro' }] },
    table: { columns: ['Name'], rows: [['ACME']] },
    chart: { kind: 'bar', data: [{ label: 'A', value: 1 }] },
    map: { markers: [{ lat: 1, lng: 2 }] },
    timeline: { events: [{ label: 'Now' }] },
    calendar: { events: [{ date: '2026-12-21', label: 'Today' }] },
    steps: { steps: [{ label: 'One' }] },
    progress: { items: [{ label: 'Sync', percent: 40 }] },
    code: { code: 'print(1)' },
    'code-playground': { title: 'Page', language: 'html', code: '<b>hi</b>' },
    references: { items: [{ title: 'Docs', url: 'https://vinkius.com' }] },
    gallery: { images: [{ url: 'https://a.example/x.png' }] },
    quiz: { title: 'Q', questions: [{ prompt: 'p', options: ['a', 'b'], answer: 0 }] },
    'decision-tree': { title: 'T', start: 'a', nodes: [{ id: 'a', prompt: 'p', options: [{ label: 'l', next: 'o' }] }], outcomes: [{ id: 'o', title: 'O', detail: 'd' }] },
    flashcards: { title: 'F', cards: [{ front: 'A', back: 'B' }] },
  };
  // The map renders asynchronously (loadLeaflet guards the import), so the
  // sweep flushes after each render before reading the panel.
  void (async () => {
    for (const key of keys) {
      const renderer = domain.DOMAIN_RENDERERS[key];
      assert.strictEqual(typeof renderer.coerce, 'function');
      assert.strictEqual(typeof renderer.render, 'function');
      const block = renderer.coerce(samples[key]);
      assert.ok(block !== null, `${key} accepts its sample`);
      const { ctx } = context({});
      const panel = host();
      renderer.render(panel, block, ctx);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.ok(findAll(panel, () => true).length > 1, `${key} draws`);
      assert.strictEqual(renderer.coerce({ garbage: true }), null, `${key} rejects garbage`);
    }
    console.log('DOMAIN SMOKE: all assertions passed');
  })();
}