import { ApiError } from './http';
import type {
  KnowledgeDocument,
  KnowledgeDocumentDetail,
  KnowledgeUsage,
} from './knowledge';
import {
  KNOWLEDGE_TEXT_EXTENSIONS,
  extensionOf,
  isAsciiName,
  knowledgeFileRefusal,
  knowledgeContentType,
} from './knowledge-files';
import { describeError } from './format';

/**
 * The vault-to-library sync engine: the plugin's one connection to the
 * knowledge pipeline. It owns a per-organization map of the vault files it
 * uploaded (path -> documentId + content hash), diffs it against the current
 * vault, and pushes the changes to the GLOBAL library the org already reads
 * from every space. The server does the extraction, chunking and embedding
 * (server-side extraction and embeddings); the engine only carries bytes across.
 *
 * What the engine never does: embeddings, tokenization, any file read outside
 * the scope. The map is the only local state, persisted by the plugin (it
 * lives in the same data.json as the sidebar).
 */

/** The sync knobs the Settings owns. */
export interface KnowledgeSyncSettings {
  enabled: boolean;
  /** `auto`: the vault watcher feeds the queue. `manual`: only explicit syncs. */
  mode: 'auto' | 'manual';
  /** Directory prefixes in scope (empty: the whole vault). */
  include: string[];
  /** Directory prefixes out of scope (defaults drop the plugin's own writes). */
  exclude: string[];
  /** A per-file ceiling below the server's (mobile memory), in bytes. */
  maxFileBytes: number;
}

export const KNOWLEDGE_DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The poll cadence and ceiling both pollers share (engine map and composer
 *  attachments), in one place so the budgets cannot drift. */
export const POLL_INTERVAL_MS = 5_000;
export const POLL_MAX_ATTEMPTS = 20;

export function defaultKnowledgeSyncSettings(configDir: string): KnowledgeSyncSettings {
  return {
    enabled: false,
    mode: 'auto',
    include: [],
    /* The plugin's own folder and the vault's config folder (whatever the user
     * named it) stay out of scope; the config folder is the source of truth,
     * never a hardcoded name. */
    exclude: ['Vinkius', configDir, '.trash'],
    maxFileBytes: KNOWLEDGE_DEFAULT_MAX_FILE_BYTES,
  };
}

/** One entry in the map: what the last sync sent for one path. */
export interface KnowledgeSyncEntry {
  contentHash: string;
  documentId: string;
}

/** The persisted state: one map per organization (the library is per org). */
export interface KnowledgeSyncState {
  settings: KnowledgeSyncSettings;
  maps: Record<string, Record<string, KnowledgeSyncEntry>>;
}

/** The outcome of one sync run. */
export interface SyncReport {
  uploaded: string[];
  updated: string[];
  skipped: string[];
}

export interface SyncStatus {
  syncing: boolean;
  lastRunAt: number | null;
  lastError: string | null;
  queued: number;
}

/** Why a run stopped without processing: the plan has no quota, or the quota ran out mid-batch. */
export const SYNC_PLAN_UNAVAILABLE = 'plan-unavailable';
export const SYNC_QUOTA_EXCEEDED = 'quota-exceeded';

const QUOTA_EXCEEDED_CODE = 'knowledge_quota_exceeded';

/** The vault reads the engine performs (the seam the tests stub). */
export interface KnowledgeVaultRead {
  /** The vault's configuration folder (Vault#configDir), never the literal
   * `.obsidian`: the user may point it elsewhere. The sync scope drops it so
   * the app's own settings never ride the wire. */
  configDir: string;
  /** Every file of the vault, with the fields the scope filter and the cap read. */
  listFiles(): Array<{ path: string; name: string; size: number }>;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
}

/** The knowledge calls the engine makes on the client. */
export interface KnowledgeSyncClient {
  knowledgeUsage(): Promise<KnowledgeUsage>;
  knowledgeCreateText(filename: string, content: string, contentType: string): Promise<KnowledgeDocument>;
  knowledgeUpload(filename: string, bytes: Uint8Array): Promise<KnowledgeDocument>;
  knowledgeUpdate(documentId: string, content: string): Promise<KnowledgeDocument>;
  knowledgeDelete(documentId: string): Promise<void>;
  knowledgeStatus(documentId: string): Promise<KnowledgeDocumentDetail>;
}

