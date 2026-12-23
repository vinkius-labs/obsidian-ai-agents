import { ItemView, Menu } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { WEB_APP_URL } from '../config';
import type { SurfaceContext } from './context';
import type { WorkspaceSpaceSession, WorkspaceSpaceSummary } from '../types';
import type { SpaceTreeNode, TreeView } from '../state';
import { ConfirmModal } from './modals';
import { NameDialogModal, StatsModal, PublicLinkModal, ShareSessionModal, type NameSubmit } from './dialogs';
import { SpotlightModal, type SpotlightRow } from './spotlight';
import { renderSessionRows, formatRelativeTime, type RowSession } from './session-rows';
import { getBrandLogoUrl, getBrandLogoUrlCached } from './brand';
import { openExternal } from '../external';
import { lucide } from './icons';
import { resolveSpaceColor, normalizeChatTitle } from '../space-colors';

export const SIDEBAR_VIEW_TYPE = 'vinkius-sessions';

const TIME_TICK_MS = 15_000;

interface DragSource {
  spaceId: string;
  index: number;
}

interface DateGroup {
  key: string;
  sessions: RowSession[];
  indexOf: Map<string, number>;
}

type TreePaint = 'error' | 'loading' | 'empty' | 'tree';

/**
 * What the tree area shows. The spinner belongs to one case only: the list
 * has never landed, so there is no data to show. Once the server has
 * answered — even with an empty list — the answer stands and refreshes run
 * silently: the tree draws as soon as the spaces land, and everything else
 * (pinned, folder sessions, pagination) fills its rows in place. A spinner
 * never covers data that is already on screen.
 */
function treePaint(tree: TreeView): TreePaint {
  if (tree.spacesError !== null && tree.spaces.length === 0) return 'error';
  if (tree.spaces.length === 0) {
    if (!tree.spacesLoaded && (tree.spacesLoading || tree.pinnedPending)) return 'loading';
    return 'empty';
  }
  return 'tree';
}

export class SessionsView extends ItemView {
  private unsub: (() => void) | null = null;
  private timeTicker: ReturnType<typeof setInterval> | null = null;
  private sentinelObserver: IntersectionObserver | null = null;
  private lastScrolledActiveId: string | null = null;
  private hydrated = false;
  private lastSignature = '';
  private draggingChatId: string | null = null;
  private dragSource: DragSource | null = null;
  private dropTarget: { spaceId: string; index: number } | null = null;
  private rendering = false;
  private renderQueued = false;

  constructor(leaf: WorkspaceLeaf, private readonly ctx: SurfaceContext) {
    super(leaf);
  }

  getViewType(): string {
    return SIDEBAR_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Vinkius';
  }

  getIcon(): string {
    return 'bot';
  }

  async onOpen(): Promise<void> {
    this.unsub = this.ctx.store.subscribe(() => void this.render());
    this.timeTicker = setInterval(() => this.tickTimes(), TIME_TICK_MS);
    this.contentEl.addEventListener('keydown', (event) => this.onTreeKeys(event));
    void this.ensureBrandLogo();
    await this.render();
  }

  async onClose(): Promise<void> {
    if (this.unsub !== null) this.unsub();
    if (this.timeTicker !== null) clearInterval(this.timeTicker);
    if (this.sentinelObserver !== null) this.sentinelObserver.disconnect();
    this.sentinelObserver = null;
    this.contentEl.empty();
  }

