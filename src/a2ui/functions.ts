/**
 * THE VINKIUS A2UI FUNCTIONS: what makes a surface a live dashboard.
 *
 * A2UI properties can compute their value from a function call
 * (`{"@call": "where", "args": {...}}`), and the renderer re-evaluates the
 * call whenever a bound path changes (https://a2ui.org/concepts/actions-and-functions/).
 * The model writes its data once into the surface's data model; every control
 * (a Select, a SegmentedControl, a TextField, a Slider) writes its value to a
 * path; every view (a Chart, a Table, a Grid of cards, a Metric) reads the
 * data through these functions with that path as an argument. Changing a
 * control reshapes every view in the browser, with no new agent turn.
 *
 * ONE DEFINITION, TWO SIDES. The agent catalog declares each function from
 * `VINKIUS_FUNCTIONS` (name, description, argument schema, return type) and
 * the renderer runs the same `run`. This file is copied byte for byte to
 * the Vinkius web app; it imports nothing.
 *
 * CLEARED MEANS ALL. A control the reader has not set (an empty string, null,
 * an empty array) filters nothing, so a Select with an "All" option bound to
 * the same path as `where` just works.
 *
 * `refresh` is declared here and runs elsewhere: its value comes from the
 * host (the shipped result, or a re-run of the recorded read-only capability).
 */

export type FunctionReturnType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any'

type JsonSchema = Record<string, unknown>

export interface VinkiusFunctionDefinition {
  readonly name: string
  readonly description: string
  readonly returnType: FunctionReturnType
  readonly args: Readonly<Record<string, JsonSchema>>
  readonly required: readonly string[]
  /** The pure implementation over resolved arguments. Absent for host-backed functions. */
  readonly run?: (args: Readonly<Record<string, unknown>>) => unknown
}

const DYNAMIC_VALUE = 'common_types.json#/$defs/DynamicValue'
const DYNAMIC_STRING = 'common_types.json#/$defs/DynamicString'
const DYNAMIC_NUMBER = 'common_types.json#/$defs/DynamicNumber'

const value = (description: string): JsonSchema => ({ $ref: DYNAMIC_VALUE, description })
const string = (description: string): JsonSchema => ({ $ref: DYNAMIC_STRING, description })
const number = (description: string): JsonSchema => ({ $ref: DYNAMIC_NUMBER, description })
const items = (description = 'The records: a data-model array ($/items) or another function\'s result.'): JsonSchema => value(description)

/** The most records any function returns, so one surface stays a chat message. */
export const MAX_FUNCTION_ITEMS = 5_000

// ── Reading values ─────────────────────────────────────────────────────────

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}

function asList(input: unknown): unknown[] {
  return Array.isArray(input) ? input.slice(0, MAX_FUNCTION_ITEMS) : []
}

/**
 * A dotted field path ("price.amount", "tags.0") read from one record; "" is
 * the record itself. A name step over a list reads that field of every entry,
 * so "labels.name" of a GitHub issue is the list of its label names (and a
 * filter or a group on it matches any of them).
 */
export function readField(record: unknown, field: unknown): unknown {
  const path = typeof field === 'string' ? field.trim() : ''
  if (!path) return record
  return readParts(record, path.split('.'))
}

function readParts(cursor: unknown, parts: readonly string[]): unknown {
  if (parts.length === 0) return cursor
  const [part, ...rest] = parts
  if (Array.isArray(cursor)) {
    if (typeof part === 'string' && /^\d+$/.test(part)) return readParts(cursor[Number(part)], rest)
    return cursor.flatMap((entry) => {
      const value = readParts(entry, parts)
      return value === undefined ? [] : Array.isArray(value) ? (value as unknown[]) : [value]
    })
  }
  if (isRecord(cursor) && typeof part === 'string' && Object.hasOwn(cursor, part)) return readParts(cursor[part], rest)
  return undefined
}

/** A control left unset: it filters nothing. */
function isCleared(input: unknown): boolean {
  return input === undefined || input === null || input === '' || (Array.isArray(input) && input.length === 0)
}