/** Whether a file rides the inline arm (text) or the multipart arm (binary). */
function isTextPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const extension = extensionOf(name);
  return extension !== '' && KNOWLEDGE_TEXT_EXTENSIONS.includes(extension);
}

/** FNV-1a of the bytes: the change-detection hash (the server's sha256 owns
 *  the upload dedupe; this one only decides whether a file moved). */
export function contentHash(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < bytes.length; at += 1) {
    hash ^= bytes[at] ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Whether one vault path sits inside the configured scope. Extension
 *  filtering is not the scope's job: knowledgeFileRefusal refuses the types
 *  outside the pipeline, and the caller skips what it refuses. */
export function syncFileInScope(path: string, settings: KnowledgeSyncSettings): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (settings.include.length > 0) {
    const inside = settings.include.some((prefix) => {
      const p = prefix.replace(/\\/g, '/');
      return normalized.startsWith(p.endsWith('/') ? p : `${p}/`) || normalized === p;
    });
    if (!inside) return false;
  }
  for (const prefix of settings.exclude) {
    const p = prefix.replace(/\\/g, '/');
    if (normalized.startsWith(p.endsWith('/') ? p : `${p}/`) || normalized === p) return false;
  }
  return true;
}

/** The quota refusal code as a sync stop: one error, two walks (the plan has
 *  no quota, or the batch exhausted the room). */
function isQuotaFailure(error: unknown): boolean {
  return (
    error instanceof Error
    && 'code' in error
    && (error as { code?: string }).code === QUOTA_EXCEEDED_CODE
  );
}

export class KnowledgeSync {
  private settings: KnowledgeSyncSettings;
  /** Per-org maps: `maps[orgId][path]`. Switching the org switches the map. */
  private orgMaps: Record<string, Record<string, KnowledgeSyncEntry>> = {};
  private currentOrgId: string | null = null;
  private readonly pending = new Set<string>();
  private debounceTimer: number | null = null;
  private running = false;
  /** Set on dispose: nothing re-arms after the plugin leaves (poll callbacks
   *  in flight must not re-register once the client is gone). */
  private disposed = false;
  private status: SyncStatus = { syncing: false, lastRunAt: null, lastError: null, queued: 0 };
  private readonly pollTimers = new Map<string, number>();
  private onChange: (() => void) | null = null;

  private constructor(
    private readonly client: KnowledgeSyncClient,
    private readonly vault: KnowledgeVaultRead,
    private readonly debug: (line: string) => void,
  ) {
    this.settings = defaultKnowledgeSyncSettings(this.vault.configDir);
  }

  static create(
    client: KnowledgeSyncClient,
    vault: KnowledgeVaultRead,
    debug: (line: string) => void = () => {},
  ): KnowledgeSync {
    return new KnowledgeSync(client, vault, debug);
  }

  /** Restores the persisted state (settings + maps) and the active org. */
  load(state: Partial<KnowledgeSyncState> | null, orgId: string | null): void {
    const restored = state?.settings;
    this.settings = restored === undefined ? defaultKnowledgeSyncSettings(this.vault.configDir) : { ...defaultKnowledgeSyncSettings(this.vault.configDir), ...restored };
    this.orgMaps = state?.maps ?? {};
    this.currentOrgId = orgId;
  }

  save(): KnowledgeSyncState {
    return { settings: this.settings, maps: this.orgMaps };
  }

  /** The sync map of the active org (empty until the first sync). The record
   *  is created on first touch: a read that returned a throwaway object would
   *  silently drop every map write. */
  getMap(): Record<string, KnowledgeSyncEntry> {
    if (this.currentOrgId === null) return {};
    let existing = this.orgMaps[this.currentOrgId];
    if (existing === undefined) {
      existing = {};
      this.orgMaps[this.currentOrgId] = existing;
    }
    return existing;
  }

  /** Points the engine at another org's library (and map). Pending polls of
   *  the old org stop with the switch: a late answer would land in the wrong
   *  org's map. */
  setOrg(orgId: string | null): void {
    this.currentOrgId = orgId;
    this.cancelQueued();
    for (const timer of this.pollTimers.values()) window.clearTimeout(timer);
    this.pollTimers.clear();
  }

  getSettings(): KnowledgeSyncSettings {
    return this.settings;
  }

