/* Behavioral smoke for the A2UI binding layer (source projection).
 * Run: node test-harness/a2ui-binding-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const binding = requireFromPlugin(path.join(tmp, 'a2ui-check', 'binding-bundle.js'));

const resolver = (records) => ({ get: (id) => (id === 'customer' ? records : undefined) });

// 1. boundSourceId keys on type + source (the SPEC form). An inline block with
//    no source is null.
assert.strictEqual(binding.boundSourceId({ type: 'table', rows: [] }), null, 'no source = not bound');
assert.strictEqual(binding.boundSourceId({ type: 'widget', source: 'customer' }), null, 'only table/stats/chart/keyValue bind');
assert.deepStrictEqual(binding.boundSourceId({ type: 'table', source: '  customer  ' }), { type: 'table', id: 'customer' }, 'source trims to the id');

// 2. readPath: dictionary access, numeric segments index arrays.
const rec = { customer: { name: 'Acme', address: { city: 'Lisbon' } }, tags: ['a', 'b'] };
assert.strictEqual(binding.readPath(rec, ['customer', 'name']), 'Acme');
assert.strictEqual(binding.readPath(rec, ['tags', '1']), 'b');
assert.strictEqual(binding.readPath(rec, ['missing', 'deep']), undefined);

// 3. materializeTable: columns, cells (money + date + boolean pills), sort, limit.
{
  const records = [
    { number: 'INV-1', amount_due: 12500, status: 'succeeded', created: 1767225600, url: 'https://x.test/1' },
    { number: 'INV-2', amount_due: 9800, status: 'failed', created: 1769904000, disputed: true },
  ];
  const out = binding.materializeBlock({
    type: 'table',
    source: 'customer',
    columns: [
      { field: 'number', label: 'Invoice', href: 'url' },
      { field: 'amount_due', label: 'Amount', format: { kind: 'currency', code: 'USD', scale: 100 } },
      { field: 'status' },
      { field: 'created' },
      { field: 'disputed' },
    ],
    sort: { field: 'amount_due', order: 'desc' },
  }, resolver(records));
  assert.ok(out !== null, 'the bound table materializes');
  assert.deepStrictEqual(out.columns, ['Invoice', 'Amount', 'Status', 'Created', 'Disputed']);
  // Descending sort puts INV-1 (125.00) first.
  assert.strictEqual(out.rows[0][0].text, 'INV-1');
  assert.strictEqual(out.rows[0][0].href, 'https://x.test/1', 'the href column links the cell');
  assert.strictEqual(out.rows[0][1], '$125.00', 'money scales by 100');
  // The date field names a moment, so the epoch renders as a datetime.
  assert.strictEqual(out.rows[0][3], '2026-01-01 00:00 UTC');
  // The boolean whose field reads bad becomes a toned Yes pill.
  assert.deepStrictEqual(out.rows[1][4], { kind: 'text', text: 'Yes', tone: 'bad' });
  // The other row's disputed cell holds nothing.
  assert.strictEqual(out.rows[0][4], '');
  assert.strictEqual(out.rows.length, 2);
}

// 4. materializeChart: monthly bucket of a sum.
{
  const records = [
    { created: 1767225600, amount: 100 },
    { created: 1769904000, amount: 50 },
    { created: 1772323200, amount: 25 },
  ];
  const out = binding.materializeBlock({
    type: 'chart',
    source: 'customer',
    label: { field: 'created', date: 'month' },
    value: { op: 'sum', field: 'amount', scale: 100 },
  }, resolver(records));
  assert.ok(out !== null);
  assert.strictEqual(out.kind, 'bar');
  assert.deepStrictEqual(out.data, [
    { label: '2026-01', value: 1 },
    { label: '2026-02', value: 0.5 },
    { label: '2026-03', value: 0.25 },
  ], 'buckets month, scales by 100, chronological');
}

// 5. Live filters narrow before projection: a cleared filter shows everything.
{
  const records = [{ status: 'succeeded' }, { status: 'failed' }];
  const cleared = binding.materializeBlock({
    type: 'table', source: 'customer',
    columns: [{ field: 'status' }],
    filters: [{ field: 'status', value: '' }],
  }, resolver(records));
  assert.strictEqual(cleared.rows.length, 2, 'a cleared filter shows everything');
  const narrowed = binding.materializeBlock({
    type: 'table', source: 'customer',
    columns: [{ field: 'status' }],
    filters: [{ field: 'status', value: 'failed' }],
  }, resolver(records));
  assert.strictEqual(narrowed.rows.length, 1, 'a set filter narrows to one');
}

// 6. An unresolvable source drops the block (never a fabricated zero).
assert.strictEqual(binding.materializeBlock({ type: 'table', source: 'nope', columns: [{ field: 'x' }] }, resolver([])), null);

// 7. materializeStats: a metric with a delta trends against the previous bucket.
{
  const records = [
    { created: 1767225600, amount: 100 },
    { created: 1769904000, amount: 150 },
  ];
  const out = binding.materializeBlock({
    type: 'stats',
    source: 'customer',
    metrics: [{ label: 'Revenue', op: 'sum', field: 'amount', format: { kind: 'currency', code: 'USD', scale: 100 }, delta: { field: 'created', bucket: 'month' } }],
  }, resolver(records));
  assert.ok(out !== null, 'the KPI strip materializes');
  assert.strictEqual(out.stats.length, 1);
  assert.strictEqual(out.stats[0].value, '$1.50', 'the latest bucket headlines, scaled');
  assert.match(out.stats[0].hint ?? '', /vs/, 'the delta carries the comparison hint');
  assert.strictEqual(out.stats[0].trend, 'up');
}

// 8. The canonicalizer accepts the materialized shape.
{
  const records = [{ number: 'A', status: 'succeeded' }];
  const block = binding.materializeBlock({ type: 'table', source: 'customer', columns: ['number', 'status'] }, resolver(records));
  const table = binding.canonicalTableBlock(block);
  assert.ok(table !== null, 'the materialized block survives canonicalization');
  assert.deepStrictEqual(table.columns, ['Number', 'Status']);
  assert.strictEqual(table.rows[0][0].text, 'A');
  assert.strictEqual(table.rows[0][1].tone, 'ok', 'the status word tones itself');
}

console.log('BINDING SMOKE: all assertions passed');