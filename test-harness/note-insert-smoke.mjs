/* Smoke for the note target and the insertion: with the chat docked in a side
 * bar the focused leaf is the chat, so the active tab must still resolve to the
 * note left in the main area (the regression this locks), adding content must
 * never write over a selection the reader left in the note, and an a2ui fence
 * landing after the text on the caret line breaks onto its own line so the
 * surface renders instead of the JSON spilling as inline text.
 * Run: node test-harness/note-insert-smoke.mjs */
import assert from 'node:assert';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(root, '.tmp', 'note-insert-check');
fs.mkdirSync(workDir, { recursive: true });
const stubPath = path.join(workDir, 'obsidian.ts');
fs.writeFileSync(
  stubPath,
  `
export class MarkdownView {
  constructor(leaf, editor, file) { this.leaf = leaf; this.editor = editor; this.file = file; }
}
export class TFile {}
/** Modern host: every capability the plugin gates on is present (the reveal
 *  leaf gate rides the real route). */
export function requireApiVersion() { return true; }
`,
);

const outfile = path.join(workDir, 'note-insert.mjs');
await build({
  entryPoints: [path.join(root, 'test-harness', 'note-insert-entry.ts')],
  bundle: true,
  format: 'esm',
  outfile,
  alias: { obsidian: stubPath },
});

const { MarkdownView, TFile, resolveNoteTarget, insertIntoNote } = await import(pathToFileURL(outfile).href);

let failures = 0;
const check = (label, condition) => {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
};

function note(name) {
  const file = Object.assign(new TFile(), { path: `${name}.md`, basename: name, name: `${name}.md` });
  const leaf = { id: name, file, view: null };
  const view = new MarkdownView(leaf, { id: `${name}-editor` }, file);
  leaf.view = view;
  return { name, leaf, view };
}

function app({ active = null, recent = null, markdownLeaves = [] } = {}) {
  return {
    workspace: {
      rootSplit: { id: 'root' },
      getActiveViewOfType: (type) => (active instanceof type ? active : null),
      getMostRecentLeaf: (root) => {
        assert.strictEqual(root.id, 'root', 'the main area is what counts, never the side dock');
        return recent;
      },
      getLeavesOfType: (viewType) => {
        assert.strictEqual(viewType, 'markdown', 'only note leaves qualify');
        return markdownLeaves;
      },
    },
  };
}

const plan = note('Plan');
const board = note('Board');

// 1. The note tab is focused: it wins.
{
  const target = resolveNoteTarget(app({ active: plan.view, recent: plan.leaf }), board.view);
  check('focused note tab is the target', target !== null && target.file === plan.view.file);
}

// 2. The chat is focused (no active markdown view) and the note lives in the
//    main area: the most recent main-area tab still resolves.
{
  const target = resolveNoteTarget(app({ active: null, recent: plan.leaf }), null);
  check('chat focused still resolves the main-area note tab', target !== null && target.file === plan.view.file);
}

// 3. The most recent main-area leaf is not a note: the last note the chat saw
//    is the fallback.
{
  const canvasLeaf = { id: 'canvas', view: { getViewType: () => 'canvas' } };
  const target = resolveNoteTarget(app({ active: null, recent: canvasLeaf }), board.view);
  check('a non-note tab in the main area falls back to the last note seen', target !== null && target.file === board.view.file);
}

// 4. No main-area note and nothing seen by the chat: an open note anywhere
//    (a pop-out window) still receives the content.
{
  const target = resolveNoteTarget(app({ active: null, recent: null, markdownLeaves: [board.leaf] }), null);
  check('an open note in a pop-out window is a last resort', target !== null && target.file === board.view.file);
}

// 5. No note open at all: the caller falls back to the capture note.
{
  check('no open note yields no target', resolveNoteTarget(app(), null) === null);
}

// 6. Insertion lands at the end of the note's selection and keeps the note's
//    text intact.
{
  const writes = [];
  const editor = {
    getCursor: (edge) => (edge === 'to' ? { line: 3, ch: 12 } : { line: 1, ch: 0 }),
    replaceRange: (text, from) => writes.push({ text, from }),
    focus: () => writes.push('focus'),
  };
  const revealed = [];
  const appWithReveal = {
    workspace: {
      revealLeaf: async (leaf) => revealed.push(leaf),
    },
  };
  await insertIntoNote(appWithReveal, { editor, leaf: plan.leaf, file: plan.view.file }, 'New paragraph.');
  check('the text goes after the selection end', writes[0]?.text === 'New paragraph.' && writes[0]?.from.ch === 12 && writes[0]?.from.line === 3);
  check('the note never loses text (no replaceSelection)', !writes.some((write) => write === 'replaceSelection'));
  check('the note tab is revealed and focused', revealed[0] === plan.leaf && writes.includes('focus'));
}

// 7. A message carrying a2ui lands whole in the note: the fence opens after
//    the text on the caret line, so the break goes in first and the surface
//    renders instead of the JSON spilling as inline text.
{
  const writes = [];
  const editor = {
    getCursor: (edge) => (edge === 'to' ? { line: 0, ch: 5 } : { line: 0, ch: 0 }),
    replaceRange: (text, from) => writes.push({ text, from }),
    focus: () => {},
  };
  const answer = '```a2ui\n{"createSurface":{"surfaceId":"s"}}\n```\n';
  await insertIntoNote({ workspace: { revealLeaf: async () => {} } }, { editor, leaf: plan.leaf, file: plan.view.file }, answer);
  check('a fence landing mid-line opens on a fresh line', writes[0]?.text === `\n${answer}`);
}

// 8. A fence at the start of a line rides as-is: no break is added where the
//    fence already opens its own line.
{
  const writes = [];
  const editor = {
    getCursor: (edge) => ({ line: 0, ch: 0 }),
    replaceRange: (text, from) => writes.push({ text, from }),
    focus: () => {},
  };
  const answer = '```a2ui\n{"createSurface":{"surfaceId":"s"}}\n```\n';
  await insertIntoNote({ workspace: { revealLeaf: async () => {} } }, { editor, leaf: plan.leaf, file: plan.view.file }, answer);
  check('a fence at the line start rides as-is', writes[0]?.text === answer);
}

fs.rmSync(path.join(root, '.tmp'), { recursive: true, force: true });
console.log(failures === 0 ? 'note-insert smoke: PASS' : `note-insert smoke: ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