  /** Turns the sync on or off. On, a catch-up scan runs right away; off, the
   *  queue drains and stops. */
  setEnabled(enabled: boolean, mode?: 'auto' | 'manual'): void {
    this.settings.enabled = enabled;
    if (mode !== undefined) this.settings.mode = mode;
    if (!enabled) {
      this.cancelQueued();
      this.notify();
      return;
    }
    void this.runNow();
  }

  setOnChange(onChange: (() => void) | null): void {
    this.onChange = onChange;
  }

  /** Applies one settings patch (the Settings pane's knobs) without moving
   *  the pipeline: the queue reruns under the new scope on its next pass. */
  updateSettings(patch: Partial<KnowledgeSyncSettings>): void {
    this.settings = { ...this.settings, ...patch };
    // Manual drains nothing: a queue armed in auto mode must not linger in
    // the status after the switch.
    if (this.settings.mode === 'manual') this.cancelQueued();
    this.notify();
  }

  private notify(): void {
    if (this.onChange !== null) this.onChange();
  }

  getStatus(): SyncStatus {
    return { ...this.status, queued: this.pending.size };
  }

  /** Queues one path for the next debounce pass (the auto mode's watcher). */
  queue(path: string): void {
    if (!this.settings.enabled || this.settings.mode !== 'auto') return;
    this.pending.add(path);
    this.schedule();
  }

  /** Removes one vault path (delete or rename-away): the remote row goes with
   *  it unless another synced path shares the document. */
  queueRemove(path: string): void {
    if (this.currentOrgId === null) return;
    const map = this.getMap();
    const entry = map[path];
    if (entry === undefined) return;
    delete map[path];
    this.releaseDocument(entry);
    this.notify();
  }

