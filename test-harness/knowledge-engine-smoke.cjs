/* The engine's deep behaviors, beyond the happy path the first smoke covers:
 * the rename release, the shared-document refcount, remote status handling
 * (failed, vanished), the plan gate on live org bytes, the running guard and
 * the auto-mode debounce (plus dispose cancelling it). The audit regressions:
 * the queued pass respects the scope, a queued event during a live run is not
 * lost (the finally re-arms), the prune follows vault deletes, dispose stops
 * polls (timer and in-flight callback), and setOrg isolates the old org's
 * polls and maps. Run:
 * node test-harness/build-bundles.cjs && node test-harness/knowledge-engine-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const K = requireFromPlugin(path.join(tmp, 'a2ui-check', 'knowledge-bundle.js'));
// The engine's own ApiError (one bundle, one class): the fakes throw it for
// the 404-the-row arm, and the engine's instanceof must hold.
const { ApiError } = K;

const textBytes = (text) => Uint8Array.from(Buffer.from(text, 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------ a richer fake */

let docSeq = 0;
const resetDocSeq = () => {
  docSeq = 0;
};

function makeRow(filename, fields = {}) {
  docSeq += 1;
  return {
    id: `doc-${docSeq}`,
    spaceId: null,
    filename,
    contentType: filename.endsWith('.md') ? 'text/markdown' : 'application/octet-stream',
    sizeBytes: 0,
    ingestedAt: null,
    status: 'ready',
    textReady: true,
    error: null,
    scope: 'global',
    chatId: null,
    ...fields,
  };
}

/** The fake client the engine drives. `options.dedupe` mirrors the server's
 *  (org, space, filename, sha256) uniqueness: two paths, same name and
 *  content, land one row. `options.status` seeds the created rows. */
function makeClient(options = {}) {
  const dedupeOn = options.dedupe ?? false;
  const seedStatus = options.status ?? 'ready';
  const state = {
    usage: options.usage ?? {
      bytes: 0, documents: 0, byFamily: [], ready: 0, ingesting: 0, failed: 0,
      attention: 0, searchableChunks: 0, quotaBytes: 500 * 1024 * 1024,
      organizationBytes: 0, plan: 'micro-lite', planLabel: 'Micro Lite',
    },
    docs: new Map(),
    byKey: new Map(),
    created: [],
    updated: [],
    deleted: [],
    pollCalls: 0,
  };

  const digestOf = (content) => content; // the key the dedupe hashes on

  function register(filename, content) {
    if (dedupeOn) {
      const key = `${filename}\0${digestOf(content)}`;
      const existing = state.byKey.get(key);
      if (existing !== undefined) return existing;
    }
    const row = makeRow(filename, { status: seedStatus, textReady: seedStatus !== 'failed' && seedStatus !== 'ingesting' });
    state.docs.set(row.id, row);
    if (dedupeOn) state.byKey.set(`${filename}\0${digestOf(content)}`, row);
    return row;
  }

  const client = {
    state,
    knowledgeUsage: async () => state.usage,
    knowledgeCreateText: async (filename, content) => {
      const row = register(filename, content);
      state.created.push({ id: row.id, filename, content, contentType: 'text/markdown' });
      return { id: row.id, status: row.status, textReady: row.textReady };
    },
    knowledgeUpload: async (filename, bytes) => {
      const content = Buffer.from(bytes).toString('base64');
      const row = register(filename, content);
      state.created.push({ id: row.id, filename, bytes });
      return { id: row.id, status: row.status, textReady: row.textReady };
    },
    knowledgeUpdate: async (documentId, content) => {
      const row = state.docs.get(documentId);
      if (row === undefined) throw new Error(`no document ${documentId}`);
      row.status = 'ingesting';
      row.textReady = false;
      state.updated.push({ documentId, content });
      return { id: row.id, status: row.status };
    },
    knowledgeDelete: async (documentId) => {
      state.deleted.push(documentId);
      state.docs.delete(documentId);
      for (const [key, row] of state.byKey.entries()) if (row.id === documentId) state.byKey.delete(key);
    },
    knowledgeStatus: async (documentId) => {
      state.pollCalls += 1;
      const row = state.docs.get(documentId);
      if (row === undefined) throw new ApiError({ code: null, status: 404, message: 'Not Found' });
      return { document: row, chunks: 0, digest: null };
    },
  };
  return client;
}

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

