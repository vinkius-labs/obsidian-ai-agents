import { ENGINE_BASE } from './config';
import { sendRequest, type RequestDeps } from './http';
import { pickPreferredOrg, type AuthManager } from './auth';
import { buildKnowledgeMultipart } from './knowledge';
import type {
  KnowledgeDocument,
  KnowledgeDocumentDetail,
  KnowledgeListPage,
  KnowledgeSearchHit,
  KnowledgeSearchQuery,
  KnowledgeUsage,
} from './knowledge';
import type {
  OrgSummary,
  RunRecord,
  RunStartReceipt,
  RunTrace,
  MessagesWindowResult,
  WorkspaceAttachment,
  WorkspaceSnapshot,
  WorkspaceStructure,
  WorkspaceSession,
  WorkspaceProject,
  AppendMessageResult,
  MessageContentPart,
  MessageRole,
  RunMessagesEntry,
  SpacesListPage,
  SpacesSessionsPage,
  SpaceStats,
  ChatSearchHit,
  ChatSharePayload,
  ModelsSnapshot,
  ModelsRef,
  AgentSummary,
  InstructionSummary,
  ConnectorSummary,
  MentionedConnector,
} from './types';

export class VinkiusClient {
  constructor(private readonly auth: AuthManager) {}

  async listOrganizations() {
    return this.auth.listOrganizations();
  }

  async modelsSnapshot(): Promise<ModelsSnapshot> {
    const raw = await this.auth.byokSnapshot();
    return parseModelsSnapshot(raw);
  }

  async usagePlan(): Promise<string | null> {
    return this.auth.usagePlan();
  }

  async agentsList(): Promise<AgentSummary[]> {
    const raw = (await this.auth.listAgents()) as { agents?: unknown } | null;
    return asArray(raw?.agents).map(parseAgentSummary).filter((agent) => agent.id !== '');
  }

  async instructionsList(): Promise<InstructionSummary[]> {
    const raw = (await this.engineRequest('/instructions', 'GET')) as { instructions?: unknown } | null;
    return asArray(raw?.instructions).map(parseInstructionSummary).filter((instruction) => instruction.id !== '');
  }

  async connectorsInstalled(search?: string): Promise<ConnectorSummary[]> {
    const params = new URLSearchParams({ filter: 'installed', page: '1', per_page: '20' });
    const query = search?.trim() ?? '';
    if (query !== '') params.set('search', query);
    const raw = (await this.controlRequest(`/servers?${params.toString()}`, 'GET')) as {
      listing_cards?: unknown;
    } | null;
    return asArray(raw?.listing_cards).map(parseConnectorSummary).filter((connector) => connector.slug !== '');
  }

  async pickDefaultOrgId(orgs: OrgSummary[]): Promise<string | null> {
    return pickPreferredOrg(orgs)?.id ?? null;
  }

  private controlRequest(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body?: unknown,
    raw?: { contentType: string; body: ArrayBuffer },
  ): Promise<unknown> {
    return this.auth.controlPath(path, method, body, raw);
  }

  listSpaces(page: number, pageSize: number): Promise<SpacesListPage> {
    return this.controlRequest(`/spaces?page=${page}&per_page=${pageSize}`, 'GET') as Promise<SpacesListPage>;
  }

  listSpaceSessions(spaceId: string, page: number, pageSize: number): Promise<SpacesSessionsPage> {
    return this.controlRequest(
      `/spaces/${encodeURIComponent(spaceId)}/sessions?page=${page}&per_page=${pageSize}&sort=position`,
      'GET',
    ) as Promise<SpacesSessionsPage>;
  }

  listPinnedSessions(): Promise<SpacesSessionsPage> {
    return this.controlRequest('/spaces/pinned', 'GET') as Promise<SpacesSessionsPage>;
  }

  spaceStats(spaceId: string): Promise<SpaceStats> {
    return this.controlRequest(`/spaces/${encodeURIComponent(spaceId)}/stats`, 'GET') as Promise<SpaceStats>;
  }

