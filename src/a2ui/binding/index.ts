/**
 * THE BINDING LAYER: the plugin's read of the source-binding vocabulary. It
 * parses the specs a model writes inside a bound block (`source`, `columns`,
 * `metrics`, `filters`, `where`, `sort`, `label`, `value`, `drill`, `expand`)
 * and projects a source's records into the inline shape the canonicalizers
 * already accept. Mirrors the Vinkius web app.
 */

export {
  parseChartValue,
  parseColumn,
  parseFieldPath,
  parseFilters,
  parseFormat,
  parseGroupSpec,
  parseMetric,
  parseSort,
  parseWhere,
  isDateBucket,
  type ChartValueSpec,
  type ColumnSpec,
  type DateBucket,
  type FieldPath,
  type FilterSpec,
  type FilterValue,
  type FormatSpec,
  type GroupSpec,
  type LookupSpec,
  type MetricSpec,
  type SortSpec,
  type WhereSpec,
} from './types';
export {
  MAX_RECORD_SCAN_DEPTH,
  groupKeyOf,
  readPath,
  selectRecords,
  applyFilters,
  applySort,
  applyWhere,
  type GroupKey,
  type RecordSelection,
  type SourceResolver,
} from './resolve';
export { formatBoundValue, parseTimestamp, rawToString } from './format';
export {
  boundSourceId,
  materializeBlock,
  type BoundBlockType,
} from './project';