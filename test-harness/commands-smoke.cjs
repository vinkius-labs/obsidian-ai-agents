/* Behavioral smoke for the saved-command library: the starter folder, the
 * front-matter parse, the token resolver, the path guard, create/remove and
 * the name sanitize. Run:
 * node test-harness/build-bundles.cjs && node test-harness/commands-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const K = requireFromPlugin(path.join(tmp, 'a2ui-check', 'commands-bundle.js'));

/* A vault keyed by path, the library's only dependency. seedFile/seedFolder
 * plant entries; the library's own calls (createFolder/create/trash) land
 * here too, so the tests see exactly what the library wrote. */
function makeVault() {
  const entries = new Map();
  const record = (path, text, isFolder) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const basename = name.endsWith('.md') ? name.slice(0, -3) : name;
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 ? name.slice(dot + 1) : '';
    entries.set(path, { path, name, basename, extension, text: text ?? '', isFolder });
  };
  const stub = (entry) => entry.isFolder
    ? new K.TFolder(entry.path, directChildren(entry.path))
    : new K.TFile(entry.path, entry.basename, entry.extension, entry.name);
  const directChildren = (folderPath) => {
    const prefix = folderPath + '/';
    const children = [];
    for (const [p, entry] of entries) {
      if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;
      children.push(stub(entry));
    }
    return children;
  };

  return {
    entries,
    seedFolder: (folderPath) => record(folderPath, '', true),
    seedFile: (filePath, text) => record(filePath, text, false),
    getAbstractFileByPath: (p) => {
      const entry = entries.get(p);
      return entry === undefined ? null : stub(entry);
    },
    createFolder: async (p) => {
      if (entries.has(p)) throw new Error(`folder exists: ${p}`);
      record(p, '', true);
      return new K.TFolder(p, []);
    },
    create: async (p, data) => {
      if (entries.has(p)) throw new Error(`exists: ${p}`);
      record(p, data, false);
      const entry = entries.get(p);
      return new K.TFile(entry.path, entry.basename, entry.extension, entry.name);
    },
    read: async (file) => {
      const entry = entries.get(file.path);
      if (entry === undefined) throw new Error(`no file ${file.path}`);
      return entry.text;
    },
    trash: async (file) => { entries.delete(file.path); },
  };
}

function plantFiles(vault, files) {
  vault.seedFolder('Vinkius/Commands');
  for (const [name, text] of files) vault.seedFile(`Vinkius/Commands/${name}`, text);
  return vault;
}

async function newLibrary(vault) {
  const library = new K.CommandLibrary(vault);
  await library.load();
  return library;
}

/* ------------------------------------------------------ the suites */

async function testStarterFolder() {
  const vault = makeVault();
  const library = await newLibrary(vault);
  const commands = library.list();
  // The starter pair lands on the first empty folder, sorted by name.
  assert.deepEqual(commands.map((item) => item.name), ['improve-writing', 'summarize']);
  assert.equal(commands[0].contextMenu, true);
  assert.equal(commands[0].slashMenu, false);
  assert.equal(commands[0].model, null);
  assert.ok(vault.getAbstractFileByPath('Vinkius/Commands/summarize.md') !== null);
}

async function testFrontMatterParse() {
  const vault = plantFiles(makeVault(), [
    ['act.md', '---\nmodel: acme/gpt\ncontext-menu: false\nslash-menu: true\n---\n\nDo the thing.\n'],
  ]);
  const library = await newLibrary(vault);
  const [act] = library.list();
  assert.equal(act.name, 'act');
  assert.deepEqual(act.model, { providerId: 'acme', modelId: 'gpt' });
  assert.equal(act.contextMenu, false);
  assert.equal(act.slashMenu, true);
  assert.equal(act.prompt, 'Do the thing.');
}

async function testDefaultsAndMalformed() {
  const vault = plantFiles(makeVault(), [
    ['a.md', 'No front matter, just a body.'],
    ['b.md', '---\nmodel: broken\n---\n\nBody.'],
    ['c.md', '---\nmodel: /\n---\n\nBody.'],
    ['d.md', ''],
  ]);
  const library = await newLibrary(vault);
  const byName = new Map(library.list().map((item) => [item.name, item]));
  assert.equal(byName.get('a').contextMenu, true); // key absent -> default true
  assert.equal(byName.get('b').model, null); // not a providerId/modelId
  assert.equal(byName.get('c').model, null); // empty segments
  assert.equal(byName.has('d'), false); // empty body never enters the list
}

