/* Behavioral smoke for the knowledge RAG surface: the file rules the pipeline
 * accepts, the multipart round-trip, the content hash, the scope filter and
 * the sync engine against a fake client and vault (text create, skip, inline
 * update, binary upload with the old-row release, the plan gate and the
 * quota break). Run:
 * node test-harness/build-bundles.cjs && node test-harness/knowledge-sync-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const K = requireFromPlugin(path.join(tmp, 'a2ui-check', 'knowledge-bundle.js'));
const { ApiError } = K;

/* ------------------------------------------------------ fixtures */

const textBytes = (text) => Uint8Array.from(Buffer.from(text, 'utf8'));

/** A vault the test mutates in place: the files map is the fixture. */
function makeVault(initial, configDir = '.obsidian') {
  const files = new Map(initial.map((file) => [file.path, file]));
  return {
    files,
    configDir,
    listFiles: () => [...files.values()].map((file) => ({ path: file.path, name: file.name, size: file.bytes.length })),
    readText: async (path) => {
      const file = files.get(path);
      if (file === undefined) throw new Error(`no file ${path}`);
      return file.text;
    },
    readBytes: async (path) => {
      const file = files.get(path);
      if (file === undefined) throw new Error(`no file ${path}`);
      return file.bytes;
    },
  };
}

function defaultUsage() {
  return {
    bytes: 0, documents: 0, byFamily: [], ready: 0, ingesting: 0, failed: 0,
    attention: 0, searchableChunks: 0, quotaBytes: 500 * 1024 * 1024, organizationBytes: 0,
    plan: 'micro-lite', planLabel: 'Micro Lite',
  };
}

function makeClient(options = {}) {
  const state = {
    created: [],
    updated: [],
    deleted: [],
    uploadFailures: 0,
    docs: new Map(),
  };
  const doc = (filename) => {
    const id = `doc-${state.docs.size + 1}`;
    const row = {
      id,
      spaceId: null,
      space: null,
      filename,
      contentType: 'application/octet-stream',
      sizeBytes: 0,
      ingestedAt: null,
      status: 'ready',
      error: null,
      extractedAt: '2026-12-22 10:00:00',
      totalChunks: 3,
      embeddedChunks: 3,
      textReady: true,
      originalIsText: filename.endsWith('.md') || filename.endsWith('.txt'),
      scope: 'global',
      chatId: null,
      preview: null,
      digestStatus: null,
      digestGeneratedAt: null,
      createdAt: '2026-12-22 10:00:00',
      updatedAt: '2026-12-22 10:00:00',
    };
    state.docs.set(id, row);
    return row;
  };
  const client = {
    state,
    usage: options.usage ?? defaultUsage(),
    knowledgeUsage: async () => client.usage,
    knowledgeCreateText: async (filename, content, contentType) => {
      state.created.push({ filename, content, contentType });
      return doc(filename);
    },
    knowledgeUpload: async (filename, bytes) => {
      if (state.uploadFailures > 0) {
        state.uploadFailures -= 1;
        const error = new Error('knowledge quota exceeded');
        error.code = 'knowledge_quota_exceeded';
        throw error;
      }
      state.created.push({ filename, bytes });
      return doc(filename);
    },
    knowledgeUpdate: async (documentId, content) => {
      state.updated.push({ documentId, content });
      const row = state.docs.get(documentId);
      if (row === undefined) throw new Error(`no document ${documentId}`);
      return row;
    },
    knowledgeDelete: async (documentId) => {
      state.deleted.push(documentId);
      state.docs.delete(documentId);
    },
    knowledgeStatus: async (documentId) => {
      const row = state.docs.get(documentId);
      if (row === undefined) throw new ApiError({ code: null, status: 404, message: 'Not Found' });
      return { document: row, chunks: 0, digest: null };
    },
  };
  return client;
}

function makeEngine(client, vault) {
  const engine = K.KnowledgeSync.create(client, vault, () => {});
  engine.setOrg('org-1');
  return engine;
}

/* ------------------------------------------------------ the suites */

