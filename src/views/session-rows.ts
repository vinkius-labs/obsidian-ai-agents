import { lucide } from './icons';

export interface RowSession {
  id: string;
  title: string;
  updatedAt: string;
  pinned: boolean;
  parentChatId?: string | null;
}

export interface SessionRowDeps {
  sessions: RowSession[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onMenu?: (event: MouseEvent, session: RowSession) => void;
  liveChatId?: string | null;
  openingChatId?: string | null;
  onTogglePin?: (session: RowSession) => void;
  onDragStart?: (event: DragEvent, session: RowSession, index: number) => void;
  onDragOver?: (event: DragEvent, session: RowSession, index: number) => void;
  onDrop?: (event: DragEvent, session: RowSession, index: number) => void;
  onDragEnd?: () => void;
  onRowContext?: (session: RowSession, x: number, y: number) => void;
}

const MARQUEE_GAP_PX = 16;

export function formatRelativeTime(iso: string, now: number): string {
  const normalized = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?$/.test(iso.trim())
    ? `${iso.trim().replace(' ', 'T')}Z`
    : iso;
  const then = Date.parse(normalized);
  if (Number.isNaN(then)) return '';
  const diff = Math.max(0, now - then);
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const YEAR = 365 * DAY;
  if (diff < MINUTE) return 'now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  if (diff < WEEK) return `${Math.floor(diff / DAY)}d`;
  if (diff < 30 * DAY) return `${Math.floor(diff / WEEK)}w`;
  if (diff < YEAR) return `${Math.floor(diff / (30 * DAY))}mo`;
  return `${Math.floor(diff / YEAR)}y`;
}

function renderRow(host: HTMLElement, session: RowSession, index: number, deps: SessionRowDeps): void {
  const active = session.id === deps.activeId;
  const row = host.createDiv({ cls: 'nav-file vink-row' });
  row.dataset.index = String(index);
  row.dataset.sessionId = session.id;
  row.setAttribute('data-updated-at', session.updatedAt);
  if (active) {
    row.dataset.active = 'true';
    row.addClass('is-active');
  }

  if (deps.onDragStart !== undefined) {
    row.draggable = true;
    row.addEventListener('dragstart', (event) => deps.onDragStart?.(event, session, index));
    row.addEventListener('dragover', (event) => deps.onDragOver?.(event, session, index));
    row.addEventListener('drop', (event) => deps.onDrop?.(event, session, index));
    row.addEventListener('dragend', () => deps.onDragEnd?.());
  }
  if (deps.onRowContext !== undefined) {
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      deps.onRowContext?.(session, event.clientX, event.clientY);
    });
  }

  const title = row.createDiv('nav-file-title vink-title-btn');
  title.setAttribute('tabindex', '0');
  const open = (): void => deps.onOpen(session.id);
  title.addEventListener('click', open);
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  });
  if (deps.onTogglePin !== undefined) {
    const pinBtn = title.createEl('button', {
      cls: session.pinned ? 'vink-pin-btn vink-pin-lead clickable-icon is-pinned' : 'vink-pin-btn vink-pin-lead clickable-icon',
      attr: { type: 'button', 'aria-pressed': String(session.pinned), 'aria-label': session.pinned ? 'Unpin session' : 'Pin session' },
    });
    pinBtn.replaceChildren(lucide('pin', 14, 2));
    pinBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      deps.onTogglePin?.(session);
    });
    pinBtn.addEventListener('dragstart', (event) => event.preventDefault());
  }
  const content = title.createSpan({ cls: 'nav-file-title-content vink-title-content' });
  const rest = content.createSpan('vink-title-rest');
  rest.setText(session.title);
  const track = content.createSpan('vink-title-track');
  track.setAttribute('aria-hidden', 'true');
  armMarquee(row, rest, track, session.title);

  const trail = title.createSpan('vink-row-trail');
  const slot = trail.createSpan('vink-trail-slot');
  const opening = deps.openingChatId != null && deps.openingChatId === session.id;
  const blinking = (deps.liveChatId != null && deps.liveChatId === session.id) || opening;
  if (blinking) {
    title.setAttribute('aria-busy', 'true');
    const spinner = slot.createSpan('vink-loader');
    spinner.replaceChildren(lucide('loader-circle', 14, 2));
  } else {
    const time = slot.createSpan('vink-row-time');
    time.setText(formatRelativeTime(session.updatedAt, Date.now()));
  }
  if (deps.onMenu !== undefined && !blinking) {
    const menuBtn = slot.createEl('button', { cls: 'vink-row-menu clickable-icon', attr: { type: 'button', 'aria-label': 'Session actions' } });
    menuBtn.replaceChildren(lucide('ellipsis', 16, 1.8));
    menuBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      deps.onMenu?.(event, session);
    });
    menuBtn.addEventListener('dragstart', (event) => event.preventDefault());
  }
}

function armMarquee(row: HTMLElement, rest: HTMLElement, track: HTMLElement, text: string): void {
  const measure = (): void => {
    if (!document.contains(row)) return;
    const box = rest.clientWidth;
    if (box === 0) {
      window.requestAnimationFrame(measure);
      return;
    }
    const overflow = rest.scrollWidth - box;
    if (overflow <= 1) return;
    const distance = rest.scrollWidth + MARQUEE_GAP_PX;
    row.style.setProperty('--vk-marquee-dist', `-${distance}px`);
    row.style.setProperty('--vk-marquee-ms', `${Math.max(2600, (distance / 34) * 1000)}ms`);
    row.addClass('has-marquee');
    track.empty();
    const copies = 2;
    for (let copy = 0; copy < copies; copy += 1) {
      const span = track.createSpan();
      span.setText(text);
    }
  };
  window.requestAnimationFrame(measure);
}

export function renderSessionRows(host: HTMLElement, deps: SessionRowDeps, opts?: { emptyText?: string; startIndex?: number }): void {
  const { sessions } = deps;
  host.empty();
  if (sessions.length === 0) {
    const text = opts?.emptyText ?? 'No sessions yet. Create one to begin.';
    if (text === '') return;
    host.createEl('p', { cls: 'vink-empty', text });
    return;
  }
  const start = opts?.startIndex ?? 0;
  const list = host.createDiv('vink-rows');
  sessions.forEach((session, at) => renderRow(list, session, start + at, deps));
}