import { SuggestModal, requireApiVersion } from 'obsidian';
import type { App } from 'obsidian';
import type { ChatSearchHit } from '../types';

export interface SpotlightRow {
  chatId: string;
  title: string;
  detail?: string;
  space?: string;
}

export interface SpotlightOptions {
  search(query: string): Promise<ChatSearchHit[]>;
  recent(): SpotlightRow[];
  titleFor(chatId: string): string | null;
  spaceFor(chatId: string): string | undefined;
  onSelect(chatId: string): void;
}

export class SpotlightModal extends SuggestModal<SpotlightRow> {
  constructor(app: App, private readonly opts: SpotlightOptions) {
    super(app);
    this.setPlaceholder('Search anything in your sessions');
    this.emptyStateText = 'No sessions match this search.';
  }

  override async getSuggestions(query: string): Promise<SpotlightRow[]> {
    const trimmed = query.trim();
    if (trimmed === '') {
      return this.opts.recent();
    }
    try {
      const hits = await this.opts.search(trimmed);
      return hits.map((hit) => ({
        chatId: hit.chatId,
        title: this.opts.titleFor(hit.chatId) ?? 'Unknown session',
        detail: hit.snippet,
        space: this.opts.spaceFor(hit.chatId),
      }));
    } catch {
      return [];
    }
  }

  override renderSuggestion(row: SpotlightRow, el: HTMLElement): void {
    el.createDiv({ cls: 'suggestion-title', text: row.title });
    const secondary = [row.space, row.detail].filter((part) => part !== undefined);
    if (secondary.length > 0) {
      el.createDiv({ cls: 'suggestion-content', text: secondary.join(' · ') });
    }
  }

  override onChooseSuggestion(item: SpotlightRow, _evt: MouseEvent | KeyboardEvent): void {
    this.close();
    this.opts.onSelect(item.chatId);
  }

  override onNoSuggestion(): void {
    this.emptyStateText = this.inputEl.value.trim() === ''
      ? 'Start an agent session and it will show up here.'
      : 'No sessions match this search.';
    super.onNoSuggestion();
  }

  override onOpen(): void {
    void super.onOpen();
    this.modalEl.addClass('vink-modal-spotlight');
    this.scope.register(null, 'Enter', (evt) => {
      if (this.resultContainerEl.querySelector('.suggestion-item.is-selected') === null) return false;
      if (requireApiVersion('1.7.2')) this.selectActiveSuggestion(evt);
      return true;
    });
  }
}