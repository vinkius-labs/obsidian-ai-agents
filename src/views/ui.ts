import { lucide, setLucide } from './icons';

export interface PanelItem {
  id: string;
  title: string;
  group?: string;
  icon?: string;
  checked?: boolean;
}

export interface PanelOptions {
  title: string;
  emptyText: string;
  anchors: HTMLElement[];
  onPick: (item: PanelItem) => boolean | void;
}

export class SuggestionPanel {
  private readonly host: HTMLElement;
  private popup: HTMLElement | null = null;
  private outsideDown: ((event: MouseEvent) => void) | null = null;
  private items: PanelItem[] = [];
  private options: PanelOptions | null = null;
  private shown = false;
  private activeIndex = -1;
  private readonly onDocumentKeydown = (event: KeyboardEvent): void => {
    if (this.shown) this.handleKey(event);
  };

  constructor(host: HTMLElement) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.shown;
  }

  open(items: PanelItem[], options: PanelOptions): void {
    this.items = items;
    this.options = options;
    this.activeIndex = -1;
    this.render();
    this.shown = true;
    this.position();
    document.addEventListener('keydown', this.onDocumentKeydown, true);
  }

  setItems(items: PanelItem[]): void {
    this.items = items;
    this.activeIndex = -1;
    if (this.shown) this.render();
  }

  close(): void {
    this.shown = false;
    this.popup?.remove();
    this.popup = null;
    if (this.outsideDown !== null) {
      this.host.ownerDocument.removeEventListener('mousedown', this.outsideDown);
      this.outsideDown = null;
    }
    document.removeEventListener('keydown', this.onDocumentKeydown, true);
  }

  handleKey(event: KeyboardEvent): boolean {
    if (!this.shown || this.popup === null) return false;
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return true;
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Home':
      case 'End': {
        event.preventDefault();
        event.stopPropagation();
        this.moveActive(event.key);
        return true;
      }
      case 'Enter': {
        if (this.activeIndex >= 0 && this.activeIndex < this.items.length) {
          event.preventDefault();
          event.stopPropagation();
          this.pick(this.activeIndex);
        }
        return true;
      }
      default:
        return false;
    }
  }

  private moveActive(key: string): void {
    if (this.items.length === 0) return;
    if (key === 'Home') this.activeIndex = 0;
    else if (key === 'End') this.activeIndex = this.items.length - 1;
    else if (key === 'ArrowDown') this.activeIndex = Math.min(this.activeIndex + 1, this.items.length - 1);
    else this.activeIndex = Math.max(this.activeIndex - 1, 0);
    this.popup?.querySelectorAll<HTMLElement>('.vink-panel-row').forEach((row, at) => {
      row.toggleClass('is-active', at === this.activeIndex);
    });
    this.popup?.querySelector('.vink-panel-row.is-active')?.scrollIntoView({ block: 'nearest' });
  }

  private pick(at: number): void {
    const item = this.items[at];
    if (item === undefined || this.options === null) return;
    const stayOpen = this.options.onPick(item) === false;
    if (!stayOpen) this.close();
  }

  private render(): void {
    this.popup?.remove();
    const doc = this.host.ownerDocument;
    const popup = (doc.body ?? doc.documentElement).createDiv('vink-panel');
    const list = popup.createDiv('vink-panel-list');
    for (const [at, item] of this.items.entries()) {
      if (item.group !== undefined) {
        list.createDiv({ cls: 'vink-panel-group', text: item.group });
      }
      const row = list.createEl('button', { cls: 'vink-panel-row', attr: { type: 'button' } });
      if (item.icon !== undefined) {
        row.createSpan({ cls: 'vink-panel-icon' }).replaceChildren(lucide(item.icon, 16, 1.8));
      }
      row.createSpan({ cls: 'vink-panel-title', text: item.title });
      if (item.checked === true) {
        row.createSpan({ cls: 'vink-panel-check' }).replaceChildren(lucide('check', 14, 2));
      }
      row.addEventListener('click', () => this.pick(at));
      row.addEventListener('mousemove', () => {
        this.activeIndex = at;
        this.repaintActive();
      });
    }
    if (this.items.length === 0 && this.options !== null) {
      list.createDiv({ cls: 'vink-panel-empty', text: this.options.emptyText });
    }
    const onDown = (event: MouseEvent): void => {
      const target = event.target;
      if (popup.contains(target as Node)) return;
      const inAnchor = this.options?.anchors.some((el) => el.contains(target as Node)) ?? false;
      if (inAnchor) return;
      this.close();
    };
    this.outsideDown = onDown;
    doc.addEventListener('mousedown', onDown);
    this.popup = popup;
  }

  private repaintActive(): void {
    this.popup?.querySelectorAll<HTMLElement>('.vink-panel-row').forEach((row, at) => {
      row.toggleClass('is-active', at === this.activeIndex);
    });
  }

  private position(): void {
    if (this.popup === null || this.options === null) return;
    const anchor = this.options.anchors[0];
    // The panel CSS carries display: none and position: fixed; the open
    // state rides a class, the geometry rides inline.
    this.popup.addClass('is-open');
    const rect = anchor === undefined ? this.host.getBoundingClientRect() : anchor.getBoundingClientRect();
    const height = this.popup.offsetHeight;
    const top = rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 8) : rect.bottom + 8;
    const right = Math.max(8, window.innerWidth - rect.right - 4);
    this.popup.style.removeProperty('left');
    this.popup.style.top = `${top}px`;
    this.popup.style.right = `${right}px`;
  }
}

