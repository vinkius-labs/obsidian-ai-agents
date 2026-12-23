/* The store's life with knowledge documents: the composer's attach cap (and
 * its derived message), the per-path dedupe, the refusals the pipeline would
 * make fail in the composer before the wire, the retry's two roads (bytes in
 * memory, bytes gone), the removal that frees the poll, the quota refusal
 * routing to the card, the session switch that clears the documents, and the
 * send that binds only the ready documents before the run. Drives the real
 * VinkiusStore against a fake client. Run:
 * node test-harness/build-bundles.cjs && node test-harness/knowledge-store-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const { VinkiusStore, refusalMessage, ApiError } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'state-bundle.js'));
const { KNOWLEDGE_MAX_BIND_DOCUMENTS } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'knowledge-bundle.js'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bytesOf = (text) => Uint8Array.from(Buffer.from(text, 'utf8'));

function makeClient() {
  const state = {
    spaceUploads: [],
    binds: [],
    runs: [],
    readyDoc: { id: 'doc-ready', status: 'ready', textReady: true },
  };
  const client = {
    state,
    knowledgeSpaceUpload: async (spaceId, filename, bytes) => {
      state.spaceUploads.push({ spaceId, filename, bytes });
      return state.readyDoc;
    },
    knowledgeStatus: async (documentId) => ({ document: { id: documentId, status: 'ready', textReady: true, error: null } }),
    knowledgeBind: async (chatId, documentIds) => {
      state.binds.push({ chatId, documentIds });
      return documentIds.map((id) => ({ id }));
    },
    selectChat: async (chatId) => ({ activeProjectId: 'space-1', activeChatId: chatId }),
    appendMessage: async (chatId, role, text) => ({
      message: { id: `m-${state.runs.length + 1}`, chatId, role, content: text, attachments: [], isInternal: false, createdAt: '2026-12-22', sortOrder: 0 },
    }),
    startRun: async (chatId) => {
      state.runs.push({ chatId });
      return { runId: `run-${state.runs.length}`, chatId };
    },
  };
  return client;
}

/** A store wired to a live session, so uploads and binds have a home. */
function makeStore(client, { chatId = 'chat-1', spaceId = 'space-1' } = {}) {
  const store = new VinkiusStore(client, { log: () => {} });
  store.activeChatId = chatId;
  store.snapshot = { activeProjectId: spaceId, projects: [], activeMessages: [], activeMessagesTotal: 0 };
  store.modelSelection = { providerId: 'provider', modelId: 'model' };
  store.openRunStream = () => {};
  // The session-switch tests drive the store's own paths; the message and pin
  // loads are not what they exercise.
  store.loadMessages = async () => {};
  store.refreshPin = async () => {};
  return store;
}

/* ------------------------------------------------------ the suites */

function testAttachCap() {
  const client = makeClient();
  const store = makeStore(client);

  for (let i = 0; i < KNOWLEDGE_MAX_BIND_DOCUMENTS; i += 1) {
    void store.attachKnowledgeFile({ path: `f${i}.md`, name: `f${i}.md`, size: 4 }, bytesOf('# x'));
  }
  assert.equal(store.getKnowledgeAttachments().length, KNOWLEDGE_MAX_BIND_DOCUMENTS);

  // The 21st distinct path is refused before it rides, and the message names
  // the constant the server owns.
  const refusal = store.attachKnowledgeFile({ path: 'extra.md', name: 'extra.md', size: 4 }, bytesOf('# x'));
  // Re-attaching a path already in the composer replaces it, never grows.
  const replace = store.attachKnowledgeFile({ path: 'f0.md', name: 'f0.md', size: 4 }, bytesOf('# x-v2'));
  return Promise.all([refusal, replace]).then(([refusedResult]) => {
    assert.equal(refusedResult, false);
    assert.equal(store.getKnowledgeAttachments().length, KNOWLEDGE_MAX_BIND_DOCUMENTS);
    assert.equal(store.getError(), `The ceiling is ${KNOWLEDGE_MAX_BIND_DOCUMENTS} knowledge documents per message.`);
    store.dispose();
  });
}

