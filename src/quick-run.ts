import { TFile } from 'obsidian';
import type { Vault } from 'obsidian';
import type { VinkiusClient } from './client';
import type { VinkiusStore } from './state';
import { openRunEventStream } from './run-events';
import { projectRunEvents, TERMINAL_RUN_EVENTS } from './projection';
import { commitRun } from './artifacts';
import { ApiError } from './http';
import type { DebugLog } from './debug-log';
import type { ModelsRef, RunUiEvent, WorkspaceSnapshot } from './types';

/**
 * A one-shot run for Quick Ask and saved commands. It rides the same
 * primitives as the chat: the engine stream, the projection, the RunRecord
 * artifact. The engine requires a chat, so the run lives in one scratch
 * session per vault, kept across runs: the journal stays, and the sidebar
 * keeps one quiet entry instead of a pile.
 */
export interface QuickRunOptions {
  text: string;
  /** Model override; null means the engine default. */
  model: ModelsRef | null;
  /** Prepend the active note's contents as context. */
  includeNote: boolean;
  /** Active note path, for the include-note read. */
  notePath: string | null;
  /** Persisted chat id of the scratch session, null on first use. */
  scratchChatId: string | null;
  /** Called when the run creates a new scratch session, so the caller persists it. */
  onScratchCreated: (chatId: string) => void;
}

export interface QuickRunResult {
  runId: string;
  answer: string;
}

export interface QuickRunHandle {
  /** Subscribes to the streamed answer; returns the unsubscribe. */
  onContent: (callback: (content: string) => void) => () => void;
  /** Settles when the run reaches a terminal event: the final answer. */
  done: () => Promise<QuickRunResult>;
  abort: () => void;
  dispose: () => void;
}

export interface QuickRunDeps {
  client: VinkiusClient;
  store: VinkiusStore;
  debug: DebugLog;
  vault: Vault;
}

