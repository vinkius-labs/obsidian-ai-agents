import { ItemView, Notice } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { formatBytes, knowledgeUsageLine } from '../format';
import { hasLucide, lucide } from './icons';
import { BOOK_ICON_NAME } from './brand';
import type { KnowledgeDocument, KnowledgeSearchHit, KnowledgeUsage } from '../knowledge';
import type { SurfaceContext } from './context';

/**
 * The knowledge panel (Phase 3): the vitrine for the organization's library.
 * It lists, searches and previews what the sync indexed, shows the plan's quota
 * and the local sync progress, and offers retry and delete on a document. The
 * panel carries no pipeline of its own: the server extracts, chunks and
 * embeds; this surface only displays and drives.
 *
 * Scope, by evidence: the move-to-space action (`PUT /documents/{id}/space`)
 * has no client method and is not invented here. The actions are retry and
 * delete; move stays a web-app affordance until the client carries it.
 */
export const KNOWLEDGE_VIEW_TYPE = 'vinkius-knowledge';

export type KnowledgeRowState = 'loading' | 'empty' | 'ready' | 'error';

/** The pipeline status, normalized to the three the pills draw. `textReady`
 *  is the honest "readable now" mark; `failed` outranks it. */
export function knowledgeStatusOf(doc: KnowledgeDocument): 'ready' | 'ingesting' | 'failed' {
  if (doc.status === 'failed') return 'failed';
  if (doc.textReady || doc.status === 'ready') return 'ready';
  return 'ingesting';
}

/** A ready document whose embedded chunks lag its total: readable, but not
 *  fully indexed yet. Honest state, never a silent "ready". */
export function knowledgeIsPartial(doc: KnowledgeDocument): boolean {
  return knowledgeStatusOf(doc) === 'ready' && doc.totalChunks > 0 && doc.embeddedChunks < doc.totalChunks;
}

/** The search verdict: a result count, or the honest reason there is none
 *  (the embedder can be offline; that is not a document failure). */
export function knowledgeSearchVerdict(hits: KnowledgeSearchHit[], failed: boolean): string {
  if (failed) return 'Search is unavailable right now. The library may still be indexing.';
  if (hits.length === 0) return 'No documents matched. The library may still be indexing.';
  return `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}.`;
}

/** A match's score as a readable percentage (cosine similarity, 0-1). */
export function knowledgeScoreLabel(score: number): string {
  return `${Math.round(score * 100)}%`;
}

/** Which pane the list shows, given the phase of the load. */
export function knowledgeRowState(docs: KnowledgeDocument[], loading: boolean, failed: boolean): KnowledgeRowState {
  if (failed) return 'error';
  if (loading) return 'loading';
  return docs.length === 0 ? 'empty' : 'ready';
}

const PILL: Record<'ready' | 'ingesting' | 'failed', string> = {
  ready: 'vink-pill vink-pill-ready',
  ingesting: 'vink-pill vink-pill-ingesting',
  failed: 'vink-pill vink-pill-failed',
};