  private onTreeKeys(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const title = event.target instanceof HTMLElement ? event.target.closest('.nav-file-title') : null;
    if (title === null) return;
    const rows = Array.from(this.contentEl.querySelectorAll<HTMLElement>('.nav-file-title'))
      .filter((candidate) => candidate.offsetParent !== null);
    if (rows.length === 0) return;
    const at = rows.indexOf(title as HTMLElement);
    if (at === -1) return;
    let next = at;
    if (event.key === 'ArrowDown') next = Math.min(at + 1, rows.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(at - 1, 0);
    else if (event.key === 'End') next = rows.length - 1;
    else if (event.key === 'Home') next = 0;
    if (next === at || next < 0) return;
    event.preventDefault();
    const target = rows[next];
    if (target !== undefined) target.focus();
  }

  private async render(): Promise<void> {
    // The loads this render starts emit synchronously, so a listener would
    // re-enter render while the first pass is still building: the inner pass
    // empties and draws, then the outer one draws a second copy on top of it
    // (two panes, two spinners). One pass runs at a time; a request made
    // during it queues exactly one more pass.
    if (this.rendering) {
      this.renderQueued = true;
      return;
    }
    this.rendering = true;
    try {
      do {
        this.renderQueued = false;
        this.renderOnce();
      } while (this.renderQueued);
    } finally {
      this.rendering = false;
    }
  }

  private renderOnce(): void {
    // The store emits from many async operations; rebuilding the whole tree
    // for each one replays every row's entry animation on unrelated changes.
    // The signature covers everything the markup renders, so identical state
    // keeps the tree exactly as it is.
    const signature = this.treeSignature();
    if (this.lastSignature === signature && this.contentEl.querySelector('.vink-sb-content') !== null) {
      this.scrollActiveIntoView(this.ctx.store.getActiveChatId());
      return;
    }
    this.lastSignature = signature;
    const root = this.contentEl;
    const activeId = this.ctx.store.getActiveChatId();
    const previous = root.querySelector<HTMLElement>('.vink-sb-content');
    const previousScroll = previous?.scrollTop ?? 0;
    if (this.sentinelObserver !== null) this.sentinelObserver.disconnect();
    this.sentinelObserver = null;
    root.empty();
    root.addClass('vink-sb');

    const preTree = this.ctx.store.getTreeView();
    if (!this.hydrated || (preTree.status === 'idle' && !preTree.spacesLoaded && !preTree.spacesLoading)) {
      this.hydrated = true;
      void this.ctx.store.loadSpaces(true);
      void this.ctx.store.loadPinned();
    }

    const tree = this.ctx.store.getTreeView();
    const paint = treePaint(tree);
    // The only spinner of the sidebar: nothing has landed yet, so there is
    // no tree to draw. The header and footer belong to the list itself.
    if (paint !== 'loading') this.drawHeader(root);

    const content = root.createDiv({ cls: 'vink-sb-content nav-files-container' });
    if (paint === 'error') {
      this.drawEmpty(content, 'Agent Workspaces could not be loaded.');
      this.drawRetryRow(content, () => void this.ctx.store.loadSpaces(true));
    } else if (paint === 'loading') {
      this.drawLoading(content, 'Loading sessions…');
    } else if (paint === 'empty') {
      this.drawEmpty(content, 'No spaces yet.');
    } else {
      if (tree.pinned.length > 0) this.drawPinnedSection(content, tree.pinned, activeId);
      for (const space of tree.spaces) this.drawSpaceSection(content, space, tree.nodes[space.id], activeId);
      if (tree.spacesError !== null) {
        this.drawRetryRow(content, () => void this.ctx.store.loadSpaces(false));
      } else if (tree.spacesHasMore) {
        this.drawSentinel(content);
      }
    }

    if (paint !== 'loading') this.drawFooter(root);

    content.scrollTop = previousScroll;
    this.observeSentinels(content);
    this.scrollActiveIntoView(activeId);
  }

  private drawHeader(root: HTMLElement): void {
    const header = root.createDiv('vink-sb-header');
    // The brand group leads the pane: wordmark, separator, title. The mark
    // loads once through the vault adapter; until the bytes land the group
    // stays bare — no image, no separator — and picks both up on arrival.
    const brand = header.createDiv('vink-sb-brand');
    const logo = brand.createEl('img', { cls: 'vink-sb-logo', attr: { alt: 'Vinkius', draggable: 'false', title: 'Open cloud.vinkius.com' } });
    logo.setAttribute('role', 'link');
    logo.setAttribute('tabindex', '0');
    logo.addEventListener('click', () => openExternal(WEB_APP_URL));
    logo.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openExternal(WEB_APP_URL);
    });
    const cached = getBrandLogoUrlCached();
    if (cached !== null) logo.src = cached;
    else brand.addClass('is-bare');
    brand.createSpan('vink-sb-sep');
    brand.createSpan({ cls: 'vink-sb-title', text: 'Sessions' });
    const actions = header.createDiv('vink-sb-head-actions');
    const search = actions.createEl('button', { cls: 'vink-head-btn clickable-icon', attr: { type: 'button', 'aria-label': 'Search sessions' } });
    search.replaceChildren(lucide('search', 16, 2));
    search.addEventListener('click', () => this.openSpotlight());
    const createSpace = actions.createEl('button', { cls: 'vink-head-btn', attr: { type: 'button', 'aria-label': 'New space', title: 'New space' } });
    createSpace.replaceChildren(lucide('folder-plus', 16, 2));
    createSpace.addEventListener('click', () => this.openCreateSpaceDialog());
  }

  /** Hang the wordmark on a header already drawn without it: the bytes ride
   *  inside the bundle, and the header picks the image up on the next render
   *  once the URL has landed. */
  private async ensureBrandLogo(): Promise<void> {
    const url = await getBrandLogoUrl();
    const brand = this.contentEl.querySelector<HTMLElement>('.vink-sb-brand');
    const logo = this.contentEl.querySelector<HTMLImageElement>('.vink-sb-logo');
    if (brand === null || logo === null || logo.src !== '') return;
    logo.src = url;
    brand.removeClass('is-bare');
  }

  private drawFooter(root: HTMLElement): void {
    const footer = root.createDiv('vink-sb-footer');
    const newChat = footer.createEl('button', { cls: 'vink-sb-footer-btn', attr: { type: 'button', 'aria-label': 'New session' } });
    newChat.createSpan({ cls: 'vink-footer-icon' }).replaceChildren(lucide('layers-plus', 16, 2));
    newChat.createSpan({ cls: 'vink-footer-label', text: 'New session' });
    newChat.addEventListener('click', () => this.createDefaultChat());
  }

  /** Every piece of state the tree markup draws, in one comparable string. */
  private treeSignature(): string {
    const tree = this.ctx.store.getTreeView();
    const parts: string[] = [
      this.ctx.store.getActiveChatId() ?? '',
      this.ctx.store.getPendingChatId() ?? '',
      this.ctx.store.getLiveRun()?.chatId ?? '',
      String(this.hydrated),
      tree.status,
      String(tree.spacesLoading),
      String(tree.spacesHasMore),
      tree.spacesError ?? '',
      tree.pinnedError ?? '',
      String(tree.pinnedPending),
    ];
    for (const space of tree.spaces) {
      const node = tree.nodes[space.id];
      parts.push(`space:${space.id}:${space.name}:${this.ctx.store.isSpaceExpanded(space.id)}`);
      if (node === undefined) continue;
      parts.push(`node:${node.loading}:${node.error ?? ''}:${node.page}:${node.hasMore}`);
      for (const session of node.sessions) {
        parts.push(`session:${session.id}:${session.title}:${session.pinned}:${session.updatedAt}`);
      }
    }
    for (const pinned of tree.pinned) {
      parts.push(`pinned:${pinned.id}:${pinned.title}:${pinned.pinned}:${pinned.updatedAt}`);
    }
    return parts.join('|');
  }

  private drawPinnedSection(content: HTMLElement, pinned: WorkspaceSpaceSession[], activeId: string | null): void {
    const section = content.createDiv('vink-section');
    const folder = section.createDiv('vink-sb-folder');
    const body = folder.createDiv('vink-folder-static');
    body.createSpan({ cls: 'vink-row-glyph' }).replaceChildren(lucide('pin', 16, 2));
    body.createSpan({ cls: 'vink-folder-label', text: 'Pinned' });
    const deps = this.rowDeps(pinned, activeId, '');
    renderSessionRows(section.createDiv('vink-pinned-list'), { ...deps, onDragStart: undefined, onDragOver: undefined, onDrop: undefined, onDragEnd: undefined });
  }

  private drawSpaceSection(
    host: HTMLElement,
    space: WorkspaceSpaceSummary,
    node: SpaceTreeNode | undefined,
    activeId: string | null,
  ): void {
    const section = host.createDiv({ cls: 'nav-folder vink-space' });
    section.dataset.spaceId = space.id;
    const expanded = this.ctx.store.isSpaceExpanded(space.id);

    const title = section.createDiv('nav-folder-title vink-sb-folder');
    title.setAttribute('aria-expanded', String(expanded));
    title.setAttribute('aria-label', expanded ? 'Collapse space' : 'Expand space');
    title.setAttribute('tabindex', '0');
    const glyph = title.createSpan('vink-folder-glyph');
    glyph.replaceChildren(lucide(expanded ? 'folder-open' : 'folder', 16, 2));
    const color = resolveSpaceColor(space.color);
    if (color !== null) glyph.style.setProperty('--vk-space-color', color);
    title.createSpan({ cls: 'nav-folder-title-content vink-folder-label', text: space.name });
    const count = node?.sessions.length ?? 0;
    if (count > 0) {
      title.createSpan({ cls: 'vink-folder-count', text: node?.hasMore === true ? `${count}+` : String(count) });
    }

    // A space whose first page is still in flight carries a single spinner on
    // the right of its own row: no pane-wide loader, no blank tree. The
    // actions step back while the page loads and return when it lands.
    const loadingFirstPage = node !== undefined && node.page === 0 && node.loading;
    if (loadingFirstPage) {
      const busy = title.createSpan('vink-loader');
      busy.setAttribute('role', 'status');
      busy.setAttribute('aria-label', 'Loading sessions');
      busy.replaceChildren(lucide('loader-circle', 14, 2));
    } else {
      const actions = title.createDiv('vink-folder-actions');
      const plus = actions.createEl('button', { cls: 'vink-folder-action clickable-icon', attr: { type: 'button', 'aria-label': 'New session', title: 'New session' } });
      plus.replaceChildren(lucide('plus', 16, 2));
      plus.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.ctx.store.createSessionIn(space.id);
      });
      const book = actions.createEl('button', { cls: 'vink-folder-action clickable-icon', attr: { type: 'button', 'aria-label': 'Knowledge', title: 'Knowledge' } });
      book.replaceChildren(lucide('book-open', 16, 2));
      book.addEventListener('click', (event) => {
        event.stopPropagation();
        window.open(WEB_APP_URL, '_blank');
      });
      const more = actions.createEl('button', { cls: 'vink-folder-action clickable-icon', attr: { type: 'button', 'aria-label': 'Space actions' } });
      more.replaceChildren(lucide('ellipsis', 16, 2));
      more.addEventListener('click', (event) => {
        event.stopPropagation();
        this.openSpaceMenu(event, space);
      });
    }

    const toggle = (): void => void this.ctx.store.toggleSpace(space.id);
    title.addEventListener('click', toggle);
    title.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    });

    if (!expanded) return;

    const body = section.createDiv({ cls: 'nav-folder-children vink-folder-body' });
    const sessions = node?.sessions ?? [];
    const unpinned = sessions.filter((session) => !session.pinned);
    // A node is only trustworthy once a page landed: a failed request is an
    // error, not an empty space. Before the page lands the body stays empty
    // and the rows fill in place when the background page arrives.
    const loaded = node !== undefined && node.page > 0;
    const loading = node !== undefined && node.loading;

    if (!loaded && node !== undefined && node.error !== null) {
      this.drawEmpty(body, node.error);
      this.drawRetryRow(body, () => void this.ctx.store.loadSpaceSessions(space.id, { refresh: true }));
    } else if (loaded) {
      const rowsHost = body.createDiv('vink-space-rows');
      if (this.ctx.store.isGroupedByDate(space.id)) this.drawGrouped(rowsHost, sessions, activeId, space.id);
      else {
        // The "New session" row below is the empty affordance of a space, and
        // pinned sessions are listed in the pinned section: neither case is a
        // reason to claim the space has no sessions.
        renderSessionRows(rowsHost, this.rowDeps(unpinned, activeId, space.id), { emptyText: '' });
        const rows = Array.from(rowsHost.querySelectorAll<HTMLElement>('.vink-row'));
        for (const row of rows) {
          const id = row.dataset.sessionId;
          if (id !== undefined) row.dataset.index = String(sessions.findIndex((session) => session.id === id));
        }
      }
    }

    if (loaded && !loading && sessions.length === 0) {
      const createRow = body.createDiv('vink-row vink-utility-row');
      const titleBtn = createRow.createEl('button', { cls: 'vink-title-btn', attr: { type: 'button' } });
      titleBtn.createSpan({ cls: 'vink-title-rest', text: 'New session' });
      titleBtn.addEventListener('click', () => void this.ctx.store.createSessionIn(space.id));
    }

    const endZone = body.createDiv('vink-drop-end');
    endZone.addEventListener('dragover', (event) => this.dragOver(event, space.id, sessions.length));
    endZone.addEventListener('drop', (event) => this.drop(event, space.id, sessions.length));

    if (node !== undefined && node.hasMore) {
      const more = body.createEl('button', { cls: 'vink-more-row', attr: { type: 'button', 'aria-label': 'Show more sessions' } });
      more.createSpan({ cls: 'vink-row-glyph' }).replaceChildren(lucide('chevrons-down', 16, 2));
      more.createSpan({ cls: 'vink-title-rest', text: 'Show more' });
      more.disabled = node.loading;
      more.addEventListener('click', () => {
        if (!node.loading) void this.ctx.store.loadMoreSessions(space.id);
      });
    }
  }

  private drawGrouped(host: HTMLElement, sessions: WorkspaceSpaceSession[], activeId: string | null, spaceId: string): void {
    const groups = this.groupSessionsByDate(sessions);
    for (const group of groups) {
      const block = host.createDiv('vink-date-group');
      block.createDiv('vink-date-head').createSpan({ text: this.dateGroupLabel(group.key) });
      const rowsHost = block.createDiv('vink-rows');
      const ordered = sessions.filter((session) => group.indexOf.has(session.id));
      renderSessionRows(rowsHost, this.rowDeps(ordered, activeId, spaceId), { emptyText: '' });
      const rows = rowsHost.querySelectorAll<HTMLElement>('.vink-row');
      for (let at = 0; at < rows.length; at += 1) {
        const row = rows[at];
        if (row === undefined) continue;
        const id = row.dataset.sessionId;
        const index = id !== undefined ? group.indexOf.get(id) : undefined;
        if (index !== undefined) row.dataset.index = String(index);
      }
    }
  }

  private rowDeps(sessions: RowSession[], activeId: string | null, spaceId: string) {
    return {
      sessions,
      activeId,
      onOpen: (id: string) => this.ctx.openChat(id),
      onMenu: (event: MouseEvent, session: RowSession) => this.openSessionMenu(event, session),
      onTogglePin: (session: RowSession) => void this.ctx.store.setPinned(session.id, !session.pinned),
      liveChatId: this.ctx.store.getLiveRun()?.chatId ?? null,
      openingChatId: this.ctx.store.getPendingChatId(),
      onRowContext: (session: RowSession, x: number, y: number) => this.openSessionMenuAt(x, y, session),
      onDragStart: (event: DragEvent, session: RowSession) => this.startDrag(event, session),
      onDragOver: (event: DragEvent, _session: RowSession, index: number) => this.dragOver(event, spaceId, index),
      onDrop: (event: DragEvent, _session: RowSession, index: number) => this.drop(event, spaceId, index),
      onDragEnd: () => this.endDrag(),
    };
  }

  private drawEmpty(host: HTMLElement, text: string): void {
    host.createEl('p', { cls: 'vink-empty', text });
  }

  private drawRetryRow(host: HTMLElement, retry: () => void): void {
    const row = host.createDiv('vink-row vink-utility-row');
    const titleBtn = row.createEl('button', { cls: 'vink-title-btn', attr: { type: 'button' } });
    titleBtn.createSpan({ cls: 'vink-title-rest', text: 'Try again' });
    titleBtn.addEventListener('click', retry);
  }

  /**
   * The sidebar's one loader, centered in the pane: it exists only while no
   * data has landed yet. Everything that loads after the first paint fills
   * its rows in place, never under a spinner.
   */
  private drawLoading(host: HTMLElement, label: string): void {
    const box = host.createDiv('vink-sb-loading');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-busy', 'true');
    box.setAttribute('aria-label', label);
    const spinner = box.createSpan('vink-loader is-lg');
    spinner.replaceChildren(lucide('loader-circle', 18, 2));
  }

  private drawSentinel(host: HTMLElement): void {
    const sentinel = host.createDiv('vink-sentinel');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.dataset.sentinel = 'spaces';
  }

  private observeSentinels(content: HTMLElement): void {
    const sentinels = content.querySelectorAll<HTMLElement>('.vink-sentinel');
    if (sentinels.length === 0) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const tree = this.ctx.store.getTreeView();
        if (tree.spacesHasMore && !tree.spacesLoading && tree.spacesError === null) {
          void this.ctx.store.loadSpaces(false);
        }
      }
    }, { root: content, rootMargin: '0px 0px 240px 0px' });
    for (let at = 0; at < sentinels.length; at += 1) {
      const sentinel = sentinels[at];
      if (sentinel !== undefined) observer.observe(sentinel);
    }
    this.sentinelObserver = observer;
  }

  private createDefaultChat(): void {
    const tree = this.ctx.store.getTreeView();
    const target = tree.spaces.find((space) => space.isDefault) ?? tree.spaces[0];
    if (target === undefined) {
      void this.ctx.store.createSession();
      return;
    }
    void this.ctx.store.createSessionIn(target.id);
  }

  private openCreateSpaceDialog(): void {
    new NameDialogModal(this.app, {
      title: 'New space',
      description: "Create a space to organize an agent's work. Its sessions live inside it.",
      label: 'Space name',
      initialValue: '',
      submitLabel: 'Create',
      isSpace: true,
      maxLength: 100,
      gainTitle: 'A clear home for related work',
      gainSubtitle: 'Group related sessions together so work stays easy to find.',
      onSubmit: (submit: NameSubmit) => this.ctx.store.createSpace(submit.name, submit.color, submit.tags),
    }).open();
  }

  private openSessionMenu(event: MouseEvent, session: RowSession): void {
    this.openSessionMenuAt(event.clientX, event.clientY, session);
  }

  private openSessionMenuAt(x: number, y: number, session: RowSession): void {
    const tree = this.ctx.store.getTreeView();
    const others = tree.spaces.filter((space) => space.id !== this.spaceIdOf(session.id));
    const menu = new Menu();
    menu.addItem((item) => {
      item.setTitle('Rename');
      item.onClick(() => this.renameChat(session));
    });
    menu.addItem((item) => {
      item.setTitle('Share session');
      item.onClick(() => new ShareSessionModal(this.app, normalizeChatTitle(session.title)).open());
    });
    menu.addItem((item) => {
      item.setTitle('Public link');
      item.onClick(() => this.openPublicLink(session));
    });
    if (others.length > 0) {
      menu.addSeparator();
      menu.addItem((item) => {
        item.setTitle('Move to space');
        item.onClick(() => this.openMoveMenu(x, y, session, others));
      });
    }
    menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle('Delete');
      item.onClick(() => this.deleteSession(session));
    });
    menu.showAtPosition({ x, y });
  }

  private openSpaceMenu(event: MouseEvent, space: WorkspaceSpaceSummary): void {
    const menu = new Menu();
    menu.addItem((item) => {
      item.setTitle('Stats');
      item.onClick(() => new StatsModal(this.app, space.name, () => this.ctx.store.spaceStats(space.id)).open());
    });
    menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle('Group by date');
      item.setChecked(this.ctx.store.isGroupedByDate(space.id));
      item.onClick(() => this.ctx.store.toggleGroupedByDate(space.id));
    });
    menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle('Rename');
      item.onClick(() => this.renameSpace(space));
    });
    if (!space.isDefault) {
      menu.addSeparator();
      menu.addItem((item) => {
        item.setTitle('Delete');
        item.onClick(() => this.deleteSpace(space));
      });
    }
    menu.showAtMouseEvent(event);
  }

  private openMoveMenu(x: number, y: number, session: RowSession, others: WorkspaceSpaceSummary[]): void {
    const current = this.ctx.store.getTreeView().spaces.find((space) => space.id === this.spaceIdOf(session.id));
    const menu = new Menu();
    if (current !== undefined) {
      menu.addItem((item) => {
        item.setTitle(current.name);
        item.setDisabled(true);
      });
      menu.addSeparator();
    }
    for (const space of others) {
      menu.addItem((item) => {
        item.setTitle(space.name);
        item.onClick(() => {
          const node = this.ctx.store.getTreeView().nodes[space.id];
          const total = node?.sessions.length ?? space.sessionCount;
          void this.ctx.store.moveSession(session.id, space.id, total);
        });
      });
    }
    menu.showAtPosition({ x, y });
  }

  private spaceIdOf(chatId: string): string | null {
    const nodes = this.ctx.store.getTreeView().nodes;
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      if (node !== undefined && node.sessions.some((session) => session.id === chatId)) return id;
    }
    const pinned = this.ctx.store.getTreeView().pinned;
    for (const session of pinned) {
      if (session.id === chatId) return session.projectId;
    }
    return null;
  }

  private renameChat(session: RowSession): void {
    new NameDialogModal(this.app, {
      title: 'Rename session',
      description: 'Choose a name that identifies this session.',
      label: 'Session name',
      initialValue: normalizeChatTitle(session.title),
      submitLabel: 'Save',
      isSpace: false,
      maxLength: 160,
      gainTitle: 'Make it easy to recognize',
      gainSubtitle: 'Spot the right conversation in seconds.',
      onSubmit: async (submit: NameSubmit) => {
        await this.ctx.store.renameSession(session.id, submit.name);
        return true;
      },
    }).open();
  }

  private renameSpace(space: WorkspaceSpaceSummary): void {
    new NameDialogModal(this.app, {
      title: 'Edit space',
      description: 'Rename this space to change the name it is listed under.',
      label: 'Space name',
      initialValue: space.name,
      submitLabel: 'Save',
      isSpace: true,
      maxLength: 100,
      initialColor: space.color ?? null,
      initialTags: space.tags ?? [],
      gainTitle: 'Make it instantly recognizable',
      gainSubtitle: 'Find this space and its work at a glance.',
      onSubmit: (submit: NameSubmit) => this.ctx.store.renameSpace(space.id, submit.name, submit.color, submit.tags),
    }).open();
  }

  private deleteSession(session: RowSession): void {
    new ConfirmModal(
      this.app,
      'Delete session',
      `Delete ${normalizeChatTitle(session.title)} and its session history? This action cannot be undone.`,
      'Delete',
      () => void this.ctx.store.deleteSession(session.id),
    ).open();
  }

  private deleteSpace(space: WorkspaceSpaceSummary): void {
    new ConfirmModal(
      this.app,
      'Delete space',
      `Delete ${space.name} and all of its agents? This action cannot be undone.`,
      'Delete',
      () => void this.ctx.store.deleteSpace(space.id),
    ).open();
  }

  private openPublicLink(session: RowSession): void {
    const store = this.ctx.store;
    new PublicLinkModal(this.app, normalizeChatTitle(session.title), {
      load: () => store.chatShare(session.id),
      create: () => store.createChatShare(session.id),
      stop: () => store.stopChatShare(session.id),
      regenerate: () => store.regenerateChatShare(session.id),
      setPassword: (password: string | null) => store.setChatSharePassword(session.id, password),
    }).open();
  }

  private startDrag(event: DragEvent, session: RowSession): void {
    this.draggingChatId = session.id;
    this.dragSource = { spaceId: this.spaceIdOf(session.id) ?? '', index: this.indexOfChat(session.id) };
    event.dataTransfer?.setData('text/plain', session.id);
    if (event.dataTransfer !== null && event.dataTransfer !== undefined) event.dataTransfer.effectAllowed = 'move';
    this.contentEl.addClass('is-dragging');
    const row = (event.currentTarget as HTMLElement | null);
    if (row !== null && row !== undefined) row.addClass('is-dragging');
  }

  private dragOver(event: DragEvent, spaceId: string, index: number): void {
    event.preventDefault();
    if (spaceId === '' || this.dropTarget !== null && this.dropTarget.spaceId === spaceId && this.dropTarget.index === index) return;
    this.dropTarget = { spaceId, index };
    this.paintDropTarget();
  }

  private drop(event: DragEvent, spaceId: string, index: number): void {
    event.preventDefault();
    event.stopPropagation();
    const chatId = this.draggingChatId;
    const source = this.dragSource;
    this.endDrag();
    if (chatId === null || spaceId === '') return;
    let rawIndex = index;
    if (source !== null && source.spaceId === spaceId && source.index >= 0 && rawIndex > source.index) rawIndex -= 1;
    void this.ctx.store.moveSession(chatId, spaceId, rawIndex);
  }

  private endDrag(): void {
    this.draggingChatId = null;
    this.dragSource = null;
    this.dropTarget = null;
    this.contentEl.removeClass('is-dragging');
    this.contentEl.querySelectorAll<HTMLElement>('.vink-row.is-dragging').forEach((row) => row.removeClass('is-dragging'));
    void this.render();
  }

  private paintDropTarget(): void {
    this.contentEl.querySelectorAll<HTMLElement>('.vink-row.drop-before').forEach((row) => row.removeClass('drop-before'));
    this.contentEl.querySelectorAll<HTMLElement>('.vink-drop-end.is-target').forEach((zone) => zone.removeClass('is-target'));
    this.contentEl.querySelectorAll<HTMLElement>('.vink-space.drop-highlight').forEach((section) => section.removeClass('drop-highlight'));
    if (this.dropTarget === null) return;
    const sections = Array.from(this.contentEl.querySelectorAll<HTMLElement>('.vink-space'));
    const section = sections.find((candidate) => candidate.dataset.spaceId === this.dropTarget?.spaceId);
    if (section === undefined) return;
    section.addClass('drop-highlight');
    const rows = Array.from(section.querySelectorAll<HTMLElement>('.vink-row'));
    const target = rows.find((row) => row.dataset.index === String(this.dropTarget?.index));
    if (target !== undefined) {
      target.addClass('drop-before');
      return;
    }
    const endZone = section.querySelector('.vink-drop-end');
    if (endZone !== null && endZone !== undefined) endZone.addClass('is-target');
  }

  private indexOfChat(chatId: string): number {
    const nodes = this.ctx.store.getTreeView().nodes;
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      if (node === undefined) continue;
      const at = node.sessions.findIndex((session) => session.id === chatId);
      if (at !== -1) return at;
    }
    return -1;
  }

  private tickTimes(): void {
    const now = Date.now();
    const times = this.contentEl.querySelectorAll<HTMLElement>('.vink-row-time');
    for (let at = 0; at < times.length; at += 1) {
      const time = times[at];
      if (time === null || time === undefined) continue;
      const iso = time.closest('.vink-row')?.getAttribute('data-updated-at');
      if (iso !== null && iso !== undefined) time.setText(formatRelativeTime(iso, now));
    }
  }

  private scrollActiveIntoView(activeId: string | null): void {
    if (activeId === null) {
      this.lastScrolledActiveId = null;
      return;
    }
    if (activeId === this.lastScrolledActiveId) return;
    const active = this.contentEl.querySelector('.vink-row[data-active="true"]');
    if (active === null || active === undefined || typeof active.scrollIntoView !== 'function') return;
    active.scrollIntoView({ block: 'nearest' });
    this.lastScrolledActiveId = activeId;
  }

  private openSpotlight(): void {
    new SpotlightModal(this.app, {
      search: async (query: string) => (await this.ctx.store.searchSessions(query)).hits,
      recent: () => this.recentRows(),
      titleFor: (chatId: string) => this.titleOf(chatId),
      spaceFor: (chatId: string) => this.spaceNameOf(chatId),
      onSelect: (chatId: string) => this.ctx.openChat(chatId),
    }).open();
  }

  private recentRows(): SpotlightRow[] {
    const all: WorkspaceSpaceSession[] = [];
    const nodes = this.ctx.store.getTreeView().nodes;
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      if (node === undefined) continue;
      all.push(...node.sessions);
    }
    all.push(...this.ctx.store.getTreeView().pinned);
    all.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return all.slice(0, 5).map((session) => ({
      chatId: session.id,
      title: normalizeChatTitle(session.title),
      space: this.spaceNameOf(session.id),
    }));
  }

  private titleOf(chatId: string): string | null {
    const nodes = this.ctx.store.getTreeView().nodes;
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      if (node === undefined) continue;
      const session = node.sessions.find((item) => item.id === chatId);
      if (session !== undefined) return normalizeChatTitle(session.title);
    }
    const pinned = this.ctx.store.getTreeView().pinned.find((session) => session.id === chatId);
    return pinned !== undefined ? normalizeChatTitle(pinned.title) : null;
  }

  private spaceNameOf(chatId: string): string | undefined {
    const spaceId = this.spaceIdOf(chatId);
    if (spaceId === null) return undefined;
    return this.ctx.store.getTreeView().spaces.find((space) => space.id === spaceId)?.name;
  }

  private groupSessionsByDate(sessions: WorkspaceSpaceSession[]): DateGroup[] {
    const keys = new Map<string, WorkspaceSpaceSession[]>();
    for (const session of sessions) {
      const key = this.localDayKey(session.updatedAt) ?? 'unknown';
      const bucket = keys.get(key);
      if (bucket === undefined) keys.set(key, [session]);
      else bucket.push(session);
    }
    const ordered = [...keys.keys()].sort((left, right) => {
      if (left === 'unknown') return 1;
      if (right === 'unknown') return -1;
      return right.localeCompare(left);
    });
    return ordered.map((key) => {
      const group = keys.get(key) ?? [];
      const indexOf = new Map<string, number>();
      for (const session of group) indexOf.set(session.id, sessions.findIndex((item) => item.id === session.id));
      return { key, sessions: group, indexOf };
    });
  }

  private dateGroupLabel(key: string): string {
    if (key === 'unknown') return 'Unknown date';
    const date = new Date(`${key}T00:00:00`);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return 'Today';
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    });
  }

  private localDayKey(iso: string): string | null {
    const raw = iso.trim();
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return null;
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}