export function icon(host: HTMLElement, name: string, cls?: string): void {
  if (cls !== undefined) host.addClass(cls);
  setLucide(host, name, 16);
}

export function iconButton(
  host: HTMLElement,
  name: string,
  label: string,
  onClick: (event: MouseEvent) => void,
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'vink-icon-button clickable-icon',
    attr: { type: 'button', 'aria-label': label, title: label },
  });
  button.replaceChildren(lucide(name, 16, 1.8));
  button.addEventListener('click', onClick);
  return button;
}

export function textButton(
  host: HTMLElement,
  text: string,
  options: { icon?: string; label?: string; onClick?: (event: MouseEvent) => void },
): HTMLButtonElement {
  const button = host.createEl('button', {
    cls: 'vink-text-button',
    attr: { type: 'button', 'aria-label': options.label ?? text },
  });
  if (options.icon !== undefined) button.createSpan({ cls: 'vink-text-button-icon' }).replaceChildren(lucide(options.icon, 14, 1.8));
  button.createSpan({ cls: 'vink-button-label', text });
  if (options.onClick !== undefined) {
    button.addEventListener('click', (event) => options.onClick?.(event));
  }
  return button;
}

export function button(
  host: HTMLElement,
  options: { text: string; onClick: (event: MouseEvent) => void; cta?: boolean; warning?: boolean },
): HTMLButtonElement {
  const cls = ['vink-button'];
  if (options.cta === true) cls.push('is-cta');
  if (options.warning === true) cls.push('is-warning');
  const el = host.createEl('button', { cls: cls.join(' '), attr: { type: 'button' } });
  el.setText(options.text);
  el.addEventListener('click', options.onClick);
  return el;
}

export function pill(
  host: HTMLElement,
  text: string,
  options: { icon?: string; title?: string; onRemove?: () => void },
): HTMLElement {
  const el = host.createSpan({ cls: 'vink-pill', attr: options.title !== undefined ? { title: options.title } : undefined });
  if (options.icon !== undefined) el.createSpan({ cls: 'vink-pill-icon' }).replaceChildren(lucide(options.icon, 12, 1.8));
  el.createSpan({ cls: 'vink-pill-label', text });
  if (options.onRemove !== undefined) {
    const remove = el.createEl('button', { cls: 'vink-pill-remove', attr: { type: 'button', 'aria-label': 'Remove' } });
    remove.replaceChildren(lucide('x', 12, 2));
    remove.addEventListener('click', () => options.onRemove?.());
  }
  return el;
}

export function textarea(
  host: HTMLElement,
  options: { placeholder: string; label: string; rows?: number; onChange?: () => void },
): { inputEl: HTMLTextAreaElement } {
  const el = host.createEl('textarea', {
    cls: 'vink-input',
    attr: { rows: String(options.rows ?? 1), 'aria-label': options.label, placeholder: options.placeholder },
  });
  if (options.onChange !== undefined) {
    el.addEventListener('input', options.onChange);
  }
  return { inputEl: el };
}

export function textInput(
  host: HTMLElement,
  options: { value?: string; placeholder: string; label: string; onChange?: (value: string) => void },
): HTMLInputElement {
  const el = host.createEl('input', {
    cls: 'vink-input vink-input-line',
    attr: { type: 'text', 'aria-label': options.label, placeholder: options.placeholder, value: options.value ?? '' },
  });
  if (options.onChange !== undefined) {
    el.addEventListener('input', () => options.onChange?.(el.value));
  }
  return el;
}

export function emptyState(host: HTMLElement, title: string, hint?: string): HTMLElement {
  const el = host.createDiv('vink-empty');
  el.createDiv({ cls: 'vink-empty-title', text: title });
  if (hint !== undefined) {
    el.createDiv({ cls: 'vink-empty-hint', text: hint });
  }
  return el;
}