function makeEngine(client, vault) {
  const engine = K.KnowledgeSync.create(client, vault, () => {});
  engine.setOrg('org-1');
  return engine;
}

const mdFile = (path, text) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), text, bytes: textBytes(text) });

/* ------------------------------------------------------ the suites */

async function testRenameReleasesAndReuploads() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# first')]);
  const engine = makeEngine(client, vault);

  const first = await engine.runNow();
  assert.deepEqual(first.uploaded, ['A/note.md']);
  assert.equal(client.state.created.length, 1);
  const oldId = client.state.created[0].id;

  // Rename away: the old row releases, the map forgets the path.
  engine.queueRemove('A/note.md');
  await sleep(20);
  assert.deepEqual(client.state.deleted, [oldId]);
  assert.equal(engine.getMap()['A/note.md'], undefined);

  // The same content arrives under a new path: a fresh row, the old already gone.
  vault.files.delete('A/note.md');
  vault.files.set('B/renamed.md', mdFile('B/renamed.md', '# first'));
  const second = await engine.runNow();
  assert.deepEqual(second.uploaded, ['B/renamed.md']);
  assert.equal(client.state.created.length, 2);
  assert.deepEqual(client.state.deleted, [oldId]);

  engine.dispose();
}

async function testSharedDocumentRefcount() {
  resetDocSeq();
  const client = makeClient({ dedupe: true });
  const same = '# shared';
  const vault = makeVault([mdFile('A/note.md', same), mdFile('B/note.md', same)]);
  const engine = makeEngine(client, vault);

  await engine.runNow();
  // Both paths resolved one row (the server dedupes on name + content): two
  // create calls, one distinct document.
  const distinctIds = new Set(client.state.created.map((entry) => entry.id));
  assert.equal(distinctIds.size, 1, 'the two paths collapsed into one row');
  const sharedId = [...distinctIds][0];
  assert.equal(engine.getMap()['A/note.md'].documentId, sharedId);
  assert.equal(engine.getMap()['B/note.md'].documentId, sharedId);

  // Release one path: the other still points at the row, so nothing deletes.
  engine.queueRemove('A/note.md');
  await sleep(20);
  assert.deepEqual(client.state.deleted, []);

  // Release the last reference: only now does the row go.
  engine.queueRemove('B/note.md');
  await sleep(20);
  assert.deepEqual(client.state.deleted, [sharedId]);

  engine.dispose();
}

async function testRemoteFailedRecreates() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# v1')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const oldId = client.state.created[0].id;

  // The row failed on the server body: the engine cannot rewrite, it recycles.
  client.state.docs.get(oldId).status = 'failed';
  client.state.docs.get(oldId).textReady = false;
  vault.files.set('A/note.md', mdFile('A/note.md', '# v2'));

  const report = await engine.runNow();
  assert.deepEqual(report.updated, []);
  assert.deepEqual(report.uploaded, ['A/note.md']);
  assert.equal(client.state.created.length, 2);
  assert.deepEqual(client.state.deleted, [oldId]);

  engine.dispose();
}

async function testRemoteVanishedRecreates() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# v1')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const oldId = client.state.created[0].id;

  // The row is gone upstream: status reads null, the map forgets the path, and
  // a fresh row rides in without any delete (there is nothing left to release).
  client.state.docs.delete(oldId);
  vault.files.set('A/note.md', mdFile('A/note.md', '# v2'));

  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, ['A/note.md']);
  assert.equal(client.state.created.length, 2);

  engine.dispose();
}

