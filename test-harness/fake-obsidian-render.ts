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
};

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
