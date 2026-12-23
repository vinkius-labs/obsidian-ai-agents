import type { ContextMeterStatus } from '../context-meter';
import { formatPercent, formatUsd } from '../format';

const CARD_GAP = 4;
const VIEWPORT_MARGIN = 8;
/** The grace period that bridges the gap between the ring and the card, so
 *  the card survives the pointer travelling up into it. */
const CLOSE_DELAY_MS = 80;

interface CardRow {
  el: HTMLElement;
  value: HTMLElement;
}

let cardSeq = 0;

/**
 * The context card: the plugin's take on the cloud's CanvasContextIndicator
 * hover card. It sits above the composer's context ring, right-aligned to it,
 * and draws the same rows in the same order: the share and the bar, the five
 * composition rows, the cache hit rate, the session average and the prompt
 * cost. Hover or focus opens it; leaving, Escape or an outside press closes.
 */
export class ContextMeterCard {
  readonly el: HTMLElement;
  private readonly headValue: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly compositionRows: CardRow[];
  private readonly cacheRow: CardRow;
  private readonly sessionRow: CardRow;
  private readonly sessionLabel: HTMLElement;
  private readonly costRow: CardRow;
  private status: ContextMeterStatus | null = null;
  private open = false;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The stable listener identities, so destroy() removes exactly these. */
  private readonly showBound = (): void => this.show();
  private readonly scheduleCloseBound = (): void => this.scheduleClose();
  private readonly cancelCloseBound = (): void => this.cancelClose();
  private readonly outsideHandler = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (this.anchor.contains(target) || this.el.contains(target)) return;
    this.hide();
  };
  private readonly keyHandler = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.hide();
  };
  private readonly repositionHandler = (): void => {
    if (this.open) this.position();
  };

  constructor(private readonly anchor: HTMLElement, host: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'vink-context-card';
    this.el.id = `vink-context-card-${++cardSeq}`;
    this.el.setAttribute('role', 'tooltip');
    this.el.setAttribute('aria-hidden', 'true');

    const head = document.createElement('div');
    head.className = 'vink-context-card-head';
    const title = document.createElement('span');
    title.className = 'vink-context-card-title';
    title.textContent = 'Context';
    this.headValue = document.createElement('span');
    this.headValue.className = 'vink-context-card-value';
    head.append(title, this.headValue);

    const progress = document.createElement('div');
    progress.className = 'vink-context-progress';
    this.progressFill = document.createElement('div');
    this.progressFill.className = 'vink-context-progress-fill';
    progress.append(this.progressFill);
    this.el.append(head, progress);

    this.compositionRows = [
      this.addRow('Messages'),
      this.addRow('AI Connections'),
      this.addRow('System tools'),
      this.addRow('System prompt'),
      this.addRow('Meta context'),
    ];
    this.cacheRow = this.addRow('Cache hit rate');
    this.sessionRow = this.addRow('Session average');
    this.sessionLabel = this.sessionRow.el.firstElementChild as HTMLElement;
    this.costRow = this.addRow('Cost');
    host.append(this.el);

    anchor.addEventListener('pointerenter', this.showBound);
    anchor.addEventListener('pointerleave', this.scheduleCloseBound);
    anchor.addEventListener('focus', this.showBound);
    anchor.addEventListener('blur', this.scheduleCloseBound);
    this.el.addEventListener('pointerenter', this.cancelCloseBound);
    this.el.addEventListener('pointerleave', this.scheduleCloseBound);
    document.addEventListener('pointerdown', this.outsideHandler, true);
    document.addEventListener('keydown', this.keyHandler, true);
    document.addEventListener('scroll', this.repositionHandler, true);
    window.addEventListener('resize', this.repositionHandler);
  }

  private addRow(label: string): CardRow {
    const el = document.createElement('div');
    el.className = 'vink-context-card-row';
    const name = document.createElement('span');
    name.className = 'vink-context-card-label';
    name.textContent = label;
    const value = document.createElement('span');
    value.className = 'vink-context-card-value';
    el.append(name, value);
    this.el.append(el);
    return { el, value };
  }

  /** Keeps the reading the store resolved. The card draws it on open, so a
   *  closed card costs no formatting; without a reading there is no card, as
   *  in the cloud, where the placeholder ring carries no hover card. */
  update(status: ContextMeterStatus): void {
    this.status = status;
    if (status.reading === null) {
      this.hide();
      return;
    }
    if (!this.open) return;
    this.render();
    this.position();
  }

  private render(): void {
    const reading = this.status?.reading;
    if (reading === null || reading === undefined) return;
    const share = reading.maxTokens > 0 ? reading.usedTokens / reading.maxTokens : 0;
    const ratio = Math.min(1, Math.max(0, share));
    this.headValue.textContent = formatPercent(share);
    this.progressFill.style.width = `${ratio * 100}%`;
    const composition = reading.composition;
    const values = [
      composition.messagesChars,
      composition.connectionsChars,
      composition.systemToolsChars,
      composition.systemPromptChars,
      composition.metaContextChars,
    ];
    const total = values.reduce((sum, value) => sum + value, 0);
    for (let index = 0; index < this.compositionRows.length; index += 1) {
      const row = this.compositionRows[index];
      const value = values[index] ?? 0;
      if (row === undefined) continue;
      row.value.textContent = formatPercent(total > 0 && Number.isFinite(value / total) ? value / total : 0);
    }
    this.cacheRow.value.textContent = formatPercent(reading.latestCacheHitRate);
    const sessionRate = reading.sessionCacheHitRate;
    this.sessionRow.el.hidden = sessionRate === null;
    if (sessionRate !== null) {
      this.sessionLabel.textContent = `Session average (${reading.sessionCacheSampledRequests} requests)`;
      this.sessionRow.value.textContent = formatPercent(sessionRate);
    }
    this.costRow.el.hidden = reading.costUsd === null;
    if (reading.costUsd !== null) this.costRow.value.textContent = formatUsd(reading.costUsd);
  }

  show(): void {
    if (this.status?.reading == null || this.open) return;
    this.cancelClose();
    this.open = true;
    this.el.classList.add('is-open');
    this.el.setAttribute('aria-hidden', 'false');
    this.anchor.setAttribute('aria-describedby', this.el.id);
    this.render();
    this.position();
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.cancelClose();
    this.el.classList.remove('is-open');
    this.el.setAttribute('aria-hidden', 'true');
    this.anchor.removeAttribute('aria-describedby');
  }

  destroy(): void {
    this.hide();
    this.anchor.removeEventListener('pointerenter', this.showBound);
    this.anchor.removeEventListener('pointerleave', this.scheduleCloseBound);
    this.anchor.removeEventListener('focus', this.showBound);
    this.anchor.removeEventListener('blur', this.scheduleCloseBound);
    document.removeEventListener('pointerdown', this.outsideHandler, true);
    document.removeEventListener('keydown', this.keyHandler, true);
    document.removeEventListener('scroll', this.repositionHandler, true);
    window.removeEventListener('resize', this.repositionHandler);
    this.el.remove();
  }

  private scheduleClose(): void {
    this.cancelClose();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.hide();
    }, CLOSE_DELAY_MS);
  }

  private cancelClose(): void {
    if (this.closeTimer === null) return;
    clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }

  /** Above the ring, right-aligned to it, kept inside the viewport. */
  private position(): void {
    const anchor = this.anchor.getBoundingClientRect();
    const card = this.el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - card.width - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(anchor.right - card.width, VIEWPORT_MARGIN), maxLeft);
    let top = anchor.top - card.height - CARD_GAP;
    if (top < VIEWPORT_MARGIN) top = anchor.bottom + CARD_GAP;
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - card.height - VIEWPORT_MARGIN);
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(Math.min(top, maxTop))}px`;
  }
}
