/* The plugin-surface fake of Obsidian. The stream suites never ride the wire:
 * requestUrl throws unless a test installs a fixture (setRequestFixture), which
 * lets the HTTP-layer suites drive the real sendRequest against canned
 * responses. */

export interface RequestFixtureResult {
  status: number;
  text: string;
  json: unknown;
}

export interface RequestFixtureRequest {
  url: string;
  method: string;
  contentType?: string;
  body?: string | ArrayBuffer;
  headers: Record<string, string>;
}

let fixture: ((request: RequestFixtureRequest) => RequestFixtureResult) | null = null;

export function setRequestFixture(next: ((request: RequestFixtureRequest) => RequestFixtureResult) | null): void {
  fixture = next;
}

export async function requestUrl(request: RequestFixtureRequest): Promise<RequestFixtureResult> {
  if (fixture !== null) return fixture(request);
  throw new Error('requestUrl must not ride the stream test');
}

export class Plugin {}
export class PluginSettingTab {}
export class Setting {}
export class Notice {}
export class App {}
export class SuggestModal<T> {}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