export class KnowledgePanelView extends ItemView {
  private docs: KnowledgeDocument[] = [];
  private usage: KnowledgeUsage | null = null;
  private hits: KnowledgeSearchHit[] = [];
  private query = '';
  private searching = false;
  private searchFailed = false;
  private loadFailed = false;
  private loading = true;
  private busy = false;
  private renderQueued = false;
  private openDocId: string | null = null;
  private detailText: string | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly ctx: SurfaceContext) {
    super(leaf);
  }

  getViewType(): string {
    return KNOWLEDGE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Vinkius knowledge';
  }

  getIcon(): string {
    return BOOK_ICON_NAME;
  }

  async onOpen(): Promise<void> {
    await this.reload();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  /** Reads the usage and the list in one pass, then draws. */
  async reload(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.loading = true;
    this.loadFailed = false;
    this.queueRender();
    try {
      const [usage, page] = await Promise.all([
        this.ctx.client.knowledgeUsage(),
        this.ctx.client.knowledgeList(),
      ]);
      this.usage = usage;
      this.docs = page.documents;
    } catch {
      this.loadFailed = true;
    } finally {
      this.loading = false;
      this.busy = false;
      this.queueRender();
    }
  }

  /** Coalesces render requests into one microtask: a burst of loader updates
   *  paints once, not per tick. */
  private queueRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    void Promise.resolve().then(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private async runSearch(query: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.query = query;
    this.searching = true;
    this.searchFailed = false;
    this.queueRender();
    try {
      this.hits = await this.ctx.client.knowledgeSearch({ q: query, limit: 50 });
    } catch {
      this.hits = [];
      this.searchFailed = true;
    } finally {
      this.searching = false;
      this.busy = false;
      this.queueRender();
    }
  }

  private async toggleDetail(doc: KnowledgeDocument): Promise<void> {
    if (this.openDocId === doc.id) {
      this.openDocId = null;
      this.detailText = null;
      this.queueRender();
      return;
    }
    this.openDocId = doc.id;
    this.detailText = null;
    this.queueRender();
    try {
      this.detailText = await this.ctx.client.knowledgeText(doc.id);
    } catch {
      this.detailText = 'The document text could not be loaded.';
    }
    this.queueRender();
  }

  private async retry(doc: KnowledgeDocument): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.queueRender();
    try {
      await this.ctx.client.knowledgeRetry(doc.id);
    } catch {
      new Notice('The retry could not start. Check the library usage.');
    }
    await this.reload();
  }

  private async removeDoc(doc: KnowledgeDocument): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.queueRender();
    try {
      await this.ctx.client.knowledgeDelete(doc.id);
      if (this.openDocId === doc.id) this.openDocId = null;
    } catch {
      new Notice('The document could not be removed.');
    }
    await this.reload();
  }

  private async syncNow(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.queueRender();
    await this.ctx.knowledgeSync.runNow();
    await this.reload();
  }

  /* ------------------------------------------------------------- render */

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('vink-knowledge');
    if (!this.ctx.isSignedIn()) {
      this.renderSignedOut(root);
      return;
    }
    this.renderHeader(root);
    this.renderUsage(root);
    this.renderControls(root);
    this.renderList(root);
  }

  private renderSignedOut(root: HTMLElement): void {
    const card = root.createDiv('callout');
    card.setAttribute('data-callout', 'info');
    const head = card.createDiv('callout-title');
    head.createDiv('callout-icon').replaceChildren(lucide('book-open', 16));
    head.createDiv({ cls: 'callout-title-inner', text: 'Sign in to Vinkius to open the knowledge library.' });
  }

  private renderHeader(root: HTMLElement): void {
    const head = root.createDiv('vink-kb-head');
    const title = head.createDiv('vink-kb-title');
    title.replaceChildren(lucide('book-open', 18));
    title.createSpan({ text: 'Knowledge library' });
    if (this.usage !== null) head.createDiv('vink-kb-plan').setText(this.usage.planLabel);
  }

  private renderUsage(root: HTMLElement): void {
    if (this.usage === null) return;
    const strip = root.createDiv('vink-kb-usage');
    strip.setText(knowledgeUsageLine(this.usage));
    if (this.usage.quotaBytes === 0) {
      strip.createDiv('vink-kb-upgrade').setText('This plan carries no knowledge library. See the Vinkius pricing page to enable it.');
    }
    root.createDiv('vink-kb-counts').setText(
      `Searchable chunks: ${this.usage.searchableChunks} · Documents: ${this.usage.documents}`,
    );
  }

  private renderControls(root: HTMLElement): void {
    const controls = root.createDiv('vink-kb-controls');
    const box = controls.createDiv('vink-kb-search');
    box.createDiv().replaceChildren(lucide('search', 16));
    const input = box.createEl('input', {
      attr: { type: 'search', placeholder: 'Search the library', 'aria-label': 'Search the knowledge library' },
    });
    input.value = this.query;
    input.addEventListener('input', () => {
      if (input.value === '' && this.hits.length > 0) {
        this.hits = [];
        this.queueRender();
      }
    });
    input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' && input.value.trim() !== '') void this.runSearch(input.value.trim());
    });

    // The sync-now button: a spinner while the pass runs, the refresh glyph otherwise.
    const sync = controls.createDiv('clickable-icon vink-kb-sync');
    const syncing = this.ctx.knowledgeSync.getStatus().syncing;
    sync.replaceChildren(lucide(syncing && hasLucide('loader-circle') ? 'loader-circle' : 'refresh-cw', 16));
    sync.setAttribute('aria-label', 'Sync the vault now');
    sync.addEventListener('click', () => void this.syncNow());
  }

  private renderList(root: HTMLElement): void {
    const list = root.createDiv('vink-kb-list');

    if (this.hits.length > 0 || this.searching || this.searchFailed) {
      this.renderSearchResults(list);
      return;
    }

    const state = knowledgeRowState(this.docs, this.loading, this.loadFailed);
    if (state === 'loading') {
      this.renderSpinnerRow(list, 'Reading the library…');
      return;
    }
    if (state === 'error') {
      const row = list.createDiv('vink-kb-state vink-kb-error');
      row.createDiv().replaceChildren(lucide('circle-slash', 16));
      row.createSpan({ text: 'The library could not be loaded. Check your connection.' });
      return;
    }
    if (state === 'empty') {
      const row = list.createDiv('vink-kb-state');
      row.createDiv().replaceChildren(lucide('folder', 16));
      row.createSpan({ text: 'The library is empty. Enable the sync in Settings to index the vault.' });
      return;
    }
    for (const doc of this.docs) this.renderRow(list, doc);
  }

  private renderSearchResults(list: HTMLElement): void {
    list.createDiv('vink-kb-verdict').setText(this.searching ? 'Searching…' : knowledgeSearchVerdict(this.hits, this.searchFailed));
    if (this.searchFailed) return;
    for (const hit of this.hits) this.renderRow(list, hit.document, hit);
  }

  private renderSpinnerRow(list: HTMLElement, label: string): void {
    const row = list.createDiv('vink-kb-state');
    row.setAttribute('role', 'status');
    row.setAttribute('aria-busy', 'true');
    row.createDiv('vink-kb-spin').replaceChildren(lucide('loader-circle', 16));
    row.createSpan({ text: label });
  }

  private renderRow(host: HTMLElement, doc: KnowledgeDocument, hit?: KnowledgeSearchHit): HTMLElement {
    const row = host.createDiv('vink-kb-row');
    row.setAttribute('data-doc-id', doc.id);

    const head = row.createDiv('vink-kb-row-head');
    const name = head.createDiv('vink-kb-name');
    name.setText(doc.filename);
    name.setAttribute('title', doc.filename);

    const status = knowledgeStatusOf(doc);
    const pill = head.createDiv(PILL[status]);
    pill.setText(status === 'ready' ? (knowledgeIsPartial(doc) ? 'partial' : 'ready') : status);

    const meta = row.createDiv('vink-kb-meta');
    meta.setText(`${formatBytes(doc.sizeBytes)} · ${doc.totalChunks} chunks` + (hit !== undefined ? ` · ${knowledgeScoreLabel(hit.score)}` : ''));

    if (hit !== undefined && hit.snippet !== '') row.createDiv('vink-kb-snippet').setText(hit.snippet);
    if (doc.status === 'failed' && doc.error !== null) row.createDiv('vink-kb-error-text').setText(doc.error);

    const actions = row.createDiv('vink-kb-actions');
    if (status === 'failed') {
      const retry = actions.createDiv('clickable-icon');
      retry.replaceChildren(lucide('loader-circle', 16));
      retry.setAttribute('aria-label', `Retry ${doc.filename}`);
      retry.addEventListener('click', () => void this.retry(doc));
    }
    const preview = actions.createDiv('clickable-icon');
    preview.replaceChildren(lucide('book-open', 16));
    preview.setAttribute('aria-label', `Preview ${doc.filename}`);
    preview.addEventListener('click', () => void this.toggleDetail(doc));
    const trash = actions.createDiv('clickable-icon');
    trash.replaceChildren(lucide('trash', 16));
    trash.setAttribute('aria-label', `Remove ${doc.filename}`);
    trash.addEventListener('click', () => void this.removeDoc(doc));

    if (this.openDocId === doc.id) {
      const detail = row.createDiv('vink-kb-detail');
      if (this.detailText === null) {
        detail.createDiv('vink-kb-spin').replaceChildren(lucide('loader-circle', 16));
      } else {
        detail.createDiv('markdown-rendered').setText(this.detailText);
      }
    }
    return row;
  }
}