import { App, Notice, PluginSettingTab, Setting, TFile } from 'obsidian';
import type { TextComponent } from 'obsidian';
import type VinkiusPlugin from '../main';
import { COMMANDS_FOLDER, type SavedCommand } from '../commands';
import type { ModelsProvider } from '../types';
import { UPGRADE_URL, WEB_APP_URL } from '../config';
import { openExternal } from '../external';
import { ByokApi } from '../byok';
import { formatBytes, knowledgeUsageLine } from '../format';
import { SYNC_PLAN_UNAVAILABLE, SYNC_QUOTA_EXCEEDED, type SyncStatus } from '../knowledge-sync';
import { KNOWLEDGE_MAX_FILE_BYTES } from '../knowledge-files';
import { ProviderModal, ProviderModelsModal } from './byok-modal';
import { formatRelativeTime } from './session-rows';

export class VinkiusSettingTab extends PluginSettingTab {
  private readonly plugin: VinkiusPlugin;

  constructor(app: App, plugin: VinkiusPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /* Obsidian calls display() to render the tab on hosts below 1.13, where the
   * declarative API does not exist yet. The work lives in renderSettings() so
   * the in-place refreshes below re-render without calling the deprecated
   * display() back.
   *
   * Obsidian 1.13+ can index a settings tab for search through
   * getSettingDefinitions(). Adopting it here needs minAppVersion 1.13, which
   * the 1.4.0 floor forbids, or a full declarative rebuild of a tab that is
   * dominated by modals and async fetches (account, organization, providers,
   * commands), and the test suite carries no coverage for it, so a rebuild
   * would land unverified. The single imperative format stays, the advisory
   * lint is left in place, and settings search is the one thing this floor
   * trades away. */
  display(): void {
    this.renderSettings();
  }

  private renderSettings(): void {
    const { containerEl } = this;
    containerEl.empty();

    this.renderAccount(containerEl);
    this.renderOrganization(containerEl);
    this.renderModel(containerEl);
    this.renderByok(containerEl);
    this.renderVault(containerEl);
    this.renderKnowledge(containerEl);
    this.renderCommands(containerEl);
  }

  private renderAccount(host: HTMLElement): void {
    new Setting(host)
      .setName('Account')
      .setDesc(this.plugin.auth.isSignedIn() ? 'Signed in. Manage your plan in the Vinkius web app.' : 'Not signed in.')
      .addButton((button) => {
        button.setButtonText(this.plugin.auth.isSignedIn() ? 'Sign out' : 'Sign in');
        button.onClick(() => {
          if (this.plugin.auth.isSignedIn()) {
            this.plugin.signOut();
          } else {
            this.plugin.startLogin();
          }
        });
      })
      .addButton((button) => {
        button.setButtonText('Open pricing');
        button.onClick(() => openExternal(UPGRADE_URL));
      });
  }

  private renderOrganization(host: HTMLElement): void {
    if (!this.plugin.auth.isSignedIn()) return;
    new Setting(host)
      .setName('Organization')
      .setDesc('The organization your runs act as. Switching it opens a fresh session.')
      .addDropdown(async (dropdown) => {
        try {
          const orgs = await this.plugin.client.listOrganizations();
          const active = this.plugin.auth.getActiveOrgId();
          dropdown.addOption('', 'Choose an organization');
          for (const org of orgs) dropdown.addOption(org.id, org.name);
          if (active !== null) dropdown.setValue(active);
          dropdown.onChange(async (orgId) => {
            if (orgId !== '') await this.plugin.switchOrg(orgId);
          });
        } catch {
          dropdown.addOption('', 'Could not load organizations');
        }
      });
  }

  private renderModel(host: HTMLElement): void {
    if (!this.plugin.auth.isSignedIn()) return;
    const setting = new Setting(host).setName('Default model').setDesc('Resolving the session pick…');
    void this.fillModelDescription(setting);
  }

  private async fillModelDescription(setting: Setting): Promise<void> {
    const chatId = this.plugin.store.getActiveChatId();
    if (chatId === null) {
      setting.setDesc('Open a session to resolve its model.');
      return;
    }
    try {
      const prefs = await this.plugin.client.modelPrefs(chatId);
      if (prefs === null) {
        setting.setDesc('The runtime chooses the model per run. Your providers appear in the model picker of each session.');
      } else {
        setting.setDesc(`This session is pinned to ${prefs.modelId}. Change it from the model picker in the session bar.`);
      }
    } catch {
      setting.setDesc('The model could not be resolved.');
    }
  }

  private renderByok(host: HTMLElement): void {
    if (!this.plugin.auth.isSignedIn()) return;
    new Setting(host)
      .setName('Your models')
      .setDesc('Connect the providers you already pay for. Keys stay encrypted on Vinkius servers, and only your organization can use them. Runs on your own models never use Vinkius credits; adding models works on any plan, running them requires a paid plan.')
      .addButton((button) => {
        button.setButtonText('Add provider');
        button.onClick(() => this.openProviderModal());
      })
      .addButton((button) => {
        button.setButtonText('Manage on the web');
        button.onClick(() => openExternal(`${WEB_APP_URL}/models`));
      });
    const listSetting = new Setting(host);
    listSetting.settingEl.addClass('vink-byok-list');
    void this.fillProviderRows(listSetting.settingEl);
  }

  private async fillProviderRows(host: HTMLElement): Promise<void> {
    try {
      const snapshot = await this.plugin.client.modelsSnapshot();
      if (snapshot.providers.length === 0) {
        host.createEl('p', { cls: 'vink-field-hint', text: 'No providers yet. Add one to run your own models.' });
        return;
      }
      for (const provider of snapshot.providers) {
        const models = snapshot.configuredModels.filter((entry) => entry.providerId === provider.id);
        const description = models.length === 0
          ? 'No models yet'
          : `${models.length} model${models.length === 1 ? '' : 's'}`;
        new Setting(host)
          .setName(provider.name)
          .setDesc(provider.baseUrl === '' ? description : `${description} · ${provider.baseUrl}`)
          .addButton((button) => {
            button.setButtonText('Manage');
            button.onClick(() => this.openProviderModelsModal(provider));
          });
      }
    } catch {
      host.createEl('p', { cls: 'vink-field-hint', text: 'The providers could not be loaded. Check your connection and reopen settings.' });
    }
  }

  private openProviderModal(): void {
    new ProviderModal(this.app, {
      title: 'Add provider',
      description: 'Choose a provider, point it at its endpoint, and add the models you want to run on it.',
      onClosed: () => void this.refreshByokList(),
      onSubmit: async (draft, models) => {
        await new ByokApi(this.plugin.auth).provisionProvider(draft, models);
      },
    }).open();
  }

  private openProviderModelsModal(provider: ModelsProvider): void {
    new ProviderModelsModal(this.app, {
      provider,
      api: new ByokApi(this.plugin.auth),
      loadSnapshot: () => this.plugin.client.modelsSnapshot(),
      onChanged: () => this.refreshByokList(),
    }).open();
  }

  private async refreshByokList(): Promise<void> {
    await this.plugin.store.refreshModels();
    this.renderSettings();
  }

  private renderVault(host: HTMLElement): void {
    new Setting(host).setName('Vault folders').setDesc('Session transcripts and artifacts land under these.');
    new Setting(host).setName('Sessions').setDesc('Vinkius/Sessions/<space>/<session>.md');
    new Setting(host).setName('Artifacts').setDesc('Vinkius/Artifacts/<run>.md');
  }

  /* The knowledge library: vault files that the server indexes for the agent
   * to read. Off by default, opt-in per organization, with the quota upsell
   * when the plan carries no library. */
  private renderKnowledge(host: HTMLElement): void {
    if (!this.plugin.auth.isSignedIn()) return;
    const settings = this.plugin.knowledgeSync.getSettings();

    new Setting(host)
      .setName('Knowledge library')
      .setDesc('Index the vault so the agent reads it. Files move to the organization library, and the server extracts, chunks and embeds them. Nothing heavy runs inside Obsidian.')
      .addToggle((toggle) => {
        toggle.setValue(settings.enabled);
        toggle.onChange((enabled) => {
          this.plugin.knowledgeSync.setEnabled(enabled);
          void this.plugin.saveState();
        });
      });

    new Setting(host)
      .setName('Sync mode')
      .setDesc('Auto watches the vault and syncs as it changes; Manual waits for an explicit sync.')
      .addDropdown((dropdown) => {
        dropdown.addOption('auto', 'Auto').addOption('manual', 'Manual');
        dropdown.setValue(settings.mode);
        dropdown.onChange((value) => {
          this.plugin.knowledgeSync.updateSettings({ mode: value === 'manual' ? 'manual' : 'auto' });
          void this.plugin.saveState();
        });
      });

    new Setting(host)
      .setName('Folders in scope')
      .setDesc('Directory prefixes to sync, comma separated. Empty syncs the whole vault.')
      .addText((text) => {
        text.setPlaceholder('Notes, projects');
        text.setValue(settings.include.join(', '));
        text.onChange((value) => {
          this.plugin.knowledgeSync.updateSettings({ include: parsePrefixList(value) });
          void this.plugin.saveState();
        });
      });

    new Setting(host)
      .setName('Folders out of scope')
      .setDesc('Directory prefixes to skip. The plugin folders ride by default to keep the sync out of its own writes.')
      .addText((text) => {
        text.setValue(settings.exclude.join(', '));
        text.onChange((value) => {
          this.plugin.knowledgeSync.updateSettings({ exclude: parsePrefixList(value) });
          void this.plugin.saveState();
        });
      });

    new Setting(host)
      .setName('Per-file ceiling')
      .setDesc(`Largest single file the sync uploads, in megabytes. The library itself holds documents up to ${formatBytes(KNOWLEDGE_MAX_FILE_BYTES)}.`)
      .addText((text) => {
        text.setValue(String(Math.round(settings.maxFileBytes / (1024 * 1024))));
        text.inputEl.type = 'number';
        text.onChange((value) => {
          const megabytes = Number(value);
          if (!Number.isFinite(megabytes) || megabytes <= 0) return;
          this.plugin.knowledgeSync.updateSettings({ maxFileBytes: megabytes * 1024 * 1024 });
          void this.plugin.saveState();
        });
      });

    const usageSetting = new Setting(host).setName('Library usage').setDesc('Reading the usage…');
    void this.fillKnowledgeUsage(usageSetting);

    new Setting(host)
      .setName('Sync now')
      .setDesc(this.describeSyncStatus(this.plugin.knowledgeSync.getStatus()))
      .addButton((button) => {
        button.setButtonText('Sync now');
        button.onClick(() => void this.plugin.syncNow());
      });
  }

  private async fillKnowledgeUsage(setting: Setting): Promise<void> {
    try {
      const usage = await this.plugin.client.knowledgeUsage();
      setting.setDesc(knowledgeUsageLine(usage));
      if (usage.quotaBytes === 0) {
        setting.addButton((button) => {
          button.setButtonText('See pricing');
          button.onClick(() => openExternal(UPGRADE_URL));
        });
      }
    } catch {
      setting.setDesc('The library usage could not be loaded.');
    }
  }

  private describeSyncStatus(status: SyncStatus): string {
    if (status.syncing) return status.queued > 0 ? `Syncing, ${status.queued} more in line.` : 'Syncing.';
    if (status.lastError === SYNC_PLAN_UNAVAILABLE) return 'The plan on this organization has no knowledge library. Upgrade to index documents.';
    if (status.lastError === SYNC_QUOTA_EXCEEDED) return 'The library is full on this plan. Free space or upgrade to keep syncing.';
    if (status.lastError !== null) return `The last sync hit a problem: ${status.lastError}`;
    if (status.lastRunAt === null) return 'No sync has run yet.';
    return `Last sync ${formatRelativeTime(new Date(status.lastRunAt).toISOString(), Date.now())}.`;
  }

  /* Saved commands: one Markdown file per command under COMMANDS_FOLDER. The
   * settings tab creates, edits, and removes them; the palette and the note
   * menu run them. */
  private renderCommands(host: HTMLElement): void {
    const setting = new Setting(host)
      .setName('Saved commands')
      .setDesc(`Markdown files under ${COMMANDS_FOLDER} run from the note menu, the palette, and the composer's slash menu.`);

    let nameInput: TextComponent | null = null;
    setting.addText((text) => {
      nameInput = text;
      text.setPlaceholder('Command name');
      text.inputEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') void this.createCommand(text.getValue());
      });
    });
    setting.addButton((button) => {
      button.setButtonText('Add');
      button.onClick(() => void this.createCommand(nameInput?.getValue() ?? ''));
    });

