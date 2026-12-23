import { FileManager, Notice, TFile, TFolder, Vault, normalizePath, requireApiVersion } from 'obsidian';
import type { ModelsRef } from './types';

/**
 * Saved commands: one Markdown file per command under `Vinkius/Commands/`.
 * The file is the record: the user owns it, diffs it, syncs it. The plugin
 * only reads, notifies changes, and resolves the prompt's variables.
 */
export const COMMANDS_FOLDER = 'Vinkius/Commands';

export interface SavedCommand {
  /** Normalized vault path of the file; the command id derives from it. */
  path: string;
  /** File name without extension; the palette and menu label. */
  name: string;
  /** The prompt body, variables intact until resolve() runs. */
  prompt: string;
  /** `model: providerId/modelId` in the front matter, when given. */
  model: ModelsRef | null;
  /** Shows in the note right-click menu (`context-menu: true`). */
  contextMenu: boolean;
  /** Reserved for the composer slash menu; the file records it now. */
  slashMenu: boolean;
}

export interface CommandContext {
  /** Current editor selection, '' when nothing is selected. */
  selection: string;
  /** Active note path, null when no note is open. */
  notePath: string | null;
}

const STARTER_COMMANDS: ReadonlyArray<{ name: string; body: string }> = [
  {
    name: 'summarize.md',
    body: 'Summarize {{selection}} in three bullets. Keep each number and each name exactly as written.',
  },
  {
    name: 'improve-writing.md',
    body: 'Rewrite {{selection}} for clarity. Keep the meaning, shorten the sentences, keep the tone.',
  },
];

export class CommandLibrary {
  private readonly commands = new Map<string, SavedCommand>();
  private loading: Promise<void> | null = null;

  constructor(private readonly vault: Vault, private readonly fileManager: FileManager) {}

  /** Scans the folder. The folder (and two starter commands) appears on the
   * first load, so the feature is discoverable from an empty vault. */
  async load(): Promise<void> {
    const inflight = this.loading;
    if (inflight !== null) return inflight;
    const work = this.scan();
    this.loading = work;
    try {
      await work;
    } finally {
      this.loading = null;
    }
  }

  private async scan(): Promise<void> {
    await ensureFolder(this.vault, COMMANDS_FOLDER);
    const folder = this.vault.getAbstractFileByPath(COMMANDS_FOLDER);
    this.commands.clear();
    if (!(folder instanceof TFolder)) return;
    for (const child of folder.children) {
      if (!(child instanceof TFile) || child.extension !== 'md') continue;
      let raw: string;
      try {
        raw = await this.vault.read(child);
      } catch {
        continue; // unreadable file: out of the list, never fatal
      }
      const command = parseCommand(child, raw);
      if (command !== null) this.commands.set(command.path, command);
    }
  }

