/** The cloud's number formats (CanvasContextIndicator): one decimal on the
 *  percent, two to six on the dollar amount. The formatters are built once,
 *  as the cloud's are, because the card re-formats on every live frame. */

import { ApiError } from './http';

const PERCENT = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 1,
});

const USD = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

export function formatPercent(ratio: number): string {
  return PERCENT.format(ratio);
}

export function formatUsd(value: number): string {
  return USD.format(value);
}

/** A byte count in the units a reader scans: 512 B, 4.2 MB, 1.1 GB. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    const gb = bytes / (1024 * 1024 * 1024);
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const kb = bytes / 1024;
    return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

/** The one line a failed call leaves in the UI: the API's sentence when the
 *  wire carries one, the error's own message otherwise, a calm fallback when
 *  neither exists. The engine and the store share it so the same failure
 *  reads the same everywhere. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

/** The knowledge library's storage line: bytes against the plan's ceiling with
 *  the ready/indexing/failed counts, or the plan-gate sentence when the plan
 *  carries no knowledge library. Settings and the knowledge panel build it the
 *  same way (DRY). */
export function knowledgeUsageLine(usage: {
  quotaBytes: number;
  organizationBytes: number;
  planLabel: string;
  ready: number;
  ingesting: number;
  failed: number;
}): string {
  if (usage.quotaBytes === 0) {
    return `The ${usage.planLabel} plan does not carry a knowledge library. Upgrade to index documents.`;
  }
  return `${formatBytes(usage.organizationBytes)} of ${formatBytes(usage.quotaBytes)} used (${usage.planLabel}). `
    + `${usage.ready} ready, ${usage.ingesting} indexing, ${usage.failed} failed.`;
}
