import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { lucide } from './icons';
import type { SpaceStats } from '../types';

export { NameDialogModal } from './name-dialog';
export type { NameSubmit } from './name-dialog';

export class StatsModal extends Modal {
  constructor(app: App, private readonly spaceName: string, private readonly load: () => Promise<SpaceStats>) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('vink-modal-stats');
    const root = this.contentEl;
    root.addClass('vink-stats-dialog');
    root.createEl('h2', { cls: 'vink-dialog-title', text: this.spaceName });
    const body = root.createDiv('vink-stats-body');
    body.createEl('p', { cls: 'vink-stats-loading', text: 'Loading stats…' });
    void this.load()
      .then((stats) => this.render(stats))
      .catch(() => {
        body.empty();
        body.createEl('p', { cls: 'vink-stats-loading', text: 'Stats could not be loaded.' });
      });
  }

  private render(stats: SpaceStats): void {
    const body = this.contentEl.querySelector('.vink-stats-body');
    if (body === null) return;
    body.empty();
    const totals = stats.totals;
    const grid = body.createDiv('vink-stats-grid');
    const cell = (label: string, value: string): void => {
      const item = grid.createDiv('vink-stats-cell');
      item.createSpan({ cls: 'vink-stats-value', text: value });
      item.createSpan({ cls: 'vink-stats-label', text: label });
    };
    cell('Sessions', String(totals.chats));
    cell('Messages', String(totals.messages));
    cell('Tokens', totals.tokensTotal.toLocaleString());
    cell('Cost', `$${totals.costUsd.toFixed(2)}`);
    cell('Active days', String(totals.activeDays));
    cell('Streak', `${totals.currentStreak}`);
    cell('Work time', formatDuration(totals.workMs));
    cell('Runs', String(totals.workRuns));

    if (stats.topChats.length > 0) {
      body.createEl('h3', { cls: 'vink-stats-head', text: 'Top sessions' });
      const list = body.createDiv('vink-stats-list');
      for (const chat of stats.topChats) {
        const row = list.createDiv('vink-stats-row');
        row.createSpan({ cls: 'vink-stats-row-title', text: chat.title });
        row.createSpan({ cls: 'vink-stats-row-meta', text: `${chat.messages} msgs · ${chat.tokens.toLocaleString()} tokens` });
      }
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class PublicLinkModal extends Modal {
  constructor(
    app: App,
    private readonly chatTitle: string,
    private readonly api: {
      load(): Promise<SharePayloadView>;
      create(): Promise<SharePayloadView>;
      stop(): Promise<SharePayloadView>;
      regenerate(): Promise<SharePayloadView>;
      setPassword(password: string | null): Promise<SharePayloadView>;
    },
  ) {
    super(app);
  }

  private busy = false;

  onOpen(): void {
    this.modalEl.addClass('vink-modal-share');
    const root = this.contentEl;
    root.addClass('vink-share-dialog');
    root.createEl('h2', { cls: 'vink-dialog-title', text: 'Share this session publicly' });
    root.createEl('p', { cls: 'vink-dialog-sub', text: `Anyone with the link can read along. Share the session ${this.chatTitle}?` });
    const body = root.createDiv('vink-share-body');
    body.createEl('p', { cls: 'vink-stats-loading', text: 'Checking the share link…' });
    void this.run(() => this.api.load()).then((payload) => this.render(payload));
  }

  private async run<T>(work: () => Promise<T>): Promise<T | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      return await work();
    } catch (error) {
      this.busy = false;
      const message = error instanceof Error ? error.message : 'Could not update the share link.';
      new ShareError(this.app, message);
      return null;
    }
  }

  private render(payload: SharePayloadView | null): void {
    if (payload === null) return;
    this.busy = false;
    const body = this.contentEl.querySelector('.vink-share-body');
    if (body === null) return;
    body.empty();
    const actions = body.createDiv('vink-share-actions');

    if (!payload.enabled) {
      const on = actions.createEl('button', { text: 'Share publicly', cls: 'mod-cta' });
      on.addEventListener('click', () => void this.run(() => this.api.create()).then((next) => this.render(next)));
      return;
    }

    if (payload.url !== null) {
      const linkRow = body.createDiv('vink-share-link-row');
      const link = linkRow.createEl('input', { cls: 'text-input', attr: { readonly: 'readonly' } });
      link.value = payload.url;
      const copy = linkRow.createEl('button', { attr: { type: 'button', 'aria-label': 'Copy link' } });
      copy.replaceChildren(lucide('copy', 14, 1.8));
      copy.addEventListener('click', () => {
        void navigator.clipboard.writeText(payload.url ?? '');
        copy.setText('Copied');
        window.setTimeout(() => {
          copy.replaceChildren(lucide('copy', 14, 1.8));
        }, 1500);
      });
    }

    const row = body.createDiv('vink-share-row');
    if (payload.passwordProtected) {
      const remove = row.createEl('button', { text: 'Remove password', cls: 'vink-share-minor' });
      remove.addEventListener('click', () => void this.run(() => this.api.setPassword(null)).then((next) => this.render(next)));
    } else {
      const input = row.createEl('input', { type: 'password', cls: 'text-input', attr: { placeholder: 'Set a password' } });
      const set = row.createEl('button', { text: 'Set password', cls: 'vink-share-minor' });
      set.addEventListener('click', () => void this.run(() => this.api.setPassword(input.value)).then((next) => this.render(next)));
    }
    const regenerate = row.createEl('button', { text: 'Regenerate link', cls: 'vink-share-minor' });
    regenerate.addEventListener('click', () => void this.run(() => this.api.regenerate()).then((next) => this.render(next)));
    const stop = actions.createEl('button', { text: 'Stop sharing', cls: 'mod-warning' });
    stop.addEventListener('click', () => void this.run(() => this.api.stop()).then((next) => this.render(next)));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export interface SharePayloadView {
  enabled: boolean;
  url: string | null;
  passwordProtected: boolean;
}

class ShareError extends Modal {
  constructor(app: App, message: string) {
    super(app);
    this.message = message;
  }
  private readonly message: string;
  onOpen(): void {
    this.contentEl.addClass('vink-share-error');
    this.contentEl.createEl('p', { text: this.message });
    const close = this.contentEl.createEl('button', { text: 'Dismiss' });
    close.addEventListener('click', () => this.close());
  }
  onClose(): void {
    this.contentEl.empty();
  }
}

export class ShareSessionModal extends Modal {
  constructor(app: App, private readonly chatTitle: string) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('vink-modal-handoff');
    const root = this.contentEl;
    root.addClass('vink-handoff-dialog');
    root.createEl('p', { cls: 'vink-handoff-kicker', text: 'Agent handoff' });
    root.createEl('h2', { cls: 'vink-dialog-title', text: 'Share session' });
    root.createEl('p', { cls: 'vink-dialog-sub', text: `Hand this session to another agent. It continues the work where you left off. (${this.chatTitle})` });

    const capabilities = root.createDiv('vink-handoff-caps');
    const see = capabilities.createDiv('vink-handoff-cap');
    see.createSpan({ cls: 'vink-handoff-cap-title', text: 'See the work' });
    see.createSpan({ cls: 'vink-handoff-cap-body', text: "The agent reads this session's title and its recent exchanges." });
    const continueCap = capabilities.createDiv('vink-handoff-cap');
    continueCap.createSpan({ cls: 'vink-handoff-cap-title', text: 'Continue the work' });
    continueCap.createSpan({ cls: 'vink-handoff-cap-body', text: 'The agent picks up where you left off. It confirms before acting.' });

    root.createEl('p', { cls: 'vink-handoff-note', text: "This only works within your workspace. A session from another workspace won't open." });

    const actions = root.createDiv('vink-dialog-actions');
    const close = actions.createEl('button', { text: 'Close' });
    close.addEventListener('click', () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}