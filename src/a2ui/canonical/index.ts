/**
 * Canonicalizers of the Vinkius A2UI domain components. Each one validates a
 * component's props (the primitive's own vocabulary) with the same law the
 * agent applied before delivery, so the renderer never draws a half-built
 * block. Mirrors the Vinkius web app (logic identical).
 */
export type { StatsBlock } from './stats';
export type { TableBlock, TableChartSpec, PanelCell, PanelAlign, PanelTone, TableDrillSpec, TableExpandSpec } from './table';
export type { CanonicalChartPayload, ChartDatum, ChartKind, ChartSeries } from './chart';
export type { MapBlock, MapRoute, MapRouteMode } from './map';
export type { TimelineBlock } from './timeline';
export type { CalendarBlock, CalendarEvent, CalendarTone } from './calendar';
export type { StepsBlock, Step } from './steps';
export type { ProgressBlock, ProgressItem } from './progress';
export type { KeyValueBlock } from './key-value';
export type { CodeBlock } from './code';
export type { ReferencesBlock } from './references';
export type { GalleryBlock, GalleryImage } from './gallery';
export type { QuizBlock, QuizQuestion } from './quiz';
export type { DecisionTreeBlock, DecisionTreeNode, DecisionTreeOption, DecisionTreeOutcome } from './decision-tree';
export type { FlashcardsBlock, Flashcard } from './flashcards';
export type { CodePlaygroundBlock, PlaygroundFile } from './code-playground';
export type { Stat } from './stat';

export { canonicalStatsBlock, coerceStatsList } from './stats';
export { canonicalTableBlock, coerceCell, cellToneOf, coerceTableChartSpec, coerceTableDrillSpec, coerceTableExpandSpec, MAX_ROWS } from './table';
export { canonicalChartPayload, chartNumericValue } from './chart';
export { canonicalMapBlock } from './map';
export { canonicalTimelineBlock } from './timeline';
export { canonicalCalendarBlock } from './calendar';
export { canonicalStepsBlock } from './steps';
export { canonicalProgressBlock } from './progress';
export { canonicalKeyValueBlock } from './key-value';
export { canonicalCodeBlock } from './code';
export { canonicalReferencesBlock } from './references';
export { canonicalGalleryBlock } from './gallery';
export { canonicalQuizBlock } from './quiz';
export { canonicalDecisionTreeBlock } from './decision-tree';
export { canonicalFlashcardsBlock } from './flashcards';
export { canonicalCodePlaygroundBlock } from './code-playground';
export { coerceStat } from './stat';
export { safeExternalHref } from './safe-url';