function testAttachRefusesWithoutTheWire() {
  const client = makeClient();
  const store = makeStore(client);
  const cases = [
    { file: { path: 'x.exe', name: 'x.exe', size: 10 }, reason: 'The library accepts documents and text files.' },
    { file: { path: 'empty.md', name: 'empty.md', size: 0 }, reason: 'The file is empty.' },
    { file: { path: `${'a'.repeat(253)}.md`, name: `${'a'.repeat(253)}.md`, size: 10 }, reason: 'The file name is longer than the library accepts.' },
    { file: { path: 'we"ird.md', name: 'we"ird.md', size: 10 }, reason: 'The file name carries characters the library cannot carry.' },
  ];
  for (const { file } of cases) void store.attachKnowledgeFile(file, bytesOf('# x'));

  const entries = store.getKnowledgeAttachments();
  assert.equal(entries.length, cases.length);
  for (const { reason } of cases) {
    assert.ok(entries.some((entry) => entry.error === reason), `the composer should carry: ${reason}`);
  }
  assert.ok(entries.every((entry) => entry.knowledgeStatus === 'failed'), 'all refusals land failed');
  assert.equal(client.state.spaceUploads.length, 0, 'refused files never ride the wire');
  store.dispose();
}

async function testQuotaRefusalRoutesToTheCard() {
  const client = makeClient();
  const quotaError = new ApiError({
    code: 'knowledge_quota_exceeded',
    status: 413,
    message: "This file does not fit in your plan's knowledge storage.",
    quota: { usedBytes: 523000000, quotaBytes: 524288000, fileBytes: 4096 },
  });
  client.knowledgeSpaceUpload = async () => {
    throw quotaError;
  };
  const store = makeStore(client);

  await store.attachKnowledgeFile({ path: 'doc.md', name: 'doc.md', size: 4 }, bytesOf('# x'));

  const refusal = store.getRefusal();
  assert.ok(refusal !== null, 'the quota refusal reaches the card');
  assert.equal(refusal.code, 'knowledge_quota_exceeded');
  assert.equal(refusal.isRefusal(), true);
  assert.equal(store.getKnowledgeAttachments()[0].knowledgeStatus, 'failed');
  store.dispose();
}

function testAttachDedupesByPath() {
  const client = makeClient();
  const store = makeStore(client);
  void store.attachKnowledgeFile({ path: 'a.md', name: 'a.md', size: 4 }, bytesOf('# v1'));
  return sleep(20)
    .then(() => {
      void store.attachKnowledgeFile({ path: 'a.md', name: 'a.md', size: 4 }, bytesOf('# v2'));
      return sleep(20);
    })
    .then(() => {
      assert.equal(store.getKnowledgeAttachments().length, 1, 'the same path replaces its entry');
      assert.equal(client.state.spaceUploads.length, 2, 'both versions rode');
      store.dispose();
    });
}

function testRemoveFreesThePoll() {
  const client = makeClient();
  const store = makeStore(client);
  store.pendingKnowledge = [{ id: 'k1', name: 'k1.md', kind: 'knowledge', knowledgeStatus: 'uploading' }];
  store.knowledgeBytes.set('k1', bytesOf('# x'));
  const timer = setTimeout(() => {}, 30);
  store.knowledgePolls.set('k1', { timer, attempts: 0 });

  store.removeKnowledgeAttachment('k1');
  assert.equal(store.getKnowledgeAttachments().length, 0);
  assert.equal(store.knowledgeBytes.has('k1'), false);
  assert.equal(store.knowledgePolls.has('k1'), false);
  clearTimeout(timer);
}

function testRetryWithoutBytes() {
  const client = makeClient();
  const store = makeStore(client);
  store.pendingKnowledge = [{ id: 'k1', name: 'k1.md', kind: 'knowledge', knowledgeStatus: 'failed' }];
  // No bytes in memory: the retry cannot ride; the error names the remedy.
  store.retryKnowledge('k1');
  assert.equal(store.getError(), 'The file left memory; attach it again to retry.');
  assert.equal(client.state.spaceUploads.length, 0);
}

async function testRetryWithBytes() {
  const client = makeClient();
  const store = makeStore(client);
  store.pendingKnowledge = [{ id: 'k1', name: 'k1.md', kind: 'knowledge', knowledgeStatus: 'failed' }];
  store.knowledgeBytes.set('k1', bytesOf('# retry'));

  store.retryKnowledge('k1');
  await sleep(30);

  assert.equal(client.state.spaceUploads.length, 1, 'the failed document re-uploads');
  assert.equal(client.state.spaceUploads[0].spaceId, 'space-1');
  assert.equal(store.getKnowledgeAttachments()[0].knowledgeStatus, 'ready');
  store.dispose();
}

function testOpenSessionClearsKnowledge() {
  const client = makeClient();
  const store = makeStore(client);
  store.pendingKnowledge = [{ id: 'k1', name: 'k1.md', kind: 'knowledge', knowledgeStatus: 'ready', documentId: 'doc-1' }];
  store.knowledgeBytes.set('k1', bytesOf('# x'));

  return store.openSession('chat-2').then(() => {
    assert.equal(store.activeChatId, 'chat-2');
    assert.equal(store.getKnowledgeAttachments().length, 0, 'a new chat never inherits the documents');
    assert.equal(store.knowledgeBytes.size, 0);
    assert.equal(store.knowledgePolls.size, 0);
    store.dispose();
  });
}

