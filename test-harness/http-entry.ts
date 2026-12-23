/** The bundle entry for the HTTP-layer smoke: the error-body reader, the error
 *  class, the real sendRequest, and the fixture hook that lets the suite drive
 *  sendRequest against canned responses (the alias points it at
 *  fake-obsidian.ts at build time). Run: node test-harness/build-bundles.cjs,
 *  then node test-harness/http-quota-smoke.cjs */

export { parseErrorBody, sendRequest } from '../src/http';
export { ApiError } from '../src/http';
export type { RequestDeps } from '../src/http';
export { setRequestFixture } from 'obsidian';
export type { RequestFixtureRequest, RequestFixtureResult } from 'obsidian';