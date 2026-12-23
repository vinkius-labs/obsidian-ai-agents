import { Modal } from 'obsidian';
import type { App } from 'obsidian';

export class PromptModal extends Modal {
  private input: HTMLInputElement | null = null;

  constructor(
    app: App,
    private readonly heading: string,
    private readonly placeholder: string,
    private readonly initial: string,
    private readonly submitLabel: string,
    private readonly onSubmit: (text: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    root.addClass('vinkius-prompt');
    const title = root.createEl('h2', { cls: 'vink-dialog-title' });
    title.setText(this.heading);
    this.input = root.createEl('input', { type: 'text', cls: 'text-input', attr: { placeholder: this.placeholder } });
    this.input.value = this.initial;
    const actions = root.createDiv('vinkius-modal-actions');
    const cancel = actions.createEl('button', { text: 'Cancel' });
    cancel.addEventListener('click', () => this.close());
    const submit = actions.createEl('button', { text: this.submitLabel, cls: 'mod-cta' });
    submit.addEventListener('click', () => this.submit());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this.submit();
    });
    this.input.focus();
    this.input.select();
  }

  onClose(): void {
    this.input = null;
    this.contentEl.empty();
  }

  private submit(): void {
    const text = this.input?.value.trim() ?? '';
    this.close();
    if (text !== '') this.onSubmit(text);
  }
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly heading: string,
    private readonly bodyText: string,
    private readonly confirmLabel: string,
    private readonly onConfirm: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    root.addClass('vinkius-confirm');
    const title = root.createEl('h2', { cls: 'vink-dialog-title' });
    title.setText(this.heading);
    const body = root.createEl('p');
    body.setText(this.bodyText);
    const actions = root.createDiv('vinkius-modal-actions');
    const cancel = actions.createEl('button', { text: 'Cancel' });
    cancel.addEventListener('click', () => this.close());
    const confirm = actions.createEl('button', { text: this.confirmLabel, cls: 'mod-warning' });
    confirm.addEventListener('click', () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}