  chatShare(chatId: string): Promise<ChatSharePayload> {
    return this.controlRequest(`/spaces/chats/${encodeURIComponent(chatId)}/share`, 'GET') as Promise<ChatSharePayload>;
  }

  createChatShare(chatId: string): Promise<ChatSharePayload> {
    return this.controlRequest(`/spaces/chats/${encodeURIComponent(chatId)}/share`, 'POST') as Promise<ChatSharePayload>;
  }

  stopChatShare(chatId: string): Promise<ChatSharePayload> {
    return this.controlRequest(`/spaces/chats/${encodeURIComponent(chatId)}/share`, 'DELETE') as Promise<ChatSharePayload>;
  }

  regenerateChatShare(chatId: string): Promise<ChatSharePayload> {
    return this.controlRequest(`/spaces/chats/${encodeURIComponent(chatId)}/share/regenerate`, 'POST') as Promise<ChatSharePayload>;
  }

  setChatSharePassword(chatId: string, password: string | null): Promise<ChatSharePayload> {
    return this.controlRequest(`/spaces/chats/${encodeURIComponent(chatId)}/share/password`, 'PUT', { password }) as Promise<ChatSharePayload>;
  }

  private engineRequest(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown): Promise<unknown> {
    const deps: RequestDeps = {
      onUnauthorized: async () => {
        try {
          return { 'x-agents-session': await this.auth.forceEngineSessionToken() };
        } catch {
          return null;
        }
      },
      onOrganizationLost: async () => {
        try {
          const token = await this.auth.recoverEngineSession();
          return token === null ? null : { 'x-agents-session': token };
        } catch {
          return null;
        }
      },
    };
    const run = (sessionId: string) =>
      sendRequest(`${ENGINE_BASE}${path}`, {
        method,
        body,
        headers: { 'x-agents-session': sessionId, Accept: 'application/json' },
      }, deps);
    return this.auth
      .engineSessionToken()
      .then((sessionId) => run(sessionId));
  }

  eventStreamHeaders(): Promise<Record<string, string>> {
    return this.auth.engineSessionToken().then((sessionId) => ({
      'x-agents-session': sessionId,
      Accept: 'text/event-stream',
    }));
  }

  freshEventStreamHeaders(): Promise<Record<string, string> | null> {
    return this.auth
      .forceEngineSessionToken()
      .then((sessionId) => ({ 'x-agents-session': sessionId, Accept: 'text/event-stream' as const }))
      .catch(() => null);
  }

  /** Re-runs a recorded read-only capability for a live A2UI surface (`refresh`). */
  a2uiRefresh(source: string, args?: Readonly<Record<string, unknown>>): Promise<unknown> {
    return this.engineRequest('/a2ui/refresh', 'POST', args === undefined ? { source } : { source, args });
  }

  runRecord(runId: string): Promise<RunRecord | null> {
    return this.engineRequest(`/runs/${encodeURIComponent(runId)}`, 'GET').then((body) => (body ?? null) as RunRecord | null);
  }

  snapshot(): Promise<WorkspaceSnapshot> {
    return this.engineRequest('/spaces/snapshot', 'GET') as Promise<WorkspaceSnapshot>;
  }

  createSession(projectId: string, title?: string): Promise<WorkspaceSnapshot> {
    return this.engineRequest(`/spaces/${encodeURIComponent(projectId)}/chats`, 'POST', { title }) as Promise<WorkspaceSnapshot>;
  }

