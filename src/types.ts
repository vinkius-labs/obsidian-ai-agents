export type MessageRole = 'user' | 'assistant';

export interface WorkspaceAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  /** A knowledge attachment rides the session's library (upload + bind), not
   *  the message body: it carries documentId and the pipeline's status. */
  kind: 'text' | 'image' | 'knowledge';
  content?: string;
  truncated?: boolean;
  base64?: string;
  /** The document the knowledge pipeline owns (kind = 'knowledge' only). */
  documentId?: string;
  /** Where the attachment stands in the pipeline (kind = 'knowledge' only). */
  knowledgeStatus?: 'uploading' | 'ingesting' | 'ready' | 'failed';
  error?: string;
}

export interface WorkspaceSession {
  id: string;
  projectId: string;
  title: string;
  pinned: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  parentChatId?: string | null;
  forkPointMessageId?: string | null;
  forkDepth?: number;
  scheduleId?: string | null;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  color?: string | null;
  tags?: string[];
  chats: WorkspaceSession[];
}

/** The prompt's character split, as the engine reports it (the cloud's
 *  ModelPromptComposition): the five sections the context card breaks down. */
export interface PromptComposition {
  systemPromptChars: number;
  metaContextChars: number;
  connectionsChars: number;
  systemToolsChars: number;
  messagesChars: number;
}

export interface WorkspaceMessage {
  id: string;
  chatId: string;
  role: MessageRole;
  content: string;
  attachments: WorkspaceAttachment[];
  generationRunId?: string;
  generation?: {
    context?: {
      actualInputTokens?: number;
      cacheReadTokens?: number;
      contextWindowTokens?: number;
      promptComposition?: PromptComposition;
    };
  };
  isInternal: boolean;
  createdAt: string;
  sortOrder: number;
}

export interface WorkspaceStructure {
  projects: WorkspaceProject[];
  activeProjectId: string;
  activeChatId: string;
  activeSession?: WorkspaceSession;
  activeMessagesTotal: number;
}

export interface SessionIndex {
  id: string;
  title: string;
  updatedAt: string;
  pinned: boolean;
  parentChatId?: string | null;
}

export interface WorkspaceSnapshot extends WorkspaceStructure {
  activeMessages: WorkspaceMessage[];
}


export interface ModelsSnapshot {
  providers: ModelsProvider[];
  configuredModels: ModelsEntry[];
  activeModel: ModelsRef | null;
  vinkiusModel: VinkiusModelInfo | null;
}

export interface ModelsProvider {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  apiFormat: string;
  hasCredential: boolean;
}

export interface ModelsEntry {
  providerId: string;
  id: string;
  name: string;
  enabled: boolean;
  source: 'manual' | 'discovered';
  contextWindowTokens?: number | null;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
  supportsImageInput?: boolean;
}

export interface ModelsRef {
  providerId: string;
  modelId: string;
}

export interface VinkiusModelInfo {
  providerId: string;
  modelId: string;
  name: string;
  available: boolean;
  contextWindowTokens?: number | null;
}


export interface AgentSummary {
  id: string;
  name: string;
}

export interface InstructionSummary {
  id: string;
  title: string;
}

export interface ConnectorSummary {
  slug: string;
  title: string;
  description: string | null;
  iconUrl: string | null;
  faviconUrl: string | null;
  toolsCount: number | null;
  serverId?: string;
}

export interface MentionedConnector {
  slug: string;
  title: string;
  serverId?: string;
  googleFaviconUrl?: string | null;
}

export interface AttachmentRow {
  id: string;
  label: string;
}


export interface PageMeta {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
}

export interface WorkspaceSpaceSummary {
  id: string;
  name: string;
  isDefault: boolean;
  sessionCount: number;
  webhookCount: number;
  createdAt: string;
  updatedAt: string;
  color?: string | null;
  tags?: string[];
}

export interface SpacesListPage {
  data: WorkspaceSpaceSummary[];
  meta: PageMeta;
}

