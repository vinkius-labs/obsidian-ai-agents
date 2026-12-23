import { build } from 'esbuild';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stubDir = path.join(root, '.tmp', 'obsidian-stub');
fs.mkdirSync(stubDir, { recursive: true });
const stubPath = path.join(stubDir, 'obsidian.ts');
fs.writeFileSync(
  stubPath,
  `
export class Notice { constructor(msg) { console.log('notice:', msg); } }
export class SuggestModal { constructor(app) { this.app = app; } setPlaceholder() {} getInstructions() { return ''; } }
export class App {}
`,
);

const outfile = path.join(root, '.tmp', 'attachments-test.mjs');
await build({
  entryPoints: [path.join(root, 'src', 'attachments.ts')],
  bundle: true,
  format: 'esm',
  outfile,
  alias: { obsidian: stubPath },
});

const { selectionAttachment, chatSelectionAttachment } = await import(pathToFileURL(outfile).href);

const file = { path: 'Vinkius/Notes/Plan.md', name: 'Plan.md', stat: { size: 100, mtime: 1 } };
let failures = 0;
const check = (label, condition) => {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
};

const base = selectionAttachment(file, 'The quarterly plan.');
check('text selection builds attachment', base !== null && base.kind === 'text');
check('content is the selection', base.content === 'The quarterly plan.');
check('type is markdown', base.type === 'text/markdown');
check('name carries the path', base.name === 'Vinkius/Notes/Plan.md selection');
check('id is provenanced', base.id.startsWith('selection:Vinkius/Notes/Plan.md:'));

const same = selectionAttachment(file, 'The quarterly plan.');
check('same selection shares id', same.id === base.id);
const other = selectionAttachment(file, 'A different passage.');
check('different selection gets its own id', other.id !== base.id);

check('blank selection returns null', selectionAttachment(file, '   ') === null);

const long = selectionAttachment(file, 'x'.repeat(20_000));
check('oversize content truncates at budget', long.truncated === true && long.content.length === 16_000);

const deep = { path: `${'d/'.repeat(300)}Note.md`, name: 'Note.md', stat: { size: 10, mtime: 1 } };
const capped = selectionAttachment(deep, 'passage');
check('long path falls back to basename within cap', capped.name.length <= 255 && capped.name.startsWith('Note.md selection'));

const chat = chatSelectionAttachment('A passage from the answer.');
check('chat selection builds a markdown attachment', chat !== null && chat.type === 'text/markdown');
check('chat selection carries its own name', chat.name === 'Chat selection');
check('chat selection id is namespaced', chat.id.startsWith('chat-selection:'));
check('chat selection reports its text size', chat.size === 'A passage from the answer.'.length);
check('blank chat selection returns null', chatSelectionAttachment('   ') === null);
const longChat = chatSelectionAttachment('y'.repeat(20_000));
check('chat selection truncates at the same budget', longChat.truncated === true && longChat.content.length === 16_000);

fs.rmSync(path.join(root, '.tmp'), { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);