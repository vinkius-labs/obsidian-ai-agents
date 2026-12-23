import { MarkdownView, TFile, requireApiVersion } from 'obsidian';
import type { App, Editor, WorkspaceLeaf } from 'obsidian';

export const CAPTURE_PATH = 'Vinkius/Capture.md';

export interface NoteTarget {
  editor: Editor;
  leaf: WorkspaceLeaf;
  file: TFile | null;
}

/**
 * The note tab the reader is working in. The chat lives in a side dock, so the
 * focused leaf is the chat itself while the note tab stays where the reader
 * left it: the active note comes first, then the most recent tab of the main
 * area, then the last note the chat saw, then any open note (pop-out windows).
 */
export function resolveNoteTarget(app: App, lastView: MarkdownView | null): NoteTarget | null {
  const workspace = app.workspace;
  const recent = asMarkdownView(workspace.getMostRecentLeaf(workspace.rootSplit));
  const direct = noteTargetOf(workspace.getActiveViewOfType(MarkdownView))
    ?? noteTargetOf(recent)
    ?? noteTargetOf(lastView);
  if (direct !== null) return direct;
  for (const leaf of workspace.getLeavesOfType('markdown')) {
    const target = noteTargetOf(asMarkdownView(leaf));
    if (target !== null) return target;
  }
  return null;
}

const fenceOpener = /^[ \t]*`{3,}/;

/** Add, never replace: a selection left in the note is where the reader
 *  stopped, and writing over it would delete their work. Insertion lands at
 *  the selection end; a fence opening right after text on the caret line
 *  would not open a code block, so the line break goes in first. */
export async function insertIntoNote(app: App, target: NoteTarget, text: string): Promise<void> {
  const cursor = target.editor.getCursor('to');
  const opensFence = fenceOpener.test(text);
  target.editor.replaceRange(opensFence && cursor.ch !== 0 ? `\n${text}` : text, cursor);
  if (requireApiVersion('1.7.2')) await app.workspace.revealLeaf(target.leaf);
  target.editor.focus();
}

export async function appendToCapture(app: App, text: string): Promise<void> {
  const vault = app.vault;
  if (vault.getAbstractFileByPath('Vinkius') === null) {
    try {
      await vault.createFolder('Vinkius');
    } catch {
      // folder already exists or was created concurrently
    }
  }
  const existing = vault.getAbstractFileByPath(CAPTURE_PATH);
  if (existing instanceof TFile) {
    await vault.append(existing, `\n${text}\n`);
  } else {
    await vault.create(CAPTURE_PATH, `${text}\n`);
  }
}

function noteTargetOf(view: MarkdownView | null): NoteTarget | null {
  if (!(view instanceof MarkdownView) || view.leaf === null || view.editor === null) return null;
  return { editor: view.editor, leaf: view.leaf, file: view.file };
}

function asMarkdownView(leaf: WorkspaceLeaf | null): MarkdownView | null {
  if (leaf === null) return null;
  return leaf.view instanceof MarkdownView ? leaf.view : null;
}
