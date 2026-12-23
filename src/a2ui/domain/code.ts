/**
 * THE CODE RENDERER: a DOM port of the code primitive — read-only source with
 * its language and filename; Obsidian highlights fenced code natively, so the
 * plugin reads the source through the same language class.
 */

import type { CodeBlock } from '../canonical/code';

export function drawCode(host: HTMLElement, block: CodeBlock): void {
  const panel = host.createDiv('a2ui-code');
  if (block.filename !== undefined || block.language !== undefined) {
    const header = panel.createDiv('a2ui-code-header');
    if (block.filename !== undefined) header.createSpan({ text: block.filename, cls: 'a2ui-code-filename' });
    if (block.language !== undefined) header.createSpan({ text: block.language, cls: 'a2ui-code-language' });
  }
  const pre = panel.createEl('pre', { cls: 'a2ui-code-pre' });
  const code = pre.createEl('code');
  if (block.language !== undefined) code.addClass(`language-${block.language}`);
  code.setText(block.code);
}