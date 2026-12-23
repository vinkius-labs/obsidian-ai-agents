/** Ported from the Vinkius web app (logic identical). */

import { asArray } from './helpers';
import { coerceStat, type Stat } from './stat';

export interface StatsBlock {
  type: 'stats';
  stats: Stat[];
}

function fromList(list: unknown): StatsBlock | null {
  const stats = asArray(list).map(coerceStat).filter((s): s is Stat => s !== null);
  return stats.length > 0 ? { type: 'stats', stats } : null;
}

export function canonicalStatsBlock(record: Record<string, unknown>): StatsBlock | null {
  return fromList(record.stats ?? record.items);
}

export { fromList as coerceStatsList };