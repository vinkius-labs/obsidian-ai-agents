/** The bundle entry for the store smoke suites: the real VinkiusStore plus the
 *  ApiError class the store throws and branches on, from ONE module graph so
 *  `instanceof ApiError` holds across the boundary (the suites construct the
 *  refusal errors themselves). Run: node test-harness/build-bundles.cjs, then
 *  node test-harness/knowledge-store-smoke.cjs */

export { VinkiusStore, refusalMessage } from '../src/state';
export { ApiError } from '../src/http';
export type { ApiErrorDetail } from '../src/http';