/* The slice of Obsidian the render bundle resolves: the markdown surface a
 * Text renders into, and the Component type it accepts as a host. A test
 * fixture, not the real API. */

export class Component {}

/** The renderer's markdown path: it draws the text into the element. */
export const MarkdownRenderer = {
  renderMarkdown(markdown: string, el: unknown): Promise<void> {
    if (el !== null && typeof el === 'object' && 'setText' in el) {
      (el as { setText(text: string): void }).setText(markdown);
    }
    return Promise.resolve();
  },
  render(app: unknown, markdown: string, el: unknown): Promise<void> {
    // The markdown path hands the host app to the real renderer. A nullish app
    // means the caller dropped the handoff: fail loudly instead of green-light.
    if (app === null || app === undefined) {
      throw new Error('MarkdownRenderer.render requires the app; the caller dropped it');
    }
    if (el !== null && typeof el === 'object' && 'setText' in el) {
      (el as { setText(text: string): void }).setText(markdown);
    }
    return Promise.resolve();
  },
};

/* The HTTP surface the photos and any media renderer reach through. A
 * requestUrl with no fixture installed throws: a suite that needs the wire
 * installs a fixture (setRequestFixture); a suite that never opens one rides no
 * wire. */
export interface RequestFixtureResult {
  status: number;
  text: string;
  json: unknown;
}
export interface RequestFixtureRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}
let fixture: ((request: RequestFixtureRequest) => Promise<RequestFixtureResult>) | null = null;
export function setRequestFixture(next: ((request: RequestFixtureRequest) => Promise<RequestFixtureResult>) | null): void {
  fixture = next;
}
export async function requestUrl(request: RequestFixtureRequest): Promise<RequestFixtureResult> {
  if (fixture === null) throw new Error('requestUrl must not ride the render test');
  return fixture(request);
}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
