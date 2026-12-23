import { MarkdownRenderChild, MarkdownRenderer, Modal, Notice } from 'obsidian';
import type { App } from 'obsidian';
import { insertIntoNote, resolveNoteTarget } from '../note-insert';
import { startQuickRun, type QuickRunDeps, type QuickRunHandle } from '../quick-run';
import type { VinkiusStore } from '../state';
import { SuggestionPanel, button, type PanelItem } from './ui';
import type { ModelsRef } from '../types';

export interface QuickAskOptions {
  /** Panel title: 'Quick ask', or the saved command's name. */
  title: string;
  /** Textarea seed: the selection text, or the resolved command prompt. */
  seed: string;
  /** The selection at invocation; Replace acts only while it still holds. */
  selection: string;
  /** Active note path, null when no note is open. */
  notePath: string | null;
  deps: QuickRunDeps;
  /** Live scratch-session holder: the id can change mid-panel on recreate. */
  getScratchChatId: () => string | null;
  onScratchCreated: (chatId: string) => void;
  /** Model override from a saved command, when one is set. */
  model?: ModelsRef | null;
  /** The persisted 'Include the active note' preference. */
  includeNoteDefault?: boolean;
  /** Write the note preference back when the toggle flips. */
  onIncludeNoteChange?: (on: boolean) => void;
}

/**
 * The inline ask: one prompt in, one streamed answer out, and the answer
 * lands in the note (copy, insert, or replace). It borrows the chat's
 * streaming pipeline through QuickRun, so a quick ask is a run like any
 * other, journal and artifact included.
 */
export class QuickAskModal extends Modal {
  private answerBox!: HTMLElement;
  private questionInput!: HTMLTextAreaElement;
  private askButton!: HTMLButtonElement;
  private stopButton!: HTMLButtonElement;
  private actionsRow!: HTMLElement;
  private modelButton!: HTMLButtonElement;
  private readonly panel: SuggestionPanel;
  private handle: QuickRunHandle | null = null;
  private answer = '';
  private selectedModel: ModelsRef | null;
  private includeNote: boolean;
  private renderChildren: MarkdownRenderChild[] = [];

  constructor(app: App, private readonly options: QuickAskOptions) {
    super(app);
    this.selectedModel = options.model ?? null;
    this.includeNote = options.includeNoteDefault ?? false;
    this.panel = new SuggestionPanel(this.contentEl);
  }

  onOpen(): void {
    this.setTitle(this.options.title);
    this.contentEl.addClass('vinkius-quick-ask');

    this.questionInput = this.contentEl.createEl('textarea', {
      cls: 'vink-input vink-quick-ask-question',
      attr: { rows: '3', 'aria-label': 'Ask Vinkius', placeholder: 'Ask anything, or run a saved command.' },
    });
    this.questionInput.value = this.options.seed;

    const controls = this.contentEl.createDiv('vink-quick-ask-controls');
    this.askButton = button(controls, { text: 'Ask', cta: true, onClick: () => this.run() });
    this.stopButton = button(controls, { text: 'Stop', warning: true, onClick: () => this.handle?.abort() });
    this.stopButton.hidden = true;
    this.modelButton = button(controls, {
      text: this.selectedModel === null ? 'Default model' : 'Custom model',
      onClick: () => this.openModelPanel(this.modelButton),
    });
    if (this.options.notePath !== null) {
      const noteToggle = controls.createDiv('vink-quick-ask-note');
      const checkbox = noteToggle.createEl('input', { attr: { type: 'checkbox' } });
      checkbox.checked = this.includeNote;
      noteToggle.createEl('label', { text: 'Include the active note' });
      checkbox.addEventListener('change', () => {
        this.includeNote = checkbox.checked;
        this.options.onIncludeNoteChange?.(checkbox.checked);
      });
    }

    this.answerBox = this.contentEl.createDiv('vink-quick-ask-answer');
    this.answerBox.createDiv({ cls: 'vink-quick-ask-hint', text: 'The answer streams here.' });

    this.actionsRow = this.contentEl.createDiv('vink-quick-ask-actions');
    this.actionsRow.hidden = true;
    button(this.actionsRow, { text: 'Copy', onClick: () => this.copyAnswer() });
    button(this.actionsRow, { text: 'Insert at cursor', onClick: () => this.insertAnswer() });
    if (this.options.selection.trim() !== '') {
      button(this.actionsRow, { text: 'Replace selection', onClick: () => this.replaceSelection() });
    }
  }

  onClose(): void {
    this.handle?.dispose();
    // A panel closed mid-run stops the run: it costs credits, and the reader
    // walked away.
    this.handle?.abort();
    this.handle = null;
    // The model popup lives on document.body with a capture-phase keydown; if the
    // modal is destroyed with it open, that listener outlives the panel and
    // keeps eating keys app-wide.
    this.panel.close();
    for (const child of this.renderChildren) child.unload();
    this.renderChildren = [];
    this.contentEl.empty();
  }

