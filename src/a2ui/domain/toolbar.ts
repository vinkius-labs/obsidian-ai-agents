/**
 * THE PANEL TOOLBAR: the head band every A2UI data panel shares — title,
 * a quiet meta line, and the panel's own actions on the right. Mirrors
 * the Vinkius web app: an action is a
 * 28px pill (icon + label), and the copy action acknowledges in place with
 * a check icon for 1600 ms.
 */

import { lucide } from '../../views/icons';
import { copyCsv } from './csv';

/** How long a copy acknowledgement stays before the action reverts (ACK_MS). */
const ACK_MS = 1600;

export interface ToolbarOptions {
  readonly title?: string;
  readonly meta?: string;
  readonly actions: (band: HTMLElement) => void;
}

/** The header band: title + meta on the left, the panel's actions on the right. */
export function domainToolbar(host: HTMLElement, options: ToolbarOptions): void {
  const band = host.createDiv('a2ui-toolbar');
  const head = band.createDiv('a2ui-toolbar-head');
  if (options.title !== undefined && options.title !== '') head.createSpan({ text: options.title, cls: 'a2ui-toolbar-title' });
  if (options.meta !== undefined && options.meta !== '') head.createSpan({ text: options.meta, cls: 'a2ui-toolbar-meta' });
  const actions = band.createDiv('a2ui-toolbar-actions');
  options.actions(actions);
}

/** One toolbar action: an icon with its label (the label is the button's title too). */
export function toolbarAction(host: HTMLElement, label: string, icon: string, onClick: () => void): HTMLButtonElement {
  const button = host.createEl('button', { cls: 'a2ui-toolbar-action', attr: { type: 'button', title: label } });
  paint(button, icon, label);
  button.addEventListener('click', onClick);
  return button;
}

/** Copies the panel's rows as CSV and acknowledges in place; hidden where
 * the Clipboard API is absent (the gold hides the action the same way). */
export function copyAction(host: HTMLElement, label: string, rows: () => readonly (readonly string[])[]): void {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
  const button = toolbarAction(host, label, 'copy', () => {
    void copyCsv(rows()).then(() => acknowledge(button));
  });
  button.addClass('a2ui-copy-action');
}

function paint(button: HTMLElement, icon: string, label: string): void {
  button.setText('');
  const glyph = button.createSpan({ cls: 'a2ui-toolbar-action-icon' });
  glyph.replaceChildren(lucide(icon, 14, 1.8));
  button.createSpan({ text: label });
}

function acknowledge(button: HTMLElement): void {
  paint(button, 'check', 'Copied');
  button.addClass('is-done');
  window.setTimeout(() => {
    if (!button.isConnected) return;
    paint(button, 'copy', button.getAttribute('title') ?? 'Copy');
    button.classList.toggle('is-done', false);
  }, ACK_MS);
}