    for (const command of this.plugin.commands.list()) {
      new Setting(host)
        .setName(command.name)
        .setDesc(this.describeCommand(command))
        .addButton((button) => {
          button.setButtonText('Edit');
          button.onClick(() => void this.editCommand(command.path));
        })
        .addButton((button) => {
          button.setButtonText('Delete');
          /* The destructive look is a CSS class, not the deprecated setWarning():
           * the same `mod-warning` the rest of the plugin's buttons use, and the
           * one setWarning() itself paints, so it survives on every host. */
          button.buttonEl.addClass('mod-warning');
          button.onClick(() => void this.deleteCommand(command.path));
        });
    }
  }

  private describeCommand(command: SavedCommand): string {
    if (command.model === null) return 'Runs on the engine default model';
    return `Runs on ${command.model.providerId}/${command.model.modelId}`;
  }

  private async createCommand(name: string): Promise<void> {
    try {
      const file = await this.plugin.commands.create(name);
      this.renderSettings();
      await this.app.workspace.getLeaf(true).openFile(file);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : 'The command could not be created.');
    }
  }

  private async editCommand(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice('The command file is no longer in the vault.');
      void this.renderSettings();
      return;
    }
    try {
      await this.app.workspace.getLeaf(true).openFile(file);
    } catch {
      new Notice('The command could not be opened.');
    }
  }

  private async deleteCommand(path: string): Promise<void> {
    try {
      await this.plugin.commands.remove(path);
      this.renderSettings();
    } catch {
      new Notice('The command could not be removed.');
    }
  }
}

/** A comma (or newline) separated prefix list, trimmed and de-duped. */
function parsePrefixList(value: string): string[] {
  const seen = new Set<string>();
  const prefixes: string[] = [];
  for (const item of value.split(/[,\n]/)) {
    const trimmed = item.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    prefixes.push(trimmed);
  }
  return prefixes;
}