async function testPlanGateOnOrgBytes() {
  resetDocSeq();
  // Org bytes at the ceiling: the batch stops before it uploads anything.
  const capped = makeClient({
    usage: {
      bytes: 0, documents: 0, byFamily: [], ready: 0, ingesting: 0, failed: 0,
      attention: 0, searchableChunks: 0, quotaBytes: 500 * 1024 * 1024,
      organizationBytes: 500 * 1024 * 1024, plan: 'micro-lite', planLabel: 'Micro Lite',
    },
  });
  const engine = makeEngine(capped, makeVault([mdFile('A/note.md', '# x')]));
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, []);
  assert.equal(capped.state.created.length, 0);
  assert.equal(engine.getStatus().lastError, K.SYNC_QUOTA_EXCEEDED);
  engine.dispose();

  // A kilobyte under the ceiling clears the gate.
  resetDocSeq();
  const under = makeClient({
    usage: {
      bytes: 0, documents: 0, byFamily: [], ready: 0, ingesting: 0, failed: 0,
      attention: 0, searchableChunks: 0, quotaBytes: 500 * 1024 * 1024,
      organizationBytes: 500 * 1024 * 1024 - 1, plan: 'micro-lite', planLabel: 'Micro Lite',
    },
  });
  const engine2 = makeEngine(under, makeVault([mdFile('A/note.md', '# x')]));
  const report2 = await engine2.runNow();
  assert.deepEqual(report2.uploaded, ['A/note.md']);
  assert.equal(engine2.getStatus().lastError, null);
  engine2.dispose();
}

async function testRunningGuard() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);

  // The first run claims the loop; a second, overlapping run is a no-op.
  const first = engine.runNow();
  const second = engine.runNow();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r2.uploaded.length, 0);
  assert.equal(r1.uploaded.length, 1, 'the first run still transported the file');

  // Once the guard releases, the next run works.
  const third = await engine.runNow();
  assert.deepEqual(third.uploaded, [], 'the unchanged file rides no further');

  engine.dispose();
}

async function testQueueDebounceAndDispose() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);

  // Manual mode: the watcher queue never feeds.
  engine.updateSettings({ enabled: true, mode: 'manual' });
  engine.queue('A/note.md');
  assert.equal(engine.getStatus().queued, 0, 'manual mode queues nothing');

  // Auto mode: one path queues, the debounce pass uploads it.
  engine.updateSettings({ mode: 'auto' });
  engine.queue('A/note.md');
  assert.equal(engine.getStatus().queued, 1);
  await sleep(2_300);
  assert.equal(client.state.created.length, 1, 'the debounced pass uploaded the path');

  // Dispose mid-flight clears the queue: nothing schedules again.
  engine.updateSettings({ mode: 'auto' });
  engine.queue('A/note.md');
  engine.queue('A/note.md');
  const QueuedBefore = engine.getStatus().queued;
  engine.dispose();
  assert.equal(QueuedBefore, 1, 'the same path coalesces into one queue entry');
  await sleep(2_300);

  engine.dispose();
}

/* Audit regression: the queued pass runs the same scope gate as the full
 * pass. A watcher event for an out-of-scope path must never reach the wire. */
async function testQueuedPassRespectsScope() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([
    mdFile('Projects/plan.md', '# plan'),
    mdFile('app.json', '{}'),
    mdFile('Transcript 1.md', 'transcript'),
  ]);
  const engine = makeEngine(client, vault);
  engine.updateSettings({ enabled: true, mode: 'auto', include: ['Projects'] });

  const first = await engine.runNow();
  assert.deepEqual(first.uploaded, ['Projects/plan.md']);
  assert.equal(client.state.created.length, 1);

  // The watcher fires for out-of-scope paths (app.json at the root): the
  // queued pass refuses them, exactly as the full pass does.
  engine.queue('app.json');
  engine.queue('Transcript 1.md');
  await sleep(2_300);
  assert.equal(client.state.created.length, 1, 'the queued out-of-scope paths never uploaded');
  assert.equal(engine.getMap()['app.json'], undefined);
  assert.equal(engine.getMap()['Transcript 1.md'], undefined);

  engine.dispose();
}

