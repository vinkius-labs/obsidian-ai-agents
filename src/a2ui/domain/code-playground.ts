/**
 * THE CODE-PLAYGROUND RENDERER: a DOM port of the code-playground primitive.
 * The runnable preview is a sandboxed iframe (no allow-same-origin: the script
 * runs without touching the host page); HTML runs as-is, CSS and JavaScript
 * run inside a minimal document the plugin composes. Suggestions are follow-up
 * chips.
 */

import type { CodePlaygroundBlock } from '../canonical/code-playground';
import { suggestions } from './suggestions';
import type { DomainContext } from './types';

function harness(language: CodePlaygroundBlock['language'], code: string, files: CodePlaygroundBlock['files']): string {
  if (language === 'html') return files === undefined ? code : joinFiles(code, files);
  const scripts = files === undefined ? '' : files.filter((file) => file.path.toLowerCase().endsWith('.js')).map((file) => `<script>\n${file.content}\n</script>`).join('\n');
  const styles = files === undefined ? '' : files.filter((file) => file.path.toLowerCase().endsWith('.css')).map((file) => `<style>\n${file.content}\n</style>`).join('\n');
  const body = language === 'javascript' ? `<script>\n${code}\n</script>` : `<style>\n${code}\n</style>`;
  return `<!doctype html><html><head><meta charset="utf-8">${styles}</head><body>${body}${scripts}</body></html>`;
}

function joinFiles(code: string, files: NonNullable<CodePlaygroundBlock['files']>): string {
  return `<meta charset="utf-8">\n${code}\n${files.map((file) => `<!-- ${file.path} -->\n${file.content}`).join('\n')}`;
}

export function drawCodePlayground(host: HTMLElement, block: CodePlaygroundBlock, ctx: DomainContext): void {
  const panel = host.createDiv('a2ui-playground');
  const header = panel.createDiv('a2ui-panel-header');
  header.createSpan({ text: block.title, cls: 'a2ui-panel-title' });
  header.createSpan({ text: block.language, cls: 'a2ui-panel-meta' });
  const body = panel.createDiv('a2ui-panel-body');
  body.createEl('iframe', {
    cls: 'a2ui-playground-frame',
    attr: {
      sandbox: 'allow-scripts',
      srcdoc: harness(block.language, block.code, block.files),
      title: block.title,
    },
  });
  const footer = panel.createDiv('a2ui-panel-footer');
  suggestions(footer, block.suggestions ?? [], ctx);
}