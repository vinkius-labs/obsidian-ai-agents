import {
  ButtonComponent,
  ItemView,
  MarkdownView,
  Menu,
  Notice,
  prepareFuzzySearch,
  SearchComponent,
  setIcon,
  TFile,
  TextAreaComponent,
  TextComponent,
} from 'obsidian';
import type { SearchMatchPart, WorkspaceLeaf } from 'obsidian';
import { resolveNoteTarget, insertIntoNote, appendToCapture, CAPTURE_PATH } from '../note-insert';
import { AGENTS_URL, INSTRUCTIONS_URL, MODELS_URL, UPGRADE_URL, WEB_APP_URL } from '../config';
import { openExternal } from '../external';
import { refusalMessage, outcomeOf, type RunWatch } from '../state';
import type { SurfaceContext } from './context';
import { truncateAtFenceStart } from '../a2ui/segments';
import { renderSegments as renderSegmentsOnto } from '../a2ui/segments-render';
import {
  AttachFileModal,
  attachmentsCeilingMessage,
  chatSelectionAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  readFileAsAttachment,
  readClipboardFile,
} from '../attachments';
import { renderGenerationTrace, patchGenerationTrace, tickTraceClocks, TraceState, type TraceContext } from './trace';
import { renderSessionRows, formatRelativeTime } from './session-rows';
import { BRAND_ICON_NAME } from './brand';
import { hasLucide, lucide } from './icons';
import { ContextMeterCard } from './context-card';
import { formatBytes, formatPercent } from '../format';
import type { Projection } from '../projection';
import type { WorkspaceAttachment, WorkspaceMessage } from '../types';
import type { ApiError } from '../http';
import type {
  ToolConfirmationRequest,
  UserQuestionRequest,
  UserQuestionChoiceField,
  UserQuestionTextField,
  CredentialSetupRequest,
} from '../types';

export const CHAT_VIEW_TYPE = 'vinkius-chat';

const COMPOSER_PLACEHOLDER = 'What to do, which connector to use, and the action to take…';
const STEER_PLACEHOLDER = 'Add an instruction to the running task…';
const SCROLL_TO_BOTTOM_LABEL = 'Scroll to the latest message';
const PILL_LABEL_CHARACTERS = 32;
const PILL_NAME_CHARACTERS = 20;

interface ChoiceSelection {
  labels: string[];
  otherSelected: boolean;
  otherText: string;
}
type FieldSelection = ChoiceSelection | { text: string };

interface SteerDraft {
  id: string;
  text: string;
}

interface SessionMention {
  id: string;
  title: string;
}

const SESSION_REF_PREFIX = 'sess_';
const SESSION_UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const CONTEXT_RADIUS = 10;
const CONTEXT_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RADIUS;