function testFileRules() {
  // The family partition.
  assert.equal(K.knowledgeFileFamily('report.pdf'), 'pdf');
  assert.equal(K.knowledgeFileFamily('letter.DOCX'), 'document');
  assert.equal(K.knowledgeFileFamily('sheet.xlsx'), 'spreadsheet');
  assert.equal(K.knowledgeFileFamily('deck.pptx'), 'presentation');
  assert.equal(K.knowledgeFileFamily('note.md'), 'markdown');
  assert.equal(K.knowledgeFileFamily('dump.json'), 'text');
  assert.equal(K.knowledgeFileFamily('binary.exe'), null);
  assert.equal(K.knowledgeFileFamily('no-extension'), null);

  // The refusal order: type, name, empty, tooLarge.
  assert.equal(K.knowledgeFileRefusal({ name: 'x.exe', size: 10 }), 'type');
  assert.equal(K.knowledgeFileRefusal({ name: 'a'.repeat(253) + '.md', size: 10 }), 'name');
  assert.equal(K.knowledgeFileRefusal({ name: 'empty.md', size: 0 }), 'empty');
  assert.equal(K.knowledgeFileRefusal({ name: 'big.pdf', size: K.KNOWLEDGE_MAX_FILE_BYTES + 1 }), 'tooLarge');
  assert.equal(K.knowledgeFileRefusal({ name: 'ok.md', size: 10 }), null);

  // The ASCII gate.
  assert.equal(K.isAsciiName('meeting notes.pdf'), true);
  assert.equal(K.isAsciiName('relatório.pdf'), false);

  // The content types mirror the server's reader.
  assert.equal(K.knowledgeContentType('note.md'), 'text/markdown');
  assert.equal(K.knowledgeContentType('photo.jpg'), 'application/octet-stream');
  assert.equal(K.KNOWLEDGE_MAX_BIND_DOCUMENTS, 20);
}

function testMultipartRoundTrip() {
  const bytes = new Uint8Array([0x00, 0x01, 0x02, 0xfe, 0xff, 0x0a, 0x0d, 0x22]);
  const built = K.buildKnowledgeMultipart({ filename: 'slide deck.pdf', bytes });
  assert.match(built.contentType, /^multipart\/form-data; boundary=/);
  const read = K.readKnowledgeMultipart(built.body, built.contentType);
  assert.notEqual(read, null);
  assert.equal(read.filename, 'slide deck.pdf');
  assert.deepEqual([...read.bytes], [...bytes]);

  // An unreadable content type yields nothing rather than a wrong part.
  assert.equal(K.readKnowledgeMultipart(built.body, 'application/json'), null);

  // The part header lies when the name carries the escape characters: the
  // builder refuses before the bytes ride, at any arm.
  assert.throws(() => K.buildKnowledgeMultipart({ filename: 'we"ird.md', bytes }), /cannot carry/);
  assert.throws(() => K.buildKnowledgeMultipart({ filename: 'back\\slash.md', bytes }), /cannot carry/);
  assert.equal(K.isAsciiName('plain name.pdf'), true);
  assert.equal(K.isAsciiName('relatório.pdf'), false);
}

function testContentHash() {
  const a = textBytes('the same');
  const b = textBytes('the same');
  const c = textBytes('the differ');
  assert.equal(K.contentHash(a), K.contentHash(b));
  assert.notEqual(K.contentHash(a), K.contentHash(c));
  assert.match(K.contentHash(a), /^[0-9a-f]{8}$/);
}

function testScopeFilter() {
  const settings = K.defaultKnowledgeSyncSettings('.obsidian');
  assert.equal(K.syncFileInScope('Notes/a.md', settings), true);
  assert.equal(K.syncFileInScope('Vinkius/Sessions/x.md', settings), false);
  assert.equal(K.syncFileInScope('.obsidian/app.json', settings), false);
  assert.equal(K.syncFileInScope('.trash/old.md', settings), false);
  // The config folder is whatever the vault names, not a hardcoded literal: a
  // renamed config dir leaves its own files out of scope and no longer leaks.
  const renamed = K.defaultKnowledgeSyncSettings('settings-here');
  assert.equal(K.syncFileInScope('settings-here/app.json', renamed), false);
  assert.equal(K.syncFileInScope('.obsidian/app.json', renamed), true);
  // Extensions are not the scope's job: `knowledgeFileRefusal` refuses what
  // the pipeline rejects; the scope only decides directories.
  assert.equal(K.syncFileInScope('Docs/binary.exe', settings), true);

  const include = { ...settings, include: ['Projects'] };
  assert.equal(K.syncFileInScope('Projects/deep/a.md', include), true);
  assert.equal(K.syncFileInScope('Notes/b.md', include), false);

  // Include and exclude compose: an exclude inside an include still wins.
  const scoped = { ...settings, include: ['Projects'], exclude: ['Projects/private'] };
  assert.equal(K.syncFileInScope('Projects/open.md', scoped), true);
  assert.equal(K.syncFileInScope('Projects/private/secret.md', scoped), false);
}

