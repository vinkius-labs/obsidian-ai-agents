import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { SPACE_COLORS, SPACE_TAG_SUGGESTIONS, resolveSpaceColor } from '../space-colors';
import { lucide } from './icons';

export interface NameSubmit {
  name: string;
  color: string | null;
  tags: string[];
}

interface NameDialogOptions {
  title: string;
  description: string;
  label: string;
  initialValue: string;
  submitLabel: string;
  isSpace: boolean;
  maxLength: number;
  initialColor?: string | null;
  initialTags?: string[];
  gainTitle: string;
  gainSubtitle: string;
  onSubmit: (submit: NameSubmit) => Promise<boolean>;
}

const TAG_LIMIT = 40;
const DARK_PLUM = '#291923';
let dialogSeq = 0;

export class NameDialogModal extends Modal {
  private value: string;
  private color: string | null;
  private readonly tags: string[];
  private readonly uid = `vink-name-${dialogSeq++}`;
  private readonly colorGroup = `${this.uid}-color`;
  private submitting = false;

  private brand: HTMLElement | null = null;
  private previewTitle: HTMLElement | null = null;
  private tagHost: HTMLElement | null = null;
  private tagInput: HTMLInputElement | null = null;
  private suggestHost: HTMLElement | null = null;
  private counter: HTMLElement | null = null;
  private submitButton: HTMLButtonElement | null = null;

  constructor(app: App, private readonly opts: NameDialogOptions) {
    super(app);
    this.value = opts.initialValue;
    this.color = resolveSpaceColor(opts.initialColor);
    this.tags = opts.initialTags !== undefined ? [...opts.initialTags] : [];
  }

  onOpen(): void {
    this.modalEl.addClass('vink-modal-name');
    this.modalEl.setAttribute('aria-label', this.opts.title);
    this.draw();
  }