export class ChatView extends ItemView {
  private unsub: (() => void) | null = null;
  private readonly traceState = new TraceState();
  private tab: 'session' | 'sessions' = 'session';
  private listEl: HTMLElement | null = null;
  private conversationEl: HTMLElement | null = null;
  private scrollBtnEl: HTMLButtonElement | null = null;
  private traceHost: HTMLElement | null = null;
  private messageEls = new Map<string, { element: HTMLElement; contentSignature: string; timelineKey: string }>();
  private lastNoteView: MarkdownView | null = null;
  /** The full raw text of each settled message, a2ui fences included:
   *  "Add to active tab" lands the whole answer in the note, where the
   *  plugin's code block processor paints each fence. Copy keeps the
   *  fence-free prose: the clipboard serves the plain-text world. The live
   *  article stays prose-only, a mid-run fence never reaches the note. */
  private readonly rawByEl = new WeakMap<HTMLElement, string>();
  /** The passage selected in the conversation when the right button went down:
   *  some platforms collapse the selection before `contextmenu` fires. */
  private pendingSelection: string | null = null;
  private liveArticle: HTMLElement | null = null;
  private thinkingRegion: HTMLElement | null = null;
  private planRegion: HTMLElement | null = null;
  private pendingRegion: HTMLElement | null = null;
  private answerRegion: HTMLElement | null = null;
  private answerSeam: HTMLElement | null = null;
  private lastThinking = false;
  private lastPlanKey = '';
  private lastPendingId = '';
  private lastAnswer = '';
  private liveSignature = '';
  private stateEl: HTMLElement | null = null;
  private stateSignature = '';
  private refusalArticle: HTMLElement | null = null;
  private refusalSignature = '';
  private sessionsBox: HTMLElement | null = null;
  private sessionsSignature = '';
  private attachmentsSignature = '';
  private selectionsSignature = '';
  private draftsSignature = '';
  private attachmentsEl: HTMLElement | null = null;
  private selectionsEl: HTMLElement | null = null;
  private draftsEl: HTMLElement | null = null;
  private readonly timelineStates = new Map<string, TraceState>();
  private composerInput: HTMLTextAreaElement | null = null;
  private attachBtn: HTMLButtonElement | null = null;
  private connectorBtn: HTMLButtonElement | null = null;
  private sessionBtn: HTMLButtonElement | null = null;
  private contextBtn: HTMLButtonElement | null = null;
  private contextProgress: SVGCircleElement | null = null;
  private contextTrack: SVGCircleElement | null = null;
  private contextCard: ContextMeterCard | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private upgradeBar: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private modelChip: HTMLButtonElement | null = null;
  private modelChipLabel: HTMLElement | null = null;
  private agentChip: HTMLButtonElement | null = null;
  private instructionChip: HTMLButtonElement | null = null;
  private footerEl: HTMLElement | null = null;
  private panel: SuggestionPanel | null = null;
  private panelKind: 'model' | 'agents' | 'instructions' | 'connectors' | 'sessions' | 'commands' | null = null;
  private drafts: SteerDraft[] = [];
  private draftSeq = 0;
  private sessionMentions: SessionMention[] = [];
  private activeChatForComposer: string | null = null;
  private historyPointer = -1;
  private historyDraft = '';
  private sessionTitleEl: HTMLElement | null = null;
  private formEl: HTMLFormElement | null = null;
  private sessionsAction: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly ctx: SurfaceContext) {
    super(leaf);
  }

  getViewType(): string {
    return CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Vinkius';
  }

  getIcon(): string {
    return BRAND_ICON_NAME;
  }

  async onOpen(): Promise<void> {
    try {
      const root = this.contentEl;
      root.empty();
      root.addClass('vinkius-chat');
      this.buildShell(root);
      this.sessionsAction = this.addAction('lucide-list', 'Sessions', () => {
        this.tab = this.tab === 'session' ? 'sessions' : 'session';
        void this.render();
      });
      this.addAction('lucide-plus', 'New session', () => void this.ctx.store.createSession());
      this.unsub = this.ctx.store.subscribe(() => void this.render());
      this.lastNoteView = this.app.workspace.getActiveViewOfType(MarkdownView);
      this.registerEvent(
        this.app.workspace.on('active-leaf-change', (leaf) => {
          const view = leaf?.view;
          if (view instanceof MarkdownView) this.lastNoteView = view;
        }),
      );
      this.registerInterval(window.setInterval(() => this.tickClock(), 1000));
      await this.render();
    } catch (error) {
      this.showFatal(error);
    }
  }

  async onClose(): Promise<void> {
    if (this.unsub !== null) this.unsub();
    this.panel?.close();
    this.panel = null;
    this.contextCard?.destroy();
    this.contextCard = null;
    this.contentEl.empty();
    this.lastNoteView = null;
    this.pendingSelection = null;
    this.listEl = null;
    this.conversationEl = null;
    this.scrollBtnEl = null;
    this.traceHost = null;
    this.composerInput = null;
    this.attachBtn = null;
    this.connectorBtn = null;
    this.sessionBtn = null;
    this.contextBtn = null;
    this.contextProgress = null;
    this.contextTrack = null;
    this.modelChip = null;
    this.modelChipLabel = null;
    this.agentChip = null;
    this.instructionChip = null;
    this.hintEl = null;
    this.formEl = null;
    this.footerEl = null;
    this.attachmentsEl = null;
    this.selectionsEl = null;
    this.draftsEl = null;
    this.sessionsAction = null;
  }

  private showFatal(error: unknown): void {
    this.contextCard?.destroy();
    this.contextCard = null;
    const root = this.contentEl;
    root.empty();
    root.addClass('vinkius-chat');
    const card = root.createDiv('callout');
    card.setAttribute('data-callout', 'danger');
    const head = card.createDiv('callout-title');
    icon(head.createDiv('callout-icon'), 'lucide-alert-circle');
    head.createDiv({ cls: 'callout-title-inner', text: 'The Vinkius chat could not open.' });
    card.createDiv('callout-content').createEl('p', {
      text: error instanceof Error ? error.message : String(error),
    });
  }

  private buildShell(root: HTMLElement): void {
    const bar = root.createDiv('vink-session-bar');
    const titleWrap = bar.createDiv('vink-session-title-wrap');
    this.sessionTitleEl = titleWrap.createDiv('vink-session-title');

    const wrap = root.createDiv('vink-conversation-wrap');
    this.conversationEl = wrap.createDiv('vink-conversation');
    this.listEl = this.conversationEl.createDiv('vink-conversation-content');
    this.listEl.addEventListener('pointerdown', (event) => {
      this.pendingSelection = event.button === 2 ? this.selectionInList() : null;
    });
    this.listEl.addEventListener('contextmenu', (event) => this.onMessageContextMenu(event));
    this.conversationEl.addEventListener('scroll', () => this.syncScrollButton());

    const scrollBtn = wrap.createEl('button', {
      cls: 'vink-scroll-bottom',
      attr: { type: 'button', 'aria-label': SCROLL_TO_BOTTOM_LABEL },
    });
    scrollBtn.replaceChildren(lucide('arrow-down', 14, 1.8));
    scrollBtn.addEventListener('click', () => {
      this.scrollToBottom(true);
      // The click re-arms the follow through the sticky check of the next
      // pass; the button steps aside at once, as the reference does.
      scrollBtn.toggleAttribute('hidden', true);
    });
    scrollBtn.toggleAttribute('hidden', true);
    this.scrollBtnEl = scrollBtn;

    const form = root.createEl('form', {
      cls: 'vink-composer',
      attr: { 'aria-label': 'Message' },
    });
    this.formEl = form;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submit();
    });
    form.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest('button, .multi-select-pill, .vink-popover') !== null) return;
      this.composerInput?.focus();
    });
    form.addEventListener('dragover', (event) => {
      if (event.dataTransfer === null) return;
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      form.addClass('is-drop');
    });
    form.addEventListener('dragleave', (event) => {
      if (event.relatedTarget instanceof Node && form.contains(event.relatedTarget)) return;
      form.removeClass('is-drop');
    });
    form.addEventListener('drop', (event) => {
      form.removeClass('is-drop');
      const transfer = event.dataTransfer;
      if (transfer === null) return;
      const files = Array.from(transfer.files);
      if (files.length === 0) return;
      event.preventDefault();
      void this.attachFiles(files);
    });
    this.draftsEl = form.createDiv('vink-drafts is-empty');
    this.attachmentsEl = form.createDiv('vink-attachments is-empty');
    this.selectionsEl = form.createDiv('vink-selections is-empty');

    // The paid-plan banner: shown only on Free, it names the door and offers
    // the way through (the app's upgrade page), so the composer is blocked but
    // never a dead end. No plan table lives here — the upgrade is one click.
    this.upgradeBar = form.createDiv('vink-upgrade-bar');
    this.upgradeBar.toggleAttribute('hidden', true);
    this.upgradeBar.createDiv({ cls: 'vink-upgrade-text', text: 'Running Vinkius agents needs a paid plan.' });
    const upgradeBtn = this.upgradeBar.createEl('button', {
      cls: 'mod-cta vink-upgrade-btn',
      text: 'Upgrade',
      attr: { type: 'button' },
    });
    upgradeBtn.addEventListener('click', () => openExternal(UPGRADE_URL));

    const inputWrap = form.createDiv('vink-composer-input');
    const area = textarea(inputWrap, {
      placeholder: COMPOSER_PLACEHOLDER,
      label: COMPOSER_PLACEHOLDER,
      rows: 1,
      onChange: (value) => {
        this.liftSessionMentions(value);
        this.maybeOpenTrigger(this.composerInput?.value ?? value);
        this.growTextarea();
        this.updateHint();
        this.updateSendState();
      },
    });
    this.composerInput = area.inputEl;
    this.composerInput.addClass('vink-input');
    this.composerInput.spellcheck = false;
    this.composerInput.setAttribute('autocorrect', 'off');
    this.composerInput.setAttribute('autocapitalize', 'off');
    this.composerInput.setAttribute('autocomplete', 'off');
    this.composerInput.setAttribute('data-gramm', 'false');
    this.composerInput.addEventListener('keydown', (event) => {
      if (this.panel?.handleKey(event) === true) return;
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.submit();
        return;
      }
      this.onHistoryKey(event);
    });
    this.composerInput.addEventListener('paste', (event) => {
      const files = event.clipboardData === null ? [] : Array.from(event.clipboardData.files);
      if (files.length === 0) return;
      void this.attachFiles(files);
      this.composerInput?.focus();
    });
    // Clicking back into the prompt input dismisses any open picker: the
    // anchors list contains the input itself (Connectors/Sessions), so the
    // outside handler alone never fires for it. close() clears is-open before
    // onClose runs, so the refocus inside onClose cannot retrigger this.
    this.composerInput.addEventListener('focus', () => {
      if (this.panel?.isOpen === true) this.closePanel();
    });

    const toolbar = form.createDiv('vink-composer-toolbar');
    const tools = toolbar.createDiv('vink-tools');
    this.attachBtn = iconButton(tools, 'lucide-paperclip', 'Attach a file', () => {
      new AttachFileModal(this.app, (file) => void this.attachFile(file)).open();
    });
    tools.createSpan('vink-tool-separator');
    this.connectorBtn = iconButton(tools, 'lucide-globe', 'Add an MCP server', (event) => {
      this.togglePanel('connectors', event.currentTarget as HTMLElement);
    });
    this.sessionBtn = iconButton(tools, 'lucide-messages-square', 'Reference a session', (event) => {
      this.togglePanel('sessions', event.currentTarget as HTMLElement);
    });
    this.hintEl = tools.createSpan({ cls: 'vink-hint', text: 'Enter to send · Shift+Enter for a new line' });
    this.hintEl.toggleAttribute('hidden', true);
    const trailing = toolbar.createDiv('vink-trailing');

    this.contextBtn = trailing.createEl('button', {
      cls: 'clickable-icon vink-context',
      attr: { type: 'button', 'aria-label': 'Context usage' },
    });
    const ring = document.createElementNS(SVG_NAMESPACE, 'svg');
    ring.setAttribute('viewBox', '0 0 24 24');
    ring.setAttribute('class', 'vink-context-ring');
    ring.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(SVG_NAMESPACE, 'circle');
    const baseCircle = {
      cx: '12',
      cy: '12',
      r: String(CONTEXT_RADIUS),
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
    };
    for (const [name, value] of Object.entries({ ...baseCircle, opacity: '0.25' })) {
      track.setAttribute(name, value);
    }
    const progress = document.createElementNS(SVG_NAMESPACE, 'circle');
    for (const [name, value] of Object.entries({
      ...baseCircle,
      opacity: '0.7',
      'stroke-linecap': 'round',
      'stroke-dasharray': String(CONTEXT_CIRCUMFERENCE),
      'stroke-dashoffset': String(CONTEXT_CIRCUMFERENCE),
    })) {
      progress.setAttribute(name, value);
    }
    ring.append(track, progress);
    this.contextBtn.appendChild(ring);
    this.contextTrack = track;
    this.contextProgress = progress;
    this.contextCard = new ContextMeterCard(this.contextBtn, document.body);

    this.sendBtn = trailing.createEl('button', {
      cls: 'mod-cta vink-send',
      attr: { type: 'button', 'aria-label': 'Send message' },
    });
    setIcon(this.sendBtn, 'lucide-arrow-up');
    this.sendBtn.addEventListener('click', () => {
      const live = this.ctx.store.getLiveRun();
      if (live !== null && !live.terminal) void this.stop();
      else void this.submit();
    });

    this.panel = new SuggestionPanel(form);

    const footer = root.createDiv('vink-composer-footer');
    this.footerEl = footer;
    this.modelChip = textButton(footer, 'Select a model', {
      icon: 'cpu',
      label: 'Select a model',
      chevron: true,
      onClick: (event) => this.togglePanel('model', event.currentTarget as HTMLElement),
    });
    this.modelChipLabel = this.modelChip.querySelector<HTMLElement>('.vink-button-label');
    const right = footer.createDiv('vink-footer-right');
    this.agentChip = textButton(right, 'Agents', {
      icon: 'users',
      label: 'Agents',
      chevron: true,
      badge: true,
      onClick: (event) => this.togglePanel('agents', event.currentTarget as HTMLElement),
    });
    this.instructionChip = textButton(right, 'Instructions', {
      icon: 'scroll-text',
      label: 'Instructions',
      chevron: true,
      badge: true,
      onClick: (event) => this.togglePanel('instructions', event.currentTarget as HTMLElement),
    });
  }

  private growTextarea(): void {
    const input = this.composerInput;
    if (input === null) return;
    // Back to the intrinsic height so scrollHeight measures the content, then
    // the computed size lands inline.
    input.style.removeProperty('height');
    input.style.height = `${Math.min(input.scrollHeight, 192)}px`;
  }

  private updateHint(): void {
    if (this.hintEl === null || this.composerInput === null) return;
    this.hintEl.toggleAttribute('hidden', this.composerInput.value.trim() === '');
  }

  private onHistoryKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const history = this.promptHistory();
    if (history.length === 0) return;
    if (event.key === 'ArrowUp') {
      if (this.historyPointer === -1) this.historyDraft = this.composerInput?.value ?? '';
      const next = Math.min(this.historyPointer + 1, history.length - 1);
      if (next === this.historyPointer) return;
      this.historyPointer = next;
      this.fillComposer(history[next] ?? '');
    } else if (this.historyPointer !== -1) {
      if (this.historyPointer > 0) {
        this.historyPointer -= 1;
        this.fillComposer(history[this.historyPointer] ?? '');
      } else {
        const draft = this.historyDraft;
        this.resetHistory();
        this.fillComposer(draft);
      }
    }
    event.preventDefault();
  }

  private resetHistory(): void {
    this.historyPointer = -1;
    this.historyDraft = '';
  }

  private fillComposer(text: string): void {
    const input = this.composerInput;
    if (input === null) return;
    input.value = text;
    this.growTextarea();
    this.updateHint();
    this.updateSendState();
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }

  private promptHistory(): string[] {
    const history: string[] = [];
    const messages = this.ctx.store.getMessages();
    let previous: string | undefined;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message === undefined || message.role !== 'user') continue;
      const text = message.content.trim();
      if (text === '' || text === previous) continue;
      previous = text;
      history.push(text);
    }
    return history;
  }

  private async attachFiles(files: File[]): Promise<void> {
    const room = MAX_ATTACHMENTS_PER_MESSAGE - this.ctx.store.getAttachments().length;
    if (room <= 0) {
      new Notice(attachmentsCeilingMessage());
      return;
    }
    for (const file of files.slice(0, room)) {
      const attachment = await readClipboardFile(file);
      if (attachment !== null) this.ctx.store.addAttachments([attachment]);
    }
  }

  private async submit(): Promise<void> {
    const input = this.composerInput;
    if (input === null) return;
    const text = input.value.trim();
    const hasAttachments = this.ctx.store.getAttachments().length > 0 || this.ctx.store.getKnowledgeAttachments().length > 0;
    const hasMentions = this.sessionMentions.length > 0;
    if (text === '' && !hasAttachments && !hasMentions) return;
    const live = this.ctx.store.getLiveRun();
    const isLive = live !== null && !live.terminal;
    if (isLive && text === '' && !hasMentions) return;
    // The composer bar is the visible door; this is the keyboard path. A live
    // run (already started, possibly mid-downgrade) still steers or stops.
    if (this.ctx.store.isFreePlan() && !isLive) {
      new Notice('Vinkius agents run on a paid plan. Upgrade to continue.');
      return;
    }
    const content = appendSessionMentions(text, this.sessionMentions);
    input.value = '';
    this.resetHistory();
    this.growTextarea();
    this.updateHint();
    this.updateSendState();
    if (isLive) {
      this.addDraft(content);
      this.sessionMentions = [];
      this.renderSelections();
      return;
    }
    await this.sendText(content);
    const failed = this.ctx.store.getError() !== null || this.ctx.store.getRefusal() !== null;
    if (this.ctx.store.getEffectiveModelRef() === null || failed) {
      input.value = text;
      this.growTextarea();
      this.updateHint();
      this.updateSendState();
      return;
    }
    this.sessionMentions = [];
    this.renderSelections();
  }

  /** A surface control's prompt, routed in from outside the composer
   * (a note-hosted artifact, the ribbon): the same path as typing it. */
  async sendPrompt(text: string): Promise<void> {
    await this.sendText(text);
  }

  private async sendText(text: string): Promise<void> {
    const trimmed = text.trim();
    const live = this.ctx.store.getLiveRun();
    const hasRideAlongs = this.ctx.store.getAttachments().length > 0 || this.ctx.store.getKnowledgeAttachments().length > 0;
    if (live !== null && !live.terminal) {
      if (trimmed === '') return;
      this.addDraft(trimmed);
      return;
    }
    if (trimmed === '' && !hasRideAlongs) return;
    this.ctx.store.clearComposer();
    await this.ctx.store.send(trimmed);
    await this.render();
  }

  private addDraft(text: string): void {
    this.drafts.push({ id: `draft-${++this.draftSeq}`, text });
    this.renderDrafts();
  }

  private async injectDraft(id: string): Promise<void> {
    const at = this.drafts.findIndex((draft) => draft.id === id);
    if (at === -1) return;
    const [draft] = this.drafts.splice(at, 1);
    this.renderDrafts();
    if (draft !== undefined) await this.ctx.store.steer(draft.text);
    await this.render();
  }

  private removeDraft(id: string): void {
    this.drafts = this.drafts.filter((draft) => draft.id !== id);
    this.renderDrafts();
  }

  private async attachFile(file: TFile): Promise<void> {
    try {
      const attachment = await readFileAsAttachment(this.app, file);
      if (attachment !== null) this.ctx.store.addAttachments([attachment]);
    } catch {
      new Notice('The file could not be read.');
    }
  }

  private async stop(): Promise<void> {
    await this.ctx.store.abort();
    await this.render();
  }

  private async resolve(resolution: unknown): Promise<void> {
    try {
      await this.ctx.store.resolveInteraction(resolution);
      await this.render();
    } catch {
      new Notice('That response did not go through. Try again.');
    }
  }

  /** Renders never overlap: one pass runs at a time, bursts of store events
   *  collapse into a single queued re-run once the current pass finishes. */
  private renderRunning = false;
  private renderQueued = false;

  private async render(): Promise<void> {
    if (this.renderRunning) {
      this.renderQueued = true;
      return;
    }
    this.renderRunning = true;
    try {
      do {
        this.renderQueued = false;
        try {
          await this.renderInner();
          this.syncScrollButton();
        } catch (error) {
          this.showFatal(error);
        }
      } while (this.renderQueued);
    } finally {
      this.renderRunning = false;
    }
  }

  private async renderInner(): Promise<void> {
    const list = this.listEl;
    if (list === null) return;
    // The scroll anchor is captured before anything mutates, so a render that
    // grows the conversation only follows the bottom when the reader was
    // already there.
    const sticky = this.isAtBottom();

    this.updateChrome();
    this.applyPrimedText();
    this.renderAttachments();
    this.renderSelections();
    this.renderDrafts();
    if (this.panel?.isOpen === true) {
      if (this.panelKind === 'connectors') {
        const loading = this.ctx.store.getConnectorsLoading();
        const error = this.ctx.store.getConnectorsError();
        this.panel.setItems(this.connectorItems());
        this.panel.setLoading(loading);
        this.panel.setEmptyText(
          loading
            ? 'Loading installed MCP servers…'
            : error ?? 'No MCP servers are installed. Add one in the Vinkius web app.',
        );
      } else if (this.panelKind === 'sessions') {
        this.panel.setItems(this.sessionItems());
      } else if (this.panelKind === 'commands') {
        this.panel.setItems(this.commandItems());
      } else if (this.panelKind === 'agents' || this.panelKind === 'instructions') {
        this.panel.setItems(this.attachmentItems(this.panelKind));
        this.panel.setLoading(this.ctx.store.getAttachmentsLoading());
      } else if (this.panelKind === 'model') {
        this.panel.setItems(this.modelItems());
        this.panel.setLoading(this.ctx.store.getModelsLoading());
      }
    }

    if (this.tab === 'sessions') {
      this.formEl?.addClass('is-hidden');
      this.footerEl?.addClass('is-hidden');
      this.contextCard?.hide();
      this.detachReconciled();
      this.renderSessionsList(list);
      return;
    }
    this.formEl?.removeClass('is-hidden');
    this.footerEl?.removeClass('is-hidden');
    this.sessionsBox?.remove();
    this.sessionsBox = null;
    this.sessionsSignature = '';

    const messages = this.ctx.store.getMessages();
    const live = this.ctx.store.getLiveRun();
    const refusal = this.ctx.store.getRefusal();
    const error = this.ctx.store.getError();
    const pending = this.ctx.store.getPendingChatId();
    if (messages.length === 0 && live === null && refusal === null && error === null) {
      this.detachReconciled();
      this.renderState(list, pending !== null);
      return;
    }
    this.teardownState();
    const grew = await this.reconcileMessages(list, messages);
    const liveChanged = await this.renderLiveRun(list, live);
    const refusalChanged = this.renderRefusalCard(list, refusal, error);
    if ((grew || liveChanged || refusalChanged) && sticky) this.scrollToBottom();
  }

  private isAtBottom(): boolean {
    const conversation = this.conversationEl;
    if (conversation === null) return true;
    return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight <= 48;
  }

  /** Messages are keyed by id: unchanged nodes stay attached where they are
   *  (re-appending would move them and replay the entry animation), changed
   *  content rebuilds that message only, and a timeline transition patches
   *  the timeline in place. Returns true when the list gained or lost a
   *  whole message. */
  private async reconcileMessages(list: HTMLElement, messages: WorkspaceMessage[]): Promise<boolean> {
    const ids = new Set(messages.map((message) => message.id));
    let grew = false;
    for (const [id, entry] of this.messageEls) {
      if (!ids.has(id)) {
        entry.element.remove();
        this.messageEls.delete(id);
        grew = true;
      }
    }
    for (const message of messages) {
      const runId = message.role === 'assistant' ? message.generationRunId : undefined;
      if (runId !== undefined && this.ctx.store.timelineFor(runId).state === 'missing') {
        void this.ctx.store.timeline(runId).then(() => void this.render());
      }
      const contentSignature = this.contentSignature(message);
      const timelineKey = this.timelineKeyFor(runId);
      const existing = this.messageEls.get(message.id);
      if (existing === undefined) {
        const element = await this.buildMessageElement(message);
        this.messageEls.set(message.id, { element, contentSignature, timelineKey });
        list.appendChild(element);
        grew = true;
      } else if (existing.contentSignature !== contentSignature) {
        const element = await this.buildMessageElement(message);
        existing.element.remove();
        this.messageEls.set(message.id, { element, contentSignature, timelineKey });
        list.appendChild(element);
        grew = true;
      } else if (existing.timelineKey !== timelineKey) {
        this.syncTimeline(existing.element, runId, timelineKey);
        existing.timelineKey = timelineKey;
      }
    }
    const ordered = messages.map((message) => message.id).join(',');
    if (ordered !== Array.from(this.messageEls.keys()).join(',')) {
      for (const message of messages) {
        const entry = this.messageEls.get(message.id);
        if (entry !== undefined) list.appendChild(entry.element);
      }
      // Reorder the map alongside the DOM, so later renders do not read the
      // same mismatch again and re-append on every pass.
      const reordered = new Map<string, { element: HTMLElement; contentSignature: string; timelineKey: string }>();
      for (const message of messages) {
        const entry = this.messageEls.get(message.id);
        if (entry !== undefined) reordered.set(message.id, entry);
      }
      this.messageEls = reordered;
    }
    return grew;
  }

  private contentSignature(message: WorkspaceMessage): string {
    const runId = message.role === 'assistant' ? message.generationRunId : undefined;
    return `${message.role}|${message.content}|${message.attachments?.length ?? 0}|${runId ?? ''}`;
  }

  private timelineKeyFor(runId: string | undefined): string {
    if (runId === undefined) return 'none';
    const timeline = this.ctx.store.timelineFor(runId);
    if (timeline.state === 'missing') return 'missing';
    if (timeline.state === 'loading') return 'loading';
    const value = timeline.value;
    if (value === null) return 'empty';
    return `ready:${value.projection.steps.length}:${value.projection.content.length}`;
  }

  private detachReconciled(): void {
    for (const entry of this.messageEls.values()) entry.element.remove();
    this.messageEls.clear();
    this.timelineStates.clear();
    this.liveArticle?.remove();
    this.liveArticle = null;
    this.traceHost = null;
    this.thinkingRegion = null;
    this.planRegion = null;
    this.pendingRegion = null;
    this.answerRegion = null;
    this.answerSeam = null;
    this.resetLiveSignatures();
    this.stateEl?.remove();
    this.stateEl = null;
    this.stateSignature = '';
    this.refusalArticle?.remove();
    this.refusalArticle = null;
    this.refusalSignature = '';
  }

  private resetLiveSignatures(): void {
    this.liveSignature = '';
    this.lastThinking = false;
    this.lastPlanKey = '';
    this.lastPendingId = '';
    this.lastAnswer = '';
  }

  private renderState(list: HTMLElement, opening: boolean): void {
    const signature = opening ? 'opening' : 'empty';
    if (signature === this.stateSignature && this.stateEl !== null) return;
    this.stateEl?.remove();
    const host = list.parentElement ?? list;
    this.stateEl = emptyState(
      host,
      opening ? 'Opening session…' : greeting(),
      opening ? undefined : 'What needs doing?',
    );
    this.stateSignature = signature;
  }

  private teardownState(): void {
    this.stateEl?.remove();
    this.stateEl = null;
    this.stateSignature = '';
  }

  private scrollToBottom(smooth = false): void {
    const conversation = this.conversationEl;
    if (conversation === null) return;
    if (smooth) conversation.scrollTo({ top: conversation.scrollHeight, behavior: 'smooth' });
    else conversation.scrollTop = conversation.scrollHeight;
  }

  /** The reference's rule, verbatim: away from the bottom past the sticky
   *  threshold the button stands up, inside the threshold it steps aside. */
  private syncScrollButton(): void {
    this.scrollBtnEl?.toggleAttribute('hidden', this.isAtBottom());
  }

  /**
   * The timeline card of a finished message, kept in place while its trace
   * loads: when the content is ready, the card and its seam land before the
   * message body; while it loads, the message renders without it. Rebuilding
   * the whole message for a timeline transition would re-run the entry
   * animation, so the card is patched in.
   */
  private syncTimeline(article: HTMLElement, runId: string | undefined, key: string): void {
    article.querySelector('.vink-timeline')?.remove();
    article.querySelector('.vink-seam')?.remove();
    if (runId === undefined || !key.startsWith('ready:')) return;
    const timeline = this.ctx.store.timelineFor(runId).value;
    if (timeline === null) return;
    let state = this.timelineStates.get(runId);
    if (state === undefined) {
      state = new TraceState();
      state.setTraceCollapsed(true);
      this.timelineStates.set(runId, state);
    }
    const content = article.querySelector('.vink-message-content');
    const host = article.createDiv('vink-timeline');
    const seam = article.createEl('hr', { cls: 'vink-seam' });
    seam.setAttribute('data-slot', 'answer-seam');
    seam.setAttribute('aria-hidden', 'true');
    article.insertBefore(host, content);
    article.insertBefore(seam, content);
    renderGenerationTrace(host, {
      projection: timeline.projection,
      live: false,
      waiting: false,
      outcome: timeline.outcome,
      state,
      nowMs: Date.now(),
      overlayHost: this.contentEl,
      app: this.app,
      component: this,
      onRedraw: () => {
        this.syncTimeline(article, runId, key);
      },
    });
  }

  private updateChrome(): void {
    const chatId = this.ctx.store.getActiveChatId();
    if (chatId !== this.activeChatForComposer) {
      this.activeChatForComposer = chatId;
      this.sessionMentions = [];
      this.drafts = [];
      this.selectionsSignature = '';
      this.draftsSignature = '';
      this.renderSelections();
      this.renderDrafts();
    }
    const live = this.ctx.store.getLiveRun();
    const isLive = live !== null && !live.terminal;
    if (isLive && this.panel?.isOpen === true) this.closePanel();
    if (!isLive && this.drafts.length > 0) {
      this.drafts = [];
      this.renderDrafts();
    }
    const pending = this.ctx.store.getPendingChatId();
    if (this.sessionTitleEl !== null) {
      this.sessionTitleEl.setText(pending !== null ? this.pendingChatTitle() : this.activeSessionTitle());
    }
    this.sessionsAction?.toggleClass('is-active', this.tab === 'sessions');
    this.sessionsAction?.setAttribute('aria-pressed', String(this.tab === 'sessions'));
    const label = this.ctx.store.getModelLabel();
    if (this.composerInput !== null) {
      const placeholder = isLive ? STEER_PLACEHOLDER : COMPOSER_PLACEHOLDER;
      this.composerInput.placeholder = placeholder;
      this.composerInput.setAttribute('aria-label', placeholder);
    }
    this.hintEl?.setText(
      isLive
        ? 'Enter queues an instruction · Shift+Enter for a new line'
        : 'Enter to send · Shift+Enter for a new line',
    );
    this.updateHint();
    if (this.modelChip !== null) {
      this.modelChip.disabled = isLive;
      this.modelChipLabel?.setText(label ?? 'Select a model');
      this.modelChip.setAttribute('aria-label', label === null ? 'Select a model to send' : `Model: ${label}`);
    }
    const hasModel = label !== null;
    const agentCount = this.ctx.store.getSelectedAgentIds().length;
    const instructionCount = this.ctx.store.getSelectedInstructionIds().length;
    this.updateAttachChip(this.agentChip, agentCount, 'Agents', isLive, hasModel);
    this.updateAttachChip(this.instructionChip, instructionCount, 'Instructions', isLive, hasModel);
    const attachments = this.ctx.store.getAttachments().length;
    if (this.attachBtn !== null) {
      const atCap = attachments >= MAX_ATTACHMENTS_PER_MESSAGE;
      this.attachBtn.disabled = isLive || atCap;
      this.attachBtn.setAttribute(
        'aria-label',
        atCap ? `Attachment limit reached (${MAX_ATTACHMENTS_PER_MESSAGE})` : 'Attach a file',
      );
    }
    if (this.connectorBtn !== null) this.connectorBtn.disabled = isLive;
    if (this.sessionBtn !== null) this.sessionBtn.disabled = isLive;
    this.updateContextMeter();
    this.updateSendState();
  }

  private updateSendState(): void {
    const input = this.composerInput;
    const send = this.sendBtn;
    if (input === null || send === null) return;
    const live = this.ctx.store.getLiveRun();
    const isLive = live !== null && !live.terminal;
    const gated = this.ctx.store.getModelLabel() === null;
    const free = this.ctx.store.isFreePlan();
    const hasContent = input.value.trim().length > 0
      || this.ctx.store.getAttachments().length > 0
      || this.ctx.store.getKnowledgeAttachments().length > 0
      || this.sessionMentions.length > 0;
    const ready = !gated && !free && !isLive && hasContent;
    // Free cannot run: the send button is barred and the paid-plan banner (with
    // the upgrade path) takes its place. Live runs are never barred here — a run
    // already started, downgraded mid-flight, still stops cleanly.
    send.disabled = !isLive && (gated || free || !hasContent);
    send.classList.toggle('is-ready', ready);
    send.classList.toggle('vink-spin', isLive);
    const iconName = isLive ? 'lucide-loader' : 'lucide-arrow-up';
    if (send.getAttribute('data-icon') !== iconName) {
      send.setAttribute('data-icon', iconName);
      setIcon(send, iconName);
    }
    this.upgradeBar?.toggleAttribute('hidden', !(free && !isLive));
    send.setAttribute(
      'aria-label',
      isLive
        ? 'Cancel response'
        : free
          ? 'Upgrade to run'
          : gated
            ? 'Select a model to send'
            : hasContent
              ? 'Send message'
              : 'Write a message to send',
    );
  }

  private updateContextMeter(): void {
    const meter = this.ctx.store.getContextMeter();
    const reading = meter.reading;
    const share = reading !== null && reading.maxTokens > 0 ? reading.usedTokens / reading.maxTokens : 0;
    const ratio = Math.min(1, Math.max(0, share));
    this.contextProgress?.setAttribute(
      'stroke-dashoffset',
      String(CONTEXT_CIRCUMFERENCE * (1 - ratio)),
    );
    this.contextTrack?.setAttribute('stroke-dasharray', reading === null ? '5 3' : '');
    if (this.contextBtn !== null) {
      this.contextBtn.disabled = reading === null;
      this.contextBtn.toggleClass('is-warning', reading !== null && ratio >= 0.85);
      this.contextBtn.setAttribute(
        'aria-label',
        reading !== null
          ? `Context usage: ${formatPercent(share)}`
          : meter.status === 'no-model'
            ? 'Select a model to inspect context usage'
            : 'No provider-reported context usage yet',
      );
    }
    this.contextCard?.update(meter);
  }

  private updateAttachChip(
    chip: HTMLButtonElement | null,
    count: number,
    label: string,
    isLive: boolean,
    hasModel: boolean,
  ): void {
    if (chip === null) return;
    chip.toggleAttribute('hidden', !hasModel);
    chip.disabled = isLive;
    const badge = chip.querySelector<HTMLElement>('.vink-count-badge');
    if (badge !== null) {
      badge.setText(count > 0 ? String(count) : '');
      badge.toggleAttribute('hidden', count === 0);
    }
    chip.setAttribute('aria-label', count > 0 ? `${label}, ${count} selected` : label);
  }

  private pendingChatTitle(): string {
    const pending = this.ctx.store.getPendingChatId();
    if (pending === null) return 'Vinkius';
    const found = this.ctx.store.getSessions().find((item) => item.id === pending);
    return found !== undefined ? found.title : 'Opening session';
  }

  private activeSessionTitle(): string {
    const snapshot = this.ctx.store.getSnapshot();
    const chatId = this.ctx.store.getActiveChatId();
    if (snapshot === null || chatId === null) return 'Vinkius';
    for (const project of snapshot.projects) {
      const chat = project.chats.find((item) => item.id === chatId);
      if (chat !== undefined) return chat.title;
    }
    return 'Vinkius';
  }

  private renderSessionsList(list: HTMLElement): void {
    const sessions = this.ctx.store.getSessions();
    const activeId = this.ctx.store.getActiveChatId();
    const signature = `${activeId ?? ''}|${sessions.map((session) => `${session.id}:${session.title}`).join(',')}`;
    if (signature === this.sessionsSignature && this.sessionsBox !== null) return;
    this.sessionsSignature = signature;
    this.sessionsBox?.remove();
    const box = list.createDiv('vink-sessions');
    const listBox = box.createDiv('vink-sessions-list');
    renderSessionRows(listBox, {
      sessions,
      activeId,
      onOpen: (id) => {
        void this.ctx.store.openSession(id);
        this.tab = 'session';
        void this.render();
      },
    });
    this.sessionsBox = box;
  }

  private renderAttachments(): void {
    const el = this.attachmentsEl;
    if (el === null) return;
    const attachments = this.ctx.store.getAttachments();
    const knowledge = this.ctx.store.getKnowledgeAttachments();
    // The signature carries the knowledge status and errors too, so a poll
    // landing mid-render repaints the pill.
    const signature = [...attachments, ...knowledge]
      .map((attachment) => `${attachment.id}:${attachment.knowledgeStatus ?? 'inline'}:${attachment.error ?? ''}`)
      .join(',');
    // The empty state is applied before the keyed early return, so an empty
    // container never keeps its 12px padding as reserved space.
    el.toggleClass('is-empty', attachments.length === 0 && knowledge.length === 0);
    if (signature === this.attachmentsSignature) return;
    this.attachmentsSignature = signature;
    el.empty();
    for (const attachment of attachments) {
      pill(el, `${truncateText(attachment.name, PILL_NAME_CHARACTERS)} · ${formatBytes(attachment.size)}`, {
        icon: 'lucide-paperclip',
        title: attachment.name,
        onRemove: () => this.ctx.store.removeAttachment(attachment.id),
      });
    }
    for (const attachment of knowledge) {
      this.renderKnowledgePill(el, attachment);
    }
  }

  /** The knowledge pill: the document's status rides in the label, the error
   *  in the title, and a failed document retries on click. */
  private renderKnowledgePill(host: HTMLElement, attachment: WorkspaceAttachment): void {
    const status = attachment.knowledgeStatus ?? 'uploading';
    pill(host, `${truncateText(attachment.name, PILL_NAME_CHARACTERS)} · ${knowledgeStatusLabel(status)}`, {
      icon: knowledgeStatusIcon(status),
      title: attachment.error ?? `${attachment.name} · ${knowledgeStatusLabel(status)}`,
      onClick: status === 'failed' ? () => this.ctx.store.retryKnowledge(attachment.id) : undefined,
      onRemove: () => this.ctx.store.removeKnowledgeAttachment(attachment.id),
    });
  }

  private renderSelections(): void {
    const el = this.selectionsEl;
    if (el === null) return;
    const agentIds = this.ctx.store.getSelectedAgentIds();
    const instructionIds = this.ctx.store.getSelectedInstructionIds();
    const connectors = this.ctx.store.getSelectedConnectors();
    const agentRows = this.ctx.store.getAgentRows();
    const instructionRows = this.ctx.store.getInstructionRows();
    const agentLabels = agentIds.map((id) => agentRows.find((row) => row.id === id)?.label ?? id);
    const instructionLabels = instructionIds.map((id) => instructionRows.find((row) => row.id === id)?.label ?? id);
    const sessionTitles = this.sessionMentions.map((mention) => mention.title);
    const connectorLabels = connectors.map((connector) => `${connector.slug}:${connector.title}`);
    const signature = `${agentLabels.join(',')}|${instructionLabels.join(',')}|${sessionTitles.join(',')}|${connectorLabels.join(',')}`;
    // Applied before the keyed early return, so an empty row collapses.
    el.toggleClass(
      'is-empty',
      agentLabels.length + instructionLabels.length + this.sessionMentions.length + connectors.length === 0,
    );
    if (signature === this.selectionsSignature) return;
    this.selectionsSignature = signature;
    el.empty();
    agentLabels.forEach((label, index) => {
      const id = agentIds[index];
      if (id === undefined) return;
      pill(el, label, { icon: 'lucide-users', onRemove: () => this.ctx.store.toggleAgent(id) });
    });
    instructionLabels.forEach((label, index) => {
      const id = instructionIds[index];
      if (id === undefined) return;
      pill(el, label, { icon: 'lucide-list', onRemove: () => this.ctx.store.toggleInstruction(id) });
    });
    for (const mention of this.sessionMentions) {
      pill(el, mention.title, {
        icon: 'lucide-messages-square',
        title: mention.title,
        onRemove: () => this.removeSessionMention(mention.id),
      });
    }
    for (const connector of connectors) {
      pill(el, connector.title, {
        image: connector.googleFaviconUrl ?? undefined,
        icon: 'lucide-globe',
        title: connector.title,
        onRemove: () => this.removeConnector(connector.slug),
      });
    }
    el.toggleClass('is-empty', el.children.length === 0);
  }

  private renderDrafts(): void {
    const el = this.draftsEl;
    if (el === null) return;
    const signature = this.drafts.map((draft) => draft.id).join(',');
    // Applied before the keyed early return, so an empty row collapses.
    el.toggleClass('is-empty', this.drafts.length === 0);
    if (signature === this.draftsSignature) return;
    this.draftsSignature = signature;
    el.empty();
    for (const draft of this.drafts) {
      const row = el.createDiv('suggestion-item vink-draft');
      icon(row, 'lucide-corner-down-right', 'suggestion-icon');
      const content = row.createDiv('suggestion-content');
      content.createDiv({ cls: 'suggestion-title', text: draft.text });
      const actions = row.createDiv('vink-draft-actions');
      iconButton(actions, 'lucide-arrow-up', 'Send this instruction', () => void this.injectDraft(draft.id));
      iconButton(actions, 'lucide-x', 'Remove draft', () => this.removeDraft(draft.id));
    }
  }

  private togglePanel(
    kind: 'model' | 'agents' | 'instructions' | 'connectors' | 'sessions' | 'commands',
    anchor: HTMLElement,
  ): void {
    if (this.panel === null) return;
    if (this.panel.isOpen && this.panelKind === kind) {
      this.closePanel();
      return;
    }
    this.panelKind = kind;
    if (kind === 'model') this.openModelPanel(anchor);
    else if (kind === 'connectors') this.openConnectorPanel(anchor);
    else if (kind === 'sessions') this.openSessionPanel(anchor);
    else if (kind === 'commands') this.openCommandPanel(anchor);
    else this.openAttachmentPanel(kind, anchor);
    this.syncChips();
  }

  private closePanel(): void {
    this.panel?.close();
    this.panelKind = null;
    this.syncChips();
  }

  private syncChips(): void {
    const open = this.panel?.isOpen === true;
    const kind = this.panelKind;
    this.modelChip?.setAttribute('aria-expanded', String(open && kind === 'model'));
    this.agentChip?.setAttribute('aria-expanded', String(open && kind === 'agents'));
    this.instructionChip?.setAttribute('aria-expanded', String(open && kind === 'instructions'));
    this.setChipChevron(this.modelChip, open && kind === 'model');
    this.setChipChevron(this.agentChip, open && kind === 'agents');
    this.setChipChevron(this.instructionChip, open && kind === 'instructions');
  }

  /** The trigger chevron points down while the panel closes and up while it
   * opens, as the web pickers do (PickerTrigger swaps Lucide Down/Up). */
  private setChipChevron(chip: HTMLButtonElement | null, open: boolean): void {
    const chevron = chip?.querySelector<HTMLElement>('.vink-chip-chevron');
    if (chevron === null || chevron === undefined) return;
    chevron.replaceChildren(lucide(open ? 'chevron-up' : 'chevron-down', 12, 1.8));
  }

  /** The model rows, built from the store's current snapshot. */
  private modelItems(): PanelItem[] {
    const effective = this.ctx.store.getEffectiveModelRef();
    const items: PanelItem[] = [];
    for (const group of this.ctx.store.getModelGroups()) {
      for (const model of group.models) {
        items.push({
          id: `${model.providerId}/${model.id}`,
          title: model.name,
          group: group.label,
          image: group.logo ?? undefined,
          checked: effective !== null && effective.providerId === model.providerId && effective.modelId === model.id,
          disabled: model.locked,
          note: model.locked ? 'Runs on paid plans' : undefined,
        });
      }
    }
    return items;
  }

  private openModelPanel(anchor: HTMLElement): void {
    // Every open issues a fresh GET, like the web ModelPicker does.
    void this.ctx.store.refreshModels();
    this.panel?.open(this.modelItems(), {
      title: 'Model',
      scope: 'This session',
      searchPlaceholder: 'Search models…',
      emptyText: 'No models are configured yet. Add one in the Vinkius web app.',
      loading: this.ctx.store.getModelsLoading(),
      footer: { label: 'Manage models', icon: 'settings-2', onClick: () => openExternal(MODELS_URL) },
      fixedHeight: true,
      anchors: [anchor],
      onClose: (reason) => {
        this.syncChips();
        if (reason === 'pick' || reason === 'escape') this.composerInput?.focus();
      },
      onPick: (item) => {
        const slash = item.id.indexOf('/');
        if (slash > 0) {
          this.ctx.store.selectModel({ providerId: item.id.slice(0, slash), modelId: item.id.slice(slash + 1) });
        }
        this.panelKind = null;
        this.syncChips();
      },
    });
  }

  /** Saved commands ride the composer's slash menu: type '/' and pick one;
   *  the pick inserts the resolved prompt, and the reader reviews it before
   *  sending, as the reference plugin does. */
  private commandItems(): PanelItem[] {
    const source = this.ctx.commands;
    if (source === undefined) return [];
    return source
      .list()
      .filter((command) => command.slashMenu)
      .map((command) => ({ id: command.path, title: command.name, group: 'Saved commands' }));
  }

  private openCommandPanel(anchor: HTMLElement): void {
    this.panel?.open(this.commandItems(), {
      title: 'Saved commands',
      emptyText: 'No saved commands yet. Add Markdown files under Vinkius/Commands.',
      anchors: [anchor],
      onPick: (item) => {
        const source = this.ctx.commands;
        const command = source?.list().find((candidate) => candidate.path === item.id);
        const input = this.composerInput;
        if (source === undefined || command === undefined || input === null) return;
        const file = this.app.workspace.getActiveFile();
        input.value = source.resolve(command, {
          selection: this.app.workspace.activeEditor?.editor?.getSelection() ?? '',
          notePath: file?.path ?? null,
        });
        this.growTextarea();
        this.updateHint();
        this.updateSendState();
        input.focus();
        this.closePanel();
      },
    });
  }

  private openAttachmentPanel(kind: 'agents' | 'instructions', anchor: HTMLElement): void {
    // Every open issues a fresh GET, like the web pickers do.
    void this.ctx.store.refreshAttachments();
    this.panel?.open(this.attachmentItems(kind), {
      title: kind === 'agents' ? 'Agents' : 'Instructions',
      scope: 'This organization',
      searchPlaceholder: kind === 'agents' ? 'Search agents…' : 'Search instructions…',
      loading: this.ctx.store.getAttachmentsLoading(),
      emptyText: kind === 'agents'
        ? 'No agents yet. Create one in the Vinkius web app.'
        : 'No instructions yet. Add one in the Vinkius web app.',
      emptyIcon: kind === 'agents' ? 'users' : 'scroll-text',
      align: 'end',
      fixedHeight: true,
      footer: {
        label: kind === 'agents' ? 'Manage agents' : 'Manage instructions',
        icon: 'settings-2',
        onClick: () => openExternal(kind === 'agents' ? AGENTS_URL : INSTRUCTIONS_URL),
      },
      // The web AgentPicker shows the attach/detach toggle only with more than
      // one agent, and labels it "Attach all N agents"/"Detach all agents".
      actions: kind === 'agents' && this.agentRows().length > 1
        ? [{
          label: () => (this.allAgentsSelected() ? 'Detach all agents' : `Attach all ${this.agentRows().length} agents`),
          onClick: () => this.toggleAllAgents(),
        }]
        : undefined,
      anchors: [anchor],
      onClose: (reason) => {
        this.syncChips();
        if (reason === 'pick' || reason === 'escape') this.composerInput?.focus();
      },
      onPick: (item) => {
        if (kind === 'agents') this.ctx.store.toggleAgent(item.id);
        else this.ctx.store.toggleInstruction(item.id);
        this.panel?.setItems(this.attachmentItems(kind));
        this.renderSelections();
        this.updateChrome();
        return false;
      },
    });
  }

  private openConnectorPanel(anchor: HTMLElement): void {
    // Every open issues a fresh GET, like the other pickers.
    void this.ctx.store.refreshConnectors();
    const loading = this.ctx.store.getConnectorsLoading();
    const error = this.ctx.store.getConnectorsError();
    this.panel?.open(this.connectorItems(), {
      title: 'MCP servers',
      scope: 'Installed in this organization',
      searchPlaceholder: 'Search MCP servers…',
      loading,
      emptyText: loading
        ? 'Loading installed MCP servers…'
        : error ?? 'No MCP servers are installed. Add one in the Vinkius web app.',
      footer: {
        label: 'Browse the catalog',
        icon: 'lucide-external-link',
        onClick: () => openExternal(WEB_APP_URL),
      },
      fixedHeight: true,
      anchors: [this.composerInput ?? anchor],
      widthFrom: this.composerInput ?? undefined,
      topFrom: this.formEl ?? this.composerInput ?? anchor,
      onClose: (reason) => {
        this.syncChips();
        if (reason === 'pick' || reason === 'escape') this.composerInput?.focus();
      },
      onPick: (item) => {
        const connector = this.ctx.store.getConnectors().find((row) => row.slug === item.id);
        if (connector !== undefined) this.ctx.store.toggleConnector(connector);
        this.panel?.setItems(this.connectorItems());
        this.renderSelections();
        this.updateChrome();
        return false;
      },
    });
  }

  private connectorItems(): PanelItem[] {
    return this.ctx.store.getConnectors().map((connector) => {
      const selected = this.ctx.store.isConnectorSelected(connector.slug);
      return {
        id: connector.slug,
        title: connector.title,
        note: connector.description ?? (connector.toolsCount !== null ? `${connector.toolsCount} tools` : undefined),
        image: connector.faviconUrl ?? connector.iconUrl ?? undefined,
        icon: 'lucide-globe',
        checked: selected,
        disabled: selected,
        trailingText: selected ? 'Added' : undefined,
      };
    });
  }

  private openSessionPanel(anchor: HTMLElement): void {
    void this.ctx.store.loadSpaces(false).then(() => this.ctx.store.loadSessionsForPicker());
    void this.ctx.store.loadPinned();
    this.panel?.open(this.sessionItems(), {
      title: 'Sessions',
      scope: 'Spaces and their sessions, newest activity first',
      searchPlaceholder: 'Search sessions…',
      emptyText: 'No sessions yet.',
      fixedHeight: true,
      anchors: [this.composerInput ?? anchor],
      widthFrom: this.composerInput ?? undefined,
      topFrom: this.formEl ?? this.composerInput ?? anchor,
      onClose: (reason) => {
        this.syncChips();
        if (reason === 'pick' || reason === 'escape') this.composerInput?.focus();
      },
      onPick: (item) => {
        if (item.id.startsWith(SESSION_LOAD_MORE_PREFIX)) {
          void this.ctx.store.loadMoreSessions(item.id.slice(SESSION_LOAD_MORE_PREFIX.length));
          return false;
        }
        this.addSessionMention(item.id, item.title);
        return true;
      },
    });
  }

  private sessionItems(): PanelItem[] {
    const items: PanelItem[] = [];
    const seen = new Set<string>();
    const push = (
      session: { id: string; title: string; updatedAt: string; pinned: boolean },
      group: string,
    ): void => {
      if (seen.has(session.id)) return;
      seen.add(session.id);
      items.push({
        id: session.id,
        title: session.title,
        note: formatRelativeTime(session.updatedAt, Date.now()),
        group,
        icon: session.pinned ? 'lucide-pin' : 'lucide-clock',
      });
    };
    const tree = this.ctx.store.getTreeView();
    for (const space of tree.spaces) {
      const node = tree.nodes[space.id];
      for (const session of node?.sessions ?? []) push(session, space.name);
      if (node?.hasMore === true) {
        items.push({
          id: SESSION_LOAD_MORE_PREFIX + space.id,
          title: `Show more in ${space.name}`,
          icon: 'lucide-chevron-down',
          disabled: node.loading === true,
          group: space.name,
        });
      }
    }
    if (items.length === 0) {
      for (const session of this.ctx.store.getSessions()) push(session, 'This space');
    }
    return items;
  }

  private addSessionMention(id: string, title: string): void {
    if (!this.sessionMentions.some((mention) => mention.id === id)) {
      this.sessionMentions = [...this.sessionMentions, { id, title }];
    }
    this.renderSelections();
    this.closePanel();
    this.composerInput?.focus();
  }

  private removeSessionMention(id: string): void {
    this.sessionMentions = this.sessionMentions.filter((mention) => mention.id !== id);
    this.renderSelections();
  }

  private attachSessionMentions(mentions: readonly SessionMention[]): void {
    const known = new Set(this.sessionMentions.map((mention) => mention.id));
    const added = mentions
      .filter((mention) => !known.has(mention.id))
      .map((mention) => ({
        id: mention.id,
        title: mention.title !== ''
          ? mention.title
          : this.ctx.store.getSessions().find((session) => session.id === mention.id)?.title ?? 'Session',
      }));
    if (added.length === 0) return;
    this.sessionMentions = [...this.sessionMentions, ...added];
    this.renderSelections();
  }

  private liftSessionMentions(value: string): void {
    const input = this.composerInput;
    if (input === null) return;
    const caret = input.selectionStart ?? value.length;
    const lifted = extractSessionMentions(value);
    if (lifted.sessions.length === 0) return;
    this.attachSessionMentions(lifted.sessions);
    input.value = lifted.text;
    const nextCaret = Math.min(
      extractSessionMentions(value.slice(0, caret)).text.length,
      lifted.text.length,
    );
    window.requestAnimationFrame(() => input.setSelectionRange(nextCaret, nextCaret));
  }

  private maybeOpenTrigger(value: string): void {
    if (this.panel?.isOpen === true) return;
    const live = this.ctx.store.getLiveRun();
    if (live !== null && !live.terminal) return;
    const input = this.composerInput;
    if (input === null) return;
    const kind = value.endsWith('@') ? 'connectors' : value.endsWith('#') ? 'sessions' : value.endsWith('/') ? 'commands' : null;
    if (kind === null) return;
    input.value = value.slice(0, -1);
    this.growTextarea();
    const anchor = kind === 'connectors' ? this.connectorBtn : kind === 'sessions' ? this.sessionBtn : input;
    this.togglePanel(kind, anchor ?? input);
  }

  private removeConnector(slug: string): void {
    const connector = this.ctx.store.getConnectors().find((row) => row.slug === slug);
    if (connector !== undefined) this.ctx.store.toggleConnector(connector);
  }

  private attachmentItems(kind: 'agents' | 'instructions'): PanelItem[] {
    const rows = kind === 'agents' ? this.ctx.store.getAgentRows() : this.ctx.store.getInstructionRows();
    return rows.map((row) => ({
      id: row.id,
      title: row.label,
      checked: kind === 'agents' ? this.ctx.store.isAgentSelected(row.id) : this.ctx.store.isInstructionSelected(row.id),
    }));
  }

  private agentRows(): { id: string; label: string }[] {
    return this.ctx.store.getAgentRows();
  }

  private allAgentsSelected(): boolean {
    const selected = this.ctx.store.getSelectedAgentIds();
    return this.agentRows().every((row) => selected.includes(row.id));
  }

  private toggleAllAgents(): void {
    const rows = this.agentRows();
    if (rows.length === 0) return;
    const selected = new Set(this.ctx.store.getSelectedAgentIds());
    const clear = selected.size === rows.length;
    for (const row of rows) {
      if (clear === selected.has(row.id)) this.ctx.store.toggleAgent(row.id);
    }
    this.panel?.setItems(this.attachmentItems('agents'));
    this.renderSelections();
    this.updateChrome();
  }

  private async buildMessageElement(message: WorkspaceMessage): Promise<HTMLElement> {
    const article = createEl('article');
    article.className = `vink-message is-${message.role}`;
    article.setAttribute('data-slot', 'message');
    article.setAttribute('data-from', message.role);
    const content = article.createDiv('vink-message-content');
    content.setAttribute('data-slot', 'message-content');
    content.addClass('markdown-rendered');
    if (message.role === 'user') content.addClass('vink-user-bubble');
    const lifted = message.role === 'user'
      ? extractSessionMentions(message.content)
      : { text: message.content, sessions: [] as SessionMention[] };
    await this.renderSegments(lifted.text, content);
    if (message.role === 'user') {
      // Pills live OUTSIDE the bubble: the bubble is the typed text only;
      // attachments and session mentions ride the message row as their own.
      this.renderMessageAttachments(article, message, lifted.sessions);
    }
    this.rawByEl.set(article, lifted.text);
    this.attachMessageActions(article);
    this.syncTimeline(article, message.generationRunId, this.timelineKeyFor(message.generationRunId));
    return article;
  }

  private attachMessageActions(article: HTMLElement): void {
    const bar = article.createDiv('vink-msg-actions');
    iconButton(bar, 'lucide-copy', 'Copy message', () => {
      void this.copyToClipboard(truncateAtFenceStart(this.rawByEl.get(article) ?? ''));
    });
    iconButton(bar, 'lucide-corner-down-right', 'Add to active tab', () => {
      void this.insertToNote(this.rawByEl.get(article) ?? '');
    });
  }

  private onMessageContextMenu(event: MouseEvent): void {
    const selection = this.selectionInList() ?? this.pendingSelection;
    this.pendingSelection = null;
    const messageEl = event.target instanceof Element ? event.target.closest<HTMLElement>('.vink-message') : null;
    const message = messageEl === null ? '' : this.rawByEl.get(messageEl) ?? '';
    const hasSelection = selection !== null;
    const hasMessage = message.trim() !== '';
    if (!hasSelection && !hasMessage) return;
    const menu = new Menu();
    if (selection !== null) {
      menu.addItem((item) => {
        item
          .setTitle('Add selection to next message')
          .setIcon('lucide-paperclip')
          .onClick(() => {
            this.attachSelectionToNextMessage(selection);
          });
      });
      menu.addItem((item) => {
        item
          .setTitle('Add selection to active tab')
          .setIcon('lucide-corner-down-right')
          .onClick(() => {
            void this.insertToNote(selection);
          });
      });
      menu.addItem((item) => {
        item
          .setTitle('Copy selection')
          .setIcon('lucide-copy')
          .onClick(() => {
            void this.copyToClipboard(selection);
          });
      });
    }
    if (hasMessage) {
      if (hasSelection) menu.addSeparator();
      menu.addItem((item) => {
        item
          .setTitle('Copy message')
          .setIcon('lucide-copy')
          .onClick(() => {
            void this.copyToClipboard(truncateAtFenceStart(message));
          });
      });
      menu.addItem((item) => {
        item
          .setTitle('Add message to active tab')
          .setIcon('lucide-corner-down-right')
          .onClick(() => {
            void this.insertToNote(message);
          });
      });
    }
    event.preventDefault();
    menu.showAtMouseEvent(event);
  }

  private selectionInList(): string | null {
    const selection = window.getSelection();
    if (selection === null || this.listEl === null || selection.anchorNode === null) return null;
    if (selection.isCollapsed || !this.listEl.contains(selection.anchorNode)) return null;
    const text = selection.toString().trim();
    return text === '' ? null : text;
  }

  private async copyToClipboard(text: string): Promise<void> {
    if (text.trim() === '') {
      new Notice('Nothing to copy.');
      return;
    }
    await navigator.clipboard.writeText(text);
    new Notice('Copied to clipboard.');
  }

  private attachSelectionToNextMessage(text: string): void {
    const attachment = chatSelectionAttachment(text);
    if (attachment === null) return;
    if (this.ctx.store.addAttachments([attachment])) new Notice('Added to the next message.');
  }

  private async insertToNote(text: string): Promise<void> {
    if (text.trim() === '') {
      new Notice('Nothing to add to a note.');
      return;
    }
    const target = resolveNoteTarget(this.app, this.lastNoteView);
    if (target === null) {
      await appendToCapture(this.app, text);
      new Notice(`Saved to ${CAPTURE_PATH}.`);
      return;
    }
    await insertIntoNote(this.app, target, text);
    new Notice(target.file === null ? 'Added to the note.' : `Added to ${target.file.basename}.`);
  }

  private renderMessageAttachments(
    article: HTMLElement,
    message: WorkspaceMessage,
    sessions: readonly SessionMention[] = [],
  ): void {
    const attachments = message.attachments ?? [];
    if (attachments.length === 0 && sessions.length === 0) return;
    const box = article.createDiv('vink-message-attachments');
    for (const attachment of attachments) {
      pill(box, `${truncateText(attachment.name, PILL_NAME_CHARACTERS)} · ${formatBytes(attachment.size)}`, {
        icon: 'lucide-paperclip',
        title: attachment.name,
      });
    }
    for (const session of sessions) {
      pill(box, session.title === '' ? 'Session' : session.title, { icon: 'lucide-messages-square' });
    }
  }

  private async renderSegments(content: string, host: HTMLElement): Promise<void> {
    await renderSegmentsOnto(content, host, {
      app: this.app,
      actions: this.ctx.actions,
      markdownHost: this,
      refresh: this.ctx.refresh,
    });
  }

  private async renderLiveRun(list: HTMLElement, live: RunWatch | null): Promise<boolean> {
    if (live === null) {
      this.liveArticle?.remove();
      this.liveArticle = null;
      this.traceHost = null;
      this.thinkingRegion = null;
      this.planRegion = null;
      this.pendingRegion = null;
      this.answerRegion = null;
      this.answerSeam = null;
      this.resetLiveSignatures();
      return false;
    }
    let article = this.liveArticle;
    if (article === null) {
      article = list.createEl('article', { cls: 'vink-message is-assistant' });
      article.setAttribute('data-slot', 'message');
      article.setAttribute('data-from', 'assistant');
      const content = article.createDiv('vink-message-content markdown-rendered');
      content.setAttribute('data-slot', 'message-content');
      this.traceHost = content.createDiv('vink-trace-host');
      this.thinkingRegion = content.createDiv('vink-thinking-region');
      this.planRegion = content.createDiv('vink-plan-region');
      this.answerSeam = content.createEl('hr', { cls: 'vink-seam' });
      this.answerSeam.setAttribute('data-slot', 'answer-seam');
      this.answerSeam.setAttribute('aria-hidden', 'true');
      this.pendingRegion = content.createDiv('vink-pending-region');
      this.answerRegion = content.createDiv('vink-answer markdown-rendered');
      this.answerRegion.setAttribute('data-slot', 'response');
      this.liveArticle = article;
      this.resetLiveSignatures();
      this.traceState.resetLive();
      this.attachMessageActions(article);
    }
    // The article sits after the reconciled messages (which close the
    // conversation first) and appends exactly once: re-appending on every
    // flush would move it and replay the entry animation.
    if (article.parentNode !== list) list.appendChild(article);
    const projection = live.projection;
    // The run is still live: a fence caught mid-stream would land in the
    // note broken, so the prose travels alone until the answer settles.
    this.rawByEl.set(article, truncateAtFenceStart(projection.content));
    this.answerSeam?.toggleAttribute('hidden', projection.steps.length === 0);
    const signature = `${live.lastSequence}|${live.status}|${projection.pending?.id ?? ''}|${projection.steps.length}|${projection.content.length}|${projection.reasoning.text.length}|${projection.subagents.length}|${live.deliberationAwaiting?.decisionId ?? ''}`;
    if (signature === this.liveSignature) return false;
    this.liveSignature = signature;
    this.rerenderTrace();
    this.renderThinkingRegion(live);
    this.renderPlanRegion(projection);
    this.renderPendingRegion(projection);
    await this.renderAnswerRegion(projection);
    return true;
  }

  private renderThinkingRegion(live: RunWatch): void {
    const show = this.workingLineShown(live);
    if (show === this.lastThinking) return;
    this.lastThinking = show;
    const region = this.thinkingRegion;
    if (region === null) return;
    region.empty();
    if (!show) return;
    const row = region.createDiv('tree-item');
    const self = row.createDiv('tree-item-self');
    const glyph = self.createDiv('tree-item-icon vink-spin');
    setIcon(glyph, 'lucide-loader');
    self.createDiv('tree-item-inner').createDiv({
      cls: 'tree-item-inner-text vink-sheen',
      text: 'Vinkius is thinking',
    });
  }

  /**
   * The cloud's useWorkingLine, render-driven: the line holds the timeline's
   * last seat whenever nothing else on screen moves, no connector running,
   * no subagent working, no thought streaming (a held pause counts as quiet
   * too), and no answer delivered. The first delivered token sends it away
   * for the rest of the run: thinking over an answer the owner can already
   * read is a false signal, what remains is finalization.
   */
  private workingLineShown(live: RunWatch): boolean {
    const projection = live.projection;
    if (live.terminal) return false;
    if (projection.content !== '') return false;
    if (projection.pending !== null) return false;
    if (projection.steps.some((step) =>
      step.kind === 'capability'
      && (step.status === 'active' || step.status === 'awaiting-confirmation'))) return false;
    if (projection.subagents.some((entry) => entry.status === 'active')) return false;
    const activeThoughts = projection.steps.filter((step) =>
      step.kind === 'reasoning' && step.status === 'active');
    const thinking = activeThoughts.length > 0;
    const thoughtSize = projection.reasoning.text.length
      + activeThoughts.reduce((sum, step) => sum + (step.content?.length ?? 0), 0);
    const nowMs = Date.now();
    const quiet = !thinking || this.traceState.contentSilent('thought-stream', thinking, thoughtSize, nowMs);
    return this.traceState.heldLatch('working-line', quiet, nowMs);
  }

  private renderPlanRegion(projection: Projection): void {
    const plan = projection.plan;
    const region = this.planRegion;
    if (region === null) return;
    if (plan.length === 0) {
      region.empty();
      this.lastPlanKey = '';
      return;
    }
    const key = plan.map((item) => `${item.id}:${item.status}`).join(',');
    if (key === this.lastPlanKey) return;
    this.lastPlanKey = key;
    region.empty();
    // The cloud's PlanPanel: the run's own task list, one row per item, the
    // finished ones struck through, the progress beside the title.
    const done = plan.filter((item) => item.status === 'completed').length;
    const details = region.createEl('details', { cls: 'callout is-collapsible vink-plan' });
    details.setAttribute('data-callout', 'info');
    details.open = true;
    const head = details.createEl('summary', { cls: 'callout-title' });
    // Known-good icon name in this codebase (the session list already uses
    // lucide-list); no unverified names on the panel header.
    icon(head.createDiv('callout-icon'), 'lucide-list');
    head.createDiv({ cls: 'callout-title-inner', text: 'Plan' });
    head.createDiv({
      cls: 'vink-plan-progress callout-action',
      text: `${done}/${plan.length} done`,
    });
    const fold = head.createDiv('callout-fold');
    setIcon(fold, 'lucide-chevron-down');
    fold.addClass('is-collapsed');
    details.addEventListener('toggle', () => fold.toggleClass('is-collapsed', !details.open));
    const list = details.createDiv('callout-content vink-plan-list');
    for (const item of plan) {
      const settled = item.status === 'completed' || item.status === 'cancelled';
      const line = list.createDiv('vink-plan-item');
      const dot = line.createDiv(`vink-plan-dot${item.status === 'in_progress' ? ' is-progress' : ''}`);
      if (settled) setIcon(dot, 'lucide-check');
      line.createDiv({
        cls: settled ? 'vink-plan-text is-done' : 'vink-plan-text',
        text: item.content,
      });
    }
  }

  private renderPendingRegion(projection: Projection): void {
    const pending = projection.pending;
    const pendingId = pending?.id ?? '';
    if (pendingId === this.lastPendingId) return;
    this.lastPendingId = pendingId;
    const region = this.pendingRegion;
    if (region === null) return;
    region.empty();
    if (pending !== null) this.renderPending(region, projection);
  }

  private async renderAnswerRegion(projection: Projection): Promise<void> {
    const text = projection.content;
    if (text === this.lastAnswer) return;
    this.lastAnswer = text;
    const host = this.answerRegion;
    if (host === null) return;
    const atBuild = this.liveSignature;
    const box = createDiv();
    await this.renderSegments(truncateAtFenceStart(text), box);
    if (atBuild !== this.liveSignature) return;
    host.empty();
    while (box.firstChild !== null) host.appendChild(box.firstChild);
  }

  private renderRefusalCard(list: HTMLElement, refusal: ApiError | null, error: string | null): boolean {
    const signature = refusal !== null
      ? `refusal:${refusal.code}:${refusal.message}`
      : error !== null ? `error:${error}` : '';
    if (signature === this.refusalSignature) return false;
    this.refusalSignature = signature;
    this.refusalArticle?.remove();
    this.refusalArticle = null;
    if (signature === '') return false;
    const article = list.createEl('article', { cls: 'vink-message is-assistant' });
    this.rawByEl.set(article, refusal !== null ? refusalMessage(refusal) : error ?? '');
    this.attachMessageActions(article);
    const content = article.createDiv('vink-message-content markdown-rendered');
    const card = content.createDiv('callout');
    card.setAttribute('data-callout', 'danger');
    const head = card.createDiv('callout-title');
    icon(head.createDiv('callout-icon'), 'lucide-alert-circle');
    head.createDiv({
      cls: 'callout-title-inner',
      text:
        refusal === null
          ? 'Something stopped this run.'
          : refusal.code === 'knowledge_quota_exceeded'
            ? 'The document could not join the library.'
            : 'The run could not start.',
    });
    const body = card.createDiv('callout-content');
    body.createEl('p', { text: refusal !== null ? refusalMessage(refusal) : error ?? '' });
    // The server names the upgrade path with every paid-plan refusal; the plugin
    // follows it instead of hard-coding a link. The fallback is the app's own
    // upgrade page (cloud.vinkius.com), never a price table inside the plugin.
    if (refusal !== null) linkRow(body, refusal.upgradeUrl ?? UPGRADE_URL, 'Upgrade');
    this.refusalArticle = article;
    return true;
  }

  private rerenderTrace(): void {
    const host = this.traceHost;
    const live = this.ctx.store.getLiveRun();
    if (host === null || live === null) return;
    const context: TraceContext = {
      projection: live.projection,
      live: !live.terminal,
      waiting: live.deliberationAwaiting !== null,
      outcome: outcomeOf(live.terminalEvent),
      state: this.traceState,
      nowMs: Date.now(),
      overlayHost: this.contentEl,
      app: this.app,
      component: this,
      onRedraw: () => this.rerenderTrace(),
    };
    // A text-only pass (the thought stream) patches the tapes in place, so
    // the spin, sheen and orbit animations keep running; anything structural
    // rebuilds the trace, the way it always did.
    if (patchGenerationTrace(host, context)) return;
    host.empty();
    renderGenerationTrace(host, context);
  }

  private tickClock(): void {
    const live = this.ctx.store.getLiveRun();
    if (live === null || live.terminal) return;
    // The elapsed clocks advance in place; rebuilding the whole trace every
    // second would restart its spin and sheen animations on every tick.
    if (this.traceHost !== null) tickTraceClocks(this.traceHost, Date.now());
    this.updateChrome();
  }

  private renderPending(content: HTMLElement, projection: Projection): void {
    const pending = projection.pending;
    if (pending === null) return;
    if (pending.kind === 'capability-confirmation') {
      this.renderConfirmation(content, pending.request as ToolConfirmationRequest);
    } else if (pending.kind === 'user-question') {
      this.renderQuestion(content, pending.request as UserQuestionRequest);
    } else {
      this.renderCredential(content, pending.request as CredentialSetupRequest);
    }
  }

  private renderConfirmation(content: HTMLElement, request: ToolConfirmationRequest): void {
    const card = content.createDiv('callout');
    card.setAttribute('data-callout', 'warning');
    const head = card.createDiv('callout-title');
    icon(head.createDiv('callout-icon'), 'lucide-help-circle');
    head.createDiv({ cls: 'callout-title-inner', text: `Approve ${request.capabilityName}` });
    const body = card.createDiv('callout-content');
    if (request.connectorName !== '') {
      body.createEl('p', { cls: 'setting-item-description', text: `Connector: ${request.connectorName}` });
    }
    body.createEl('p', { cls: 'setting-item-description', text: 'Redacted JSON input' });
    const pre = body.createEl('pre');
    pre.createEl('code', { text: prettyJson(request.argumentsPreview) });

    const actions = body.createDiv('modal-button-container');
    button(actions, { text: 'Reject', warning: true, onClick: () => void this.resolve('reject') });
    button(actions, { text: 'Approve once', onClick: () => void this.resolve('approve-once') });
    if (request.allowApproveAlways) {
      button(actions, { text: 'Always allow', cta: true, onClick: () => void this.resolve('approve-always') });
    }
  }

  private renderQuestion(content: HTMLElement, request: UserQuestionRequest): void {
    const card = content.createDiv('callout');
    card.setAttribute('data-callout', 'info');
    const head = card.createDiv('callout-title');
    icon(head.createDiv('callout-icon'), 'lucide-help-circle');
    const title = head.createDiv({ cls: 'callout-title-inner' });
    const body = card.createDiv('callout-content');

    const fields = request.questions;
    const selections: FieldSelection[] = fields.map((field) =>
      field.kind === 'text' ? { text: '' } : { labels: [], otherSelected: false, otherText: '' },
    );
    const last = fields.length - 1;
    let current = 0;

    const draw = (): void => {
      body.empty();
      const field = fields[current];
      if (field === undefined) return;
      title.setText(fields.length > 1 ? `${field.header} · Question ${current + 1} of ${fields.length}` : field.header);
      body.createEl('p', { text: field.question });
      if (field.kind === 'choice') {
        this.renderChoiceField(body, field, selections[current] as ChoiceSelection, (next, advance) => {
          selections[current] = next;
          if (!advance) {
            draw();
            return;
          }
          if (current === last) submitAnswers();
          else {
            current = Math.min(last, current + 1);
            draw();
          }
        });
      } else {
        this.renderTextField(body, field, selections[current] as { text: string }, (next) => {
          selections[current] = next;
        });
      }

      const actions = body.createDiv('modal-button-container');
      button(actions, { text: 'Skip', onClick: () => void this.resolve({ type: 'skipped' }) });
      if (fields.length > 1 && current > 0) {
        button(actions, { text: 'Previous', onClick: () => { current = Math.max(0, current - 1); draw(); } });
      }
      if (current < last) {
        button(actions, { text: 'Next', cta: true, onClick: () => { current = Math.min(last, current + 1); draw(); } });
      } else {
        button(actions, { text: 'Send answer', cta: true, onClick: () => submitAnswers() });
      }
    };

    const submitAnswers = (): void => {
      const answers = fields
        .map((field, index) => ({ header: field.header, values: resolvedValues(selections[index]) }))
        .filter((answer) => answer.values.length > 0);
      if (answers.length === 0) return;
      void this.resolve({ type: 'answered', answer: { answers } });
    };

    draw();
  }

  private renderChoiceField(
    host: HTMLElement,
    field: UserQuestionChoiceField,
    selection: ChoiceSelection,
    onChange: (next: ChoiceSelection, advance: boolean) => void,
  ): void {
    for (const option of field.options) {
      const checked = selection.labels.includes(option.label);
      this.optionRow(host, checked, option.label, option.description, () => {
        if (field.multiSelect) {
          const has = selection.labels.includes(option.label);
          onChange(
            {
              ...selection,
              labels: has
                ? selection.labels.filter((value) => value !== option.label)
                : [...selection.labels, option.label],
            },
            false,
          );
          return;
        }
        onChange({ ...selection, labels: [option.label], otherSelected: false }, true);
      });
    }
    this.optionRow(host, selection.otherSelected, 'Other', '', () => {
      if (field.multiSelect) {
        onChange({ ...selection, otherSelected: !selection.otherSelected }, false);
        return;
      }
      onChange({ ...selection, labels: [], otherSelected: true }, false);
    });
    if (selection.otherSelected) {
      textInput(host, {
        value: selection.otherText,
        placeholder: 'Type your answer…',
        label: 'Other',
        onChange: (value) => {
          selection.otherText = value.slice(0, 8000);
        },
      });
    }
  }

  private optionRow(host: HTMLElement, checked: boolean, label: string, description: string, onPick: () => void): HTMLElement {
    const row = host.createDiv({ cls: 'setting-item' });
    const info = row.createDiv('setting-item-info');
    info.createDiv({ cls: 'setting-item-name', text: label });
    if (description !== '') info.createDiv({ cls: 'setting-item-description', text: description });
    const control = row.createDiv('setting-item-control');
    const check = control.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-pressed': String(checked), 'aria-label': checked ? `Unselect ${label}` : `Select ${label}` },
    });
    setIcon(check, checked ? 'lucide-check-square' : 'lucide-square');
    row.addEventListener('click', (event) => {
      if (event.target instanceof HTMLElement && event.target.closest('button') !== null) return;
      onPick();
    });
    check.addEventListener('click', onPick);
    return row;
  }

  private renderTextField(
    host: HTMLElement,
    field: UserQuestionTextField,
    selection: { text: string },
    onChange: (next: { text: string }) => void,
  ): void {
    if (!field.multiline) {
      textInput(host, {
        value: selection.text,
        placeholder: 'Type your answer…',
        label: field.question,
        onChange: (value) => onChange({ text: value.slice(0, 8000) }),
      });
      return;
    }
    const area = textarea(host, {
      value: selection.text,
      rows: 6,
      placeholder: 'Type your answer…',
      label: field.question,
      onChange: (value) => onChange({ text: value.slice(0, 8000) }),
    });
    area.inputEl.addClass('vink-question-input');
  }

  private renderCredential(content: HTMLElement, request: CredentialSetupRequest): void {
    const card = content.createDiv('callout');
    card.setAttribute('data-callout', 'warning');
    const head = card.createDiv('callout-title');
    icon(head.createDiv('callout-icon'), 'lucide-help-circle');
    const reconnect = request.mode === 'reconnect';
    head.createDiv({
      cls: 'callout-title-inner',
      text: reconnect ? `Reconnect ${request.connector.name}` : `Connect ${request.connector.name}`,
    });
    const body = card.createDiv('callout-content');
    body.createEl('p', {
      text: request.reason ?? 'To continue, the agent needs access to that account.',
    });
    const actions = body.createDiv('modal-button-container');
    button(actions, { text: 'Not now', onClick: () => void this.resolve({ type: 'cancelled', reason: 'declined' }) });
    button(actions, {
      text: reconnect ? 'Update connection' : 'Connect',
      cta: true,
      onClick: () => {
        const url = request.connector.authorizeUrl;
        if (url !== undefined && url !== '') openExternal(url);
        else openExternal(WEB_APP_URL);
      },
    });
  }

  private applyPrimedText(): void {
    const input = this.composerInput;
    if (input === null) return;
    const primed = this.ctx.store.peekComposer();
    if (primed === null || input.value === primed) return;
    if (input.value.trim() !== '') return;
    input.value = primed;
    this.ctx.store.clearComposer();
    this.growTextarea();
    this.updateHint();
    this.updateSendState();
    input.focus();
  }
}