/** A number from a number or a numeric string ("1,240.5", "$12", "42%"); NaN when none. */
export function numeric(input: unknown): number {
  if (typeof input === 'number') return input
  if (typeof input === 'boolean') return input ? 1 : 0
  if (typeof input !== 'string') return Number.NaN
  const cleaned = input.replace(/[^\d.,eE+-]/g, '')
  if (!cleaned) return Number.NaN
  // "1.234,5" (comma decimal) and "1,234.5" (comma thousands) both read right.
  const normalized = /,\d{1,2}$/.test(cleaned) && !/\.\d{1,2}$/.test(cleaned)
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned.replace(/,/g, '')
  return Number(normalized)
}

type Primitive = string | number | bigint | boolean | symbol

function isPrimitive(value: unknown): value is Primitive {
  const t = typeof value
  return t === 'string' || t === 'number' || t === 'bigint' || t === 'boolean' || t === 'symbol'
}

/** The text of a primitive. Anything else serializes through JSON, so
 *  String() never sees an object and the '[object Object]' path stays
 *  unreachable. */
function textOf(value: unknown): string {
  if (isPrimitive(value)) return String(value)
  return JSON.stringify(value) ?? ''
}

/** Case- and accent-insensitive text for matching. */
function folded(input: unknown): string {
  if (input === undefined || input === null) return ''
  const text = typeof input === 'string' ? input : typeof input === 'object' ? JSON.stringify(input) : textOf(input)
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

function sameValue(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' || typeof right === 'number') {
    const a = numeric(left)
    const b = numeric(right)
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') return textOf(left) === textOf(right)
  return folded(left) === folded(right)
}

/** Order two values: numbers numerically, dates by time, anything else as text. */
function compareValues(left: unknown, right: unknown): number {
  const missingLeft = left === undefined || left === null || left === ''
  const missingRight = right === undefined || right === null || right === ''
  if (missingLeft || missingRight) return missingLeft === missingRight ? 0 : missingLeft ? 1 : -1
  const a = numeric(left)
  const b = numeric(right)
  const bothNumbers = (typeof left === 'number' || /^[\s$€£¥R+-]*[\d.,]+\s*%?$/.test(textOf(left)))
    && (typeof right === 'number' || /^[\s$€£¥R+-]*[\d.,]+\s*%?$/.test(textOf(right)))
  if (bothNumbers && Number.isFinite(a) && Number.isFinite(b)) return a - b
  const timeLeft = typeof left === 'string' && /^\d{4}-\d{2}/.test(left) ? Date.parse(left) : Number.NaN
  const timeRight = typeof right === 'string' && /^\d{4}-\d{2}/.test(right) ? Date.parse(right) : Number.NaN
  if (Number.isFinite(timeLeft) && Number.isFinite(timeRight)) return timeLeft - timeRight
  return folded(left).localeCompare(folded(right))
}

// ── The operations ─────────────────────────────────────────────────────────

const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'between', 'in'] as const
type Op = typeof OPS[number]

function matches(actual: unknown, op: Op, expected: unknown): boolean {
  // A record field that is itself a list ("tags") matches when any entry does.
  if (Array.isArray(actual) && op !== 'contains') return actual.some((entry) => matches(entry, op, expected))
  switch (op) {
    case 'eq':
    case 'in':
      return Array.isArray(expected) ? expected.some((entry) => sameValue(actual, entry)) : sameValue(actual, expected)
    case 'ne':
      return Array.isArray(expected) ? !expected.some((entry) => sameValue(actual, entry)) : !sameValue(actual, expected)
    case 'gt': return compareValues(actual, expected) > 0 && actual !== undefined
    case 'gte': return compareValues(actual, expected) >= 0 && actual !== undefined
    case 'lt': return compareValues(actual, expected) < 0 && actual !== undefined
    case 'lte': return compareValues(actual, expected) <= 0 && actual !== undefined
    case 'contains':
      return Array.isArray(actual)
        ? actual.some((entry) => folded(entry).includes(folded(expected)))
        : folded(actual).includes(folded(expected))
    case 'between': {
      // A between needs its two bounds: a scalar expected reads as no filter, never as "matches all".
      if (!Array.isArray(expected)) return false
      const low: unknown = expected[0]
      const high: unknown = expected[1]
      return (isCleared(low) || compareValues(actual, low) >= 0) && (isCleared(high) || compareValues(actual, high) <= 0)
    }
  }
}

