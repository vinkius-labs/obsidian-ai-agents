import { MarkdownRenderChild, MarkdownView, Plugin, Notice, addIcon, requireApiVersion, TFile, TFolder } from 'obsidian';
import type { App, PluginManifest, TAbstractFile, WorkspaceLeaf } from 'obsidian';
import { AttachFileModal, readFileAsAttachment, folderManifestAttachment, selectionAttachment, vaultFileRoute, attachmentsCeilingMessage, MAX_ATTACHMENTS_PER_MESSAGE } from './attachments';
import { AuthManager, type AuthState } from './auth';
import { SecretStorage } from './secrets';
import { VinkiusClient } from './client';
import { DebugLog, type DebugSink } from './debug-log';
import { VinkiusStore, type RunWatch, type StoreEvent } from './state';
import { KnowledgeSync, knowledgeStatusLine, SYNC_PLAN_UNAVAILABLE, SYNC_QUOTA_EXCEEDED, type KnowledgeSyncState, type KnowledgeVaultRead } from './knowledge-sync';
import { knowledgeFileRefusal, isAsciiName } from './knowledge-files';
import { commitRun, appendTranscript, transcriptPathFor } from './artifacts';
import { COMMANDS_FOLDER, CommandLibrary, type SavedCommand } from './commands';
import { openQuickAsk } from './views/quick-ask';
import type { QuickRunDeps } from './quick-run';
import { renderA2ui, type SurfaceActions } from './a2ui/render';
import { resolvePlace, routeGeometry } from './a2ui/services';
import { openExternal } from './external';
import { LoginModal } from './views/login';
import { SessionsView, SIDEBAR_VIEW_TYPE } from './views/sidebar';
import { ChatView, CHAT_VIEW_TYPE } from './views/chat';
import { KnowledgePanelView, KNOWLEDGE_VIEW_TYPE } from './views/knowledge';
import { BRAND_ICON_NAME, BRAND_ICON_CONTENT, BOOK_ICON_NAME, BOOK_ICON_CONTENT } from './views/brand';
import { KNOWLEDGE_PERSIST_FLUSH_MS } from './config';
import { VinkiusSettingTab } from './views/settings';
import type { SurfaceContext } from './views/context';
import type { RunRecord, WorkspaceAttachment } from './types';

export interface VinkiusData {
  /** Legacy plaintext fallback for devices without a keychain (mobile):
   *  the keychain-protected desktop path never writes this. */
  auth?: AuthState;
  sidebar?: { sections?: Record<string, boolean> };
  /** The settings and per-org maps of the knowledge sync (the map is what
   *  makes the sync resumable across restarts). */
  knowledge?: KnowledgeSyncState | null;
  /** The scratch session Quick Ask runs in, across restarts. */
  quickAskSession?: string;
  /** The 'Include the active note' preference, shared by the quick surfaces. */
  quickAskNote?: boolean;
}

export default class VinkiusPlugin extends Plugin {
  readonly auth: AuthManager;
  readonly client: VinkiusClient;
  readonly debug: DebugLog;
  /** Keychain-backed storage for the auth tokens: the desktop path keeps
   *  them out of the vault entirely; devices without a keychain fall back
   *  to the plaintext data.json field (see `VinkiusData.auth`). */
  readonly secrets: SecretStorage;
  readonly store: VinkiusStore;
  /** The saved-command library: Markdown files under Vinkius/Commands/. */
  readonly commands: CommandLibrary;
  /** The scratch session Quick Ask runs in, persisted across restarts. */
  private scratchChatId: string | null = null;
  /** The 'Include the active note' preference, persisted across restarts. */
  private includeNote = false;
  /** id -> command path, for the dynamic palette registrations. */
  private readonly registeredCommands = new Map<string, string>();
  /** The vault-to-library sync engine (the plugin's one connection to the
   *  knowledge pipeline; the maps persist in data.json). */
  readonly knowledgeSync: KnowledgeSync;
  /** The controls every A2UI surface drives. Owned once by the plugin so the
   * chat view and any note-hosted surface (artifacts, transcripts) fire the
   * same actions through the same renderer. */
  private readonly surfaceActions: SurfaceActions = {
    onPrompt: (text) => void this.sendFromSurface(text),
    onOpen: (url) => openExternal(url),
    // The map's place-to-coordinate and route lookups (Nominatim, OSRM): the
    // host supplies them, so a live map resolves names and drives.
    geo: { resolvePlace, routeGeometry },
  };
  private statusBar: HTMLElement | null = null;
  private knowledgePersistTimer: number | null = null;