export interface WorkspaceSpaceSession {
  id: string;
  title: string;
  pinned: boolean;
  parentChatId?: string | null;
  messageCount?: number;
  webhookCount?: number;
  projectId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SpacesSessionsPage {
  data: WorkspaceSpaceSession[];
  meta: PageMeta;
}

export interface ChatSearchHit {
  chatId: string;
  inherited: boolean;
  question: string;
  answer: string;
  snippet: string;
  createdAt: string;
}

export interface SpaceStats {
  projectId: string;
  generatedAt: string;
  totals: {
    chats: number;
    messages: number;
    userMessages: number;
    assistantMessages: number;
    tokensInput: number;
    tokensOutput: number;
    tokensTotal: number;
    costUsd: number;
    activeDays: number;
    currentStreak: number;
    longestStreak: number;
    firstActivityAt: string | null;
    lastActivityAt: string | null;
    workMs: number;
    workRuns: number;
  };
  dailyActivity: { date: string; messages: number; tokens: number; workMs: number }[];
  topChats: {
    id: string;
    title: string;
    messages: number;
    tokens: number;
    createdAt: string;
    lastActivityAt: string | null;
    workMs: number;
    avgRunMs: number;
  }[];
}

export interface ChatSharePayload {
  enabled: boolean;
  hash: string | null;
  url: string | null;
  passwordProtected: boolean;
  expiresAt?: string | null;
  expired?: boolean;
}

export interface MessagesWindowResult {
  messages: WorkspaceMessage[];
  total: number;
}

export interface AppendMessageResult {
  chat: WorkspaceSession;
  message: WorkspaceMessage;
}


export const RUN_STATUSES = [
  'created',
  'running',
  'recovering',
  'waiting-user',
  'finalizing',
  'completed',
  'cancelled',
  'failed-system',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

const LIVE_STATUSES = new Set<string>(['created', 'running', 'recovering', 'waiting-user', 'finalizing']);

export function isLiveStatus(status: string | null | undefined): boolean {
  return typeof status === 'string' && LIVE_STATUSES.has(status);
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  return typeof status === 'string' && !LIVE_STATUSES.has(status);
}

export interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cost?: number;
}

export interface RunRecord {
  id: string;
  chatId: string | null;
  parentRunId: string | null;
  status: RunStatus;
  live?: boolean;
  request: unknown;
  checkpointVersion: number;
  result?: unknown;
  termination?: RunTermination;
  createdAt: number;
  updatedAt: number;
  durationMs?: number;
  usage?: RunUsage;
}

interface RunTermination {
  reason: string;
  explanation: string;
  goalSatisfied: boolean;
  criteriaSatisfied: number;
  criteriaTotal: number;
  outstandingBlockers: readonly string[];
  terminatedAt: number;
}

export interface RunUiEvent {
  sequence: number;
  type: string;
  payload: unknown;
  atMs?: number;
}

export interface RunTrace {
  run: RunRecord;
  children: RunRecord[];
  events: RunUiEvent[];
}

export interface RunStartReceipt {
  runId: string;
  chatId: string;
  status: 'running';
}

export interface MessageContentPart {
  type: 'text' | 'attachment' | 'image';
  text?: string;
  name?: string;
  mediaType?: string;
  size?: number;
  base64?: string;
  truncated?: boolean;
}

export interface RunMessagesEntry {
  role: MessageRole;
  content: MessageContentPart[];
}


export type InteractionKind = 'capability-confirmation' | 'user-question' | 'credential-setup';

export type InteractionStatus = 'pending' | 'resolved' | 'consumed' | 'cancelled';

export interface RunInteraction {
  id: string;
  runId: string;
  kind: InteractionKind;
  stableKey: string;
  request: unknown;
  context: unknown;
  checksum: string;
  status: InteractionStatus;
  resolution?: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface ToolConfirmationRequest {
  confirmationId: string;
  stepId?: string;
  connectorName: string;
  capabilityName: string;
  argumentsPreview: string;
  allowApproveAlways: boolean;
}


export interface UserQuestionOption {
  label: string;
  description: string;
}

export interface UserQuestionChoiceField {
  kind: 'choice';
  header: string;
  question: string;
  options: UserQuestionOption[];
  multiSelect: boolean;
}

export interface UserQuestionTextField {
  kind: 'text';
  header: string;
  question: string;
  multiline: boolean;
}

export type UserQuestionField = UserQuestionChoiceField | UserQuestionTextField;

export interface UserQuestionRequest {
  questionId: string;
  stepId?: string;
  questions: UserQuestionField[];
}

export interface CredentialSetupRequest {
  setupId: string;
  connector: { slug: string; name: string; authorizeUrl?: string; setupInstructions?: string };
  reason?: string;
  mode?: 'connect' | 'reconnect';
}


export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  is_personal: boolean;
  plan: string;
  plan_label?: string;
  my_role: string | null;
  effective_permissions: string[];
}