function testRoute() {
  assert.equal(K.vaultFileRoute({ name: 'note.md', size: 1000 }), 'inline');
  assert.equal(K.vaultFileRoute({ name: 'big.md', size: K.TEXT_BUDGET_CHARACTERS + 1 }), 'knowledge');
  assert.equal(K.vaultFileRoute({ name: 'photo.png', size: 1024 }), 'inline');
  assert.equal(K.vaultFileRoute({ name: 'huge.png', size: 6 * 1024 * 1024 }), null);
  assert.equal(K.vaultFileRoute({ name: 'book.pdf', size: 1024 }), 'knowledge');
  assert.equal(K.vaultFileRoute({ name: 'script.xyz', size: 1024 }), null);
}

async function testEngineTextFlow() {
  const client = makeClient();
  const vault = makeVault([
    { path: 'Notes/a.md', name: 'a.md', text: '# First', bytes: textBytes('# First') },
  ]);
  const engine = makeEngine(client, vault);

  const first = await engine.runNow();
  assert.deepEqual(first.uploaded, ['Notes/a.md']);
  assert.equal(client.state.created.length, 1);
  assert.equal(client.state.created[0].filename, 'a.md');
  assert.equal(client.state.created[0].contentType, 'text/markdown');

  // Unchanged: the hash matches and the remote row is ready, nothing moves.
  const second = await engine.runNow();
  assert.deepEqual(second.uploaded, []);
  assert.equal(client.state.created.length, 1);

  // Changed text: the row updates in place.
  vault.files.set('Notes/a.md', {
    path: 'Notes/a.md',
    name: 'a.md',
    text: '# Second',
    bytes: textBytes('# Second'),
  });
  const third = await engine.runNow();
  assert.deepEqual(third.updated, ['Notes/a.md']);
  assert.equal(client.state.updated.length, 1);
  assert.equal(client.state.updated[0].content, '# Second');

  engine.dispose();
}

async function testEngineBinaryAndCeiling() {
  const client = makeClient();
  const vault = makeVault([
    { path: 'Docs/b.pdf', name: 'b.pdf', text: 'pdf-bytes', bytes: textBytes('pdf-bytes') },
    { path: 'Docs/huge.pdf', name: 'huge.pdf', text: 'x'.repeat(50), bytes: textBytes('x'.repeat(50)) },
  ]);
  const engine = makeEngine(client, vault);
  engine.updateSettings({ maxFileBytes: 20 });

  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, ['Docs/b.pdf']);
  assert.deepEqual(report.skipped, ['Docs/huge.pdf']);
  assert.equal(client.state.created.length, 1);
  assert.ok(client.state.created[0].bytes instanceof Uint8Array);

  engine.dispose();
}

async function testEngineBinaryUpdateDeletesOld() {
  const client = makeClient();
  const vault = makeVault([
    { path: 'Docs/c.pdf', name: 'c.pdf', text: 'first', bytes: textBytes('first') },
  ]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  assert.equal(client.state.deleted.length, 0);
  const documentId = client.state.created[0].id ?? 'doc-1';

  // The binary cannot rewrite in place: the engine releases the old row and
  // rides a fresh one.
  vault.files.set('Docs/c.pdf', {
    path: 'Docs/c.pdf',
    name: 'c.pdf',
    text: 'second',
    bytes: textBytes('second'),
  });
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, ['Docs/c.pdf']);
  assert.deepEqual(client.state.deleted, [documentId]);
  assert.equal(client.state.created.length, 2);

  engine.dispose();
}

async function testEnginePlanGate() {
  const client = makeClient({ usage: { ...defaultUsage(), quotaBytes: 0, plan: 'free', planLabel: 'Free' } });
  const vault = makeVault([{ path: 'Notes/a.md', name: 'a.md', text: '# x', bytes: textBytes('# x') }]);
  const engine = makeEngine(client, vault);
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, []);
  assert.equal(client.state.created.length, 0);
  assert.equal(engine.getStatus().lastError, K.SYNC_PLAN_UNAVAILABLE);
  engine.dispose();
}