function resolvedValues(selection: FieldSelection | undefined): string[] {
  if (selection === undefined) return [];
  if ('text' in selection) {
    const text = selection.text.trim();
    return text !== '' ? [text] : [];
  }
  const other = selection.otherSelected && selection.otherText.trim() !== '' ? [selection.otherText.trim()] : [];
  return [...selection.labels, ...other];
}

function greeting(): string {
  const hours = new Date().getHours();
  if (hours < 12) return 'Good morning';
  if (hours < 18) return 'Good afternoon';
  return 'Good evening';
}

function prettyJson(preview: string): string {
  try {
    return JSON.stringify(JSON.parse(preview), null, 2);
  } catch {
    return preview;
  }
}

function linkRow(host: HTMLElement, url: string, label: string): void {
  const actions = host.createDiv('modal-button-container');
  const link = actions.createEl('a', { text: label, href: url, attr: { target: '_blank', rel: 'noopener' } });
  link.addEventListener('click', (event) => {
    event.preventDefault();
    openExternal(url);
  });
}

function sessionMentionPattern(): RegExp {
  return new RegExp(
    `[ \\t]?(?:\\[([^\\]\\n]*)\\]\\(${SESSION_REF_PREFIX}(${SESSION_UUID})\\)|\\b${SESSION_REF_PREFIX}(${SESSION_UUID})\\b)`,
    'g',
  );
}