  list(): SavedCommand[] {
    return [...this.commands.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  /** The event filter the vault watcher applies: only paths under the
   * commands folder (and the folder itself) matter. */
  isCommandsPath(path: string): boolean {
    return path === COMMANDS_FOLDER || path.startsWith(`${COMMANDS_FOLDER}/`);
  }

  /** Fills the template tokens and trims the leftovers. Unknown tokens stay
   * as written, so a future template expands without a migration. */
  resolve(command: SavedCommand, context: CommandContext): string {
    const selection = context.selection.trim();
    const note = context.notePath === null ? '' : context.notePath;
    const selectionToken = selection === '' ? note : selection;
    return command.prompt
      .split('{{selection}}').join(selectionToken)
      .split('{{note}}').join(note)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** Writes a new command file and refreshes the library. Returns the file so
   * the caller can open it in the editor. Throws when the name is unusable or
   * already taken. */
  async create(name: string): Promise<TFile> {
    await ensureFolder(this.vault, COMMANDS_FOLDER);
    const clean = sanitizeCommandName(name);
    if (clean === '') throw new Error('The command needs a name.');
    const path = normalizePath(`${COMMANDS_FOLDER}/${clean}.md`);
    if (this.vault.getAbstractFileByPath(path) !== null) {
      throw new Error(`A command named ${clean} already exists.`);
    }
    const file = await this.vault.create(path, newCommandTemplate());
    await this.load();
    return file;
  }

  /** Trashes a command file and refreshes the library. Only paths under the
   * commands folder are touched: this is the plugin's file-deletion primitive,
   * so a stray path anywhere else must never reach it. Missing files are a
   * no-op, so a stale row never throws. */
  async remove(path: string): Promise<void> {
    if (!this.isCommandsPath(path)) return;
    const file = this.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      // A failed move resolves false (since 1.15.1): the file is still in the
      // vault, so the row must stay. Only an explicit failure skips the
      // refresh; undefined (older hosts) keeps the refresh as it always was.
      if (await this.trash(file) !== false) await this.load();
    }
  }

  /** Deletion respects the user's trash setting, which lives in FileManager
   * (1.6.6 onward). On the pre-1.6.6 floor the setting does not exist, and the
   * forbidden direct Vault primitive is out of reach, so a legacy host is told
   * an update is needed rather than left with a silent no-op. Returns whether
   * the move went through. */
  private async trash(file: TFile): Promise<boolean> {
    if (requireApiVersion('1.6.6')) {
      return this.fileManager.trashFile(file);
    }
    new Notice('Updating the app is required to move a saved command to the trash.');
    return false;
  }
}

/** The starter pair lands once, on the first empty folder, and never again. */
async function ensureFolder(vault: Vault, path: string): Promise<void> {
  if (vault.getAbstractFileByPath(path) !== null) return;
  try {
    await vault.createFolder(path);
  } catch {
    // another writer won the race; the scan below sees the folder
  }
  for (const starter of STARTER_COMMANDS) {
    const target = normalizePath(`${path}/${starter.name}`);
    if (vault.getAbstractFileByPath(target) !== null) continue;
    try {
      await vault.create(target, starter.body);
    } catch {
      // a failed starter must not break the library
    }
  }
}

function parseCommand(file: TFile, raw: string): SavedCommand | null {
  const body = raw.trim();
  if (body === '') return null;
  const front = parseFrontMatter(raw);
  return {
    path: file.path,
    name: file.basename,
    prompt: front.body,
    model: parseModelRef(front.fields.model),
    contextMenu: front.fields['context-menu'] === undefined ? true : truthy(front.fields['context-menu']),
    slashMenu: truthy(front.fields['slash-menu']),
  };
}

interface FrontMatter {
  fields: Record<string, string>;
  body: string;
}

/** The small front-writer: `---` line one to the closing `---`. Anything the
 * parser does not know is ignored, so the file format grows without a
 * migration. */
function parseFrontMatter(raw: string): FrontMatter {
  const lines = raw.split('\n');
  if (lines[0]?.trim() !== '---') return { fields: {}, body: raw };
  const closing = lines.findIndex((line, at) => at > 0 && line.trim() === '---');
  if (closing === -1) return { fields: {}, body: raw };
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, closing)) {
    const split = line.indexOf(':');
    if (split === -1) continue;
    fields[line.slice(0, split).trim()] = line.slice(split + 1).trim().replace(/^["']|["']$/g, '');
  }
  return { fields, body: lines.slice(closing + 1).join('\n').trim() };
}

function parseModelRef(value: string | undefined): ModelsRef | null {
  if (value === undefined) return null;
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return null;
  return { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) };
}

function truthy(value: string | undefined): boolean {
  return value === 'true' || value === 'yes' || value === '1';
}

/** Drops the characters a vault path forbids. The caller decides whether the
 * result is empty; this only makes a name safe to write. */
export function sanitizeCommandName(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|]/g, '');
}

/** The body a fresh command gets: a front-matter shell for the model and the
 * selection token the user replaces with their own prompt. */
function newCommandTemplate(): string {
  return '---\nmodel:\n---\n\nDescribe what this command does.\n\nUse {{selection}} for the text under the cursor, or {{note}} for the file path.\n';
}