export function startQuickRun(deps: QuickRunDeps, options: QuickRunOptions): QuickRunHandle {
  const events: RunUiEvent[] = [];
  const contentCallbacks = new Set<(content: string) => void>();
  let projection = projectRunEvents([]);
  let terminal = false;
  let settled = false;
  let runId = '';
  let scratchChatId = options.scratchChatId;
  let disposeStream: (() => void) | null = null;
  let resolveDone: ((result: QuickRunResult) => void) | null = null;
  let rejectDone: ((error: Error) => void) | null = null;
  const donePromise = new Promise<QuickRunResult>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // The caller awaits done() only; an abandoned run must not leave the
  // promise hanging, and an unhandled rejection must not reach the console.
  donePromise.catch(() => {});

  const settle = (answer: string): void => {
    if (settled) return;
    settled = true;
    resolveDone?.({ runId, answer });
  };

  const fail = (error: Error): void => {
    if (settled) return;
    settled = true;
    rejectDone?.(error);
  };

  const notify = (): void => {
    for (const callback of contentCallbacks) callback(projection.content);
  };

  const persist = async (): Promise<void> => {
    try {
      const record = await deps.client.runRecord(runId);
      const result = (record?.result ?? null) as Record<string, unknown> | null;
      const content = typeof result?.content === 'string' && result.content.trim() !== ''
        ? result.content
        : projection.content;
      if (content !== '') {
        await commitRun(deps.vault, {
          runId,
          status: record?.status ?? 'completed',
          cost: record?.usage?.cost,
          durationMs: record?.durationMs,
          sessionId: scratchChatId ?? '',
          sessionTitle: 'Quick ask',
          projectSlug: 'quick-ask',
          content,
        });
        deps.debug.log('quick run artifact written', runId);
      }
      settle(content);
    } catch (error) {
      deps.debug.log('quick run artifact failed', error instanceof Error ? error.message : String(error));
      settle(projection.content);
    }
  };

  const start = async (): Promise<void> => {
    const snapshot = deps.store.getSnapshot();
    if (snapshot === null) {
      fail(new Error('Sign in to Vinkius before a quick run.'));
      return;
    }
    try {
      let prompt = options.text;
      if (options.includeNote && options.notePath !== null) {
        const file = deps.vault.getAbstractFileByPath(options.notePath);
        if (file instanceof TFile) {
          const contents = await deps.vault.read(file);
          prompt = `Context from ${options.notePath}:\n\n${contents}\n\n---\n\n${prompt}`;
        }
      }
      const chatId = await resolveScratchChat(deps, options, scratchChatId);
      scratchChatId = chatId;
      const appended = await deps.client.appendMessage(chatId, 'user', prompt);
      const userTurn = appended.message;
      // The run reads its own scratch history, never the chat the reader has
      // open: composeConversation would send the wrong conversation, and the
      // quick run would answer with another chat's context (and pay for it).
      // Follow-ups ride this memory: the scratch session holds the turn
      // pairs of this same panel.
      // messagesWindow reflects the message appendMessage just committed, so
      // the scratch history already ENDS with userTurn. Drop it from the
      // window and append it exactly once: sending it twice would hand the
      // engine a duplicated user turn (the store's send() at state.ts
      // keeps the pre-append base and never meets this).
      const window = await deps.client.messagesWindow(chatId);
      const prior = window.messages.filter((message) => !message.isInternal && message.id !== userTurn.id);
      const withUser: WorkspaceSnapshot = {
        ...snapshot,
        activeMessages: [...prior, userTurn],
        activeMessagesTotal: prior.length + 1,
      };
      const model = options.model ?? deps.store.getEffectiveModelRef();
      deps.debug.log('quick run', `${prompt.length} chars, chat ${chatId}, model ${model === null ? 'engine default' : `${model.providerId}/${model.modelId}`}`);
      const receipt = await deps.client.startRun(chatId, withUser, model);
      runId = receipt.runId;
      deps.debug.log('quick run started', runId);
      disposeStream = openRunEventStream(
        runId,
        0,
        {
          onFrame: (frame) => {
            if (terminal) return;
            events.push({
              sequence: frame.id ?? 0,
              type: frame.event,
              payload: frame.payload,
            });
            projection = projectRunEvents(events);
            if (TERMINAL_RUN_EVENTS.has(frame.event)) {
              terminal = true;
              deps.debug.log('quick run terminal', frame.event);
              void persist();
            }
            notify();
          },
          onEnd: () => {
            if (settled) return;
            if (!terminal) {
              // The stream ended without a terminal frame: settle on what
              // arrived, never hang the panel.
              settle(projection.content);
            }
          },
          onDebug: (line) => deps.debug.log(line),
        },
        deps.client,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.debug.log('quick run failed', message);
      fail(error instanceof Error ? error : new Error(message));
    }
  };

  void start();

  return {
    onContent: (callback) => {
      contentCallbacks.add(callback);
      return () => contentCallbacks.delete(callback);
    },
    done: () => donePromise,
    abort: () => {
      if (runId === '') return;
      // A failed abort leaves the run burning credits on the engine, so the
      // failure is logged: a silent swallow would hide money still going out.
      void deps.client.abort(runId).catch((error) => {
        deps.debug.log('quick run abort failed', error instanceof Error ? error.message : String(error));
      });
    },
    dispose: () => {
      disposeStream?.();
      disposeStream = null;
    },
  };
}

/** Reuses the persisted scratch session — messagesWindow is the read-only
 * probe (no engine state moves) — and recreates it on a 404 so the caller
 * persists the new id. */
async function resolveScratchChat(deps: QuickRunDeps, options: QuickRunOptions, scratchChatId: string | null): Promise<string> {
  if (scratchChatId !== null) {
    try {
      await deps.client.messagesWindow(scratchChatId);
      return scratchChatId;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      deps.debug.log('scratch session gone, creating a new one', scratchChatId);
    }
  }
  const snapshot = deps.store.getSnapshot();
  if (snapshot === null) throw new Error('Open a session first.');
  const fresh = await deps.client.createSession(snapshot.activeProjectId, 'Quick ask');
  if (typeof fresh.activeChatId === 'string' && fresh.activeChatId !== '') {
    if (fresh.activeChatId !== scratchChatId) options.onScratchCreated(fresh.activeChatId);
    return fresh.activeChatId;
  }
  // The engine returned no chat id: there is nothing to run against. Returning
  // a stale or empty id would post a doomed appendMessage; failing now keeps
  // the error at its source.
  throw new Error('The engine did not return a scratch session.');
}