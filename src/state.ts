import { ApiError } from './http';
import { attachmentsCeilingMessage, MAX_ATTACHMENTS_PER_MESSAGE } from './attachments';
import { KNOWLEDGE_MAX_BIND_DOCUMENTS, knowledgeContentType, knowledgeFileRefusal, isAsciiName, type KnowledgeFileRefusal } from './knowledge-files';
import { POLL_INTERVAL_MS, POLL_MAX_ATTEMPTS } from './knowledge-sync';
import { openRunEventStream } from './run-events';
import { type KnowledgeDocument } from './knowledge';
import { type EventFrame, type StreamEndReason } from './sse';
import { DebugLog } from './debug-log';
import type { VinkiusClient } from './client';
import { TERMINAL_RUN_EVENTS, projectRunEvents, runState, type Projection, type RunScreenState } from './projection';
import { RUN_RENDER_FLUSH_MS, SIDEBAR_PAGE_SIZE } from './config';
import { contextMeterStatus, type ContextMeterModel, type ContextMeterStatus } from './context-meter';
import { describeError } from './format';
import { findPreset } from './byok-presets';
import { DEFAULT_TITLE_MARKERS } from './space-colors';
import type {
  RunRecord,
  WorkspaceSnapshot,
  WorkspaceMessage,
  SessionIndex,
  WorkspaceAttachment,
  RunUiEvent,
  WorkspaceSpaceSummary,
  WorkspaceSpaceSession,
  ChatSearchHit,
  ModelsSnapshot,
  ModelsRef,
  AgentSummary,
  InstructionSummary,
  AttachmentRow,
  ConnectorSummary,
  MentionedConnector,
  WorkspaceSession,
} from './types';

export interface SpaceTreeNode {
  space: WorkspaceSpaceSummary;
  sessions: WorkspaceSpaceSession[];
  page: number;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

export interface TreeView {
  status: 'idle' | 'loading' | 'ready' | 'error';
  spaces: WorkspaceSpaceSummary[];
  /** First page has landed at least once: an empty tree that was confirmed
   *  by the server is a fact, not an unfinished load — never re-fired. */
  spacesLoaded: boolean;
  spacesLoading: boolean;
  spacesError: string | null;
  spacesHasMore: boolean;
  pinned: WorkspaceSpaceSession[];
  /** The pinned list has not settled yet: the tree's first paint waits for it
   * because the pinned section sits above the spaces. */
  pinnedPending: boolean;
  pinnedError: string | null;
  nodes: Record<string, SpaceTreeNode>;
}

export interface RunWatch {
  runId: string;
  chatId: string;
  events: RunUiEvent[];
  lastSequence: number;
  projection: Projection;
  status: RunScreenState;
  terminal: boolean;
  terminalEvent: string | null;
  settled: boolean;
  /** The engine's own liveness signal: the model has gone silent past its
   *  deliberation heartbeat, and the trace shows the waiting phrase instead
   *  of "working for". Live-only, as the cloud keeps it on its draft, and
   *  any event that carries real progress clears it. */
  deliberationAwaiting: { decisionId: string; phase: string; sinceMs: number } | null;
}

export type StoreEvent = 'changed' | 'finalized' | 'signed-out';

export type FinalizeHandler = (watch: RunWatch, run: RunRecord) => Promise<void>;

export interface RunTimeline {
  projection: Projection;
  outcome: 'completed' | 'failed' | 'stopped';
}

const VINKIUS_MODEL_REF: ModelsRef = { providerId: 'vinkius', modelId: 'default' };

/** The events that say the model is moving again, and clear the
 *  deliberation-awaiting flag (the cloud's own clear list): a token, a
 *  thought, a narration, a new iteration or a new call. */
const PROGRESS_EVENTS: ReadonlySet<string> = new Set([
  'text-delta',
  'reasoning-started',
  'reasoning-delta',
  'narration',
  'iteration-started',
  'capability-started',
]);

export interface PickerModel {
  providerId: string;
  id: string;
  name: string;
  /** True on Free plans for own-model rows: listed, not choosable (the engine refuses). */
  locked: boolean;
}

const MAX_ATTACHED_AGENTS = 200;
const MAX_SELECTED_INSTRUCTIONS = 8;

/** The default (untitled) names a fresh session can carry. Mirrors the
 *  agents runtime's first-prompt titling condition (and the web app's
 *  marker set): only a session on a default name has its title rewritten by
 *  the first prompt, and only then does the refinement flow apply. */
function isDefaultChatTitle(title: string | null): boolean {
  return title !== null && DEFAULT_TITLE_MARKERS.has(title.trim().toLowerCase());
}

function toggleSelection(current: string[], id: string, cap: number): string[] | null {
  if (current.includes(id)) return current.filter((candidate) => candidate !== id);
  if (current.length >= cap) return null;
  return [...current, id];
}

export class VinkiusStore {
  private snapshot: WorkspaceSnapshot | null = null;
  private activeChatId: string | null = null;
  private messages: WorkspaceMessage[] = [];
  private liveRun: RunWatch | null = null;
  private refusal: ApiError | null = null;
  private error: string | null = null;
  private pendingChatId: string | null = null;
  private readonly listeners = new Set<(event: StoreEvent) => void>();
  private streamDispose: (() => void) | null = null;
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private onFinalize: FinalizeHandler | null = null;
  private onUserTurn: ((text: string) => Promise<void>) | null = null;
  private pendingComposer: string | null = null;
  private treeSpaces: WorkspaceSpaceSummary[] = [];
  private treeSpacesPage = 0;
  private treeSpacesLoading = false;
  private treeSpacesError: string | null = null;
  private treeSpacesTotal = 0;
  /** Space list settled at least once, even if the answer is empty. */
  private treeSpacesLoaded = false;
  private treePinned: WorkspaceSpaceSession[] = [];
  private treePinnedLoading = false;
  private treePinnedKnown = false;
  private treePinnedError: string | null = null;
  private spaceNodes: Record<string, SpaceTreeNode> = {};
  private readonly spaceLoads = new Map<string, Promise<void>>();
  private sidebarSections: Record<string, boolean> = {};
  onSectionsChanged: ((sections: Record<string, boolean>) => void) | null = null;
  private readonly timelineLoads = new Map<string, Promise<RunTimeline | null>>();
  private readonly timelineResults = new Map<string, RunTimeline | null>();
  private pendingAttachments: WorkspaceAttachment[] = [];
  /** The session's knowledge attachments: uploaded to the pipeline, bound to
   *  the chat when the message sends (the engine reads them from the bind). */
  private pendingKnowledge: WorkspaceAttachment[] = [];
  /** The uploaded bytes, alive for a retry of a failed upload. */
  private readonly knowledgeBytes = new Map<string, Uint8Array>();
  /** Which space each attachment uploaded into: the bind only rides a
   *  document whose space still matches the session (send fences it). */
  private readonly knowledgeSpaces = new Map<string, string>();
  private readonly knowledgePolls = new Map<string, { timer: ReturnType<typeof setTimeout>; attempts: number }>();
  /** True once the plugin is unloading: late polls and timers must not write
   *  into the store anymore. */
  private disposed = false;
  private models: ModelsSnapshot | null = null;
  private modelSelection: ModelsRef | null = null;
  private plan: string | null = null;
  private agents: AgentSummary[] = [];
  private instructions: InstructionSummary[] = [];
  private attachmentsLoading = false;
  private modelsLoading = false;
  private selectedAgentIds: string[] = [];
  private selectedInstructionIds: string[] = [];
  private connectors: ConnectorSummary[] = [];
  private connectorsLoading = false;
  private connectorsError: string | null = null;
  private selectedConnectors: MentionedConnector[] = [];