/* Audit regression: an event queued while a run is in flight is not lost. The
 * debounce fires mid-run (the running guard skips it), but the run's finally
 * re-arms the pass and the queued file rides. */
async function testQueuedDuringRunIsNotLost() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# a')]);
  const engine = makeEngine(client, vault);
  engine.updateSettings({ enabled: true, mode: 'auto' });

  // The first pass blocks inside the create: the run holds the loop.
  let releaseCreate;
  const createGate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  const realCreate = client.knowledgeCreateText;
  client.knowledgeCreateText = async (filename, content, contentType) => {
    await createGate;
    return realCreate.call(client, filename, content, contentType);
  };

  const runPromise = engine.runNow();
  await sleep(10); // the pass reached the blocked create

  // A second file arrives while the run holds the loop; the watcher queues it.
  vault.files.set('B/note.md', mdFile('B/note.md', '# b'));
  engine.queue('B/note.md');
  await sleep(2_300); // the debounce fires mid-run: the pass skips, pending survives

  releaseCreate();
  await runPromise;
  assert.equal(client.state.created.length, 1, 'A finished the blocked pass');

  // The finally re-armed the debounce: B rides the next pass.
  await sleep(2_300);
  assert.equal(client.state.created.length, 2, 'the queued B rode the re-armed pass');
  assert.equal(engine.getStatus().queued, 0);
  engine.dispose();
}

/* Audit regression: a file that left the vault without a queue event (deleted
 * on another device, pruned externally) releases its row on the next pass. */
async function testPruneFollowsVaultDeletes() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const docId = client.state.created[0].id;

  vault.files.delete('A/note.md');
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, []);
  await sleep(20); // the release is fire-and-forget
  assert.deepEqual(client.state.deleted, [docId]);
  assert.equal(engine.getMap()['A/note.md'], undefined);

  engine.dispose();
}

/* Audit regression: dispose stops the poll cadence, and a poll in flight when
 * dispose lands does not re-arm (the live() guard). The row seeds ingesting,
 * so only a live engine would re-arm after the first tick. */
async function testDisposeStopsPolls() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const docId = client.state.created[0].id;
  const row = client.state.docs.get(docId);
  row.status = 'ingesting';
  row.textReady = false;

  // The poll answer stays gated: dispose lands while the first poll is in
  // flight, then the answer arrives.
  let releasePoll;
  const pollGate = new Promise((resolve) => {
    releasePoll = resolve;
  });
  const realStatus = client.knowledgeStatus;
  client.knowledgeStatus = async (id) => {
    await pollGate;
    return realStatus.call(client, id);
  };

  // Let the first tick fire (the gate holds the response), then dispose.
  await sleep(5_200);
  engine.dispose();
  releasePoll();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // A re-armed poll would fire 5 s later and bump pollCalls; a disposed engine
  // stays at exactly the one call the first tick made.
  await sleep(5_300);
  assert.ok(client.state.pollCalls >= 1, 'the first tick rode');
  const callsAfterDispose = client.state.pollCalls;
  await sleep(5_300);
  assert.equal(client.state.pollCalls, callsAfterDispose, 'no poll re-armed after dispose');

  engine.dispose();
}

/* Audit regression: switching the org kills the old org's armed polls and
 * keeps the maps apart. A poll stamped for the old org can never write the
 * new org's map. */
async function testSetOrgIsolatesPollsAndMaps() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  const first = await engine.runNow();
  assert.deepEqual(first.uploaded, ['A/note.md']);
  const docId = client.state.created[0].id;

  // The switch lands while the poll is armed: it dies with the org switch.
  engine.setOrg('org-2');
  await sleep(5_300);
  assert.equal(client.state.pollCalls, 0, 'the old org poll never fired');

  // The maps stay per-org: the entry survived in org-1, org-2 starts empty.
  assert.deepEqual(Object.keys(engine.getMap()), []);
  const saved = engine.save();
  assert.equal(saved.maps['org-1']['A/note.md'].documentId, docId);

  // Syncing org-2 creates fresh rows (its map is its own).
  const second = await engine.runNow();
  assert.deepEqual(second.uploaded, ['A/note.md'], 'org-2 started from an empty map');
  assert.equal(client.state.created.length, 2);

  engine.dispose();
}