export function where(list: unknown, field: unknown, expected: unknown, op: unknown = 'eq'): unknown[] {
  const records = asList(list)
  const operator = (OPS as readonly string[]).includes(String(op)) ? op as Op : 'eq'
  if (isCleared(expected) || (operator === 'between' && Array.isArray(expected) && expected.every(isCleared))) return records
  if (operator === 'eq' && folded(expected) === 'all') return records
  return records.filter((record) => matches(readField(record, field), operator, expected))
}

export function search(list: unknown, query: unknown, fields?: unknown): unknown[] {
  const records = asList(list)
  const terms = folded(query).split(/\s+/).filter(Boolean)
  if (terms.length === 0) return records
  const names = Array.isArray(fields) ? fields.filter((name): name is string => typeof name === 'string') : []
  return records.filter((record) => {
    const haystack = names.length > 0 ? names.map((name) => folded(readField(record, name))).join(' ') : folded(record)
    return terms.every((term) => haystack.includes(term))
  })
}

export function sortBy(list: unknown, field: unknown, order: unknown = 'asc'): unknown[] {
  const records = asList(list)
  if (typeof field !== 'string' || !field.trim()) return records
  // "-price" sorts descending, like a sort control's value often reads.
  const descendingByName = field.trim().startsWith('-')
  const path = descendingByName ? field.trim().slice(1) : field
  const descending = descendingByName || String(order).toLowerCase() === 'desc'
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => {
      const delta = compareValues(readField(a.record, path), readField(b.record, path))
      return (descending ? -delta : delta) || a.index - b.index
    })
    .map((entry) => entry.record)
}

export function take(list: unknown, count: unknown, offset: unknown = 0): unknown[] {
  const records = asList(list)
  const start = Math.max(0, Math.trunc(numeric(offset)) || 0)
  const size = numeric(count)
  return Number.isFinite(size) && size >= 0 ? records.slice(start, start + Math.trunc(size)) : records.slice(start)
}

export function pluck(list: unknown, field: unknown): unknown[] {
  return asList(list).map((record) => readField(record, field))
}

export function count(list: unknown): number {
  return Array.isArray(list) ? list.length : isRecord(list) ? Object.keys(list).length : 0
}

const AGGREGATES = ['count', 'sum', 'avg', 'min', 'max'] as const
type Aggregate = typeof AGGREGATES[number]

function reduceValues(values: readonly unknown[], op: Aggregate): number {
  if (op === 'count') return values.length
  const numbers = values.map(numeric).filter(Number.isFinite)
  if (numbers.length === 0) return 0
  switch (op) {
    case 'sum': return numbers.reduce((sum, entry) => sum + entry, 0)
    case 'avg': return numbers.reduce((sum, entry) => sum + entry, 0) / numbers.length
    case 'min': return Math.min(...numbers)
    case 'max': return Math.max(...numbers)
  }
}

function aggregateOf(op: unknown): Aggregate {
  return (AGGREGATES as readonly string[]).includes(String(op)) ? op as Aggregate : 'count'
}

/** Round a computed number for display (avoids 0.30000000000000004 in a label). */
function tidy(input: number): number {
  return Number.isFinite(input) ? Math.round(input * 1e6) / 1e6 : 0
}

export function total(list: unknown, op: unknown = 'sum', field?: unknown): number {
  const aggregate = aggregateOf(op)
  const records = asList(list)
  return tidy(reduceValues(aggregate === 'count' ? records : records.map((record) => readField(record, field)), aggregate))
}

const BUCKETS = ['day', 'week', 'month', 'year'] as const
type Bucket = typeof BUCKETS[number]

/**
 * The calendar bucket a timestamp falls in, as a sortable label ("2026-09",
 * "2026-W36"): an ISO date or datetime, or epoch seconds or milliseconds as
 * connectors return them. Null when the value is no date.
 */
