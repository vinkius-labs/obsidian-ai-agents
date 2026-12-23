import { MarkdownRenderer } from 'obsidian';
import type { App, Component } from 'obsidian';
import { parseSegments } from './segments';
import { renderA2ui, type SurfaceActions } from './render';
import type { RefreshClient } from './refresh';

/** Everything a segment render needs from its host: the app, the surface
 * actions, a markdown lifecycle component, the refresh client, so every host
 * reaches renderA2ui through the same channel. */
export interface SegmentDeps {
  readonly app: App;
  readonly actions: SurfaceActions;
  readonly markdownHost: Component;
  readonly refresh?: RefreshClient;
}

/** Renders one answer's content into `host`: markdown through the Markdown
 * renderer, each `a2ui` fence through the surface renderer. This is the one
 * segment path the chat view uses; artifact notes and transcripts reach the
 * same code through the plugin's code block processor, so a surface draws
 * the same everywhere it lands. */
export async function renderSegments(content: string, host: HTMLElement, deps: SegmentDeps): Promise<void> {
  for (const segment of parseSegments(content)) {
    if (segment.type === 'markdown') {
      await MarkdownRenderer.render(deps.app, segment.text, host, '', deps.markdownHost);
    } else {
      // Each fence owns its host: two surfaces never share one element.
      const fence = host.createDiv('a2ui-fence');
      renderA2ui(fence, segment.messagesJson, deps.actions, deps.app, deps.markdownHost, deps.refresh);
    }
  }
}