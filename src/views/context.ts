import type { SurfaceActions } from '../a2ui/render';
import type { RefreshClient } from '../a2ui/refresh';
import type { SavedCommand } from '../commands';
import type { KnowledgeSync } from '../knowledge-sync';
import type { VinkiusClient } from '../client';
import type { VinkiusStore } from '../state';

/** The saved-command library as a view sees it: list for the pickers,
 * resolve for the prompt before it rides a message. */
export interface SavedCommands {
  list(): SavedCommand[];
  resolve(command: SavedCommand, context: { selection: string; notePath: string | null }): string;
}

export interface SurfaceContext {
  readonly store: VinkiusStore;
  /** The engine call a live A2UI surface re-runs a recorded result with
   *  (`refresh`); undefined ships a refresh-less surface. */
  readonly refresh?: RefreshClient;
  /** The plugin's control-plane client: the knowledge panel reads and drives
   * the library through its knowledge peers. */
  readonly client: VinkiusClient;
  /** The vault-to-library sync engine: the panel re-arms it and reads its
   * status (plan gate, quota, running flag). */
  readonly knowledgeSync: KnowledgeSync;
  /** Whether a session is open; the panels gate on it instead of guessing. */
  readonly isSignedIn: () => boolean;
  /** The controls every surface drives, owned by the plugin and shared by
   * the chat view and any note-hosted surface alike. */
  readonly actions: SurfaceActions;
  /** The saved-command library, when the plugin owns one. */
  commands?: SavedCommands;
  openChat(chatId: string): void;
  signIn(): void;
}