export function dateBucket(input: unknown, unit: unknown): string | null {
  const epoch = typeof input === 'number' ? input : typeof input === 'string' && /^\d{9,13}$/.test(input.trim()) ? Number(input) : Number.NaN
  const time = Number.isFinite(epoch)
    ? (epoch < 1e11 ? epoch * 1000 : epoch)
    : typeof input === 'string' && /^\d{4}-\d{2}/.test(input) ? Date.parse(input.length === 7 ? `${input}-01` : input) : Number.NaN
  if (!Number.isFinite(time)) return null
  const date = new Date(time)
  const iso = date.toISOString()
  switch ((BUCKETS as readonly string[]).includes(String(unit)) ? unit as Bucket : 'day') {
    case 'year': return iso.slice(0, 4)
    case 'month': return iso.slice(0, 7)
    case 'week': {
      // ISO 8601 week: the week belongs to the year of its Thursday.
      const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
      day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
      const week = Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7)
      return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
    }
    case 'day': return iso.slice(0, 10)
  }
}

/**
 * Records grouped by one field into Chart data: [{label, value}] in first-seen
 * order, or by value when `order` is "desc"/"asc". A record whose group field
 * is a list counts in each of its entries. `bucket` groups a timestamp field
 * by day, week, month or year (in chronological order); `scale` divides each
 * value (100 turns cents into units).
 */
export function aggregate(
  list: unknown,
  by: unknown,
  op: unknown = 'count',
  field?: unknown,
  order: unknown = 'none',
  bucket?: unknown,
  scale?: unknown,
): { label: string; value: number }[] {
  const operation = aggregateOf(op)
  const bucketed = (BUCKETS as readonly string[]).includes(String(bucket))
  const divisor = numeric(scale)
  const groups = new Map<string, unknown[]>()
  for (const record of asList(list)) {
    const raw = readField(record, by)
    const keys = Array.isArray(raw) ? raw : [raw]
    for (const key of keys) {
      if (key === undefined || key === null || key === '') continue
      const label = bucketed ? dateBucket(key, bucket) : typeof key === 'object' ? JSON.stringify(key) : String(key)
      if (label === null) continue
      const values = groups.get(label) ?? []
      values.push(operation === 'count' ? record : readField(record, field))
      groups.set(label, values)
    }
  }
  const scaled = (input: number) => (Number.isFinite(divisor) && divisor !== 0 && operation !== 'count' ? input / divisor : input)
  const data = [...groups].map(([label, values]) => ({ label, value: tidy(scaled(reduceValues(values, operation))) }))
  if (bucketed && String(order).toLowerCase() === 'none') return data.sort((a, b) => a.label.localeCompare(b.label))
  const direction = String(order).toLowerCase()
  if (direction === 'desc') data.sort((a, b) => b.value - a.value)
  else if (direction === 'asc') data.sort((a, b) => a.value - b.value)
  else if (direction === 'label') data.sort((a, b) => compareValues(a.label, b.label))
  return data
}

/**
 * Select / SegmentedControl options from the records: [{label, value}] for
 * every distinct value of `field`, sorted, with an optional first option
 * whose value is "" (all).
 */
export function options(list: unknown, field: unknown, allLabel?: unknown): { label: string; value: string }[] {
  const seen = new Map<string, string>()
  for (const record of asList(list)) {
    const raw = readField(record, field)
    for (const entry of Array.isArray(raw) ? raw : [raw]) {
      if (entry === undefined || entry === null || entry === '' || typeof entry === 'object') continue
      const text = String(entry)
      if (!seen.has(folded(text))) seen.set(folded(text), text)
    }
  }
  const values = [...seen.values()].sort((a, b) => compareValues(a, b))
  const all = typeof allLabel === 'string' && allLabel.trim() ? [{ label: allLabel.trim(), value: '' }] : []
  return [...all, ...values.map((entry) => ({ label: entry, value: entry }))]
}

/** A value inside an object or a list: get($/datasets, $/state/range), get($/selected, "price.amount"). */
export function get(container: unknown, key: unknown, fallback?: unknown): unknown {
  const found = typeof key === 'number' ? readField(container, String(key)) : readField(container, key)
  return found === undefined ? fallback ?? null : found
}

/** The first record whose field equals the value (the item a click selected). */
export function find(list: unknown, field: unknown, expected: unknown): unknown {
  if (isCleared(expected)) return null
  return asList(list).find((record) => sameValue(readField(record, field), expected)) ?? null
}

export function equals(left: unknown, right: unknown): boolean {
  return sameValue(left, right)
}

export function includes(list: unknown, expected: unknown): boolean {
  if (Array.isArray(list)) return list.some((entry) => sameValue(entry, expected))
  return typeof list === 'string' && folded(list).includes(folded(expected))
}

