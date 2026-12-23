/**
 * THE DOMAIN REGISTRY: one entry per Vinkius domain component — the shared
 * canonicalizer that validates its props (the same law the agent applied
 * before delivery) and the renderer that draws the canonical block. Mirrors
 * the Vinkius web app (DOMAIN_RENDERERS).
 * A component the canonicalizer rejects renders nothing rather than a
 * half-built block.
 */

import {
  canonicalCalendarBlock,
  canonicalChartPayload,
  canonicalCodeBlock,
  canonicalCodePlaygroundBlock,
  canonicalDecisionTreeBlock,
  canonicalFlashcardsBlock,
  canonicalGalleryBlock,
  canonicalKeyValueBlock,
  canonicalMapBlock,
  canonicalProgressBlock,
  canonicalQuizBlock,
  canonicalReferencesBlock,
  canonicalStatsBlock,
  canonicalStepsBlock,
  canonicalTableBlock,
  canonicalTimelineBlock,
  type CanonicalChartPayload,
} from '../canonical';
import { drawCalendar } from './calendar';
import { drawChart } from './chart';
import { drawCode } from './code';
import { drawCodePlayground } from './code-playground';
import { drawDecisionTree } from './decision-tree';
import { drawFlashcards } from './flashcards';
import { drawGallery } from './gallery';
import { drawKeyValue } from './key-value';
import { drawMap } from './map';
import { drawProgress } from './progress';
import { drawQuiz } from './quiz';
import { drawReferences } from './references';
import { drawStats } from './stats';
import { drawSteps } from './steps';
import { drawTable } from './table';
import { drawTimeline } from './timeline';
import type { DomainContext } from './types';

export type { DomainContext };

export interface DomainRenderer {
  /** The canonicalizer: null when the props do not describe a valid block. */
  coerce(record: Record<string, unknown>): object | null;
  /** Draws the canonical block; the renderer reads interaction from the context. */
  render(host: HTMLElement, block: object, ctx: DomainContext): void;
}

function entry<T extends object>(
  coerce: (record: Record<string, unknown>) => T | null,
  render: (host: HTMLElement, block: T, ctx: DomainContext) => void,
): DomainRenderer {
  return {
    coerce,
    render: (host, block, ctx) => render(host, block as T, ctx),
  };
}

/** Keyed by the catalog's `x-vinkius-block` annotation (the Rich Canvas primitive name). */
export const DOMAIN_RENDERERS: Readonly<Record<string, DomainRenderer>> = {
  stats: entry(canonicalStatsBlock, drawStats),
  keyValue: entry(canonicalKeyValueBlock, drawKeyValue),
  table: entry(canonicalTableBlock, drawTable),
  chart: {
    coerce: (record) => canonicalChartPayload(record),
    render: (host, block, ctx) => drawChart(host, block as CanonicalChartPayload, ctx),
  },
  map: entry(canonicalMapBlock, drawMap),
  timeline: entry(canonicalTimelineBlock, drawTimeline),
  calendar: entry(canonicalCalendarBlock, drawCalendar),
  steps: entry(canonicalStepsBlock, drawSteps),
  progress: entry(canonicalProgressBlock, drawProgress),
  code: entry(canonicalCodeBlock, drawCode),
  'code-playground': entry(canonicalCodePlaygroundBlock, drawCodePlayground),
  references: entry(canonicalReferencesBlock, drawReferences),
  gallery: entry(canonicalGalleryBlock, drawGallery),
  quiz: entry(canonicalQuizBlock, drawQuiz),
  'decision-tree': entry(canonicalDecisionTreeBlock, drawDecisionTree),
  flashcards: entry(canonicalFlashcardsBlock, drawFlashcards),
};