  private schedule(): void {
    if (this.debounceTimer !== null) return;
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.processQueue();
    }, 2_000);
  }

  /** A full pass: the vault against the map, uploading what moved. */
  async runNow(): Promise<SyncReport> {
    const report: SyncReport = { uploaded: [], updated: [], skipped: [] };
    if (this.currentOrgId === null || this.running || this.disposed) return report;
    this.running = true;
    const orgAtStart = this.currentOrgId;
    this.status = { ...this.status, syncing: true, lastError: null };
    this.notify();
    try {
      const usage = await this.client.knowledgeUsage();
      const gate = this.planGate(usage);
      if (gate !== null) {
        this.status.lastError = gate;
        return report;
      }
      for (const file of this.vault.listFiles()) {
        // The org stamped at the start owns the whole pass: a switch mid-run
        // stops the loop, and the new org's pass re-scans from its own map.
        if (this.currentOrgId !== orgAtStart) break;
        try {
          await this.syncFile(file.path, file.size, report);
        } catch (error) {
          this.debug(`sync failed: ${file.path}: ${describeError(error)}`);
          this.status.lastError = describeError(error);
          report.skipped.push(file.path);
          if (isQuotaFailure(error)) {
            this.status.lastError = SYNC_QUOTA_EXCEEDED;
            break;
          }
        }
      }
      this.pruneReleased();
      this.status.lastRunAt = Date.now();
    } catch (error) {
      this.status.lastError = describeError(error);
    } finally {
      this.running = false;
      this.status.syncing = false;
      this.reschedulePending();
      this.notify();
    }
    return report;
  }

  /** Stops every poll and clears the queue. */
  dispose(): void {
    this.disposed = true;
    this.cancelQueued();
    for (const timer of this.pollTimers.values()) window.clearTimeout(timer);
    this.pollTimers.clear();
  }

  /* ------------------------------------------------------------------ core */

  private planGate(usage: KnowledgeUsage): string | null {
    if (usage.quotaBytes === 0) return SYNC_PLAN_UNAVAILABLE;
    if (usage.organizationBytes >= usage.quotaBytes) return SYNC_QUOTA_EXCEEDED;
    return null;
  }

  private cancelQueued(): void {
    this.pending.clear();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /** Works the queued paths one at a time. */
  private async processQueue(): Promise<void> {
    // Mode rides the guard too: a debounce armed in auto mode must not drain
    // once the user flips the switch to manual.
    if (this.disposed || !this.settings.enabled || this.settings.mode !== 'auto' || this.running || this.currentOrgId === null) return;
    const paths = [...this.pending];
    this.pending.clear();
    await this.runPaths(paths);
  }

  private async runPaths(paths: string[]): Promise<void> {
    this.running = true;
    const orgAtStart = this.currentOrgId;
    this.status = { ...this.status, syncing: true, lastError: null };
    this.notify();
    try {
      for (const path of paths) {
        // Same stamp as runNow: the pass belongs to the org that armed it.
        if (this.currentOrgId !== orgAtStart) break;
        const file = this.vault.listFiles().find((candidate) => candidate.path === path);
        if (file === undefined) continue; // vanished between queue and pass
        try {
          await this.syncFile(file.path, file.size, null);
        } catch (error) {
          this.debug(`sync failed: ${file.path}: ${describeError(error)}`);
          this.status.lastError = describeError(error);
          if (isQuotaFailure(error)) {
            this.status.lastError = SYNC_QUOTA_EXCEEDED;
            this.cancelQueued();
            break;
          }
        }
      }
      this.status.lastRunAt = Date.now();
    } catch (error) {
      // A failure outside the per-file loop (the vault read itself) still
      // lands in the status, the same channel runNow uses.
      this.status.lastError = describeError(error);
    } finally {
      this.running = false;
      this.status.syncing = false;
      this.reschedulePending();
      this.notify();
    }
  }

  /** Syncs one file against the map: create, update or skip. `report` is the
   *  caller's note of what moved (null inside the queued pass). The scope gate
   *  lives here: both callers (the full pass and the queued one) ride it, so
   *  an out-of-scope path can never reach the wire from either side. */
  private async syncFile(path: string, size: number, report: SyncReport | null): Promise<void> {
    if (!syncFileInScope(path, this.settings)) return;
    if (size > this.settings.maxFileBytes) {
      this.debug(`sync skipped (over the file ceiling): ${path}`);
      if (report !== null) report.skipped.push(path);
      return;
    }
    const name = path.slice(path.lastIndexOf('/') + 1);
    const refusal = knowledgeFileRefusal({ name, size });
    if (refusal !== null) {
      // The server would refuse the same file, so the engine skips it before
      // the round-trip (the reason lands in the debug log, not the vault).
      this.debug(`sync skipped (${refusal}): ${path}`);
      if (report !== null) report.skipped.push(path);
      return;
    }
    if (!isAsciiName(name)) {
      // The multipart part header carries the name as bytes: accented names
      // are safest left alone until the server declares them first-class.
      this.debug(`sync skipped (the file name is not ASCII): ${path}`);
      if (report !== null) report.skipped.push(path);
      return;
    }
    const map = this.getMap();
    const entry = map[path];
    const bytes = await this.vault.readBytes(path);
    const hash = contentHash(bytes);
    // The row's current status, when the entry points at a live row.
    const remote = entry === undefined ? null : await this.readRemoteStatus(entry.documentId);
    if (entry !== undefined && remote === null) {
      // The row is gone (retired or failed past reach): the map returns to new.
      delete map[path];
    }
    if (entry !== undefined && remote !== null && remote.status !== 'failed' && hash === entry.contentHash) {
      return; // unchanged: nothing to send
    }
    if (entry !== undefined && remote !== null && isTextPath(path) && remote.status !== 'failed') {
      const text = await this.vault.readText(path);
      const updated = await this.client.knowledgeUpdate(entry.documentId, text);
      map[path] = { contentHash: hash, documentId: updated.id };
      if (report !== null) report.updated.push(path);
      this.startPoll(path, updated.id);
      return;
    }
    const created = isTextPath(path)
      ? await this.client.knowledgeCreateText(name, await this.vault.readText(path), knowledgeContentType(name))
      : await this.client.knowledgeUpload(name, bytes);
    map[path] = { contentHash: hash, documentId: created.id };
    if (report !== null) report.uploaded.push(path);
    if (entry !== undefined && remote !== null) {
      // The old row leaves only after the fresh one lands: a quota break
      // mid-create would otherwise strand the map on a deleted row. The
      // refcount guard keeps a row another synced path still references.
      this.releaseDocument(entry);
    }
    this.startPoll(path, created.id);
  }

  /** The row's status, or null when the row is gone (a 404). Any other failure
   *  is transient and the error rides out: syncFile's callers skip the file
   *  and the map entry survives, so a blip never recreates a live row. */
  private async readRemoteStatus(documentId: string): Promise<{ status: string } | null> {
    try {
      const detail = await this.client.knowledgeStatus(documentId);
      return { status: detail.document.status };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Removes the remote row (the object and its chunks), except when another
   *  synced path still references the same document. */
  private releaseDocument(entry: KnowledgeSyncEntry): void {
    const map = this.getMap();
    const shared = Object.values(map).some((candidate) => candidate.documentId === entry.documentId);
    if (shared) return;
    void this.releaseDocumentId(entry.documentId);
  }

  private async releaseDocumentId(documentId: string): Promise<void> {
    try {
      await this.client.knowledgeDelete(documentId);
    } catch (error) {
      this.debug(`delete failed: ${documentId}: ${describeError(error)}`);
    }
  }

  /** Polls the document until readable or failed (POLL_INTERVAL_MS apart, up
   *  to POLL_MAX_ATTEMPTS tries). The key lives from schedule to fire: a
   *  second startPoll for the same document never rides beside a live chain
   *  (the guard sees the key), and each fired tick releases the key so the
   *  re-arm can take it again. A poll stamped with the org it started in
   *  stops the moment a different org takes the wheel. */
  private startPoll(path: string, documentId: string, attempts = 0): void {
    if (this.disposed || attempts >= POLL_MAX_ATTEMPTS || this.pollTimers.has(documentId)) return;
    const orgAtStart = this.currentOrgId;
    const live = () => !this.disposed && this.currentOrgId === orgAtStart;
    const timer = window.setTimeout(() => {
      this.pollTimers.delete(documentId);
      if (!live()) return;
      void this.client
        .knowledgeStatus(documentId)
        .then((detail) => {
          if (!live()) return;
          // Only a terminal transition moves the status: a tick past an
          // ingesting row writes nothing to data.json.
          if (detail.document.textReady || detail.document.status === 'failed') this.notify();
          this.startPoll(path, documentId, attempts + 1);
        })
        .catch(() => {
          if (!live()) return;
          this.startPoll(path, documentId, attempts + 1);
        });
    }, POLL_INTERVAL_MS);
    this.pollTimers.set(documentId, timer);
  }

  /** Forgets and releases map entries whose file left the vault: a delete or
   *  rename that raced the queue leaves no row behind (refcount still guards
   *  a shared documentId). */
  private pruneReleased(): void {
    if (this.currentOrgId === null) return;
    const present = new Set(this.vault.listFiles().map((file) => file.path));
    const map = this.getMap();
    for (const path of Object.keys(map)) {
      if (present.has(path)) continue;
      const entry = map[path];
      if (entry === undefined) continue;
      delete map[path];
      this.releaseDocument(entry);
    }
  }

  /** Re-arms the debounce when a pass ended with watcher events still pending
   *  (they arrived while a run was in flight and the pass was skipped). */
  private reschedulePending(): void {
    if (!this.settings.enabled || this.settings.mode !== 'auto' || this.pending.size === 0) return;
    this.schedule();
  }
}

/** The status-bar sentence, whole and pure: the decision order the margin
 *  shows (connection, then a live pass, then the sync knobs, then the plan
 *  and quota stops, then the run history, then honesty about errors), so a
 *  test can assert it without a DOM. */
export function knowledgeStatusLine(running: boolean, signedIn: boolean, enabled: boolean, sync: SyncStatus): string {
  if (!signedIn) return 'Vinkius: not connected';
  if (sync.syncing) return `Vinkius: indexing library${sync.queued > 0 ? ` (${sync.queued} queued)` : ''}`;
  if (!enabled) return running ? 'Vinkius: working' : 'Vinkius';
  if (sync.lastError === SYNC_PLAN_UNAVAILABLE) return 'Vinkius: this plan has no knowledge library';
  if (sync.lastError === SYNC_QUOTA_EXCEEDED) return 'Vinkius: knowledge library is full';
  // Errors before history: a first run that failed says so, it does not read
  // as a clean library.
  if (sync.lastError !== null) {
    return running ? 'Vinkius: working, library needs attention' : 'Vinkius: library needs attention';
  }
  if (sync.lastRunAt === null) return running ? 'Vinkius: working' : 'Vinkius';
  return `${running ? 'Vinkius: working' : 'Vinkius'}, library indexed`;
}