async function testEngineQuotaBreak() {
  const client = makeClient({});
  client.state.uploadFailures = 1;
  const vault = makeVault([
    { path: 'Docs/a.pdf', name: 'a.pdf', text: 'a', bytes: textBytes('a') },
    { path: 'Docs/b.pdf', name: 'b.pdf', text: 'b', bytes: textBytes('b') },
  ]);
  const engine = makeEngine(client, vault);
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, []);
  assert.equal(engine.getStatus().lastError, K.SYNC_QUOTA_EXCEEDED);
  assert.equal(client.state.created.length, 0);
  engine.dispose();
}

async function testEngineSkips() {
  const client = makeClient();
  const vault = makeVault([
    { path: 'Notes/a.md', name: 'a.md', text: '# x', bytes: textBytes('# x') },
    { path: 'Notes/empty.md', name: 'empty.md', text: '', bytes: textBytes('') },
    { path: 'Notes/Café.md', name: 'Café.md', text: '# accent', bytes: textBytes('# accent') },
    { path: 'Notes/bad"name.md', name: 'bad"name.md', text: '# quote', bytes: textBytes('# quote') },
  ]);
  const engine = makeEngine(client, vault);
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, ['Notes/a.md']);
  assert.deepEqual(report.skipped, ['Notes/empty.md', 'Notes/Café.md', 'Notes/bad"name.md']);
  assert.equal(client.state.created.length, 1);
  engine.dispose();
}

async function testQueueRemove() {
  const client = makeClient();
  const vault = makeVault([
    { path: 'Notes/a.md', name: 'a.md', text: '# x', bytes: textBytes('# x') },
  ]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  assert.equal(client.state.created.length, 1);
  const documentId = client.state.docs.keys().next().value;

  engine.queueRemove('Notes/a.md');
  // The release is fire-and-forget; one macrotask carries it through.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(client.state.deleted, [documentId]);

  engine.dispose();
}

/* The status-bar sentence follows one decision order, testable without a
 * DOM: connection, live pass, the sync knobs, the plan and quota stops, the
 * run history, then honesty about errors. */
function testStatusLineDecisionOrder() {
  const base = { syncing: false, lastRunAt: null, lastError: null, queued: 0 };
  const line = K.knowledgeStatusLine;
  assert.equal(line(false, false, true, base), 'Vinkius: not connected');
  assert.equal(line(false, true, true, { ...base, syncing: true, queued: 2 }), 'Vinkius: indexing library (2 queued)');
  assert.equal(line(true, true, true, { ...base, syncing: true }), 'Vinkius: indexing library');
  assert.equal(line(false, true, false, base), 'Vinkius');
  assert.equal(line(true, true, false, base), 'Vinkius: working');
  assert.equal(line(true, true, true, { ...base, lastError: K.SYNC_PLAN_UNAVAILABLE, lastRunAt: 1 }), 'Vinkius: this plan has no knowledge library');
  assert.equal(line(true, true, true, { ...base, lastError: K.SYNC_QUOTA_EXCEEDED, lastRunAt: 1 }), 'Vinkius: knowledge library is full');
  assert.equal(line(false, true, true, base), 'Vinkius');
  assert.equal(line(true, true, true, { ...base, lastRunAt: 1, lastError: 'blip' }), 'Vinkius: working, library needs attention');
  assert.equal(line(false, true, true, { ...base, lastError: 'blip' }), 'Vinkius: library needs attention');
  assert.equal(line(false, true, true, { ...base, lastRunAt: 1 }), 'Vinkius, library indexed');
  assert.equal(line(true, true, true, { ...base, lastRunAt: 1 }), 'Vinkius: working, library indexed');
}

/* ------------------------------------------------------ runner */

(async () => {
  testFileRules();
  console.log('PASS file rules');
  testMultipartRoundTrip();
  console.log('PASS multipart round-trip');
  testContentHash();
  console.log('PASS content hash');
  testScopeFilter();
  console.log('PASS scope filter');
  testRoute();
  console.log('PASS route');

  await testEngineTextFlow();
  console.log('PASS engine text flow (create, skip, update)');
  await testEngineBinaryAndCeiling();
  console.log('PASS engine binary upload + ceiling');
  await testEngineBinaryUpdateDeletesOld();
  console.log('PASS engine binary update deletes the old row');
  await testEnginePlanGate();
  console.log('PASS engine plan gate');
  await testEngineQuotaBreak();
  console.log('PASS engine quota break');
  await testQueueRemove();
  console.log('PASS queue remove releases the remote row');
  await testEngineSkips();
  console.log('PASS engine skips (empty, non-ASCII name, quoted name)');
  testStatusLineDecisionOrder();
  console.log('PASS status line follows the decision order');

  console.log('KNOWLEDGE SYNC SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});