export function ifElse(condition: unknown, whenTrue: unknown, otherwise: unknown = null): unknown {
  const truthy = isRecord(condition) && 'valid' in condition ? condition.valid === true : Boolean(condition) && condition !== 'false' && condition !== '0'
  return truthy ? whenTrue : otherwise
}

const CALC_OPS = ['add', 'sub', 'mul', 'div', 'pct', 'round', 'min', 'max'] as const

/** Arithmetic on bound values: calc($/qty, "mul", $/price), calc($/part, "pct", $/whole). */
export function calc(left: unknown, op: unknown, right: unknown = 0): number {
  const a = numeric(left)
  const b = numeric(right)
  const operation = (CALC_OPS as readonly string[]).includes(String(op)) ? String(op) : 'add'
  if (!Number.isFinite(a)) return 0
  switch (operation) {
    case 'add': return tidy(a + (Number.isFinite(b) ? b : 0))
    case 'sub': return tidy(a - (Number.isFinite(b) ? b : 0))
    case 'mul': return tidy(a * (Number.isFinite(b) ? b : 0))
    case 'div': return Number.isFinite(b) && b !== 0 ? tidy(a / b) : 0
    case 'pct': return Number.isFinite(b) && b !== 0 ? tidy((a / b) * 100) : 0
    case 'round': {
      const digits = Number.isFinite(b) ? Math.max(0, Math.min(6, Math.trunc(b))) : 0
      return Math.round(a * 10 ** digits) / 10 ** digits
    }
    case 'min': return Number.isFinite(b) ? Math.min(a, b) : a
    case 'max': return Number.isFinite(b) ? Math.max(a, b) : a
    default: return a
  }
}

export function join(list: unknown, separator: unknown = ', '): string {
  const glue = typeof separator === 'string' ? separator.slice(0, 8) : ', '
  return asList(list).filter((entry) => !isCleared(entry)).map((entry) => (typeof entry === 'object' ? JSON.stringify(entry) : textOf(entry))).join(glue)
}

/**
 * One field of each record kept or renamed into a new shape, so one dataset
 * feeds a view that expects other keys: project($/flights, {label: "carrier",
 * value: "price"}) is Chart data.
 */
export function project(list: unknown, fields: unknown): Record<string, unknown>[] {
  if (!isRecord(fields)) return asList(list).filter(isRecord)
  const mapping = Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return asList(list).map((record) => Object.fromEntries(mapping.map(([key, path]) => [key, readField(record, path)])))
}

/**
 * Several numeric fields of each record as named Chart series, one value per
 * record in record order: series($/days, {High: "high", Low: "low"}) beside
 * categories=pluck($/days, "day") draws two lines over the same days.
 */
export function series(list: unknown, fields: unknown): { name: string; values: number[] }[] {
  if (!isRecord(fields)) return []
  const records = asList(list)
  return Object.entries(fields)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([name, path]) => ({ name, values: records.map((record) => tidy(numeric(readField(record, path)))) }))
}

// ── The catalog declarations ───────────────────────────────────────────────

const FIELD = string('Field name of each record; a dotted path reads nested values ("price.amount", "address.city").')
const OP = {
  type: 'string',
  enum: [...OPS],
  description: 'Comparison (default "eq"): eq/in (an array value matches any), ne, gt, gte, lt, lte, contains (text), between (value [low, high]).',
}
const AGGREGATE_OP = { type: 'string', enum: [...AGGREGATES], description: 'count (default), sum, avg, min or max of the field.' }