async function testResolve() {
  const vault = plantFiles(makeVault(), [
    ['say.md', 'Say {{selection}} from {{note}}.'],
    ['odd.md', 'Leave {{unknown}} intact.'],
  ]);
  const library = await newLibrary(vault);
  const say = library.list().find((item) => item.name === 'say');
  const odd = library.list().find((item) => item.name === 'odd');

  assert.equal(library.resolve(say, { selection: 'hi', notePath: 'Notes/a.md' }), 'Say hi from Notes/a.md.');
  // Empty selection falls back to the note path.
  assert.equal(library.resolve(say, { selection: '', notePath: 'Notes/b.md' }), 'Say Notes/b.md from Notes/b.md.');
  // No note path, empty selection token, unknown token preserved.
  assert.equal(library.resolve(odd, { selection: '', notePath: null }), 'Leave {{unknown}} intact.');
}

async function testResolveCollapseAndTrim() {
  const vault = plantFiles(makeVault(), [
    ['multi.md', '---\n\n---\n\nA\n\n\n\nB\n'],
  ]);
  const library = await newLibrary(vault);
  const multi = library.list().find((item) => item.name === 'multi');
  assert.equal(library.resolve(multi, { selection: '', notePath: null }), 'A\n\nB');
}

async function testIsCommandsPath() {
  const library = await newLibrary(makeVault());
  assert.equal(library.isCommandsPath('Vinkius/Commands'), true);
  assert.equal(library.isCommandsPath('Vinkius/Commands/a.md'), true);
  assert.equal(library.isCommandsPath('Vinkius/Commands/deep/a.md'), true);
  assert.equal(library.isCommandsPath('Notes/a.md'), false);
  assert.equal(library.isCommandsPath('Vinkius/Sessions/x.md'), false);
}

async function testCreateRemove() {
  const vault = makeVault();
  vault.seedFolder('Vinkius/Commands');
  const library = await newLibrary(vault);

  const file = await library.create('My Command');
  assert.equal(file.basename, 'My Command');
  assert.ok(vault.getAbstractFileByPath('Vinkius/Commands/My Command.md') !== null);
  assert.equal(library.list().some((item) => item.name === 'My Command'), true);

  // Duplicate name is refused.
  await assert.rejects(() => library.create('My Command'), /already exists/);
  // Empty after sanitize is refused.
  await assert.rejects(() => library.create('   '), /needs a name/);

  const path = 'Vinkius/Commands/My Command.md';
  await library.remove(path);
  assert.equal(library.list().some((item) => item.name === 'My Command'), false);
  assert.equal(vault.getAbstractFileByPath(path), null);
  // Removing a missing file is a no-op, never a throw.
  await library.remove('Vinkius/Commands/Ghost.md');
}

async function testSanitize() {
  assert.equal(K.sanitizeCommandName('  my cmd  '), 'my cmd');
  assert.equal(K.sanitizeCommandName('a/b:c*d'), 'abcd');
  assert.equal(K.sanitizeCommandName('only spaces'), 'only spaces');
}

/* ------------------------------------------------------ runner */

(async () => {
  await testStarterFolder();
  console.log('PASS starter folder (create, sort, defaults)');
  await testFrontMatterParse();
  console.log('PASS front matter parse (model, context-menu, slash-menu, prompt)');
  await testDefaultsAndMalformed();
  console.log('PASS defaults and malformed front matter');
  await testResolve();
  console.log('PASS resolver tokens (selection, note, fallback, unknown preserved)');
  await testResolveCollapseAndTrim();
  console.log('PASS resolver collapse and trim');
  await testIsCommandsPath();
  console.log('PASS path guard');
  await testCreateRemove();
  console.log('PASS create and remove (duplicate and empty refused)');
  await testSanitize();
  console.log('PASS name sanitize');

  console.log('COMMANDS SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});