  selectChat(chatId: string): Promise<WorkspaceStructure> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}/select`, 'POST') as Promise<WorkspaceStructure>;
  }

  renameChat(chatId: string, title: string): Promise<WorkspaceSession> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}`, 'PUT', { title }) as Promise<WorkspaceSession>;
  }

  /** The focused rewrite of a first-prompt title: the Laravel core host (the
   *  control transport, bearer + organization as the other control endpoints
   *  here use) turns the raw prompt into a short sidebar title. Stateless: the
   *  caller persists the answer through `renameChat`, a failure keeps the raw
   *  title. */
  async suggestChatTitle(title: string): Promise<string | null> {
    const raw = await this.controlRequest('/spaces/chats/suggest-title', 'POST', { title });
    const parsed = raw as { title?: unknown } | null;
    return typeof parsed?.title === 'string' && parsed.title.trim() !== '' ? parsed.title : null;
  }

  deleteChat(chatId: string): Promise<WorkspaceSnapshot> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}`, 'DELETE') as Promise<WorkspaceSnapshot>;
  }

  setChatPinned(chatId: string, pinned: boolean): Promise<WorkspaceSession> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}/pin`, 'PATCH', { pinned }) as Promise<WorkspaceSession>;
  }

  createProject(name: string, color: string | null, tags: string[]): Promise<WorkspaceSnapshot> {
    return this.engineRequest('/spaces', 'POST', { name, color, tags }) as Promise<WorkspaceSnapshot>;
  }

  renameProject(projectId: string, name: string, color: string | null, tags: string[] | null): Promise<WorkspaceProject> {
    return this.engineRequest(`/spaces/${encodeURIComponent(projectId)}`, 'PUT', { name, color, tags }) as Promise<WorkspaceProject>;
  }

  deleteProject(projectId: string): Promise<WorkspaceSnapshot> {
    return this.engineRequest(`/spaces/${encodeURIComponent(projectId)}`, 'DELETE') as Promise<WorkspaceSnapshot>;
  }

  moveChat(chatId: string, projectId: string, index: number): Promise<WorkspaceSession> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}/move`, 'PATCH', { projectId, index }) as Promise<WorkspaceSession>;
  }

  searchChats(query: string, limit: number): Promise<{ hits: ChatSearchHit[] }> {
    const params = new URLSearchParams();
    if (query !== '') params.set('q', query);
    params.set('limit', String(limit));
    return this.engineRequest(`/spaces/chats/search?${params.toString()}`, 'GET') as Promise<{ hits: ChatSearchHit[] }>;
  }

  clearChat(chatId: string): Promise<void> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}/clear`, 'POST') as Promise<void>;
  }

  modelPrefs(chatId: string): Promise<ModelsRef | null> {
    return this.engineRequest(`/model-prefs?chatId=${encodeURIComponent(chatId)}`, 'GET').then((body) => {
      const pin = body as { providerId?: string | null; modelId?: string | null } | null;
      if (pin === null || pin === undefined) return null;
      if (typeof pin.providerId !== 'string' || pin.providerId === '') return null;
      if (typeof pin.modelId !== 'string' || pin.modelId === '') return null;
      return { providerId: pin.providerId, modelId: pin.modelId };
    });
  }

  messagesWindow(chatId: string): Promise<MessagesWindowResult> {
    return this.engineRequest(`/spaces/chats/${encodeURIComponent(chatId)}/messages`, 'GET') as Promise<MessagesWindowResult>;
  }

  appendMessage(
    chatId: string,
    role: MessageRole,
    content: string,
    attachments: WorkspaceAttachment[] = [],
    generation?: { runId?: string; metadata?: unknown },
  ): Promise<AppendMessageResult> {
    return this.engineRequest('/spaces/messages', 'POST', {
      chatId,
      message: {
        role,
        content,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(generation?.metadata !== undefined ? { generation: generation.metadata } : {}),
        ...(generation?.runId !== undefined ? { generationRunId: generation.runId } : {}),
      },
    }) as Promise<AppendMessageResult>;
  }

  startRun(
    chatId: string,
    snapshot: WorkspaceSnapshot,
    model?: ModelsRef | null,
    attachments?: {
      agentIds?: string[];
      instructionIds?: string[];
      mentionedConnectors?: MentionedConnector[];
    },
  ): Promise<RunStartReceipt> {
    const messages = composeConversation(snapshot);
    const requestText = lastUserText(messages);
    if (requestText === null) {
      return Promise.reject(new Error('Cannot start a run without a user message.'));
    }
    const agentIds = attachments?.agentIds ?? [];
    const instructionIds = attachments?.instructionIds ?? [];
    const mentionedConnectors = attachments?.mentionedConnectors ?? [];
    return this.engineRequest('/runs', 'POST', {
      chatId,
      messages,
      request: requestText,
      ...(model === null || model === undefined ? {} : { providerId: model.providerId, modelId: model.modelId }),
      ...(agentIds.length > 0 ? { agentIds } : {}),
      ...(instructionIds.length > 0 ? { instructionIds } : {}),
      ...(mentionedConnectors.length > 0 ? { mentionedConnectors } : {}),
      timeZone: timeZoneName(),
    }) as Promise<RunStartReceipt>;
  }

  trace(runId: string): Promise<RunTrace | null> {
    return this.engineRequest(`/runs/${encodeURIComponent(runId)}/trace`, 'GET').then((body) => body as RunTrace | null);
  }

  resolveInteraction(runId: string, interactionId: string, resolution: unknown): Promise<void> {
    return this.engineRequest(`/runs/${encodeURIComponent(runId)}/interactions/${encodeURIComponent(interactionId)}/resolve`, 'POST', { resolution }) as Promise<void>;
  }

  abort(runId: string): Promise<void> {
    return this.engineRequest(`/runs/${encodeURIComponent(runId)}/abort`, 'POST') as Promise<void>;
  }

  steer(runId: string, text: string): Promise<void> {
    return this.engineRequest(`/runs/${encodeURIComponent(runId)}/input`, 'POST', { text }) as Promise<void>;
  }

  /* ------------------------------------------------------------- knowledge */

  knowledgeUsage(): Promise<KnowledgeUsage> {
    return this.controlRequest('/knowledge/documents/usage', 'GET')
      .then((raw) => {
        const envelope = raw as { usage?: unknown } | null;
        if (envelope?.usage === undefined) throw new Error('Knowledge usage returned no payload.');
        return envelope.usage as KnowledgeUsage;
      });
  }

  /** The browse of the library: `GET /knowledge/documents` (Phase 3, the
   *  knowledge panel's list). */
  knowledgeList(filters: { page?: number; per?: number; family?: string; status?: string; sort?: string } = {}): Promise<KnowledgeListPage> {
    const params = new URLSearchParams();
    if (filters.page !== undefined) params.set('page', String(filters.page));
    if (filters.per !== undefined) params.set('per', String(filters.per));
    if (filters.family !== undefined) params.set('family', filters.family);
    if (filters.status !== undefined) params.set('status', filters.status);
    if (filters.sort !== undefined) params.set('sort', filters.sort);
    const query = params.toString();
    return this.controlRequest(`/knowledge/documents${query === '' ? '' : `?${query}`}`, 'GET')
      .then((raw) => {
        const envelope = raw as { documents?: unknown; total?: unknown; page?: unknown; per?: unknown } | null;
        return {
          documents: Array.isArray(envelope?.documents) ? envelope.documents as KnowledgeDocument[] : [],
          total: typeof envelope?.total === 'number' ? envelope.total : 0,
          page: typeof envelope?.page === 'number' ? envelope.page : 1,
          per: typeof envelope?.per === 'number' ? envelope.per : 50,
        };
      });
  }

  knowledgeStatus(documentId: string): Promise<KnowledgeDocumentDetail> {
    return this.controlRequest(`/knowledge/documents/${encodeURIComponent(documentId)}`, 'GET')
      .then((raw) => {
        const envelope = raw as { document?: unknown; chunks?: unknown; digest?: unknown } | null;
        return {
          document: documentOf(envelope),
          chunks: typeof envelope?.chunks === 'number' ? envelope.chunks : 0,
          digest: typeof envelope?.digest === 'string' ? envelope.digest : null,
        };
      });
  }

  knowledgeCreateText(filename: string, content: string, contentType = 'text/markdown'): Promise<KnowledgeDocument> {
    return this.controlRequest('/knowledge/documents', 'POST', { content, filename, contentType })
      .then(documentOf);
  }

  /** The global library upload: the multipart arm of `POST /knowledge/documents`
   *  (field `file`). The server's dedupe answers 200 for a file already there. */
  knowledgeUpload(filename: string, bytes: Uint8Array): Promise<KnowledgeDocument> {
    const multipart = buildKnowledgeMultipart({ filename, bytes });
    return this.controlRequest('/knowledge/documents', 'POST', undefined, multipart).then(documentOf);
  }

  /** The session-scoped attachment upload: `POST /knowledge/spaces/{id}/attachments`. */
  knowledgeSpaceUpload(spaceId: string, filename: string, bytes: Uint8Array): Promise<KnowledgeDocument> {
    const multipart = buildKnowledgeMultipart({ filename, bytes });
    return this.controlRequest(`/knowledge/spaces/${encodeURIComponent(spaceId)}/attachments`, 'POST', undefined, multipart).then(documentOf);
  }

  /** The in-place text rewrite: invalidates the old chunks and re-ingests. */
  knowledgeUpdate(documentId: string, content: string): Promise<KnowledgeDocument> {
    return this.controlRequest(`/knowledge/documents/${encodeURIComponent(documentId)}`, 'PUT', { content }).then(documentOf);
  }

  knowledgeDelete(documentId: string): Promise<void> {
    return this.controlRequest(`/knowledge/documents/${encodeURIComponent(documentId)}`, 'DELETE') as Promise<void>;
  }

  /** Re-ingests a failed row: `POST /documents/{id}/retry` (Phase 3, the
   *  panel's retry action; the engine has no failed rows of its own). */
  knowledgeRetry(documentId: string): Promise<KnowledgeDocument> {
    return this.controlRequest(`/knowledge/documents/${encodeURIComponent(documentId)}/retry`, 'POST').then(documentOf);
  }

  /** Semantic search over the library: `GET /knowledge/documents/search`
   *  (Phase 3, the panel's query and the smart-context suggestions). */
  knowledgeSearch(query: KnowledgeSearchQuery): Promise<KnowledgeSearchHit[]> {
    const params = new URLSearchParams({ q: query.q });
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.status !== undefined) params.set('status', query.status);
    if (query.space !== undefined) params.set('space', query.space);
    if (query.reach !== undefined) params.set('reach', query.reach);
    if (query.ext !== undefined) for (const value of query.ext) params.append('ext[]', value);
    return this.controlRequest(`/knowledge/documents/search?${params.toString()}`, 'GET')
      .then((raw) => {
        const envelope = raw as { hits?: unknown } | null;
        return Array.isArray(envelope?.hits) ? envelope.hits as KnowledgeSearchHit[] : [];
      });
  }

  /** The bind: ties uploaded session documents to the chat before the run reads
   *  them. All-or-nothing (the server writes the whole set in one transaction),
   *  idempotent (a resend of an owned set rebinds it). */
  knowledgeBind(chatId: string, documentIds: string[]): Promise<KnowledgeDocument[]> {
    return this.controlRequest('/knowledge/attachments/bind', 'POST', { chat_id: chatId, document_ids: documentIds })
      .then((raw) => {
        const envelope = raw as { documents?: unknown } | null;
        return Array.isArray(envelope?.documents) ? envelope.documents as KnowledgeDocument[] : [];
      });
  }

  /** The stored text of a ready row: `GET /documents/{id}/text` (Phase 3, the
   *  panel's preview). */
  knowledgeText(documentId: string): Promise<string> {
    return this.controlRequest(`/knowledge/documents/${encodeURIComponent(documentId)}/text`, 'GET')
      .then((raw) => {
        const envelope = raw as { text?: unknown } | null;
        return typeof envelope?.text === 'string' ? envelope.text : '';
      });
  }
}

