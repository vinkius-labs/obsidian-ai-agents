/* Smoke test for the A2UI binder port (step 1-2 evidence). Run: node test-harness/a2ui-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const model = requireFromPlugin(path.join(tmp, 'a2ui-check', 'model-bundle.js'));
const refresh = requireFromPlugin(path.join(tmp, 'a2ui-check', 'refresh-bundle.js'));
const fn = requireFromPlugin(path.join(tmp, 'a2ui-check', 'functions-bundle.js'));

(async () => {
  // 1. Pointer semantics
  const doc = { data: { filters: { plan: 'free' }, 'a/b': 1, items: [{ label: 'A', value: 1 }] } };
  assert.strictEqual(model.readPointer(doc.data, '/filters/plan'), 'free');
  assert.strictEqual(model.readPointer(doc.data, '/a~1b'), 1, '~1 unescapes to /');
  assert.strictEqual(model.readPointer(doc.data, '/items/0/label'), 'A');
  const written = model.writePointer(doc.data, '/filters/plan', 'pro');
  assert.strictEqual(written.filters.plan, 'pro');
  assert.strictEqual(doc.data.filters.plan, 'free', 'writePointer is immutable');
  // proto pollution blocked
  const polluted = model.writePointer({}, '/__proto__/ poisoned', true);
  assert.strictEqual(({}).poisoned, undefined, '__proto__ write must not poison');

  // 2. absolutePath
  assert.strictEqual(model.absolutePath('filters/plan', '/'), '/filters/plan');
  assert.strictEqual(model.absolutePath('/filters/plan', '/x'), '/filters/plan');

  // 3. promptFollowUpText
  assert.strictEqual(
    model.promptFollowUpText({ text: 'Show invoices', period: '2026-11', n: 2 }),
    'Show invoices\n\nperiod: 2026-11\nn: 2',
  );
  assert.strictEqual(model.promptFollowUpText({ text: '  ' }), null);

  // 4. Binder: dependency graph + two-way
  const holder = { components: new Map([['root', { id: 'root', component: 'Column', children: ['c1'] }]]), rootId: 'root', data: { filters: { plan: 'free' } } };
  const binder = new model.SurfaceBinder(holder);
  const hits = [];
  binder.subscribe('/filters', () => hits.push('filters'));
  binder.subscribe('/filters/plan', () => hits.push('plan'));
  binder.subscribe('/other', () => hits.push('other'));
  binder.setValue('/filters/plan', 'pro');
  assert.deepStrictEqual(hits.sort(), ['filters', 'plan']);
  assert.strictEqual(binder.read('/filters/plan'), 'pro');
  const bound = binder.bind({ id: 'c1', component: 'Select', select: { '@path': '/filters/plan' } }, 'select');
  assert.strictEqual(bound.bound, true);
  assert.strictEqual(bound.value, 'pro');
  bound.set('free');
  assert.strictEqual(binder.read('/filters/plan'), 'free');
  assert.strictEqual(binder.bind({ id: 'c2', component: 'Text', text: 'hi' }, 'text').bound, false);

  // 5. pathsUsed / watch
  const c = { id: 'c1', component: 'Chart', source: 'sales', filters: [{ field: 'plan', value: { '@path': '/filters/plan' } }] };
  assert.deepStrictEqual(binder.pathsUsed(c), ['/filters/plan']);
  let invalidated = 0;
  const off = binder.watch(c, () => { invalidated++; });
  binder.setValue('/filters/plan', 'pro');
  assert.strictEqual(invalidated, 1);
  off();
  binder.setValue('/filters/plan', 'free');
  assert.strictEqual(invalidated, 1, 'unwatched stops notifications');

  // 6. Functions via runFunction (pure catalog) + helpers
  assert.strictEqual(binder.runFunction('calc', { left: 2, op: 'mul', right: 21 }), 42);
  assert.strictEqual(fn.numeric('1,240.5'), 1240.5);
  assert.strictEqual(fn.numeric('42%'), 42);
  const rows = [{ plan: 'free', n: 1 }, { plan: 'pro', n: 2 }];
  assert.strictEqual(
    JSON.stringify(binder.runFunction('where', { items: rows, field: 'plan', value: 'pro' })),
    JSON.stringify([{ plan: 'pro', n: 2 }]),
  );
  assert.deepStrictEqual(fn.where(rows, 'plan', ''), rows, 'cleared control keeps every record');
  assert.strictEqual(binder.runFunction('unknown-fn', {}), undefined, 'unknown names resolve undefined');

  // 7. buildSurface: reduce + repair
  const messages = JSON.stringify([
    { createSurface: { surfaceId: 'answer', components: [
      { id: 'root', component: 'Column', children: ['t', 'bad'] },
      { id: 't', component: 'Text', text: 'hi' },
      { id: 'bad', component: 'Mystery' },
    ], dataModel: { filters: { plan: 'free' } } } },
    { updateDataModel: { surfaceId: 'answer', path: '/filters/plan', value: 'pro' } },
  ]);
  const structural = model.buildSurface(messages, (comp) => comp.component !== 'Mystery');
  assert.ok(structural.document !== null);
  assert.strictEqual(structural.document?.components.has('bad'), false);
  assert.deepStrictEqual(structural.dropped, ['bad']);
  assert.strictEqual(structural.document?.data.filters.plan, 'pro');
  assert.strictEqual(structural.document?.rootId, 'root');
  const empty = model.buildSurface('{oops');
  assert.strictEqual(empty.document, null);

  // 8. liveSources + refreshResults read through the binder
  const liveHolder = {
    components: new Map(),
    rootId: null,
    data: { _sources: { sales: [{ a: 1 }] }, _results: { sales: { args: { m: 1 }, data: 'D' } } },
  };
  const liveBinder = new model.SurfaceBinder(liveHolder);
  assert.strictEqual(liveBinder.liveSources().sales.length, 1);
  assert.strictEqual(liveBinder.refreshResults().sales.data, 'D');

  // 9. RefreshRunner: recorded first, merge compare, debounce, failure cooldown
  let calls = [];
  const runner = new refresh.RefreshRunner({
    a2uiRefresh: (source, args) => { calls.push([source, args]); return Promise.resolve({ data: { ok: true }, args }); },
  });
  const recorded = { args: { month: '2026-11' }, data: { rows: 1 } };
  let out = await runner.execute('cap1', { month: '2026-11' }, recorded);
  assert.strictEqual(out.data.rows, 1, 'same args settle on the recorded result');
  assert.strictEqual(calls.length, 0, 'no network when recorded matches');
  const start = Date.now();
  out = await runner.execute('cap1', { month: '2026-12' }, recorded);
  assert.ok(Date.now() - start >= 280, 'debounced ~300ms');
  assert.strictEqual(out.data.ok, true);
  assert.deepStrictEqual(calls.at(-1), ['cap1', { month: '2026-12' }]);
  out = await runner.execute('cap1', { month: '2026-12' });
  calls = [];
  out = await runner.execute('cap1', { month: '2026-12' }, recorded);
  assert.strictEqual(calls.length, 0, 'cache hits avoid the client');
  let netCalls = 0;
  const hammer = new refresh.RefreshRunner({ a2uiRefresh: () => { netCalls++; return Promise.reject(new Error('404 not found')); } });
  const failed = await hammer.execute('cap2', {});
  assert.strictEqual(failed.error, '404 not found');
  const again = await hammer.execute('cap2', {});
  assert.strictEqual(again.error, 'The refresh did not run. Try again in a moment.', 'the cooldown holds the retry');
  assert.strictEqual(netCalls, 1, 'a failed key never re-hammers the runtime inside its window');
  await new Promise((resolve) => setTimeout(resolve, 650));
  const retried = await hammer.execute('cap2', {});
  assert.strictEqual(retried.error, '404 not found', 'after the cooldown the retry re-runs');
  assert.strictEqual(netCalls, 2, 'the retry reached the runtime once');

  console.log('SMOKE: all assertions passed');
})().catch((error) => { console.error('SMOKE FAILED:', error); process.exit(1); });