  constructor(private readonly client: VinkiusClient, private readonly debug: DebugLog = new DebugLog()) {}

  setFinalizeHandler(handler: FinalizeHandler | null): void {
    this.onFinalize = handler;
  }

  setUserTurnHandler(handler: ((text: string) => Promise<void>) | null): void {
    this.onUserTurn = handler;
  }

  subscribe(listener: (event: StoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: StoreEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private recordFailure(error: unknown): void {
    this.error = describeError(error);
    this.emit('changed');
    if (isAuthFailure(error)) this.emit('signed-out');
  }

  getSnapshot(): WorkspaceSnapshot | null {
    return this.snapshot;
  }

  getSessions(): SessionIndex[] {
    if (this.snapshot === null) return [];
    const project = this.snapshot.projects.find((item) => item.id === this.snapshot?.activeProjectId);
    if (project === undefined) return [];
    return project.chats
      .map((chat) => ({
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        pinned: chat.pinned,
        parentChatId: chat.parentChatId ?? null,
      }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }

  getActiveChatId(): string | null {
    return this.activeChatId;
  }

  getPendingChatId(): string | null {
    return this.pendingChatId;
  }

  getMessages(): WorkspaceMessage[] {
    return this.messages;
  }

  getLiveRun(): RunWatch | null {
    return this.liveRun;
  }

  getRefusal(): ApiError | null {
    return this.refusal;
  }

  getError(): string | null {
    return this.error;
  }

  /** Precedence mirrors the Vinkius app: chat pin, then the workspace active model,
   *  then the Vinkius default. */
  getEffectiveModelRef(): ModelsRef | null {
    if (this.modelSelection !== null && this.isKnownModel(this.modelSelection)) return this.modelSelection;
    const models = this.models;
    if (models !== null && models.activeModel !== null) return models.activeModel;
    if (models !== null && models.vinkiusModel !== null && models.vinkiusModel.available) return VINKIUS_MODEL_REF;
    return null;
  }

  private isKnownModel(ref: ModelsRef): boolean {
    if (ref.providerId === VINKIUS_MODEL_REF.providerId && ref.modelId === VINKIUS_MODEL_REF.modelId) return true;
    const models = this.models;
    if (models === null) return true;
    return models.configuredModels.some(
      (entry) => entry.providerId === ref.providerId && entry.id === ref.modelId,
    );
  }

  getModelLabel(): string | null {
    const effective = this.getEffectiveModelRef();
    if (effective === null) return null;
    const name = this.modelName(this.models, effective);
    if (name !== null) return name;
    const vinkius = this.models?.vinkiusModel ?? null;
    if (vinkius !== null) return vinkius.name;
    return `${effective.providerId}/${effective.modelId}`;
  }

  private modelName(models: ModelsSnapshot | null, ref: ModelsRef | null): string | null {
    if (models === null || ref === null) return null;
    const configured = models.configuredModels.find(
      (entry) => entry.providerId === ref.providerId && entry.id === ref.modelId,
    );
    return configured?.name ?? null;
  }

  /** Whether the active organization is on the Free plan. A null plan (the
   *  read failed) is not Free: the control plane stays the authority and sends
   *  the run to a paid-plan refusal rather than blocking the client here. */
  isFreePlan(): boolean {
    return this.plan !== null && this.plan === 'free';
  }

  /** Locks own models on Free, as the Vinkius app picker does; the engine
   *  refuses the run either way, so the row is listed, not choosable. */
  isLockedForPlan(): boolean {
    return this.isFreePlan();
  }

  getModelGroups(): { label: string; logo: string | null; models: PickerModel[] }[] {
    const models = this.models;
    if (models === null) return [];
    const locked = this.isLockedForPlan();
    const groups: { label: string; logo: string | null; models: PickerModel[] }[] = [];
    const vinkius = models.vinkiusModel;
    if (vinkius !== null && vinkius.available) {
      groups.push({
        label: vinkius.name,
        logo: null,
        models: [{ providerId: vinkius.providerId, id: vinkius.modelId, name: vinkius.name, locked: false }],
      });
    }
    const byProvider = new Map<string, { label: string; logo: string | null; models: PickerModel[] }>();
    const unknown: PickerModel[] = [];
    for (const entry of models.configuredModels) {
      if (!entry.enabled) continue;
      const provider = models.providers.find((item) => item.id === entry.providerId);
      if (provider === undefined) {
        unknown.push({ providerId: entry.providerId, id: entry.id, name: entry.name, locked });
        continue;
      }
      const preset = findPreset(provider.kind);
      const bucket = byProvider.get(provider.id) ?? {
        label: provider.name,
        logo: preset?.logoUrl ?? null,
        models: [],
      };
      bucket.models.push({ providerId: entry.providerId, id: entry.id, name: entry.name, locked });
      byProvider.set(provider.id, bucket);
    }
    for (const provider of models.providers) {
      const bucket = byProvider.get(provider.id);
      if (bucket !== undefined) groups.push(bucket);
    }
    if (unknown.length > 0) groups.push({ label: 'Unknown provider', logo: null, models: unknown });
    return groups;
  }

  selectModel(ref: ModelsRef | null): void {
    this.modelSelection = ref;
    this.emit('changed');
  }

  getAgentRows(): AttachmentRow[] {
    return this.agents.map((agent) => ({ id: agent.id, label: agent.name }));
  }

  getInstructionRows(): AttachmentRow[] {
    return this.instructions.map((instruction) => ({ id: instruction.id, label: instruction.title }));
  }

  isAgentSelected(id: string): boolean {
    return this.selectedAgentIds.includes(id);
  }

  isInstructionSelected(id: string): boolean {
    return this.selectedInstructionIds.includes(id);
  }

  getSelectedAgentIds(): string[] {
    return [...this.selectedAgentIds];
  }

  getSelectedInstructionIds(): string[] {
    return [...this.selectedInstructionIds];
  }

  toggleAgent(id: string): void {
    const next = toggleSelection(this.selectedAgentIds, id, MAX_ATTACHED_AGENTS);
    if (next === null) return;
    this.selectedAgentIds = next;
    this.emit('changed');
  }

  toggleInstruction(id: string): void {
    const next = toggleSelection(this.selectedInstructionIds, id, MAX_SELECTED_INSTRUCTIONS);
    if (next === null) return;
    this.selectedInstructionIds = next;
    this.emit('changed');
  }

  getAttachmentsLoading(): boolean {
    return this.attachmentsLoading;
  }

  getModelsLoading(): boolean {
    return this.modelsLoading;
  }

  async refreshAttachments(): Promise<void> {
    if (this.attachmentsLoading) return;
    this.attachmentsLoading = true;
    this.emit('changed');
    try {
      const agents = await this.client.agentsList();
      this.agents = agents;
      const live = new Set(agents.map((agent) => agent.id));
      this.selectedAgentIds = this.selectedAgentIds.filter((id) => live.has(id));
    } catch (error) {
      this.debug.log('agents list failed', describeError(error));
    }
    try {
      const instructions = await this.client.instructionsList();
      this.instructions = instructions;
      const live = new Set(instructions.map((instruction) => instruction.id));
      this.selectedInstructionIds = this.selectedInstructionIds.filter((id) => live.has(id));
    } catch (error) {
      this.debug.log('instructions list failed', describeError(error));
    }
    this.attachmentsLoading = false;
    this.debug.log('attach catalogs', `${this.agents.length} agents, ${this.instructions.length} instructions`);
    this.emit('changed');
  }

  getConnectors(): ConnectorSummary[] {
    return [...this.connectors];
  }

  getConnectorsLoading(): boolean {
    return this.connectorsLoading;
  }

  getConnectorsError(): string | null {
    return this.connectorsError;
  }

  async refreshConnectors(search?: string): Promise<void> {
    if (this.connectorsLoading) return;
    this.connectorsLoading = true;
    this.connectorsError = null;
    this.emit('changed');
    try {
      this.connectors = await this.client.connectorsInstalled(search);
      if (this.connectors.length > 0) {
        const live = new Set(this.connectors.map((connector) => connector.slug.toLowerCase()));
        this.selectedConnectors = this.selectedConnectors.filter((connector) => live.has(connector.slug.toLowerCase()));
      }
    } catch (error) {
      this.connectorsError = describeError(error);
      this.debug.log('connectors list failed', this.connectorsError);
    } finally {
      this.connectorsLoading = false;
      this.emit('changed');
    }
  }

  getSelectedConnectors(): MentionedConnector[] {
    return [...this.selectedConnectors];
  }

  isConnectorSelected(slug: string): boolean {
    const key = slug.toLowerCase();
    return this.selectedConnectors.some((connector) => connector.slug.toLowerCase() === key);
  }

  toggleConnector(connector: ConnectorSummary): void {
    const key = connector.slug.toLowerCase();
    const existing = this.selectedConnectors.some((candidate) => candidate.slug.toLowerCase() === key);
    if (existing) {
      this.selectedConnectors = this.selectedConnectors.filter((candidate) => candidate.slug.toLowerCase() !== key);
    } else {
      this.selectedConnectors = [
        ...this.selectedConnectors,
        {
          slug: connector.slug,
          title: connector.title,
          ...(connector.serverId !== undefined ? { serverId: connector.serverId } : {}),
          ...(connector.faviconUrl !== null ? { googleFaviconUrl: connector.faviconUrl } : {}),
        },
      ];
    }
    this.emit('changed');
  }

  /** The context card's reading, from the same inputs the cloud's meter folds:
   *  the live frame while a run responds, the latest measured prompt after. */
  getContextMeter(): ContextMeterStatus {
    const activeModel = this.getEffectiveModelRef();
    const live = this.liveRun !== null && !this.liveRun.terminal ? this.liveRun.projection : null;
    return contextMeterStatus({
      hasModel: activeModel !== null,
      descriptor: this.contextDescriptor(activeModel),
      isResponding: live !== null,
      live: live === null
        ? null
        : {
            inputTokens: live.contextInputTokens,
            cacheReadTokens: live.contextCacheReadTokens,
            ...(live.promptComposition !== undefined
              ? { composition: live.promptComposition }
              : {}),
          },
      messages: this.messages,
    });
  }

  /** The active model's window and prompt price. The Vinkius default model is
   *  a first-class choice in this client, so it keeps its own fallback: the
   *  configured entry wins, the vinkius record answers next. */
  private contextDescriptor(ref: ModelsRef | null): ContextMeterModel | null {
    if (ref === null || this.models === null) return null;
    const entry = this.models.configuredModels.find(
      (model) => model.providerId === ref.providerId && model.id === ref.modelId,
    );
    if (entry !== undefined) {
      return {
        contextWindowTokens: entry.contextWindowTokens ?? null,
        inputCostPerMillion: entry.inputCostPerMillion ?? null,
      };
    }
    const vinkius = this.models.vinkiusModel;
    if (
      vinkius !== null
      && vinkius.providerId === ref.providerId
      && vinkius.modelId === ref.modelId
    ) {
      return { contextWindowTokens: vinkius.contextWindowTokens ?? null, inputCostPerMillion: null };
    }
    return null;
  }

  async refresh(): Promise<void> {
    this.refusal = null;
    this.error = null;
    this.pendingChatId = null;
    try {
      const snapshot = await this.client.snapshot();
      this.snapshot = snapshot;
      if (this.activeChatId === null) this.activeChatId = snapshot.activeChatId;
      await this.loadMessages();
      this.emit('changed');
    } catch (error) {
      this.debug.log('refresh failed', describeError(error));
      this.recordFailure(error);
    }
    if (this.treeSpaces.length === 0 && !this.treeSpacesLoading && !this.treeSpacesLoaded) {
      void this.loadSpaces(false);
      void this.loadPinned();
    }
    await this.refreshModels();
    await this.refreshAttachments();
  }

  async refreshModels(): Promise<void> {
    // Every open fetches fresh, mirroring the web ModelPicker hydrate(true).
    this.modelsLoading = true;
    this.emit('changed');
    try {
      this.models = await this.client.modelsSnapshot();
      const active = this.models.activeModel;
      this.debug.log('models snapshot', `${this.models.configuredModels.length} configured, active=${active === null ? 'none' : `${active.providerId}/${active.modelId}`}`);
      this.plan = await this.client.usagePlan();
    } catch (error) {
      this.debug.log('models snapshot failed', describeError(error));
      this.models = null;
    }
    this.modelsLoading = false;
    this.emit('changed');
    await this.refreshPin();
  }

  async openSession(chatId: string): Promise<void> {
    this.error = null;
    this.refusal = null;
    if (chatId !== this.activeChatId) {
      this.selectedConnectors = [];
      this.clearKnowledge();
    }
    this.pendingChatId = chatId;
    this.emit('changed');
    try {
      const structure = await this.client.selectChat(chatId);
      this.activeChatId = chatId;
      this.pendingChatId = null;
      this.snapshot = {
        ...(this.snapshot ?? emptyStructure()),
        activeProjectId: structure.activeProjectId,
        activeChatId: chatId,
      };
      await this.loadMessages();
      this.emit('changed');
    } catch (error) {
      this.pendingChatId = null;
      this.recordFailure(error);
    }
    await this.refreshPin();
  }

  private async refreshPin(): Promise<void> {
    if (this.activeChatId === null) {
      this.modelSelection = null;
      this.emit('changed');
      return;
    }
    try {
      this.modelSelection = await this.client.modelPrefs(this.activeChatId);
      this.debug.log('model pin', this.modelSelection === null ? 'none' : `${this.modelSelection.providerId}/${this.modelSelection.modelId}`);
    } catch (error) {
      this.debug.log('model pin failed', describeError(error));
      this.modelSelection = null;
    }
    this.emit('changed');
  }

  async createSession(title?: string): Promise<void> {
    this.refusal = null;
    this.error = null;
    this.pendingChatId = null;
    if (this.snapshot === null) {
      this.error = 'Open a workspace first.';
      this.emit('changed');
      return;
    }
    try {
      const snapshot = await this.client.createSession(this.snapshot.activeProjectId, title);
      this.snapshot = snapshot;
      this.activeChatId = snapshot.activeChatId;
      this.selectedConnectors = [];
      this.clearKnowledge();
      await this.loadMessages();
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
    await this.refreshPin();
  }

  async renameSession(chatId: string, title: string): Promise<void> {
    this.error = null;
    try {
      const chat = await this.client.renameChat(chatId, title);
      this.applyRenamedChat(chat);
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
  }

  /** Lands a renamed session into both worlds the sidebar reads: the snapshot
   *  (chat list) and the tree nodes (space folders). One write path for
   *  manual and refined renames alike. */
  private applyRenamedChat(chat: WorkspaceSession): void {
    if (this.snapshot !== null) {
      for (const project of this.snapshot.projects) {
        const at = project.chats.findIndex((item) => item.id === chat.id);
        const current = project.chats[at];
        if (at !== -1 && current !== undefined) project.chats[at] = { ...current, title: chat.title };
      }
    }
    this.patchSessionInTree(chat.id, (session) => {
      session.title = chat.title;
    });
  }

  private sessionTitleOf(chatId: string): string | null {
    const snapshot = this.snapshot;
    if (snapshot === null) return null;
    for (const project of snapshot.projects) {
      const at = project.chats.findIndex((item) => item.id === chatId);
      if (at !== -1) return project.chats[at]?.title ?? null;
    }
    return null;
  }

  /** The first prompt became the title: ask the control API for the focused
   *  rewrite and settle on it when it answers. Fire-and-forget and fail-soft
   *  (the raw prompt stays the title on any failure); a manual rename always
   *  wins, so the snapshot is re-checked before persisting. */
  private async refineFirstPromptTitle(chatId: string, rawTitle: string): Promise<void> {
    try {
      const suggested = await this.client.suggestChatTitle(rawTitle);
      if (suggested === null || suggested === rawTitle) return;
      if (this.sessionTitleOf(chatId) !== rawTitle) return;
      const chat = await this.client.renameChat(chatId, suggested);
      this.applyRenamedChat(chat);
      this.debug.log('title refined', chat.title);
      this.emit('changed');
    } catch (error) {
      this.debug.log('title refine failed', describeError(error));
    }
  }

  async setPinned(chatId: string, pinned: boolean): Promise<void> {
    this.error = null;
    try {
      const chat = await this.client.setChatPinned(chatId, pinned);
      if (this.snapshot !== null) {
        for (const project of this.snapshot.projects) {
          const at = project.chats.findIndex((item) => item.id === chat.id);
          const current = project.chats[at];
          if (at !== -1 && current !== undefined) project.chats[at] = { ...current, pinned: chat.pinned };
        }
      }
      this.patchSessionInTree(chatId, (session) => {
        session.pinned = chat.pinned;
      });
      await this.loadPinned();
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
  }

  async deleteSession(chatId: string): Promise<void> {
    this.refusal = null;
    this.error = null;
    this.pendingChatId = null;
    if (this.liveRun !== null && this.liveRun.chatId === chatId) {
      this.closeRunStream();
      this.liveRun = null;
    }
    try {
      const snapshot = await this.client.deleteChat(chatId);
      this.snapshot = snapshot;
      this.activeChatId = snapshot.activeChatId;
      for (const node of Object.values(this.spaceNodes)) {
        const at = node.sessions.findIndex((session) => session.id === chatId);
        if (at !== -1) node.sessions.splice(at, 1);
      }
      await this.loadMessages();
      await this.loadPinned();
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
    await this.refreshPin();
  }

  async clearSession(chatId: string): Promise<void> {
    this.error = null;
    try {
      await this.client.clearChat(chatId);
      if (this.activeChatId === chatId) this.messages = [];
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
  }

  getTreeView(): TreeView {
    return {
      status: this.treeSpaces.length > 0
        ? 'ready'
        : this.treeSpacesError !== null
          ? 'error'
          : this.treeSpacesLoading
            ? 'loading'
            : 'idle',
      spaces: this.treeSpaces,
      spacesLoaded: this.treeSpacesLoaded,
      spacesLoading: this.treeSpacesLoading,
      spacesError: this.treeSpacesError,
      spacesHasMore: this.treeSpacesPage < this.treeSpacesTotal,
      pinned: this.treePinned,
      pinnedPending: this.treePinnedLoading && !this.treePinnedKnown,
      pinnedError: this.treePinnedError,
      nodes: this.spaceNodes,
    };
  }

  isSpaceExpanded(spaceId: string): boolean {
    return this.sidebarSections[`space:${spaceId}`] === true;
  }

  isGroupedByDate(spaceId: string): boolean {
    return this.sidebarSections[`group:${spaceId}`] === true;
  }

  async toggleSpace(spaceId: string): Promise<void> {
    if (this.sidebarSections[`space:${spaceId}`] === true) {
      this.setSection(`space:${spaceId}`, false);
      return;
    }
    this.openFolder(spaceId);
    this.emit('changed');
    // Expanding is when the list is read: refresh it so sessions created
    // outside this view are not missing from an expanded folder.
    await this.loadSpaceSessions(spaceId, { refresh: true });
  }

  toggleGroupedByDate(spaceId: string): void {
    this.setSection(`group:${spaceId}`, this.sidebarSections[`group:${spaceId}`] !== true);
  }

  private setSection(key: string, value: boolean): void {
    if (this.sidebarSections[key] === value) return;
    this.sidebarSections[key] = value;
    this.persistSections();
    this.emit('changed');
  }

  private persistSections(): void {
    if (this.onSectionsChanged !== null) this.onSectionsChanged(this.sidebarSections);
  }

  getSections(): Record<string, boolean> {
    return { ...this.sidebarSections };
  }

  restoreSections(saved: Record<string, boolean> | null | undefined): void {
    if (saved === null || saved === undefined) return;
    const restored: Record<string, boolean> = {};
    for (const key of Object.keys(saved)) {
      if (typeof saved[key] === 'boolean') restored[key] = saved[key];
    }
    this.sidebarSections = { ...restored, ...this.sidebarSections };
  }

  async loadSpaces(reset: boolean): Promise<void> {
    if (this.treeSpacesLoading) return;
    this.treeSpacesLoading = true;
    this.treeSpacesError = null;
    this.emit('changed');
    try {
      const page = reset ? 1 : this.treeSpacesPage + 1;
      const result = await this.client.listSpaces(page, SIDEBAR_PAGE_SIZE);
      this.treeSpaces = reset ? result.data : settleById(this.treeSpaces, result.data);
      this.treeSpacesPage = result.meta.current_page;
      this.treeSpacesTotal = result.meta.total;
      this.treeSpacesLoaded = true;
    } catch (error) {
      this.treeSpacesError = describeError(error);
      if (isAuthFailure(error)) this.emit('signed-out');
    } finally {
      this.treeSpacesLoading = false;
      this.loadExpandedSpaces();
      this.emit('changed');
    }
  }

  /**
   * Loads the first page of a space's sessions. Concurrent calls share the
   * request in flight; `refresh` waits for it and fetches again, for callers
   * that changed the list while a request was already running (the in-flight
   * page may predate the change).
   */
  async loadSpaceSessions(spaceId: string, opts?: { refresh?: boolean }): Promise<void> {
    const node = this.spaceNodes[spaceId];
    if (node === undefined) return;
    const inflight = this.spaceLoads.get(spaceId);
    if (inflight !== undefined) {
      if (opts?.refresh !== true) return inflight;
      await inflight;
      const queued = this.spaceLoads.get(spaceId);
      if (queued !== undefined) return queued;
    }
    return this.trackSpaceLoad(spaceId, this.fetchSpaceSessions(spaceId, node, 1));
  }

  async loadMoreSessions(spaceId: string): Promise<void> {
    const node = this.spaceNodes[spaceId];
    if (node === undefined || this.spaceLoads.has(spaceId) || !node.hasMore) return;
    return this.trackSpaceLoad(
      spaceId,
      this.fetchSpaceSessions(spaceId, node, node.page + 1, (fetched) => settleById(node.sessions, fetched)),
    );
  }

  /** One request per space in flight; later callers await the same promise. */
  private trackSpaceLoad(spaceId: string, run: Promise<void>): Promise<void> {
    this.spaceLoads.set(spaceId, run);
    const clear = (): void => {
      if (this.spaceLoads.get(spaceId) === run) this.spaceLoads.delete(spaceId);
    };
    void run.then(clear, clear);
    return run;
  }

  /** A page without `merge` replaces the list; with it, later pages append. */
  private async fetchSpaceSessions(
    spaceId: string,
    node: SpaceTreeNode,
    page: number,
    merge?: (fetched: WorkspaceSpaceSession[]) => WorkspaceSpaceSession[],
  ): Promise<void> {
    node.loading = true;
    node.error = null;
    this.emit('changed');
    try {
      const result = await this.client.listSpaceSessions(spaceId, page, SIDEBAR_PAGE_SIZE);
      node.sessions = merge === undefined ? result.data : merge(result.data);
      node.page = result.meta.current_page;
      node.hasMore = result.meta.current_page < result.meta.last_page;
    } catch (error) {
      node.error = describeError(error);
      if (isAuthFailure(error)) this.emit('signed-out');
    } finally {
      node.loading = false;
      this.emit('changed');
    }
  }

  async loadSessionsForPicker(): Promise<void> {
    for (const space of this.treeSpaces) {
      const existing = this.spaceNodes[space.id];
      if (existing === undefined) {
        this.spaceNodes[space.id] = {
          space,
          sessions: [],
          page: 0,
          hasMore: false,
          loading: false,
          error: null,
        };
      }
      const node = this.spaceNodes[space.id];
      if (node !== undefined && node.page === 0 && !node.loading) void this.loadSpaceSessions(space.id);
    }
  }

  private loadExpandedSpaces(): void {
    for (const space of this.treeSpaces) {
      if (!this.isSpaceExpanded(space.id)) continue;
      const existing = this.spaceNodes[space.id];
      if (existing === undefined) {
        this.spaceNodes[space.id] = {
          space,
          sessions: [],
          page: 0,
          hasMore: false,
          loading: false,
          error: null,
        };
      }
      const node = this.spaceNodes[space.id];
      if (node !== undefined && node.page === 0 && !node.loading) void this.loadSpaceSessions(space.id);
    }
  }

  async loadPinned(): Promise<void> {
    // Read by the sidebar's first paint, which waits for this list too: the
    // pinned section sits above the spaces, so landing it after the tree
    // would push the whole list down.
    this.treePinnedLoading = true;
    try {
      const result = await this.client.listPinnedSessions();
      this.treePinned = result.data;
      this.treePinnedError = null;
    } catch (error) {
      this.treePinnedError = describeError(error);
      if (isAuthFailure(error)) this.emit('signed-out');
    } finally {
      this.treePinnedLoading = false;
      this.treePinnedKnown = true;
    }
    this.emit('changed');
  }

  searchSessions(query: string, limit = 20): Promise<{ hits: ChatSearchHit[] }> {
    return this.client.searchChats(query, limit);
  }

  spaceStats(spaceId: string) {
    return this.client.spaceStats(spaceId);
  }

  chatShare(chatId: string) {
    return this.client.chatShare(chatId);
  }

  createChatShare(chatId: string) {
    return this.client.createChatShare(chatId);
  }

  stopChatShare(chatId: string) {
    return this.client.stopChatShare(chatId);
  }

  regenerateChatShare(chatId: string) {
    return this.client.regenerateChatShare(chatId);
  }

  setChatSharePassword(chatId: string, password: string | null) {
    return this.client.setChatSharePassword(chatId, password);
  }

  async createSpace(name: string, color: string | null, tags: string[]): Promise<boolean> {
    try {
      const snapshot = await this.client.createProject(name, color, tags);
      this.snapshot = snapshot;
      this.activeChatId = snapshot.activeChatId;
      await this.loadMessages();
      await this.loadSpaces(true);
      this.emit('changed');
      return true;
    } catch (error) {
      this.recordFailure(error);
      return false;
    }
  }

  async renameSpace(spaceId: string, name: string, color: string | null, tags: string[] | null): Promise<boolean> {
    try {
      const project = await this.client.renameProject(spaceId, name, color, tags);
      const summary = this.treeSpaces.find((space) => space.id === spaceId);
      if (summary !== undefined) {
        summary.name = project.name;
        summary.color = project.color ?? null;
        summary.tags = project.tags ?? [];
      }
      const node = this.spaceNodes[spaceId];
      if (node !== undefined) node.space = { ...node.space, name: project.name, color: project.color ?? null, tags: project.tags ?? [] };
      this.emit('changed');
      return true;
    } catch (error) {
      this.recordFailure(error);
      return false;
    }
  }

  async deleteSpace(spaceId: string): Promise<boolean> {
    try {
      const snapshot = await this.client.deleteProject(spaceId);
      this.snapshot = snapshot;
      this.treeSpaces = this.treeSpaces.filter((space) => space.id !== spaceId);
      delete this.spaceNodes[spaceId];
      if (snapshot.activeChatId !== this.activeChatId) {
        this.activeChatId = snapshot.activeChatId;
        await this.loadMessages();
      }
      await this.loadPinned();
      this.emit('changed');
      return true;
    } catch (error) {
      this.recordFailure(error);
      return false;
    }
  }

  async createSessionIn(spaceId: string, title?: string): Promise<void> {
    this.refusal = null;
    this.error = null;
    this.pendingChatId = null;
    try {
      const snapshot = await this.client.createSession(spaceId, title);
      this.snapshot = snapshot;
      this.activeChatId = snapshot.activeChatId;
      this.selectedConnectors = [];
      this.clearKnowledge();
      await this.loadMessages();
      // The space may have just been opened for this session: an expanded
      // folder always has a loaded page, so the new row shows up right away
      // instead of an empty list.
      if (this.spaceNodes[spaceId] === undefined) this.openFolder(spaceId);
      await this.loadSpaceSessions(spaceId, { refresh: true });
      await this.loadPinned();
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
    await this.refreshPin();
  }

  async moveSession(chatId: string, projectId: string, index: number): Promise<boolean> {
    const fromNode = this.nodeOfChat(chatId);
    try {
      await this.client.moveChat(chatId, projectId, index);
      if (fromNode !== null) fromNode.sessions = fromNode.sessions.filter((session) => session.id !== chatId);
      const target = this.spaceNodes[projectId];
      if (target === undefined || fromNode !== target) {
        this.openFolder(projectId);
        await this.loadSpaceSessions(projectId, { refresh: true });
      } else {
        const moved = fromNode.sessions.find((session) => session.id === chatId);
        if (moved === undefined) await this.loadSpaceSessions(projectId);
        else {
          const at = Math.max(0, Math.min(index, target.sessions.length));
          target.sessions.splice(at, 0, moved);
        }
      }
      await this.loadPinned();
      this.emit('changed');
      return true;
    } catch (error) {
      this.recordFailure(error);
      return false;
    }
  }

  private nodeOfChat(chatId: string): SpaceTreeNode | null {
    for (const id of Object.keys(this.spaceNodes)) {
      const node = this.spaceNodes[id];
      if (node !== undefined && node.sessions.some((session) => session.id === chatId)) return node;
    }
    return null;
  }

  private openFolder(spaceId: string): void {
    if (this.spaceNodes[spaceId] === undefined) {
      const space = this.treeSpaces.find((item) => item.id === spaceId);
      if (space === undefined) return;
      this.spaceNodes[spaceId] = { space, sessions: [], page: 0, hasMore: false, loading: false, error: null };
    }
    this.sidebarSections[`space:${spaceId}`] = true;
    this.persistSections();
  }

  private patchSessionInTree(chatId: string, patch: (session: WorkspaceSpaceSession) => void): void {
    const node = this.nodeOfChat(chatId);
    if (node === null) return;
    const at = node.sessions.findIndex((session) => session.id === chatId);
    if (at === -1) return;
    const session = node.sessions[at];
    if (session === undefined) return;
    const patched = { ...session };
    patch(patched);
    node.sessions[at] = patched;
  }

  private async loadMessages(): Promise<void> {
    if (this.activeChatId === null) {
      this.messages = [];
      return;
    }
    const window = await this.client.messagesWindow(this.activeChatId);
    this.messages = window.messages;
  }

  async send(text: string): Promise<void> {
    this.refusal = null;
    this.error = null;
    if (this.activeChatId === null || this.snapshot === null) {
      this.error = 'Open a session first.';
      this.emit('changed');
      return;
    }
    if (this.getEffectiveModelRef() === null) {
      this.error = 'Choose a model before sending.';
      this.emit('changed');
      return;
    }
    const pending = this.pendingAttachments;
    const previousTitle = this.sessionTitleOf(this.activeChatId);
    this.debug.log('send', `${text.length} chars, ${pending.length} attachments`);
    try {
      const result = await this.client.appendMessage(this.activeChatId, 'user', text, pending);
      this.debug.log('message appended', result.message.id);
      if (isDefaultChatTitle(previousTitle) && !isDefaultChatTitle(result.chat.title)) {
        this.debug.log('first prompt titled', result.chat.title);
        void this.refineFirstPromptTitle(this.activeChatId, result.chat.title);
      }
      const base = this.snapshot;
      const userTurn: WorkspaceMessage = { ...result.message, attachments: result.message.attachments ?? pending };
      this.messages = [...this.messages, userTurn];
      const withUser: WorkspaceSnapshot = {
        ...base,
        activeMessages: [...base.activeMessages, userTurn],
        activeMessagesTotal: base.activeMessagesTotal + 1,
      };
      const model = this.getEffectiveModelRef();
      this.debug.log('send model', model === null ? 'engine default' : `${model.providerId}/${model.modelId}`);
      const agentIds = this.getSelectedAgentIds();
      const instructionIds = this.getSelectedInstructionIds();
      const mentionedConnectors = this.getSelectedConnectors();
      this.debug.log(
        'send attachments',
        `${agentIds.length} agents, ${instructionIds.length} instructions, ${mentionedConnectors.length} connectors`,
      );
      // The knowledge documents bind to the chat before the run starts: the
      // engine reads the bound chunks (all-or-nothing, idempotent on resend).
      // A document uploaded in another space never rides that bind: it stays
      // put in the composer, the card carries the reason.
      const spaceId = this.snapshot.activeProjectId;
      const knowledgeReady: WorkspaceAttachment[] = [];
      for (const attachment of this.pendingKnowledge) {
        if (attachment.kind !== 'knowledge' || attachment.knowledgeStatus !== 'ready' || attachment.documentId === undefined) continue;
        const space = this.knowledgeSpaces.get(attachment.id);
        if (space === undefined || space === spaceId) {
          knowledgeReady.push(attachment);
          continue;
        }
        this.updateKnowledge(attachment.id, {
          knowledgeStatus: 'failed',
          error: 'The document belongs to another workspace. Re-attach it here.',
        });
      }
      if (knowledgeReady.length > 0) {
        this.debug.log('knowledge bind', `${knowledgeReady.length} documents`);
        await this.client.knowledgeBind(
          this.activeChatId,
          knowledgeReady.map((attachment) => attachment.documentId ?? ''),
        );
      }
      const receipt = await this.client.startRun(this.activeChatId, withUser, model, {
        agentIds,
        instructionIds,
        mentionedConnectors,
      });
      this.debug.log('run started', `${receipt.runId} chat ${receipt.chatId}`);
      this.openRunStream(receipt.runId, receipt.chatId);
      this.pendingAttachments = [];
      // The bound documents leave the composer: their retries are done, the
      // bytes must not linger in memory until the next session switch.
      for (const attachment of knowledgeReady) {
        this.stopKnowledgePoll(attachment.id);
        this.knowledgeBytes.delete(attachment.id);
        this.knowledgeSpaces.delete(attachment.id);
      }
      const bound = new Set(knowledgeReady.map((attachment) => attachment.id));
      this.pendingKnowledge = this.pendingKnowledge.filter((attachment) => !bound.has(attachment.id));
      this.selectedConnectors = [];
      if (this.onUserTurn !== null) await this.onUserTurn(text);
      this.emit('changed');
    } catch (error) {
      this.debug.log('send failed', describeError(error));
      if (error instanceof ApiError && error.isRefusal()) {
        this.refusal = error;
        this.emit('changed');
      } else {
        this.recordFailure(error);
      }
    }
  }

  async steer(text: string): Promise<void> {
    if (this.liveRun === null || this.liveRun.terminal) return;
    this.debug.log('steer to live run', this.liveRun.runId);
    try {
      await this.client.steer(this.liveRun.runId, text);
    } catch (error) {
      this.debug.log('steer failed', describeError(error));
      this.recordFailure(error);
    }
  }

  async abort(): Promise<void> {
    if (this.liveRun === null || this.liveRun.terminal) return;
    try {
      await this.client.abort(this.liveRun.runId);
    } catch (error) {
      this.recordFailure(error);
    }
  }

  async resolveInteraction(resolution: unknown): Promise<void> {
    if (this.liveRun === null || this.liveRun.projection.pending === null) return;
    const { id, kind } = this.liveRun.projection.pending;
    try {
      const payload = kind === 'capability-confirmation' ? decisionOf(resolution) : resolution;
      await this.client.resolveInteraction(this.liveRun.runId, id, payload);
      this.emit('changed');
    } catch (error) {
      this.recordFailure(error);
    }
  }

  timeline(runId: string): Promise<RunTimeline | null> {
    let load = this.timelineLoads.get(runId);
    if (load === undefined) {
      load = this.loadTimeline(runId);
      this.timelineLoads.set(runId, load);
    }
    return load;
  }

  timelineFor(runId: string): { state: 'missing' | 'loading' | 'ready'; value: RunTimeline | null } {
    if (this.timelineResults.has(runId)) {
      return { state: 'ready', value: this.timelineResults.get(runId) ?? null };
    }
    if (this.timelineLoads.has(runId)) return { state: 'loading', value: null };
    return { state: 'missing', value: null };
  }

  private async loadTimeline(runId: string): Promise<RunTimeline | null> {
    try {
      const trace = await this.client.trace(runId);
      // A null trace settles as a ready-with-null entry, so timelineFor stays
      // stable and callers never re-kick the load.
      const timeline: RunTimeline | null = trace === null
        ? null
        : { projection: projectRunEvents(trace.events), outcome: outcomeOf(trace.run.status) };
      this.timelineResults.set(runId, timeline);
      return timeline;
    } catch {
      // Failures settle here too. Without this, timelineFor flips back to
      // 'missing' and the view re-kicks the load on every render, looping
      // forever.
      this.timelineLoads.delete(runId);
      this.timelineResults.set(runId, null);
      return null;
    }
  }

  private openRunStream(runId: string, chatId: string): void {
    this.closeRunStream();
    this.liveRun = {
      runId,
      chatId,
      events: [],
      lastSequence: 0,
      projection: projectRunEvents([]),
      status: 'created',
      terminal: false,
      terminalEvent: null,
      settled: false,
      deliberationAwaiting: null,
    };
    this.debug.log('openRunStream', runId);
    this.streamDispose = openRunEventStream(runId, 0, {
      onFrame: (frame) => this.ingestFrame(frame),
      onEnd: (reason) => void this.followEnded(reason),
      onDebug: (line) => this.debug.log(line),
    }, this.client);
  }

  private closeRunStream(): void {
    if (this.streamDispose !== null) {
      this.streamDispose();
      this.streamDispose = null;
    }
  }

  private ingestFrame(frame: EventFrame): void {
    const watch = this.liveRun;
    if (watch === null || watch.terminal) return;
    if (frame.id !== null) {
      if (frame.id <= watch.lastSequence) return;
      watch.lastSequence = frame.id;
    }
    watch.events.push({
      sequence: frame.id ?? 0,
      type: frame.event,
      payload: frame.payload,
      // Live frames stamp the arrival; replayed ones carry the engine's own
      // clock. The step spans and the waiting phrase derive from it.
      ...(frame.atMs !== undefined ? { atMs: frame.atMs } : {}),
    });
    if (frame.event === 'deliberation-awaiting') {
      const payload = (frame.payload ?? {}) as { decisionId?: string; phase?: string };
      watch.deliberationAwaiting = {
        decisionId: payload.decisionId ?? '',
        phase: payload.phase ?? '',
        sinceMs: frame.atMs ?? Date.now(),
      };
    } else if (PROGRESS_EVENTS.has(frame.event)) {
      watch.deliberationAwaiting = null;
    }
    if (watch.events.length === 1) this.debug.log('first frame', `${frame.event} seq ${frame.id ?? '?'}`);
    else if (watch.events.length % 25 === 0) this.debug.log('frames', `${watch.events.length} ingested`);
    watch.projection = projectRunEvents(watch.events);
    watch.status = runState('running', watch.projection.pending !== null);
    if (TERMINAL_RUN_EVENTS.has(frame.event)) {
      this.debug.log('terminal frame', `${frame.event} after ${watch.events.length} frames`);
      watch.terminal = true;
      watch.terminalEvent = frame.event;
      watch.deliberationAwaiting = null;
      this.emit('changed');
      return;
    }
    this.scheduleRender();
  }

  private async followEnded(reason: StreamEndReason): Promise<void> {
    const watch = this.liveRun;
    this.closeRunStream();
    this.debug.log('follow ended', `${reason} terminal=${watch?.terminal ?? false} settled=${watch?.settled ?? false} frames=${watch?.events.length ?? 0}`);
    if (watch === null || watch.settled) {
      this.emit('changed');
      return;
    }
    if (!watch.terminal) {
      this.debug.log('dead watch dropped, resyncing window');
      this.liveRun = null;
      try {
        await this.loadMessages();
      } catch {
      }
      this.emit('changed');
      return;
    }
    watch.settled = true;
    try {
      const record = await this.client.runRecord(watch.runId);
      if (record === null) {
        this.error = 'The run is no longer available.';
        this.emit('changed');
        return;
      }
      await this.persistRunAnswer(watch, record);
      if (this.onFinalize !== null) await this.onFinalize(watch, record);
    } catch (error) {
      this.debug.log('settlement failed', describeError(error));
      this.recordFailure(error);
      return;
    }
    this.liveRun = null;
    await this.loadMessages();
    this.emit('changed');
  }

  private async persistRunAnswer(watch: RunWatch, record: RunRecord): Promise<void> {
    const result = (record.result ?? null) as Record<string, unknown> | null;
    const content = answerOf(result, watch);
    if (content === '') {
      this.debug.log('answer not persisted', `${watch.runId}: no content in record or projection`);
      return;
    }
    const generation = result === null ? undefined : withoutContent(result);
    await this.client.appendMessage(watch.chatId, 'assistant', content, [], {
      runId: watch.runId,
      ...(generation !== undefined ? { metadata: generation } : {}),
    });
    this.debug.log('answer persisted', `${watch.runId}: ${content.length} chars`);
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.emit('changed');
    }, RUN_RENDER_FLUSH_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.closeRunStream();
    if (this.renderTimer !== null) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.clearKnowledgePolls();
  }

  getAttachments(): WorkspaceAttachment[] {
    return this.pendingAttachments;
  }

  addAttachments(attachments: WorkspaceAttachment[]): boolean {
    const room = MAX_ATTACHMENTS_PER_MESSAGE - this.pendingAttachments.length;
    if (room <= 0) {
      this.error = attachmentsCeilingMessage();
      this.emit('changed');
      return false;
    }
    this.pendingAttachments = [...this.pendingAttachments, ...attachments.slice(0, room)];
    this.emit('changed');
    return true;
  }

  removeAttachment(id: string): void {
    this.pendingAttachments = this.pendingAttachments.filter((attachment) => attachment.id !== id);
    this.emit('changed');
  }

  primeComposer(text: string): void {
    this.pendingComposer = text;
    this.emit('changed');
  }

  peekComposer(): string | null {
    return this.pendingComposer;
  }

  clearComposer(): void {
    this.pendingComposer = null;
  }

  /* ------------------------------------------------------- knowledge */

  getKnowledgeAttachments(): WorkspaceAttachment[] {
    return this.pendingKnowledge;
  }

  /** A new chat never inherits the old one's documents: uploads and polls go
   *  with them. */
  private clearKnowledge(): void {
    this.pendingKnowledge = [];
    this.knowledgeBytes.clear();
    this.knowledgeSpaces.clear();
    this.clearKnowledgePolls();
  }

  /** Files the composer carries as session documents: capped by the server's
   *  bind ceiling, uploaded through the pipeline in order. Attaching the same
   *  path twice replaces the entry (one document per path, always). */
  async attachKnowledgeFile(file: { path: string; name: string; size: number }, bytes: Uint8Array): Promise<boolean> {
    const id = `knowledge:${file.path}`;
    const others = this.pendingKnowledge.filter((candidate) => candidate.id !== id);
    const room = KNOWLEDGE_MAX_BIND_DOCUMENTS - others.length;
    if (room <= 0) {
      this.error = `The ceiling is ${KNOWLEDGE_MAX_BIND_DOCUMENTS} knowledge documents per message.`;
      this.emit('changed');
      return false;
    }
    const attachment: WorkspaceAttachment = {
      id,
      name: file.name,
      size: file.size,
      type: knowledgeContentType(file.name),
      kind: 'knowledge',
      knowledgeStatus: 'uploading',
    };
    this.pendingKnowledge = [...others, attachment];
    this.emit('changed');
    const refusal = knowledgeFileRefusal({ name: file.name, size: file.size });
    if (refusal !== null || !isAsciiName(file.name)) {
      // The same gates the engine enforces: a file the pipeline would refuse
      // fails in the composer with the reason, not on the wire.
      this.updateKnowledge(id, { knowledgeStatus: 'failed', error: knowledgeAttachRefusal(refusal, file.name) });
      return true;
    }
    await this.uploadKnowledge(attachment, bytes);
    return true;
  }

  /** Re-uploads a failed attachment (the bytes ride the retry). */
  retryKnowledge(id: string): void {
    const attachment = this.pendingKnowledge.find((candidate) => candidate.id === id);
    if (attachment === undefined || attachment.knowledgeStatus === 'ready') return;
    const bytes = this.knowledgeBytes.get(id);
    if (bytes === undefined) {
      this.error = 'The file left memory; attach it again to retry.';
      this.emit('changed');
      return;
    }
    this.stopKnowledgePoll(id);
    this.updateKnowledge(id, { knowledgeStatus: 'uploading', error: undefined });
    void this.uploadKnowledge(attachment, bytes);
  }

  removeKnowledgeAttachment(id: string): void {
    this.pendingKnowledge = this.pendingKnowledge.filter((attachment) => attachment.id !== id);
    this.knowledgeBytes.delete(id);
    this.knowledgeSpaces.delete(id);
    this.stopKnowledgePoll(id);
    this.emit('changed');
  }

  private updateKnowledge(id: string, patch: Partial<WorkspaceAttachment>): void {
    let changed = false;
    this.pendingKnowledge = this.pendingKnowledge.map((attachment) => {
      if (attachment.id !== id) return attachment;
      changed = true;
      return { ...attachment, ...patch };
    });
    if (changed) this.emit('changed');
  }

  private async uploadKnowledge(attachment: WorkspaceAttachment, bytes: Uint8Array): Promise<void> {
    const spaceId = this.snapshot === null ? null : this.snapshot.activeProjectId;
    if (spaceId === null || spaceId === '' || this.activeChatId === null) {
      this.updateKnowledge(attachment.id, { knowledgeStatus: 'failed', error: 'Open a session to attach knowledge.' });
      return;
    }
    this.knowledgeBytes.set(attachment.id, bytes);
    this.updateKnowledge(attachment.id, { knowledgeStatus: 'uploading', error: undefined });
    try {
      const document = await this.client.knowledgeSpaceUpload(spaceId, attachment.name, bytes);
      this.updateKnowledge(attachment.id, { documentId: document.id, knowledgeStatus: statusOf(document), error: undefined });
      this.knowledgeSpaces.set(attachment.id, spaceId);
      this.startKnowledgePoll(attachment.id);
    } catch (error) {
      this.updateKnowledge(attachment.id, { knowledgeStatus: 'failed', error: describeError(error) });
      // Quota and plan refusals drive the card, the same channel send() uses:
      // the attachment card shows the reason, the card shows the upgrade.
      if (error instanceof ApiError && error.isRefusal()) {
        this.refusal = error;
        this.emit('changed');
      }
    }
  }

  private startKnowledgePoll(id: string, attempts = 0): void {
    if (this.disposed || attempts >= POLL_MAX_ATTEMPTS || this.knowledgePolls.has(id)) return;
    const timer = setTimeout(() => {
      this.knowledgePolls.delete(id);
      const attachment = this.pendingKnowledge.find((candidate) => candidate.id === id);
      if (attachment === undefined || attachment.documentId === undefined) return;
      this.client
        .knowledgeStatus(attachment.documentId)
        .then((detail) => {
          if (this.disposed) return;
          this.updateKnowledge(id, { knowledgeStatus: statusOf(detail.document), error: detail.document.error ?? undefined });
          if (detail.document.textReady || detail.document.status === 'failed') {
            if (statusOf(detail.document) === 'ready') this.knowledgeBytes.delete(id);
            return;
          }
          this.startKnowledgePoll(id, attempts + 1);
        })
        .catch(() => {
          if (this.disposed) return;
          this.startKnowledgePoll(id, attempts + 1);
        });
    }, POLL_INTERVAL_MS);
    this.knowledgePolls.set(id, { timer, attempts });
  }

  private stopKnowledgePoll(id: string): void {
    const poll = this.knowledgePolls.get(id);
    if (poll !== undefined) clearTimeout(poll.timer);
    this.knowledgePolls.delete(id);
  }

  private clearKnowledgePolls(): void {
    for (const poll of this.knowledgePolls.values()) clearTimeout(poll.timer);
    this.knowledgePolls.clear();
  }
}

function settleById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

function emptyStructure(): WorkspaceSnapshot {
  return {
    projects: [],
    activeProjectId: '',
    activeChatId: '',
    activeMessagesTotal: 0,
    activeMessages: [],
  };
}

function decisionOf(resolution: unknown): string {
  if (resolution === 'approve-once' || resolution === 'approve-always' || resolution === 'reject') return resolution;
  return 'reject';
}

function answerOf(result: Record<string, unknown> | null, watch: RunWatch): string {
  const content = result?.content;
  if (typeof content === 'string' && content.trim() !== '') return content;
  return watch.projection.content;
}

function withoutContent(result: Record<string, unknown>): Record<string, unknown> {
  const { content: _content, ...generation } = result;
  return generation;
}

export function outcomeOf(status: string | null): RunTimeline['outcome'] {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'stopped';
  return 'failed';
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function statusOf(document: KnowledgeDocument): 'uploading' | 'ingesting' | 'ready' | 'failed' {
  if (document.status === 'failed') return 'failed';
  if (document.textReady || document.status === 'ready') return 'ready';
  return 'ingesting';
}

export function refusalMessage(refusal: ApiError): string {
  if (refusal.code === 'too-many-live-runs') {
    return 'Too many tasks are running. Wait for one to finish, then try again.';
  }
  if (refusal.code === 'ai-credits-payment-required' || refusal.code === 'own-model-plan-required') {
    return 'This needs a paid plan. Upgrade to keep running tasks.';
  }
  if (refusal.code === 'ai-credits-exhausted') {
    return 'Your credits are used up. Upgrade to keep running tasks.';
  }
  if (refusal.code === 'ai-credits-unavailable') {
    return 'Your balance could not be checked. Try again shortly.';
  }
  if (refusal.code === 'knowledge_quota_exceeded') {
    const quota = refusal.quota;
    if (quota === null) return 'The library is full on this plan. Upgrade to keep indexing documents.';
    const usedMb = Math.round(quota.usedBytes / (1024 * 1024));
    const capMb = Math.round(quota.quotaBytes / (1024 * 1024));
    return `The library is full on this plan (${usedMb} of ${capMb} MB used). Upgrade to keep indexing documents.`;
  }
  return refusal.message;
}

/** The composer's reason for a file the pipeline would refuse: the same
 *  rules `knowledgeFileRefusal` and the builder's name gate enforce, stated
 *  so the attachment card can carry them instead of a wire error. */
function knowledgeAttachRefusal(refusal: KnowledgeFileRefusal | null, name: string): string {
  switch (refusal) {
    case 'type':
      return 'The library accepts documents and text files.';
    case 'empty':
      return 'The file is empty.';
    case 'tooLarge':
      return 'The file is larger than the library accepts.';
    case 'name':
      return 'The file name is longer than the library accepts.';
    default:
      return isAsciiName(name) ? 'The file could not be attached.' : 'The file name carries characters the library cannot carry.';
  }
}