function documentOf(raw: unknown): KnowledgeDocument {
  const envelope = raw as { document?: unknown } | null;
  if (envelope?.document === undefined) throw new Error('Knowledge request returned no document.');
  return envelope.document as KnowledgeDocument;
}

function timeZoneName(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

function composeConversation(snapshot: WorkspaceSnapshot): RunMessagesEntry[] {
  return snapshot.activeMessages
    .filter((message) => !message.isInternal && (message.role === 'user' || message.role === 'assistant'))
    .map((message) => {
      const parts: MessageContentPart[] = [{ type: 'text', text: message.content }];
      if (message.attachments !== undefined) {
        for (const attachment of message.attachments) {
          const part = attachmentToContentPart(attachment);
          if (part !== null) parts.push(part);
        }
      }
      return { role: message.role, content: parts };
    });
}

function attachmentToContentPart(attachment: WorkspaceAttachment): MessageContentPart | null {
  const common = { name: attachment.name, mediaType: attachment.type, size: attachment.size };
  if (attachment.kind === 'image') {
    return { type: 'image', ...common, base64: attachment.base64 ?? '' };
  }
  if (attachment.kind !== 'text') return null;
  return {
    type: 'attachment',
    ...common,
    text: attachment.content ?? '',
    ...(attachment.truncated === true ? { truncated: true } : {}),
  };
}

function lastUserText(messages: RunMessagesEntry[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || message.role !== 'user') continue;
    const text = message.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n');
    if (text.length > 0) return text;
  }
  return null;
}