  private run(): void {
    const question = this.questionInput.value.trim();
    if (question === '') {
      new Notice('Type a question first.');
      return;
    }
    this.handle?.dispose();
    // A new ask abandons the previous turn: stop its run, or it keeps burning
    // credits on the engine for a question nobody is reading.
    this.handle?.abort();
    this.answer = '';
    const hint = this.answerBox.querySelector('.vink-quick-ask-hint');
    if (hint !== null) hint.remove();
    const turn = this.answerBox.createDiv('vink-quick-turn');
    turn.createDiv({ cls: 'vink-turn-question', text: question });
    const answerEl = turn.createDiv('vink-turn-answer');
    answerEl.setText('Working…');
    this.scrollAnswer();
    this.actionsRow.hidden = true;
    this.askButton.disabled = true;
    this.stopButton.hidden = false;
    const handle = startQuickRun(this.options.deps, {
      text: question,
      model: this.selectedModel,
      includeNote: this.includeNote,
      notePath: this.options.notePath,
      scratchChatId: this.options.getScratchChatId(),
      onScratchCreated: (chatId) => this.options.onScratchCreated(chatId),
    });
    this.handle = handle;
    handle.onContent((content) => {
      if (content !== '') {
        answerEl.setText(content);
        this.scrollAnswer();
      }
    });
    handle
      .done()
      .then((result) => {
        this.answer = result.answer;
        this.renderAnswer(answerEl, result.answer);
        this.settle(true);
      })
      .catch((error: Error) => {
        answerEl.setText(`The run failed: ${error.message}`);
        this.settle(false);
      });
  }

  private settle(ran: boolean): void {
    this.askButton.disabled = false;
    this.stopButton.hidden = true;
    this.actionsRow.hidden = !ran || this.answer.trim() === '';
  }

  private renderAnswer(el: HTMLElement, text: string): void {
    el.empty();
    const child = new MarkdownRenderChild(el);
    this.renderChildren.push(child);
    void MarkdownRenderer.render(this.app, text === '' ? '_The run produced no text._' : text, el, '', child);
    this.scrollAnswer();
  }

  private scrollAnswer(): void {
    this.answerBox.scrollTop = this.answerBox.scrollHeight;
  }

  private copyAnswer(): void {
    void navigator.clipboard.writeText(this.answer).then(
      () => new Notice('Answer copied.'),
      () => new Notice('The clipboard is not available.'),
    );
  }

  private insertAnswer(): void {
    const target = resolveNoteTarget(this.app, null);
    if (target === null) {
      new Notice('Open a note to receive the answer.');
      return;
    }
    void insertIntoNote(this.app, target, this.answer).then(() => new Notice('Answer inserted.'));
  }

  /** Replace holds only while the original selection is still there, in the
   * same editor: a moved selection would delete someone else's work. */
  private replaceSelection(): void {
    const target = resolveNoteTarget(this.app, null);
    if (target === null) {
      new Notice('Open a note to receive the answer.');
      return;
    }
    if (target.editor.getSelection() !== this.options.selection) {
      new Notice('The selection moved. Use insert instead.');
      return;
    }
    target.editor.replaceSelection(this.answer);
    new Notice('Selection replaced.');
  }

  private openModelPanel(anchor: HTMLElement): void {
    const store: VinkiusStore = this.options.deps.store;
    const effective = store.getEffectiveModelRef();
    const items: PanelItem[] = [{ id: '', title: 'Engine default', group: 'Vinkius' }];
    for (const group of store.getModelGroups()) {
      for (const model of group.models) {
        items.push({
          id: `${model.providerId}/${model.id}`,
          title: model.name,
          group: group.label,
          checked: effective !== null && effective.providerId === model.providerId && effective.modelId === model.id,
        });
      }
    }
    this.panel.open(items, {
      title: 'Model',
      emptyText: 'No models are configured yet. Add one in the Vinkius web app.',
      anchors: [anchor],
      onPick: (item) => {
        if (item.id === '') {
          this.selectedModel = null;
          this.modelButton.setText('Default model');
          return;
        }
        const slash = item.id.indexOf('/');
        this.selectedModel = { providerId: item.id.slice(0, slash), modelId: item.id.slice(slash + 1) };
        this.modelButton.setText(item.title);
      },
    });
  }
}

/** Opens the quick-ask panel over the current note. The caller passes the
 * plugin-owned deps and the scratch-session holder. */
export function openQuickAsk(app: App, options: QuickAskOptions): void {
  new QuickAskModal(app, options).open();
}