async function testSendBindsOnlyReady() {
  const client = makeClient();
  const store = makeStore(client);
  store.pendingKnowledge = [
    { id: 'k-ready', name: 'ready.md', kind: 'knowledge', knowledgeStatus: 'ready', documentId: 'doc-1' },
    { id: 'k-ingesting', name: 'busy.md', kind: 'knowledge', knowledgeStatus: 'ingesting', documentId: 'doc-2' },
  ];
  store.knowledgeBytes.set('k-ready', bytesOf('# ready'));

  await store.send('hello');

  // The bind carries just the ready document; the ingesting one waits.
  assert.equal(client.state.binds.length, 1);
  assert.deepEqual(client.state.binds[0].documentIds, ['doc-1']);
  assert.equal(client.state.runs.length, 1);

  const left = store.getKnowledgeAttachments().map((a) => a.id);
  assert.deepEqual(left, ['k-ingesting'], 'only the bound document leaves the composer');
  assert.equal(store.getError(), null);
  assert.equal(store.knowledgeBytes.size, 0, 'the bound bytes leave with the composer entry');
  assert.equal(store.knowledgeBytes.has('k-ingesting'), false);
  store.dispose();
}

/* The bind only rides a document whose space still matches the session: a
 * document uploaded in space-1, then a session that moved to space-2, stays
 * put in the composer with the reason, and never binds under the new space. */
async function testSendFencesWrongSpaceAttachments() {
  const client = makeClient();
  const store = makeStore(client);
  await store.attachKnowledgeFile({ path: 'doc.md', name: 'doc.md', size: 4 }, bytesOf('# x'));
  await sleep(30);
  assert.equal(client.state.spaceUploads.length, 1, 'the upload rode space-1');
  assert.equal(client.state.spaceUploads[0].spaceId, 'space-1');
  assert.equal(store.getKnowledgeAttachments()[0].knowledgeStatus, 'ready');

  // The session moves to another space while the document sits ready.
  store.snapshot = { ...store.snapshot, activeProjectId: 'space-2' };

  await store.send('hello');
  assert.equal(client.state.binds.length, 0, 'the old-space document never binds');
  assert.equal(client.state.runs.length, 1, 'the run still starts');
  const entry = store.getKnowledgeAttachments()[0];
  assert.equal(entry.knowledgeStatus, 'failed');
  assert.equal(entry.error, 'The document belongs to another workspace. Re-attach it here.');
  assert.ok(entry.documentId !== undefined, 'the row stays on the server, the composer carries the reason');
  store.dispose();
}

/* The card's message carries the plan numbers when the wire sent them, and
 * stays clean (no invented numbers) when it did not. */
function testQuotaMessageCarriesNumbers() {
  const withNumbers = new ApiError({
    code: 'knowledge_quota_exceeded',
    status: 413,
    message: 'full',
    quota: { usedBytes: 523000000, quotaBytes: 524288000, fileBytes: 4096 },
  });
  const text = refusalMessage(withNumbers);
  assert.ok(text.includes('499 of 500 MB used'), `the numbers ride in the message: ${text}`);

  const bare = new ApiError({ code: 'knowledge_quota_exceeded', status: 413, message: 'full' });
  assert.ok(!refusalMessage(bare).includes('MB used'), `no numbers, no invented ones: ${refusalMessage(bare)}`);
}

(async () => {
  await testAttachCap();
  console.log('PASS attach cap refuses a twenty-first distinct path, derives the message');
  testAttachRefusesWithoutTheWire();
  console.log('PASS composer refusals carry the reason, nothing rides');
  await testQuotaRefusalRoutesToTheCard();
  console.log('PASS quota refusal routes to the card');
  await testAttachDedupesByPath();
  console.log('PASS the same path replaces its entry');
  testRemoveFreesThePoll();
  console.log('PASS removal frees bytes and the poll');
  testRetryWithoutBytes();
  console.log('PASS retry without bytes reports the remedy');
  await testRetryWithBytes();
  console.log('PASS retry with bytes re-uploads');
  await testOpenSessionClearsKnowledge();
  console.log('PASS switching sessions clears the documents');
  await testSendBindsOnlyReady();
  console.log('PASS send binds only the ready documents');
  await testSendFencesWrongSpaceAttachments();
  console.log('PASS send fences a document uploaded in another space');
  testQuotaMessageCarriesNumbers();
  console.log('PASS the quota refusal message carries the plan numbers');
  console.log('KNOWLEDGE STORE SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});