  private draw(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('vink-name-dialog');

    const brand = root.createDiv('vink-name-brand');
    this.brand = brand;
    const tile = brand.createDiv('vink-name-tile');
    tile.replaceChildren(lucide('layers', 48, 1.4));
    const brandCopy = brand.createDiv('vink-name-copy');
    this.previewTitle = brandCopy.createEl('p', { cls: 'vink-name-title', text: this.previewName() });
    brandCopy.createEl('p', { cls: 'vink-name-desc', text: this.opts.description });
    this.paintBrand();

    const formSide = root.createDiv('vink-name-form');
    formSide.createEl('h2', { cls: 'vink-dialog-title', text: this.opts.gainTitle });
    formSide.createEl('p', { cls: 'vink-dialog-sub', text: this.opts.gainSubtitle });

    const form = formSide.createEl('form', { cls: 'vink-name-fields' });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submit();
    });

    this.drawNameField(form);
    if (this.opts.isSpace) this.drawSpaceFields(form);

    const actions = form.createDiv('vink-dialog-actions');
    const cancel = actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const submit = actions.createEl('button', {
      text: this.opts.submitLabel,
      cls: 'mod-cta',
      attr: { type: 'submit' },
    });
    this.submitButton = submit;
    this.syncNameState();

    window.setTimeout(() => {
      const input = form.querySelector<HTMLInputElement>('.vink-name-input');
      input?.focus();
      input?.select();
    }, 0);
  }

  private drawNameField(form: HTMLElement): void {
    const field = form.createDiv('vink-name-field');
    const labelRow = field.createDiv('vink-label-row');
    labelRow.createEl('label', {
      cls: 'vink-field-label',
      text: this.opts.label,
      attr: { for: `${this.uid}-name` },
    });
    this.counter = labelRow.createSpan('vink-char-counter');

    const input = field.createEl('input', {
      type: 'text',
      cls: 'text-input vink-name-input',
      attr: {
        id: `${this.uid}-name`,
        maxlength: String(this.opts.maxLength),
        autocomplete: 'off',
        spellcheck: 'false',
      },
    });
    input.value = this.value;
    input.addEventListener('input', () => {
      this.value = input.value;
      this.syncNameState();
      this.previewTitle?.setText(this.previewName());
    });
  }

  private drawSpaceFields(form: HTMLElement): void {
    const swatchField = form.createDiv('vink-name-field vink-color-field');
    const swatches = swatchField.createDiv('vink-swatches');
    swatches.setAttribute('role', 'radiogroup');
    swatches.setAttribute('aria-label', 'Space color');
    this.drawSwatch(swatches, null, 'No color');
    for (const swatch of SPACE_COLORS) this.drawSwatch(swatches, swatch.hex, colorLabel(swatch.id));

    const tagsField = form.createDiv('vink-name-field');
    const labelRow = tagsField.createDiv('vink-label-row');
    labelRow.createEl('label', {
      cls: 'vink-field-label',
      text: 'Tags',
      attr: { for: `${this.uid}-tags` },
    });
    labelRow.createSpan({ cls: 'vink-field-hint', text: 'Enter adds a tag' });

    const tags = tagsField.createDiv('vink-tags');
    this.tagHost = tags;
    tags.addEventListener('click', (event) => {
      if (event.target === tags) this.tagInput?.focus();
    });
    this.tagInput = tags.createEl('input', {
      type: 'text',
      cls: 'vink-tag-input',
      attr: {
        id: `${this.uid}-tags`,
        placeholder: 'Add a tag',
        maxlength: String(TAG_LIMIT),
        autocomplete: 'off',
        spellcheck: 'false',
        enterkeyhint: 'enter',
        'aria-label': 'Add a tag',
      },
    });
    this.bindTagInput(this.tagInput);

    this.suggestHost = tagsField.createDiv('vink-suggest-row');
    this.renderTags();
  }

  private drawSwatch(host: HTMLElement, hex: string | null, label: string): void {
    const swatch = host.createEl('label', {
      cls: hex === null ? 'vink-swatch is-none' : 'vink-swatch',
      attr: { title: label },
    });
    const input = swatch.createEl('input', {
      type: 'radio',
      cls: 'vink-swatch-input',
      attr: { name: this.colorGroup, value: hex ?? 'none', 'aria-label': label },
    });
    input.checked = hex === null ? this.color === null : this.color === hex;

    const dot = swatch.createSpan('vink-swatch-dot');
    if (hex === null) {
      const slash = dot.createSpan('vink-swatch-slash');
      slash.replaceChildren(lucide('circle-slash', 14, 1.8));
    } else {
      dot.style.setProperty('--vk-swatch', hex);
      dot.style.setProperty('--vk-swatch-ink', readableInk(hex));
      const check = dot.createSpan('vink-swatch-check');
      check.replaceChildren(lucide('check', 13, 3));
    }

    input.addEventListener('change', () => {
      if (!input.checked) return;
      this.color = hex;
      this.paintBrand();
    });
  }

  private bindTagInput(input: HTMLInputElement): void {
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault();
        this.commitDraft();
        return;
      }
      if (event.key === 'Backspace' && input.value === '' && this.tags.length > 0) {
        event.preventDefault();
        this.tags.pop();
        this.renderTags();
      }
    });

    input.addEventListener('paste', (event) => {
      const text = event.clipboardData?.getData('text') ?? '';
      if (!text.includes(',')) return;
      event.preventDefault();
      this.addTags(text.split(','));
    });
  }

  private commitDraft(): void {
    const input = this.tagInput;
    if (input === null) return;
    this.addTags([input.value]);
    input.value = '';
    input.focus();
  }

  private addTags(raws: string[]): void {
    const added: string[] = [];
    for (const raw of raws) {
      const tag = normalizeTag(raw);
      if (tag === '') continue;
      const duplicate = this.tags.find((existing) => existing.toLowerCase() === tag.toLowerCase());
      if (duplicate !== undefined) {
        this.flashTag(duplicate);
        continue;
      }
      this.tags.push(tag);
      added.push(tag);
    }
    if (added.length > 0) this.renderTags(added);
  }

  private removeTag(tag: string): void {
    const at = this.tags.indexOf(tag);
    if (at === -1) return;
    this.tags.splice(at, 1);
    this.renderTags();
    this.tagInput?.focus();
  }

  private renderTags(entering: string[] = []): void {
    const host = this.tagHost;
    const input = this.tagInput;
    if (host === null || input === null) return;

    for (const chip of Array.from(host.querySelectorAll<HTMLElement>('.vink-tag-chip'))) chip.remove();
    for (const tag of this.tags) {
      const chip = host.createSpan('vink-tag-chip');
      if (entering.includes(tag)) chip.addClass('is-entering');
      chip.dataset.tag = tag;
      chip.createSpan({ cls: 'vink-tag-label', text: tag }).title = tag;
      const remove = chip.createEl('button', {
        cls: 'vink-tag-remove',
        attr: { type: 'button', 'aria-label': `Remove ${tag}` },
      });
      remove.replaceChildren(lucide('x', 12, 2.2));
      remove.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.removeTag(tag);
      });
      chip.addEventListener('click', () => input.focus());
      host.insertBefore(chip, input);
    }

    input.placeholder = this.tags.length === 0 ? 'Add a tag' : 'Add another tag';
    this.renderSuggestions();
  }

  private renderSuggestions(): void {
    const host = this.suggestHost;
    if (host === null) return;
    host.empty();
    const available = SPACE_TAG_SUGGESTIONS.filter(
      (suggestion) => !this.tags.some((tag) => tag.toLowerCase() === suggestion.toLowerCase()),
    );
    host.toggleClass('is-empty', available.length === 0);
    for (const suggestion of available) {
      const chip = host.createEl('button', { cls: 'vink-suggestion', attr: { type: 'button' } });
      const plus = chip.createSpan('vink-suggestion-plus');
      plus.replaceChildren(lucide('plus', 12, 2.2));
      chip.createSpan({ cls: 'vink-suggestion-label', text: suggestion });
      chip.addEventListener('click', () => {
        this.addTags([suggestion]);
        this.tagInput?.focus();
      });
    }
  }

  private flashTag(tag: string): void {
    const host = this.tagHost;
    if (host === null) return;
    const chip = Array.from(host.querySelectorAll<HTMLElement>('.vink-tag-chip')).find(
      (candidate) => candidate.dataset.tag === tag,
    );
    if (chip === undefined) return;
    chip.addClass('is-flash');
    window.setTimeout(() => chip.removeClass('is-flash'), 620);
  }

  private previewName(): string {
    const name = this.value.trim();
    return name === '' ? this.opts.title : name;
  }

  private syncNameState(): void {
    if (this.counter !== null) {
      this.counter.setText(`${this.value.length} / ${this.opts.maxLength}`);
      this.counter.toggleClass('is-at-limit', this.value.length >= this.opts.maxLength);
    }
    if (this.submitButton !== null) {
      this.submitButton.disabled = this.submitting || this.value.trim() === '';
    }
  }

  private paintBrand(): void {
    const brand = this.brand;
    if (brand === null) return;
    const ink = this.color === null ? 'var(--text-on-accent)' : readableInk(this.color);
    if (this.color === null) {
      brand.style.removeProperty('background-color');
    } else {
      brand.style.backgroundColor = this.color;
    }
    brand.style.setProperty('--vk-brand-ink', ink);
    brand.style.setProperty('--vk-brand-glow', `color-mix(in srgb, ${ink} 24%, transparent)`);
    this.contentEl.style.setProperty('--vk-tag-tint', this.color ?? 'var(--interactive-accent)');
  }

  private setBusy(busy: boolean): void {
    const button = this.submitButton;
    if (button === null) return;
    button.toggleClass('is-busy', busy);
    button.setAttribute('aria-busy', String(busy));
    button.setText(busy ? `${this.opts.submitLabel}…` : this.opts.submitLabel);
    button.disabled = busy || this.value.trim() === '';
  }

  private async submit(): Promise<void> {
    const name = this.value.trim();
    if (name === '' || this.submitting) return;
    this.submitting = true;
    this.setBusy(true);
    let saved = false;
    try {
      saved = await this.opts.onSubmit({ name, color: this.color, tags: [...this.tags] });
    } catch {
      saved = false;
    } finally {
      this.submitting = false;
      this.setBusy(false);
    }
    if (saved) this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    this.brand = null;
    this.previewTitle = null;
    this.tagHost = null;
    this.tagInput = null;
    this.suggestHost = null;
    this.counter = null;
    this.submitButton = null;
  }
}

function colorLabel(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

function normalizeTag(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, TAG_LIMIT);
}

function readableInk(hex: string): string {
  const background = relativeLuminance(hex);
  const whiteContrast = 1.05 / (background + 0.05);
  const darkContrast = (Math.max(background, DARK_PLUM_LUMINANCE) + 0.05) / (Math.min(background, DARK_PLUM_LUMINANCE) + 0.05);
  return whiteContrast >= darkContrast ? '#ffffff' : DARK_PLUM;
}

function relativeLuminance(hex: string): number {
  const linear = (value: number): number => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(channel(hex, 1)) + 0.7152 * linear(channel(hex, 3)) + 0.0722 * linear(channel(hex, 5));
}

function channel(hex: string, start: number): number {
  return Number.parseInt(hex.slice(start, start + 2), 16) / 255;
}

const DARK_PLUM_LUMINANCE = relativeLuminance(DARK_PLUM);