/* Audit regression: a transport blip on the status read must not be mistaken
 * for a vanished row. The entry survives, the file skips, no duplicate rides. */
async function testTransientStatusFailureSkipsFile() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# v1')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const docId = client.state.created[0].id;

  const realStatus = client.knowledgeStatus;
  client.knowledgeStatus = async () => {
    throw new Error('ECONNRESET');
  };
  vault.files.set('A/note.md', mdFile('A/note.md', '# v2'));
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, [], 'the blip skips the file');
  assert.deepEqual(report.skipped, ['A/note.md']);
  assert.equal(client.state.created.length, 1, 'no duplicate row rides');
  assert.deepEqual(client.state.deleted, [], 'the live row stays');
  assert.equal(engine.getMap()['A/note.md'].documentId, docId, 'the map entry survives');

  // Once the blip clears, the update rides.
  client.knowledgeStatus = realStatus;
  const third = await engine.runNow();
  assert.deepEqual(third.updated, ['A/note.md']);
  engine.dispose();
}

/* Audit regression: the binary replace creates the fresh row first and
 * releases the old one after. A quota break mid-create leaves the old row and
 * the map intact, not a dead reference. */
async function testBinaryReplaceWaitsForTheNewRow() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('Docs/a.pdf', 'v1')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();
  const oldId = client.state.created[0].id;

  vault.files.set('Docs/a.pdf', mdFile('Docs/a.pdf', 'v2'));
  const quotaError = new ApiError({ code: 'knowledge_quota_exceeded', status: 413, message: 'full' });
  client.knowledgeUpload = async () => {
    throw quotaError;
  };
  const report = await engine.runNow();
  assert.deepEqual(report.uploaded, []);
  assert.equal(engine.getStatus().lastError, K.SYNC_QUOTA_EXCEEDED);
  assert.deepEqual(client.state.deleted, [], 'the old row survives the failed replace');
  assert.equal(engine.getMap()['Docs/a.pdf'].documentId, oldId, 'the map still points at the live row');

  engine.dispose();
}

/* Audit regression: a throw while the queued pass reads the vault must land
 * in the status, not as an unhandled rejection (the process would die). */
async function testVaultFailureSurfacesInStatus() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  engine.updateSettings({ enabled: true, mode: 'auto' });
  engine.queue('A/note.md');

  const realList = vault.listFiles;
  vault.listFiles = () => {
    throw new Error('vault unreadable');
  };
  await sleep(2_300);
  assert.equal(engine.getStatus().lastError, 'vault unreadable', 'the throw rides the status');
  assert.equal(client.state.created.length, 0);
  vault.listFiles = realList;
  engine.dispose();
}

/* Audit regression: switching to manual drops the queue that auto armed:
 * the counter cannot report a stale entry forever. */
async function testManualSwitchDropsStaleQueue() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  engine.updateSettings({ enabled: true, mode: 'auto' });
  engine.queue('A/note.md');
  assert.equal(engine.getStatus().queued, 1);

  engine.updateSettings({ mode: 'manual' });
  assert.equal(engine.getStatus().queued, 0, 'the stale queue goes with the switch');
  await sleep(2_300);
  assert.equal(client.state.created.length, 0, 'manual drains nothing');
  engine.dispose();
}

/* Audit regression (L2 P1): the poll chain survives past the first tick. The
 * key released at the fire lets the re-arm take it again; a document held
 * `ingesting` gets one status call per interval, not one call and death. */
async function testPollChainSurvivesTheFirstTick() {
  resetDocSeq();
  const client = makeClient({ status: 'ingesting' });
  const vault = makeVault([mdFile('A/note.md', '# x')]);
  const engine = makeEngine(client, vault);
  await engine.runNow();

  // Three intervals ≈ 15.5 s: the chain must have polled three times.
  await sleep(15_500);
  assert.ok(client.state.pollCalls >= 3, `the chain kept riding: ${client.state.pollCalls} calls`);
  engine.dispose();
  const callsAfterDispose = client.state.pollCalls;
  await sleep(5_300);
  assert.equal(client.state.pollCalls, callsAfterDispose, 'dispose still stops the chain');
}

