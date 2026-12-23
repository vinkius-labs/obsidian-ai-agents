import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import type { ByokProviderPreset } from '../byok-presets';
import { tileInk } from '../byok-presets';
import type { ByokKeyGuide } from '../key-guides';
import { findKeyGuide } from '../key-guides';
import { openExternal } from '../external';
import { renderProviderLogo } from './provider-logo';

function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

/** The per-provider key guide the Vinkius web app shows next to its API key
 *  field. Mirrors ProviderKeyGuideDialog: brand mark, console path, the steps,
 *  the paste note, and the console link. */
export class KeyGuideModal extends Modal {
  constructor(app: App, private readonly preset: ByokProviderPreset) {
    super(app);
  }

  onOpen(): void {
    const guide = findKeyGuide(this.preset.kind);
    const name = this.preset.label;
    const root = this.contentEl;
    this.modalEl.addClass('vink-modal-byok');
    this.modalEl.setAttribute('aria-label', name);
    root.empty();
    root.addClass('vink-byok-modal vink-byok-guide');

    this.drawBrandHeader(root);

    root.createEl('h2', {
      cls: 'vink-dialog-title',
      text: this.preset.requiresCredential ? `Get your ${name} API key` : `No API key needed for ${name}`,
    });

    if (guide === null) {
      root.createEl('p', {
        cls: 'vink-dialog-sub',
        text: 'This provider has no guide yet. Check the provider console for key instructions.',
      });
    } else {
      root.createEl('p', { cls: 'vink-dialog-sub', text: guide.intro });

      root.createEl('h3', { cls: 'vink-byok-guide-label', text: 'Console path' });
      root.createDiv('vink-byok-guide-path').setText(guide.path);

      root.createEl('h3', { cls: 'vink-byok-guide-label', text: 'Step by step' });
      const steps = root.createEl('ol', { cls: 'vink-byok-guide-steps' });
      for (const step of guide.steps) {
        const item = steps.createEl('li');
        const dot = item.createSpan('vink-byok-step-dot');
        dot.style.backgroundColor = this.preset.brandColor;
        item.createSpan({ text: step });
      }

      root.createEl('h3', {
        cls: 'vink-byok-guide-label',
        text: this.preset.requiresCredential ? 'What to paste' : 'Note',
      });
      root.createEl('p', { cls: 'vink-dialog-sub', text: guide.note });
    }

    this.drawActions(root, guide);
  }

  private drawBrandHeader(root: HTMLElement): void {
    const header = root.createDiv('vink-byok-guide-header');
    const brand = header.createDiv('vink-byok-guide-brand');
    brand.style.backgroundColor = this.preset.brandColor;
    brand.style.color = tileInk(this.preset.brandForeground);
    renderProviderLogo(brand, this.preset, 'vink-byok-guide-logo', 26);
  }

  /** One action row: the console link when the guide carries an http(s) URL, then
   *  the close button. */
  private drawActions(root: HTMLElement, guide: ByokKeyGuide | null): void {
    const actions = root.createDiv('vink-dialog-actions');
    if (guide !== null) {
      const target = isHttpUrl(guide.keyUrl)
        ? guide.keyUrl
        : isHttpUrl(guide.consoleUrl)
          ? guide.consoleUrl
          : '';
      if (target !== '') {
        const link = actions.createEl('a', {
          text: `Open ${this.preset.label} console`,
          href: target,
          cls: 'vink-byok-guide-link',
        });
        link.addEventListener('click', (event) => {
          event.preventDefault();
          openExternal(target);
        });
      }
    }
    actions.createEl('button', { text: 'Close' }).addEventListener('click', () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}