export const VINKIUS_FUNCTIONS: readonly VinkiusFunctionDefinition[] = [
  {
    name: 'where',
    description: 'Keeps the records whose field matches a value. Bind the value to a control ($/filters/x) and the view narrows as the reader picks; an unset control ("", null, []) or "all" keeps every record.',
    returnType: 'array',
    args: { items: items(), field: FIELD, value: value('What to match, usually a control\'s bound path.'), op: OP },
    required: ['items', 'field', 'value'],
    run: (args) => where(args.items, args.field, args.value, args.op),
  },
  {
    name: 'search',
    description: 'Keeps the records that contain every word of a query (case- and accent-insensitive), in the named fields or anywhere. Bind query to a TextField.',
    returnType: 'array',
    args: { items: items(), query: string('The query, usually $/filters/q.'), fields: value('Field names to search; omit to search every field.') },
    required: ['items', 'query'],
    run: (args) => search(args.items, args.query, args.fields),
  },
  {
    name: 'sortBy',
    description: 'Orders the records by a field (numbers, dates and text each order correctly). Bind field to a sort control; "-price" sorts descending.',
    returnType: 'array',
    args: { items: items(), field: FIELD, order: { type: 'string', enum: ['asc', 'desc'], description: 'asc (default) or desc.' } },
    required: ['items', 'field'],
    run: (args) => sortBy(args.items, args.field, args.order),
  },
  {
    name: 'take',
    description: 'The first count records (after offset): a top-N view, or a page.',
    returnType: 'array',
    args: { items: items(), count: number('How many.'), offset: number('How many to skip first.') },
    required: ['items', 'count'],
    run: (args) => take(args.items, args.count, args.offset),
  },
  {
    name: 'aggregate',
    description: 'Groups the records by a field into Chart data [{label, value}]: count per group, or sum/avg/min/max of another field. Feed it the same filtered records the rest of the page shows.',
    returnType: 'array',
    args: {
      items: items(),
      by: string('The field that names each group (category, month, status).'),
      op: AGGREGATE_OP,
      field: string('The numeric field to sum/avg/min/max.'),
      order: { type: 'string', enum: ['none', 'desc', 'asc', 'label'], description: 'none keeps first-seen order (time series); desc/asc by value (rankings); label alphabetically.' },
      bucket: { type: 'string', enum: [...BUCKETS], description: 'Groups a timestamp field (ISO date or epoch) by day, week, month or year, in time order: aggregate($/invoices, "created", "sum", "amount", bucket="month").' },
      scale: { type: 'number', description: 'Divisor applied to each value (100 turns cents into units).' },
    },
    required: ['items', 'by'],
    run: (args) => aggregate(args.items, args.by, args.op, args.field, args.order, args.bucket, args.scale),
  },
  {
    name: 'series',
    description: 'Several numeric fields of each record as named Chart series, one value per record: Chart(categories=pluck($/view/days, "day"), series=series($/view/days, {High: "high", Low: "low"})).',
    returnType: 'array',
    args: { items: items(), fields: { type: 'object', additionalProperties: { type: 'string' }, description: 'Series name → numeric field path.' } },
    required: ['items', 'fields'],
    run: (args) => series(args.items, args.fields),
  },
  {
    name: 'total',
    description: 'One number over the records: count, or sum/avg/min/max of a field. A Metric value that follows the filters.',
    returnType: 'number',
    args: { items: items(), op: AGGREGATE_OP, field: string('The numeric field.') },
    required: ['items'],
    run: (args) => total(args.items, args.op ?? 'sum', args.field),
  },
  {
    name: 'count',
    description: 'How many records (or keys).',
    returnType: 'number',
    args: { items: items() },
    required: ['items'],
    run: (args) => count(args.items),
  },
  {
    name: 'options',
    description: 'Select or SegmentedControl options from the records: every distinct value of a field, with an optional first "all" option (value "").',
    returnType: 'array',
    args: { items: items(), field: FIELD, allLabel: string('Label of the first option that clears the filter (e.g. "All categories").') },
    required: ['items', 'field'],
    run: (args) => options(args.items, args.field, args.allLabel),
  },
  {
    name: 'pluck',
    description: 'One field of every record, as a list (Chart categories, a joined label).',
    returnType: 'array',
    args: { items: items(), field: FIELD },
    required: ['items', 'field'],
    run: (args) => pluck(args.items, args.field),
  },
  {
    name: 'project',
    description: 'Renames fields so one dataset feeds a view that expects other keys: project($/items, {label: "name", value: "price"}) is Chart data.',
    returnType: 'array',
    args: { items: items(), fields: { type: 'object', additionalProperties: { type: 'string' }, description: 'New key → source field path.' } },
    required: ['items', 'fields'],
    run: (args) => project(args.items, args.fields),
  },
  {
    name: 'get',
    description: 'A value inside an object or list by key or dotted path: switch a whole dataset with a control (get($/series, $/state/metric)) or read one field of a selected record.',
    returnType: 'any',
    args: { from: value('The object or list.'), key: string('The key, index or dotted path.'), fallback: value('Value when nothing is there.') },
    required: ['from', 'key'],
    run: (args) => get(args.from, args.key, args.fallback),
  },
  {
    name: 'find',
    description: 'The first record whose field equals a value: the item the reader selected (find($/items, "id", $/state/selected)), for a detail panel.',
    returnType: 'any',
    args: { items: items(), field: FIELD, value: value('The value to match.') },
    required: ['items', 'field', 'value'],
    run: (args) => find(args.items, args.field, args.value),
  },
  {
    name: 'equals',
    description: 'True when two values are equal (numbers numerically, text case-insensitively).',
    returnType: 'boolean',
    args: { left: value('First value.'), right: value('Second value.') },
    required: ['left', 'right'],
    run: (args) => equals(args.left, args.right),
  },
  {
    name: 'includes',
    description: 'True when a list holds the value, or a text contains it.',
    returnType: 'boolean',
    args: { items: value('A list or a text.'), value: value('The value.') },
    required: ['items', 'value'],
    run: (args) => includes(args.items, args.value),
  },
  {
    name: 'ifElse',
    description: 'One of two values by a condition: a label, a tone or a dataset that depends on a control.',
    returnType: 'any',
    // `whenTrue`/`whenFalse`, never `then`: an argument object with a `then`
    // key reads as a promise to anything that checks for thenables.
    args: { condition: value('A boolean, usually equals(...) or a bound Switch.'), whenTrue: value('Value when true.'), whenFalse: value('Value when false.') },
    required: ['condition', 'whenTrue'],
    run: (args) => ifElse(args.condition, args.whenTrue, args.whenFalse),
  },
  {
    name: 'calc',
    description: 'Arithmetic on bound values: add, sub, mul, div, pct (left as a percent of right), round (right = digits), min, max. A total that follows a Quantity: calc($/qty, "mul", 18.5).',
    returnType: 'number',
    args: { left: value('Left operand.'), op: { type: 'string', enum: [...CALC_OPS], description: 'The operation.' }, right: value('Right operand.') },
    required: ['left', 'op'],
    run: (args) => calc(args.left, args.op, args.right),
  },
  {
    name: 'join',
    description: 'A list joined into one text.',
    returnType: 'string',
    args: { items: value('The list.'), separator: { type: 'string', description: 'Separator (default ", ").' } },
    required: ['items'],
    run: (args) => join(args.items, args.separator),
  },
  {
    name: 'refresh',
    description: 'The structured result of a recorded read-only capability call, re-run with changed arguments when a bound control changes: refresh("<source_id>", {month: $/filters/month}) fetches that month from the same connector, with no new agent turn. Until a control changes it returns the recorded result. Read its records with get(...), then shape them with where, aggregate and the rest. Only for source_ids of read capabilities this run called.',
    returnType: 'any',
    args: {
      source: { type: 'string', description: 'source_id of the recorded capability result (as the data digest shows).' },
      args: { type: 'object', additionalProperties: { $ref: DYNAMIC_VALUE }, description: 'Arguments that replace the recorded call\'s, each usually bound to a control.' },
    },
    required: ['source'],
  },
]

/** The host-backed function the renderer resolves from shipped results or the refresh endpoint. */
export const REFRESH_FUNCTION = 'refresh'

/** Data-model key (host-owned) under which the delivery ships each refreshed source's recorded result. */
export const REFRESH_RESULTS_KEY = '_results'

export interface RefreshResult {
  /** The arguments of the recorded call. */
  readonly args: Readonly<Record<string, unknown>>
  /** Its structured result. */
  readonly data: unknown
}

/** Deep equality over JSON values (object key order ignored): are these the recorded arguments? */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry, index) => sameJson(entry, right[index]))
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    return [...keys].every((key) => sameJson(left[key], right[key]))
  }
  return false
}

/** The arguments a refresh call runs with: the recorded call's, with every set override applied. */
export function refreshArguments(recorded: Readonly<Record<string, unknown>>, overrides: unknown): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...recorded }
  if (!isRecord(overrides)) return merged
  for (const [key, entry] of Object.entries(overrides)) {
    // A cleared control drops the argument rather than sending "" to a connector.
    if (isCleared(entry)) delete merged[key]
    else merged[key] = entry
  }
  return merged
}