  constructor(app: App, manifest: PluginManifest) {
    super(app, manifest);
    this.auth = new AuthManager();
    this.client = new VinkiusClient(this.auth);
    this.debug = new DebugLog();
    this.secrets = new SecretStorage(this.app, (event, detail) => this.debug.log(event, detail));
    this.auth.onStateChanged = () => this.persistAuthState();
    this.store = new VinkiusStore(this.client, this.debug);
    this.store.onSectionsChanged = () => void this.saveState();
    this.commands = new CommandLibrary(this.app.vault, this.app.fileManager);
    this.knowledgeSync = KnowledgeSync.create(this.client, this.knowledgeVault(), (line) => this.debug.log('knowledge sync', line));
    this.knowledgeSync.setOnChange(() => {
      if (this.statusBar !== null) this.renderStatusBar(this.statusBar);
      this.scheduleKnowledgePersist();
    });
  }

  /** The vault reads the sync engine performs: a bounded list plus the two
   *  byte reads (text for the inline arm, bytes for the multipart arm). */
  private knowledgeVault(): KnowledgeVaultRead {
    return {
      configDir: this.app.vault.configDir,
      listFiles: () =>
        this.app.vault
          .getFiles()
          .filter((file): file is TFile => file instanceof TFile)
          .map((file) => ({ path: file.path, name: file.name, size: file.stat.size })),
      readText: (path) => this.app.vault.adapter.read(path),
      readBytes: async (path) => new Uint8Array(await this.app.vault.adapter.readBinary(path)),
    };
  }