function cleanSessionTitle(title: string): string {
  return title.replace(/[[\]()\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatSessionMention(mention: SessionMention): string {
  const title = cleanSessionTitle(mention.title);
  const ref = `${SESSION_REF_PREFIX}${mention.id}`;
  return title === '' ? ref : `[${title}](${ref})`;
}

function extractSessionMentions(text: string): { text: string; sessions: SessionMention[] } {
  if (!text.includes(SESSION_REF_PREFIX)) return { text, sessions: [] };
  const sessions: SessionMention[] = [];
  const seen = new Set<string>();
  const stripped = text.replace(
    sessionMentionPattern(),
    (_match, title: string | undefined, linkedId: string | undefined, bareId: string | undefined) => {
      const id = (linkedId ?? bareId ?? '').toLowerCase();
      if (id !== '' && !seen.has(id)) {
        seen.add(id);
        sessions.push({ id, title: cleanSessionTitle(title ?? '') });
      }
      return '';
    },
  );
  if (sessions.length === 0) return { text, sessions: [] };
  return {
    text: stripped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
    sessions,
  };
}

function appendSessionMentions(text: string, sessions: readonly SessionMention[]): string {
  if (sessions.length === 0) return text;
  const refs = sessions.map(formatSessionMention).join(' ');
  const body = text.trimEnd();
  return body === '' ? refs : `${body}\n\n${refs}`;
}

interface PanelItem {
  id: string;
  title: string;
  note?: string;
  icon?: string;
  image?: string;
  checked?: boolean;
  disabled?: boolean;
  trailingText?: string;
  group?: string;
  matches?: SearchMatchPart[];
}

type CloseReason = 'pick' | 'escape' | 'outside' | 'programmatic';

interface PanelOptions {
  title?: string;
  scope?: string;
  emptyText?: string;
  emptyIcon?: string;
  noMatchesText?: string;
  searchPlaceholder?: string;
  search?: boolean;
  align?: 'start' | 'end';
  loading?: boolean;
  footer?: { label: string; icon?: string; onClick: () => void };
  actions?: { label: () => string; onClick: () => void }[];
  onPick: (item: PanelItem) => boolean | void;
  anchors?: readonly HTMLElement[];
  /** Sized to this element's width instead of the popover default (Connectors
   * and Sessions span the prompt input). */
  widthFrom?: HTMLElement;
  /** The popover's bottom floats above this element's top instead of the
   * first anchor's top. Connectors and Sessions pass the composer card, so
   * the popover clears the pills rows and toolbar and opens above the whole
   * prompt input. */
  topFrom?: HTMLElement;
  /** Fixed height: the panel keeps its size regardless of row count and the
   * list scrolls inside, as the web picker's scrollable listbox does. */
  fixedHeight?: boolean;
  onClose?: (reason: CloseReason) => void;
}

function icon(host: HTMLElement, name: string, cls?: string): HTMLElement {
  const el = cls === undefined ? host.createSpan() : host.createSpan(cls);
  setIcon(el, name);
  return el;
}

function iconButton(
  host: HTMLElement,
  name: string,
  label: string,
  onClick: (event: MouseEvent) => void,
): HTMLButtonElement {
  const buttonEl = host.createEl('button', {
    cls: 'clickable-icon',
    attr: { type: 'button', 'aria-label': label },
  });
  setIcon(buttonEl, name);
  buttonEl.addEventListener('click', onClick);
  return buttonEl;
}

interface ButtonOptions {
  text?: string;
  icon?: string;
  tooltip?: string;
  cta?: boolean;
  warning?: boolean;
  disabled?: boolean;
  cls?: string;
  onClick?: (event: MouseEvent) => void;
}

function button(host: HTMLElement, opts: ButtonOptions): ButtonComponent {
  const component = new ButtonComponent(host);
  if (opts.text !== undefined) component.setButtonText(opts.text);
  if (opts.icon !== undefined) component.setIcon(opts.icon);
  if (opts.tooltip !== undefined) component.setTooltip(opts.tooltip);
  if (opts.cta === true) component.setCta();
  if (opts.warning === true) component.buttonEl.addClass('mod-warning');
  if (opts.disabled === true) component.setDisabled(true);
  if (opts.cls !== undefined) component.setClass(opts.cls);
  if (opts.onClick !== undefined) component.onClick(opts.onClick);
  return component;
}

function textButton(
  host: HTMLElement,
  text: string,
  opts: {
    icon?: string;
    cls?: string;
    label?: string;
    chevron?: boolean;
    badge?: boolean;
    onClick?: (event: MouseEvent) => void;
  } = {},
): HTMLButtonElement {
  const classes = opts.cls === undefined ? 'text-icon-button' : `text-icon-button ${opts.cls}`;
  const el = host.createEl('button', {
    cls: classes,
    attr: { type: 'button', 'aria-label': opts.label ?? text },
  });
  if (opts.icon !== undefined) el.append(lucide(opts.icon, 14, 1.7));
  el.createSpan({ cls: 'vink-button-label', text });
  if (opts.badge === true) el.createSpan({ cls: 'vink-count-badge', attr: { hidden: '' } });
  if (opts.chevron === true) {
    const chevron = el.createSpan({ cls: 'vink-chip-chevron' });
    chevron.replaceChildren(lucide('chevron-down', 12, 1.8));
  }
  if (opts.onClick !== undefined) el.addEventListener('click', opts.onClick);
  return el;
}

function truncateText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/** The pipeline's status in the words a scannable pill takes. */
function knowledgeStatusLabel(status: string): string {
  if (status === 'ready') return 'indexed';
  if (status === 'failed') return 'failed';
  if (status === 'ingesting') return 'indexing';
  return 'uploading';
}

/** The matching glyph: the loader for the work in flight, the check for the
 *  ready, the alert for the failed. */
function knowledgeStatusIcon(status: string): string {
  if (status === 'ready') return 'lucide-check';
  if (status === 'failed') return 'lucide-alert-circle';
  return 'lucide-loader';
}

function pill(
  host: HTMLElement,
  text: string,
  opts: { icon?: string; image?: string; title?: string; onRemove?: () => void; onClick?: () => void; cls?: string } = {},
): HTMLElement {
  const classes = opts.cls === undefined
    ? 'vink-context-pill multi-select-pill'
    : `vink-context-pill multi-select-pill ${opts.cls}`;
  const el = host.createDiv({ cls: classes });
  const label = truncateText(text, PILL_LABEL_CHARACTERS);
  if (opts.title !== undefined) el.setAttribute('title', opts.title);
  else if (label !== text) el.setAttribute('title', text);
  if (opts.image !== undefined) {
    const logo = el.createEl('img', { cls: 'vink-pill-logo', attr: { src: opts.image, alt: '' } });
    logo.addEventListener('error', () => {
      logo.remove();
      el.prepend(icon(el, 'lucide-globe'));
    });
  } else if (opts.icon !== undefined) {
    icon(el, opts.icon);
  }
  el.createSpan({ cls: 'multi-select-pill-content', text: label });
  if (opts.onClick !== undefined) {
    el.addClass('is-clickable');
    el.addEventListener('click', () => opts.onClick?.());
  }
  if (opts.onRemove !== undefined) {
    el.addClass('is-removable');
    const remove = el.createEl('button', {
      cls: 'clickable-icon multi-select-pill-remove-button',
      attr: { type: 'button', 'aria-label': `Remove ${text}` },
    });
    setIcon(remove, 'lucide-x');
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      opts.onRemove?.();
    });
  }
  return el;
}

function textInput(
  host: HTMLElement,
  opts: { value?: string; placeholder?: string; label?: string; onChange?: (value: string) => void } = {},
): TextComponent {
  const component = new TextComponent(host);
  if (opts.value !== undefined) component.setValue(opts.value);
  if (opts.placeholder !== undefined) component.setPlaceholder(opts.placeholder);
  if (opts.label !== undefined) component.inputEl.setAttribute('aria-label', opts.label);
  if (opts.onChange !== undefined) component.onChange(opts.onChange);
  return component;
}

function textarea(
  host: HTMLElement,
  opts: { value?: string; placeholder?: string; label?: string; rows?: number; onChange?: (value: string) => void } = {},
): TextAreaComponent {
  const component = new TextAreaComponent(host);
  component.inputEl.rows = opts.rows ?? 1;
  if (opts.value !== undefined) component.setValue(opts.value);
  if (opts.placeholder !== undefined) component.setPlaceholder(opts.placeholder);
  if (opts.label !== undefined) component.inputEl.setAttribute('aria-label', opts.label);
  if (opts.onChange !== undefined) component.onChange(opts.onChange);
  return component;
}

function emptyState(host: HTMLElement, title: string, body?: string): HTMLElement {
  const wrap = host.createDiv('empty-state');
  const box = wrap.createDiv('empty-state-container');
  box.createDiv({ cls: 'empty-state-title', text: title });
  if (body !== undefined) box.createEl('p', { text: body });
  return wrap;
}

function renderHighlighted(el: HTMLElement, text: string, matches: SearchMatchPart[] | undefined): void {
  if (matches === undefined || matches.length === 0) {
    el.setText(text);
    return;
  }
  let at = 0;
  for (const [from, to] of matches) {
    if (from > at) el.appendChild(document.createTextNode(text.slice(at, from)));
    el.createSpan({ cls: 'suggestion-highlight', text: text.slice(from, to) });
    at = to;
  }
  if (at < text.length) el.appendChild(document.createTextNode(text.slice(at)));
}

/** Marks the row that loads the next page of a space's sessions, as the
 * sidebar's "Show more" does. Rows carry the space id after the prefix. */
const SESSION_LOAD_MORE_PREFIX = 'session-load-more:';

class SuggestionPanel {
  private readonly el: HTMLElement;
  private readonly headerEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly scopeEl: HTMLElement;
  private readonly searchWrap: HTMLElement;
  private readonly search: SearchComponent;
  private readonly listEl: HTMLElement;
  private readonly actionsEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private readonly footerButton: HTMLButtonElement;
  private allItems: PanelItem[] = [];
  private items: PanelItem[] = [];
  private index = 0;
  private query = '';
  private opts: PanelOptions | null = null;
  private rowEls: HTMLElement[] = [];
  private readonly keyHandler = (event: KeyboardEvent): void => {
    this.handleKey(event);
  };
  private readonly outsideHandler = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (this.el.contains(target)) return;
    if (this.opts?.anchors?.some((anchor) => anchor.contains(target)) === true) return;
    this.close('outside');
  };

  constructor(private readonly host: HTMLElement) {
    this.el = host.createDiv('vink-popover suggestion-container');
    this.el.setAttribute('role', 'listbox');
    this.headerEl = this.el.createDiv('vink-popover-header');
    this.titleEl = this.headerEl.createDiv('vink-popover-title');
    this.scopeEl = this.headerEl.createDiv('vink-popover-scope');
    this.searchWrap = this.el.createDiv('vink-popover-search');
    this.search = new SearchComponent(this.searchWrap);
    this.search.setPlaceholder('Search…');
    this.search.onChange((value) => {
      if (this.opts === null) return;
      this.query = value;
      this.applyFilter(false);
    });
    this.listEl = this.el.createDiv('vink-popover-list');
    this.actionsEl = this.el.createDiv('vink-popover-actions');
    this.actionsEl.toggleAttribute('hidden', true);
    this.footerEl = this.el.createDiv('vink-popover-footer');
    this.footerButton = this.footerEl.createEl('button', {
      cls: 'text-icon-button',
      attr: { type: 'button' },
    });
    this.footerButton.addEventListener('click', () => {
      const footer = this.opts?.footer;
      if (footer === undefined) return;
      this.close('pick');
      footer.onClick();
    });
  }

  get isOpen(): boolean {
    return this.el.classList.contains('is-open');
  }

  open(items: PanelItem[], opts: PanelOptions): void {
    this.opts = opts;
    this.allItems = items.map((item) => ({ ...item }));
    this.query = '';
    this.search.setValue('');
    this.search.setPlaceholder(opts.searchPlaceholder ?? 'Search…');
    this.searchWrap.toggleAttribute('hidden', opts.search === false);
    const hasHeader = opts.title !== undefined || opts.scope !== undefined;
    this.headerEl.toggleAttribute('hidden', !hasHeader);
    this.titleEl.setText(opts.title ?? '');
    this.titleEl.toggleAttribute('hidden', opts.title === undefined);
    this.scopeEl.setText(opts.scope ?? '');
    this.scopeEl.toggleAttribute('hidden', opts.scope === undefined);
    this.footerEl.toggleAttribute('hidden', opts.footer === undefined);
    this.footerButton.empty();
    if (opts.footer !== undefined) {
      if (opts.footer.icon !== undefined) {
        const name = opts.footer.icon.replace(/^lucide-/, '');
        if (hasLucide(name)) this.footerButton.replaceChildren(lucide(name, 14, 1.7));
        else icon(this.footerButton, opts.footer.icon);
      }
      this.footerButton.createSpan({ cls: 'vink-button-label', text: opts.footer.label });
      this.footerButton.setAttribute('aria-label', opts.footer.label);
    }
    this.renderActions();
    this.positionPanel(opts);
    this.el.toggleClass('vink-popover--fixed', opts.fixedHeight === true);
    this.el.addClass('is-open');
    this.applyFilter(true);
    document.addEventListener('keydown', this.keyHandler, true);
    document.addEventListener('pointerdown', this.outsideHandler, true);
    if (opts.search !== false) window.requestAnimationFrame(() => this.search.inputEl.focus());
  }

  setItems(items: PanelItem[]): void {
    const selected = this.items[this.index]?.id;
    this.allItems = items.map((item) => ({ ...item }));
    this.renderActions();
    this.applyFilter(false, selected);
  }

  /** Action rows (Attach all / Detach all agents) sit between the list and the footer,
   * as the web picker does. Their labels are functions: they re-read the
   * live selection each render. */
  /** The popover floats above the trigger that was clicked (the web renders
   * side="top" sideOffset=8): ModelPicker anchors its left edge to the
   * trigger; Agents/Instructions, sitting right, anchor their right edge.
   * Vertically it floats above `topFrom` when set, so Connectors and Sessions
   * clear the whole composer card, pills rows and toolbar included. */
  private positionPanel(opts: PanelOptions): void {
    const anchor = opts.anchors?.[0];
    if (anchor === undefined) return;
    const hostRect = this.host.getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    const aboveRect = (opts.topFrom ?? anchor).getBoundingClientRect();
    this.el.style.bottom = `${hostRect.bottom - aboveRect.top + 8}px`;
    const end = opts.align === 'end';
    this.el.style.left = end ? 'auto' : `${rect.left - hostRect.left}px`;
    this.el.style.right = end ? `${hostRect.right - rect.right}px` : 'auto';
    this.el.style.width = opts.widthFrom === undefined ? '' : `${opts.widthFrom.getBoundingClientRect().width}px`;
  }

  private renderActions(): void {
    const actions = this.opts?.actions ?? [];
    this.actionsEl.toggleAttribute('hidden', actions.length === 0);
    this.actionsEl.empty();
    for (const action of actions) {
      const btn = this.actionsEl.createEl('button', {
        cls: 'text-icon-button',
        attr: { type: 'button' },
      });
      btn.setText(action.label());
      btn.addEventListener('click', () => action.onClick());
    }
  }

  setEmptyText(text: string): void {
    if (this.opts === null) return;
    this.opts = { ...this.opts, emptyText: text };
    if (this.items.length === 0) this.draw();
  }

  close(reason: CloseReason = 'programmatic'): void {
    const opts = this.opts;
    this.el.removeClass('is-open');
    this.allItems = [];
    this.items = [];
    this.rowEls = [];
    this.opts = null;
    document.removeEventListener('keydown', this.keyHandler, true);
    document.removeEventListener('pointerdown', this.outsideHandler, true);
    opts?.onClose?.(reason);
  }

  handleKey(event: KeyboardEvent): boolean {
    if (!this.isOpen) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close('escape');
      return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (this.items.length === 0) return true;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      this.selectIndex((this.index + delta + this.items.length) % this.items.length, true);
      return true;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      const item = this.items[this.index];
      if (item !== undefined && item.disabled !== true) this.pick(item);
      return true;
    }
    return false;
  }

  private pick(item: PanelItem): void {
    const keepOpen = this.opts?.onPick(item) === false;
    if (!keepOpen) this.close('pick');
  }

  private applyFilter(resetIndex: boolean, preferredId?: string): void {
    const query = this.query.trim();
    if (query === '') {
      this.items = this.allItems.map((item) => ({ ...item, matches: undefined }));
    } else {
      const fuzzy = prepareFuzzySearch(query);
      const scored: { item: PanelItem; score: number }[] = [];
      for (const item of this.allItems) {
        const titleMatch = fuzzy(item.title);
        const noteMatch = titleMatch === null && item.note !== undefined ? fuzzy(item.note) : null;
        const result = titleMatch ?? noteMatch;
        if (result === null) continue;
        scored.push({
          item: { ...item, matches: titleMatch?.matches ?? [] },
          score: result.score,
        });
      }
      scored.sort((left, right) => right.score - left.score);
      this.items = scored.map((entry) => entry.item);
    }
    const preferred = preferredId ?? (resetIndex ? undefined : this.items[this.index]?.id);
    let at = preferred !== undefined ? this.items.findIndex((item) => item.id === preferred) : -1;
    if (at === -1 && resetIndex) at = this.items.findIndex((item) => item.checked === true);
    this.index = at === -1 ? 0 : at;
    this.draw();
  }

  /** The web pickers spin while the catalog loads; the spinner replaces the
   * list, same as the `min-h-24` trio in AgentPicker. */
  setLoading(loading: boolean): void {
    if (this.opts === null) return;
    if (this.opts.loading === loading) return;
    this.opts = { ...this.opts, loading };
    this.draw();
  }

  private draw(): void {
    this.listEl.empty();
    this.rowEls = [];
    if (this.opts?.loading === true) {
      const box = this.listEl.createDiv('suggestion-loading');
      const spin = box.createSpan('vink-spin');
      spin.replaceChildren(lucide('loader-circle', 16, 1.7));
      return;
    }
    if (this.items.length === 0) {
      const text = this.allItems.length === 0
        ? this.opts?.emptyText ?? 'Nothing here yet.'
        : this.opts?.noMatchesText ?? 'No matches.';
      const empty = this.listEl.createDiv('suggestion-empty');
      const icon = this.allItems.length === 0 ? this.opts?.emptyIcon : undefined;
      if (icon !== undefined) {
        const name = icon.replace(/^lucide-/, '');
        if (hasLucide(name)) {
          const box = empty.createSpan('suggestion-empty-icon');
          box.replaceChildren(lucide(name, 16, 1.7));
        }
      }
      empty.createDiv({ text });
      return;
    }
    this.items.forEach((item, at) => {
      if (item.group !== undefined && (at === 0 || this.items[at - 1]?.group !== item.group)) {
        this.listEl.createDiv({ cls: 'vink-popover-section-title', text: item.group });
      }
      const row = this.listEl.createDiv({
        cls: `suggestion-item${item.disabled === true ? ' is-disabled' : ''}`,
      });
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      if (item.image !== undefined) {
        const logo = row.createEl('img', {
          cls: 'suggestion-icon vink-pick-logo',
          attr: { src: item.image, alt: '' },
        });
        logo.addEventListener('error', () => {
          logo.remove();
          row.prepend(icon(row, item.icon ?? 'lucide-globe', 'suggestion-icon'));
        });
      } else if (item.icon !== undefined) {
        icon(row, item.icon, 'suggestion-icon');
      }
      const content = row.createDiv('suggestion-content');
      const title = content.createDiv('suggestion-title');
      renderHighlighted(title, item.title, item.matches);
      if (item.note !== undefined) content.createDiv({ cls: 'suggestion-note', text: item.note });
      if (item.checked === true) {
        const flair = row.createSpan('suggestion-flair');
        flair.replaceChildren(lucide('check', 14, 2));
        if (item.trailingText !== undefined) flair.createSpan({ text: item.trailingText });
      }
      row.addEventListener('mousemove', () => this.selectIndex(at, false));
      row.addEventListener('click', () => {
        if (item.disabled !== true) this.pick(item);
      });
      this.rowEls.push(row);
    });
    this.selectIndex(this.index, false);
  }

  private selectIndex(index: number, scroll: boolean): void {
    if (this.items.length === 0) {
      this.index = 0;
      return;
    }
    const next = Math.max(0, Math.min(index, this.items.length - 1));
    const previous = this.rowEls[this.index];
    if (previous !== undefined && this.index !== next) {
      previous.removeClass('is-selected');
      previous.setAttribute('aria-selected', 'false');
    }
    this.index = next;
    const current = this.rowEls[next];
    if (current === undefined) return;
    current.addClass('is-selected');
    current.setAttribute('aria-selected', 'true');
    if (scroll) current.scrollIntoView({ block: 'nearest' });
  }
}