function parseModelsSnapshot(raw: unknown): ModelsSnapshot {
  const envelope = raw as { data?: unknown } | null;
  const payload = (envelope?.data ?? raw) as Record<string, unknown>;
  const providers = asArray(payload.providers).map((provider) => ({
    id: asString(provider.id),
    name: asString(provider.name),
    kind: asString(provider.kind),
    baseUrl: asString(provider.base_url),
    apiFormat: asString(provider.api_format),
    hasCredential: provider.has_credential === true,
  }));
  const configuredModels = asArray(payload.configured_models).map((entry) => ({
    providerId: asString(entry.provider_id),
    id: asString(entry.model_id),
    name: asString(entry.name),
    enabled: entry.enabled === true,
    source: asModelSource(entry.source),
    contextWindowTokens: nullableNumber(entry.context_window_tokens),
    inputCostPerMillion: nullableNumber(entry.input_cost_per_million),
    outputCostPerMillion: nullableNumber(entry.output_cost_per_million),
    supportsImageInput: entry.supports_image_input === true,
  }));
  const activeRecord = payload.active_model as Record<string, unknown> | null | undefined;
  const activeModel = activeRecord !== null && activeRecord !== undefined
    ? { providerId: asString(activeRecord.provider_id), modelId: asString(activeRecord.model_id) }
    : null;
  const vinkiusRecord = payload.vinkius_model as Record<string, unknown> | null | undefined;
  const vinkiusModel = vinkiusRecord !== null && vinkiusRecord !== undefined
    ? {
        providerId: asString(vinkiusRecord.provider_id),
        modelId: asString(vinkiusRecord.model_id),
        name: asString(vinkiusRecord.name),
        available: vinkiusRecord.available !== false,
        contextWindowTokens: nullableNumber(vinkiusRecord.context_window_tokens),
      }
    : null;
  return {
    providers,
    configuredModels: configuredModels.filter((entry) => entry.providerId !== '' && entry.id !== ''),
    activeModel,
    vinkiusModel,
  };
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value as Record<string, unknown>[] : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The provenance flag a configured model record carries, narrowed to the host's vocabulary. */
function asModelSource(value: unknown): 'manual' | 'discovered' {
  return value === 'discovered' ? 'discovered' : 'manual';
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseConnectorSummary(row: Record<string, unknown>): ConnectorSummary {
  const slug = asString(row.slug);
  const title = asString(row.title) || slug;
  const serverId = asString(row.buyer_server_id) || asString(row.id);
  return {
    slug,
    title,
    description: nullableString(row.short_description),
    iconUrl: nullableString(row.icon_url),
    faviconUrl: nullableString(row.google_favicon_url),
    toolsCount: nullableNumber(row.tools_count),
    ...(serverId !== '' ? { serverId } : {}),
  };
}

function parseAgentSummary(row: Record<string, unknown>): AgentSummary {
  const id = asString(row.id);
  return { id, name: asString(row.name) || id };
}

function parseInstructionSummary(row: Record<string, unknown>): InstructionSummary {
  const id = asString(row.id);
  return { id, title: asString(row.title) || id };
}