  onload(): void {
    this.registerView(SIDEBAR_VIEW_TYPE, (leaf) => new SessionsView(leaf, this.surface()));
    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this.surface()));
    this.registerView(KNOWLEDGE_VIEW_TYPE, (leaf) => new KnowledgePanelView(leaf, this.surface()));
    this.addSettingTab(new VinkiusSettingTab(this.app, this));

    this.debug.setSink(vaultDebugSink(this.app));
    this.debug.log('plugin loaded', `v${this.manifest.version}`);
    this.debug.log('renderer origin', rendererOrigin());

    addIcon(BRAND_ICON_NAME, BRAND_ICON_CONTENT);
    addIcon(BOOK_ICON_NAME, BOOK_ICON_CONTENT);
    this.addRibbonIcon(BRAND_ICON_NAME, 'Open Vinkius', () => {
      this.openSessionsSidebar();
    });

    // The sessions view opens itself in the left sidebar by default: the tab
    // rides its own robot icon next to the built-in tabs, so the plugin has a
    // door that appears without any setting, click, or chrome. If the leaf
    // already lives in the workspace, it stays as the user left it.
    this.app.workspace.onLayoutReady(() => {
      if (this.app.workspace.getLeavesOfType(SIDEBAR_VIEW_TYPE).length === 0) this.openSessionsSidebar();
    });

    // One renderer for every A2UI fence in the vault: artifacts and session
    // transcripts land as notes, and this processor paints their fences
    // through the same surface renderer the chat view uses, with the same
    // plugin-owned controls.
    this.registerMarkdownCodeBlockProcessor('a2ui', (source, el, ctx) => {
      const lifecycle = new MarkdownRenderChild(el);
      ctx.addChild(lifecycle);
      const fence = el.createDiv('a2ui-fence');
      renderA2ui(fence, source, this.surfaceActions, this.app, lifecycle, this.client);
    });

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        menu.addItem((item) => {
          item.setTitle('Add to Vinkius context').setIcon(BRAND_ICON_NAME).onClick(() => {
            void this.attachVaultNodes([file]);
          });
        });
      }),
    );

    this.registerEvent(
      this.app.workspace.on('files-menu', (menu, files) => {
        if (files.length === 0) return;
        menu.addItem((item) => {
          item.setTitle('Add to Vinkius context').setIcon(BRAND_ICON_NAME).onClick(() => {
            void this.attachVaultNodes(files);
          });
        });
      }),
    );

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor, info) => {
        if (!editor.somethingSelected()) return;
        const file = info.file ?? this.app.workspace.getActiveFile();
        if (file === null) return;
        menu.addItem((item) => {
          item
            .setSection('selection-link')
            .setTitle('Add selection to Vinkius context')
            .setIcon(BRAND_ICON_NAME)
            .onClick(() => {
              this.attachSelection(file, editor.getSelection());
            });
        });
      }),
    );

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu) => {
        if (this.quickAskBlock() !== null) return;
        for (const command of this.commands.list()) {
          if (!command.contextMenu) continue;
          const path = command.path;
          menu.addItem((item) => {
            item.setSection('vinkius-quick-commands').setTitle(command.name).setIcon(BRAND_ICON_NAME).onClick(() => this.runSavedCommandById(path));
          });
        }
        menu.addItem((item) => {
          item.setSection('vinkius-quick-commands').setTitle('Quick ask').setIcon(BRAND_ICON_NAME).onClick(() => this.runQuickAsk());
        });
      }),
    );

    // The quick-ask command watcher: vault events under Vinkius/Commands
    // refresh the library and the palette registrations. The knowledge sync
    // keeps its own listeners on the same events.
    this.registerEvent(this.app.vault.on('create', (file) => this.onCommandsVaultEvent(file.path)));
    this.registerEvent(this.app.vault.on('modify', (file) => this.onCommandsVaultEvent(file.path)));
    this.registerEvent(this.app.vault.on('delete', (file) => this.onCommandsVaultEvent(file.path)));
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        this.onCommandsVaultEvent(file.path);
        this.onCommandsVaultEvent(oldPath);
      }),
    );

    this.statusBar = this.addStatusBarItem();
    this.register(() => this.statusBar?.detach());

    // The knowledge sync's watcher: the vault emits for files and folders
    // alike; folders carry no extension and the engine filters them out, but
    // the exclude-of-own-writes default (Vinkius/**) must stay the first
    // guard against the auto-write loop.
    this.registerEvent(this.app.vault.on('create', (file) => this.onVaultChanged(file)));
    this.registerEvent(this.app.vault.on('modify', (file) => this.onVaultChanged(file)));
    this.registerEvent(this.app.vault.on('delete', (file) => this.onVaultDeleted(file)));
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        this.knowledgeSync.queueRemove(oldPath);
        this.onVaultChanged(file);
      }),
    );

    this.connectStore((event) => {
      this.debug.log('store event', event);
      if (event === 'signed-out') this.startLogin();
      if (event === 'changed' && this.statusBar !== null) this.renderStatusBar(this.statusBar);
    });

    this.register(() => {
      if (this.knowledgePersistTimer !== null) window.clearTimeout(this.knowledgePersistTimer);
      this.store.dispose();
      this.knowledgeSync.dispose();
      void this.saveState();
    });

    this.registerCommands();

    void this.bootstrap();
  }

  private surface(): SurfaceContext {
    return {
      store: this.store,
      refresh: this.client,
      client: this.client,
      knowledgeSync: this.knowledgeSync,
      isSignedIn: () => this.auth.isSignedIn(),
      actions: this.surfaceActions,
      commands: this.commands,
      openChat: (chatId) => {
        void this.openChatView();
        void this.store.openSession(chatId);
      },
      signIn: () => this.startLogin(),
    };
  }

  private connectStore(onEvent: (event: StoreEvent) => void): void {
    this.store.setFinalizeHandler(async (watch, run) => {
      await this.finalizeRun(watch, run);
    });
    this.store.setUserTurnHandler(async (text) => {
      await this.writeTranscript('user', text);
    });
    this.store.subscribe(onEvent);
  }

  private async bootstrap(): Promise<void> {
    const data = (await this.loadData()) as VinkiusData | null;
    // Keychain first: the sealed state owns the session, and the plaintext
    // copy never overwrites it. The plaintext migrates into the keychain
    // only when the keychain holds nothing, and it leaves the vault either
    // way; if the seal fails, the legacy copy stays (old behavior).
    const sealed = this.secrets.load();
    if (data?.auth !== undefined && this.secrets.isAvailable()) {
      if (sealed !== null) {
        data.auth = undefined;
        await this.saveData(data);
      } else {
        try {
          this.secrets.save(data.auth);
          data.auth = undefined;
          await this.saveData(data);
        } catch (error) {
          this.debug.log('auth migration failed', error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (!this.secrets.isAvailable()) {
      new Notice('Vinkius: no secure keychain on this device; the sign-in token stays in the vault data file.');
    }
    this.auth.load(sealed ?? data?.auth ?? null);
    this.store.restoreSections(data?.sidebar?.sections ?? null);
    this.knowledgeSync.load(data?.knowledge ?? null, this.auth.getActiveOrgId());
    this.scratchChatId = data?.quickAskSession ?? null;
    this.includeNote = data?.quickAskNote ?? false;
    void this.refreshCommands();

    if (this.auth.isSignedIn()) {
      try {
        const orgs = await this.client.listOrganizations();
        const activeOrgId = this.auth.getActiveOrgId();
        const chosen = orgs.some((org) => org.id === activeOrgId) ? activeOrgId : await this.client.pickDefaultOrgId(orgs);
        if (chosen !== null) {
          this.auth.setActiveOrgId(chosen);
          this.knowledgeSync.setOrg(chosen);
          await this.store.refresh();
          this.debug.log('workspace loaded', this.store.getActiveChatId() ?? 'no chat');
          await this.openChatView();
          return;
        }
      } catch (error) {
        this.debug.log('bootstrap failed', error instanceof Error ? error.message : String(error));
      }
    }
    this.startLogin();
  }

  private registerCommands(): void {
    this.addCommand({ id: 'new-session', name: 'New session', callback: () => void this.store.createSession() });
    this.addCommand({
      id: 'open-session',
      name: 'Open sessions',
      callback: () => this.openSessionsSidebar(),
    });
    this.addCommand({ id: 'delegate', name: 'Delegate to agent', callback: () => this.delegateToAgent() });
    this.addCommand({ id: 'attach-context', name: 'Attach context from the vault', callback: () => this.attachContext() });
    this.addCommand({ id: 'attach-selection', name: 'Attach selection to session', callback: () => this.attachEditorSelection() });
    this.addCommand({ id: 'stop-run', name: 'Stop run', callback: () => void this.store.abort() });
    this.addCommand({
      id: 'quick-ask',
      name: 'Quick ask',
      checkCallback: (checking): boolean => {
        const available = this.quickAskBlock() === null;
        if (checking) return available;
        this.runQuickAsk();
        return true;
      },
    });
    this.addCommand({
      id: 'knowledge-sync',
      name: 'Sync vault to knowledge library',
      callback: () => void this.syncNow(),
    });
    this.addCommand({
      id: 'knowledge-panel',
      name: 'Open knowledge library',
      callback: () => void this.openKnowledgeView(),
    });
  }

  /** Shows the knowledge panel in the left sidebar: the sessions view owns the
   *  same rail, so the panel replaces it only when it is the live view there. */
  private async openKnowledgeView(): Promise<void> {
    const workspace = this.app.workspace;
    if (requireApiVersion('1.7.2')) {
      await workspace.ensureSideLeaf(KNOWLEDGE_VIEW_TYPE, 'left', { active: true, reveal: true });
      return;
    }
    const leaf = workspace.getLeftLeaf(false);
    if (leaf !== null && leaf !== undefined) await leaf.setViewState({ type: KNOWLEDGE_VIEW_TYPE, active: true });
  }

  /** The sessions view is the left rail's own, the same one the 'Open sessions'
   *  command and the load-time open land: one owner, one surface, the reveal,
   *  the reuse, and the version floor shared by all routes. */
  private openSessionsSidebar(): void {
    const workspace = this.app.workspace;
    if (requireApiVersion('1.7.2')) {
      void workspace.ensureSideLeaf(SIDEBAR_VIEW_TYPE, 'left', { active: true, reveal: true });
      return;
    }
    const leaf = workspace.getLeftLeaf(false);
    if (leaf !== null && leaf !== undefined) void leaf.setViewState({ type: SIDEBAR_VIEW_TYPE, active: true });
  }

  /** The watcher's landing points: files queue, deletions release the remote
   *  row (rename = release old + queue new). */
  private onVaultChanged(file: TAbstractFile): void {
    if (file instanceof TFile) this.knowledgeSync.queue(file.path);
  }

  private onVaultDeleted(file: TAbstractFile): void {
    if (file instanceof TFile) this.knowledgeSync.queueRemove(file.path);
  }

  /* The quick-ask library refresh: any vault event under Vinkius/Commands
   * re-reads the folder and re-syncs the palette registrations. */
  private onCommandsVaultEvent(path: string): void {
    if (!this.commands.isCommandsPath(path)) return;
    void this.refreshCommands();
  }

  private async refreshCommands(): Promise<void> {
    await this.commands.load();
    this.syncCommandRegistrations();
  }

  /** One palette command per saved file: the id follows the path, so a hotkey
   *  survives edits but not renames (the file is gone). */
  private syncCommandRegistrations(): void {
    const desired = new Map<string, SavedCommand>();
    for (const command of this.commands.list()) desired.set(commandIdFor(command.path), command);
    for (const id of [...this.registeredCommands.keys()]) {
      if (desired.has(id)) continue;
      this.registeredCommands.delete(id);
      if (requireApiVersion('1.7.2')) this.removeCommand(id);
    }
    for (const [id, command] of desired) {
      if (this.registeredCommands.has(id)) continue;
      this.registeredCommands.set(id, command.path);
      const path = command.path;
      this.addCommand({
        id,
        name: command.name,
        callback: () => this.runSavedCommandById(path),
      });
    }
  }

  private runSavedCommandById(path: string): void {
    const command = this.commands.list().find((item) => item.path === path);
    if (command === undefined) {
      new Notice(`The command file is no longer in ${COMMANDS_FOLDER}.`);
      void this.refreshCommands();
      return;
    }
    this.runSavedCommand(command);
  }

  private runSavedCommand(command: SavedCommand): void {
    const block = this.quickAskBlock();
    if (block !== null) {
      new Notice(block);
      return;
    }
    const editor = this.app.workspace.activeEditor?.editor ?? null;
    const file = this.app.workspace.getActiveFile();
    const selection = editor?.getSelection() ?? '';
    const notePath = file?.path ?? null;
    openQuickAsk(this.app, {
      title: command.name,
      seed: this.commands.resolve(command, { selection, notePath }),
      selection,
      notePath,
      deps: this.quickRunDeps(),
      getScratchChatId: () => this.scratchChatId,
      onScratchCreated: (chatId) => this.setScratchChat(chatId),
      model: command.model,
      includeNoteDefault: this.includeNote,
      onIncludeNoteChange: (on) => this.setIncludeNote(on),
    });
  }

  private runQuickAsk(): void {
    const block = this.quickAskBlock();
    if (block !== null) {
      new Notice(block);
      return;
    }
    const editor = this.app.workspace.activeEditor?.editor ?? null;
    const file = this.app.workspace.getActiveFile();
    openQuickAsk(this.app, {
      title: 'Quick ask',
      seed: '',
      selection: editor?.getSelection() ?? '',
      notePath: file?.path ?? null,
      deps: this.quickRunDeps(),
      getScratchChatId: () => this.scratchChatId,
      onScratchCreated: (chatId) => this.setScratchChat(chatId),
      includeNoteDefault: this.includeNote,
      onIncludeNoteChange: (on) => this.setIncludeNote(on),
    });
  }

  /** The blockers the quick surfaces share: signed in, workspace loaded, and
   *  not reading in preview (the quick ask edits, so the reader stays out). */
  private quickAskBlock(): string | null {
    if (!this.auth.isSignedIn()) return 'Sign in to Vinkius to ask.';
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view !== null && view.getMode() === 'preview') return 'Quick ask needs a note in edit mode.';
    if (this.store.getSnapshot() === null) return 'Wait for the workspace to load.';
    return null;
  }

  private setScratchChat(chatId: string): void {
    this.scratchChatId = chatId;
    void this.saveState();
  }

  private setIncludeNote(on: boolean): void {
    this.includeNote = on;
    void this.saveState();
  }

  private quickRunDeps(): QuickRunDeps {
    return { client: this.client, store: this.store, debug: this.debug, vault: this.app.vault };
  }

  /** The sync map is the resumable state: persist it on a debounce, so a
   *  crash or a quick close does not lose uploads that already rode. */
  private scheduleKnowledgePersist(): void {
    if (this.knowledgePersistTimer !== null) return;
    this.knowledgePersistTimer = window.setTimeout(() => {
      this.knowledgePersistTimer = null;
      void this.saveState();
    }, KNOWLEDGE_PERSIST_FLUSH_MS);
  }

  /** The manual sync entry (the command and the Settings pane share it). */
  async syncNow(): Promise<void> {
    if (!this.auth.isSignedIn()) {
      new Notice('Sign in to Vinkius to sync the vault.');
      return;
    }
    const settings = this.knowledgeSync.getSettings();
    if (!settings.enabled) {
      new Notice('Knowledge sync is off in the plugin settings.');
      return;
    }
    const report = await this.knowledgeSync.runNow();
    const moved = report.uploaded.length + report.updated.length;
    const status = this.knowledgeSync.getStatus();
    if (status.lastError === SYNC_PLAN_UNAVAILABLE) {
      new Notice('This plan does not include a knowledge library.');
      return;
    }
    if (status.lastError === SYNC_QUOTA_EXCEEDED) {
      new Notice('The library is full on this plan. Free space or upgrade before syncing.');
      return;
    }
    if (moved === 0 && status.lastError === null) {
      new Notice('Knowledge library is up to date.');
    } else if (moved > 0) {
      new Notice(`Knowledge library synced: ${moved} document${moved === 1 ? '' : 's'} moved.`);
    }
  }

  private attachContext(): void {
    new AttachFileModal(this.app, (file) => void this.attachVaultNodes([file])).open();
  }

  private async attachVaultNodes(files: TAbstractFile[]): Promise<void> {
    const attachments: WorkspaceAttachment[] = [];
    for (const file of files) {
      if (file instanceof TFolder) {
        attachments.push(folderManifestAttachment(this.app, file));
        continue;
      }
      if (!(file instanceof TFile)) continue;
      const route = vaultFileRoute({ name: file.name, size: file.stat.size });
      if (route === 'knowledge') {
        // The document pipeline: upload, bind, RAG-read. The gates run before
        // the read: a refused file loads no byte into memory (the store
        // re-checks and carries the reason on the attachment card).
        const refused =
          knowledgeFileRefusal({ name: file.name, size: file.stat.size }) !== null || !isAsciiName(file.name);
        const bytes = refused
          ? new Uint8Array(0)
          : new Uint8Array(await this.app.vault.adapter.readBinary(file.path));
        await this.store.attachKnowledgeFile({ path: file.path, name: file.name, size: file.stat.size }, bytes);
        continue;
      }
      if (attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
        new Notice(`${attachmentsCeilingMessage()} Extras were not added.`);
        break;
      }
      // The inline route: small text rides the message; the rejected set
      // (unknown types, images above 5 MB) reports its refusal here.
      const attachment = await readFileAsAttachment(this.app, file);
      if (attachment !== null) attachments.push(attachment);
    }
    if (attachments.length === 0) return;
    this.store.addAttachments(attachments);
    await this.openChatView();
  }

  private attachEditorSelection(): void {
    const editor = this.app.workspace.activeEditor?.editor;
    const file = this.app.workspace.getActiveFile();
    if (editor === undefined || file === null) {
      new Notice('Open a note to attach its selection.');
      return;
    }
    if (!editor.somethingSelected()) {
      new Notice('Select the passage to attach.');
      return;
    }
    this.attachSelection(file, editor.getSelection());
  }

  private attachSelection(file: TFile, selection: string): void {
    const attachment = selectionAttachment(file, selection);
    if (attachment === null) return;
    this.store.addAttachments([attachment]);
    void this.openChatView();
  }

  private delegateToAgent(): void {
    const editor = this.app.workspace.activeEditor?.editor ?? null;
    if (editor === null) {
      new Notice('Open a note to delegate its selection.');
      return;
    }
    const selected = editor.getSelection();
    const text = selected.trim() === '' ? editor.getValue() : selected;
    if (text.trim() === '') {
      new Notice('The note is empty.');
      return;
    }
    this.store.primeComposer(text.trim());
    void this.openChatView();
  }

  startLogin(): void {
    new LoginModal(this.app, this.auth, () => void this.afterSignIn()).open();
  }

  private async afterSignIn(): Promise<void> {
    await this.saveState();
    try {
      const orgs = await this.client.listOrganizations();
      const chosen = await this.client.pickDefaultOrgId(orgs);
      if (chosen !== null) {
        this.auth.setActiveOrgId(chosen);
        this.knowledgeSync.setOrg(chosen);
      }
      await this.store.refresh();
      await this.openChatView();
      new Notice('Signed in to Vinkius.');
    } catch {
      new Notice('Signed in, but the workspace could not load.');
    }
  }

  signOut(): void {
    this.auth.clear();
    // The sync stops with the session: queued paths, armed polls and the
    // org stamp all let go, so nothing rides under a signed-out org. The
    // map persists; a sign-in back into the same org resumes where it left.
    this.knowledgeSync.setOrg(null);
    this.scratchChatId = null;
    if (requireApiVersion('1.7.2')) {
      for (const id of this.registeredCommands.keys()) this.removeCommand(id);
    }
    this.registeredCommands.clear();
    void this.saveState();
    void this.openChatView();
  }

  async switchOrg(orgId: string): Promise<void> {
    this.auth.setActiveOrgId(orgId);
    this.knowledgeSync.setOrg(orgId);
    await this.saveState();
    await this.store.refresh();
    await this.openChatView();
  }

  /** Seals the current auth state into the keychain (or clears it on
   *  sign-out), so a rotated token is never held only in memory. Devices
   *  without a keychain keep the data.json fallback, which saveState
   *  rewrites on every change. */
  private persistAuthState(): void {
    if (!this.secrets.isAvailable()) return;
    try {
      this.secrets.save(this.auth.getState());
    } catch (error) {
      this.debug.log('secret write failed', error instanceof Error ? error.message : String(error));
    }
  }

  async saveState(): Promise<void> {
    const persisted: VinkiusData = {
      sidebar: { sections: this.store.getSections() },
      knowledge: this.knowledgeSync.save(),
      quickAskSession: this.scratchChatId ?? undefined,
      quickAskNote: this.includeNote,
    };
    // The keychain path keeps the vault clean; only the fallback writes
    // tokens into data.json.
    if (!this.secrets.isAvailable()) persisted.auth = this.auth.getState() ?? undefined;
    await this.saveData(persisted);
  }

  private async finalizeRun(watch: RunWatch, run: RunRecord): Promise<void> {
    await commitRun(this.app.vault, {
      runId: run.id,
      status: run.status,
      cost: run.usage?.cost,
      durationMs: run.durationMs,
      sessionId: watch.chatId,
      sessionTitle: this.sessionTitle(watch.chatId),
      projectSlug: this.snapshotProject(),
      content: watch.projection.content,
    });
  }

  private async writeTranscript(role: 'user' | 'assistant', content: string): Promise<void> {
    const path = transcriptPathFor(this.snapshotProject(), this.sessionTitle(this.store.getActiveChatId()));
    await appendTranscript(this.app.vault, path, role, content);
  }

  private snapshotProject(): string {
    const snapshot = this.store.getSnapshot();
    if (snapshot === null) return 'space';
    const project = snapshot.projects.find((item) => item.id === snapshot.activeProjectId);
    return project?.name ?? 'space';
  }

  private sessionTitle(chatId: string | null): string {
    const snapshot = this.store.getSnapshot();
    if (snapshot === null || chatId === null) return 'session';
    for (const project of snapshot.projects) {
      const chat = project.chats.find((item) => item.id === chatId);
      if (chat !== undefined) return chat.title;
    }
    return 'session';
  }

  private renderStatusBar(statusBar: HTMLElement): void {
    const live = this.store.getLiveRun();
    const running = live !== null && !live.terminal;
    statusBar.setText(
      knowledgeStatusLine(
        running,
        this.auth.isSignedIn(),
        this.knowledgeSync.getSettings().enabled,
        this.knowledgeSync.getStatus(),
      ),
    );
  }

  private async openChatView(): Promise<void> {
    const workspace = this.app.workspace;
    const live = workspace.getLeavesOfType(CHAT_VIEW_TYPE).find((leaf) => this.chatLeafIsLive(leaf));
    if (live !== undefined) {
      if (requireApiVersion('1.7.2')) await workspace.revealLeaf(live);
      return;
    }
    workspace.detachLeavesOfType(CHAT_VIEW_TYPE);
    if (requireApiVersion('1.7.2')) {
      await workspace.ensureSideLeaf(CHAT_VIEW_TYPE, 'right', { active: true, reveal: true });
      return;
    }
    const dock = workspace.getRightLeaf(false);
    if (dock !== null && dock !== undefined) {
      await dock.setViewState({ type: CHAT_VIEW_TYPE, active: true });
      if (requireApiVersion('1.7.2')) await workspace.revealLeaf(dock);
      return;
    }
    new Notice('Open the right sidebar to host the Vinkius chat.');
  }

  private chatLeafIsLive(leaf: WorkspaceLeaf): boolean {
    return (
      leaf.view instanceof ChatView &&
      leaf.view.contentEl !== null &&
      leaf.view.contentEl.children.length > 0 &&
      leaf.getRoot() === this.app.workspace.rightSplit
    );
  }

  /** A surface control clicked inside a note: route the prompt into the
   * chat, opening it when none is on screen. */
  private async sendFromSurface(text: string): Promise<void> {
    if (text.trim() === '') return;
    await this.openChatView();
    const leaf = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)
      .find((candidate) => candidate.view instanceof ChatView);
    if (leaf === undefined) return;
    if (requireApiVersion('1.7.2')) await this.app.workspace.revealLeaf(leaf);
    await (leaf.view as ChatView).sendPrompt(text);
  }
}

/** Stable per-path id for the dynamic palette commands: a deterministic
 *  hash of the path, so two files can never collide in the registry. The
 *  palette still shows the file name (addCommand renders `name`), only the
 *  internal id hashes. */
function commandIdFor(path: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < path.length; at += 1) {
    hash ^= path.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return `command-${(hash >>> 0).toString(36)}`;
}

function rendererOrigin(): string {
  try {
    const location = (window as { location?: { origin?: string } }).location;
    return location?.origin ?? 'none';
  } catch {
    return 'none';
  }
}

/** The debug file rides the vault adapter, the same file API Obsidian uses
 *  on desktop and mobile: no Node module crosses the bundle, and every
 *  write lands inside the vault. The appends chain behind the directory
 *  creation, so no line races the mkdir; a failing write stays silent
 *  (the sink contract tolerates it). */
function vaultDebugSink(app: App): DebugSink | null {
  const dir = 'Vinkius';
  const file = `${dir}/debug.log`;
  const adapter = app.vault.adapter;
  let chain: Promise<void> = adapter.mkdir(dir).catch(() => {});
  return (line: string) => {
    chain = chain.then(() => adapter.append(file, `${line}\n`)).catch(() => {});
  };
}