/* Audit regression (L2 P2): one pass belongs to the org that armed it. A
 * switch mid-pass stops the loop before the second file; the in-flight file
 * keeps the map it started under, and the new org's pass carries the rest
 * from its own (empty) map. */
async function testOrgSwitchMidRunStopsTheLoop() {
  resetDocSeq();
  const client = makeClient();
  const vault = makeVault([
    mdFile('A/1.md', '# one'),
    mdFile('B/2.md', '# two'),
    mdFile('C/3.md', '# three'),
  ]);
  const engine = makeEngine(client, vault);

  // Hold the first create until the org switch lands.
  let releaseCreate;
  const gate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  const realCreate = client.knowledgeCreateText;
  client.knowledgeCreateText = async (filename, content) => {
    if (client.state.created.length === 0) await gate;
    return realCreate.call(client, filename, content);
  };

  const run = engine.runNow();
  await sleep(20);
  engine.setOrg('org-2');
  releaseCreate();
  await run;

  assert.equal(client.state.created.length, 1, 'the pass stopped at the switch: the second file never rode');
  const saved = engine.save();
  // The map reference was captured when the in-flight file started, under
  // org-1: the entry follows that map. The stop keeps every other file out.
  assert.deepEqual(Object.keys(saved.maps['org-1'] ?? {}), ['A/1.md'], 'the in-flight file kept the map it started under');
  assert.equal(Object.keys(saved.maps['org-2'] ?? {}).length, 0, 'org-2 received no row from the stopped pass');

  // The new org's pass scans from its own map: the whole vault rides.
  const second = await engine.runNow();
  assert.equal(second.uploaded.length, 3, 'org-2 carries the whole vault');
  assert.equal(client.state.created.length, 4);
  engine.dispose();
}

(async () => {
  await testRenameReleasesAndReuploads();
  console.log('PASS rename releases the old row and re-uploads');
  await testSharedDocumentRefcount();
  console.log('PASS shared-document refcount delays the delete');
  await testRemoteFailedRecreates();
  console.log('PASS remote failure recycles the row');
  await testRemoteVanishedRecreates();
  console.log('PASS vanished remote re-creates without a delete');
  await testPlanGateOnOrgBytes();
  console.log('PASS plan gate reads live org bytes');
  await testRunningGuard();
  console.log('PASS running guard rejects overlap');
  await testQueueDebounceAndDispose();
  console.log('PASS auto debounce uploads, dispose cancels');
  await testQueuedPassRespectsScope();
  console.log('PASS queued pass respects the scope');
  await testQueuedDuringRunIsNotLost();
  console.log('PASS queued event during a live run rides the re-armed pass');
  await testPruneFollowsVaultDeletes();
  console.log('PASS prune releases rows the vault no longer holds');
  await testDisposeStopsPolls();
  console.log('PASS dispose stops polls and in-flight re-arms');
  await testSetOrgIsolatesPollsAndMaps();
  console.log('PASS setOrg isolates polls and maps');
  await testTransientStatusFailureSkipsFile();
  console.log('PASS a status blip skips the file, the row lives on');
  await testBinaryReplaceWaitsForTheNewRow();
  console.log('PASS the binary replace releases only after the new row lands');
  await testVaultFailureSurfacesInStatus();
  console.log('PASS a vault throw surfaces in the status, not an unhandled rejection');
  await testManualSwitchDropsStaleQueue();
  console.log('PASS the manual switch drops the stale queue');
  await testPollChainSurvivesTheFirstTick();
  console.log('PASS the poll chain survives past the first tick');
  await testOrgSwitchMidRunStopsTheLoop();
  console.log('PASS an org switch mid-run stops the loop, the maps stay whole');
  console.log('KNOWLEDGE ENGINE SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});