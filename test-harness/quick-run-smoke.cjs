/* Behavioral smoke for the Quick Run composition: the scratch history is read
 * after the turn is appended, so the engine's window already ENDS with the new
 * user turn. The data the run sends to startRun must include that turn exactly
 * once (no duplicate), keep prior turns, and carry the right total. Run:
 * node test-harness/build-bundles.cjs && node test-harness/quick-run-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const K = requireFromPlugin(path.join(tmp, 'a2ui-check', 'quick-run-bundle.js'));

function message(id, role, content) {
  return { id, role, content, attachments: [], isInternal: false };
}

/** Drives startQuickRun with a fake client/store. startRun captures the
 * composed snapshot and then throws, so the SSE stream never opens and the
 * run settles through the failure path; the composition is already recorded. */
function compose({ windowMessages, scratchChatId }) {
  const captured = { snapshot: null, chatId: null, createdSessionFor: [] };
  const store = {
    getSnapshot: () => ({ activeProjectId: 'proj-1', activeMessages: [], activeMessagesTotal: 0, activeChatId: 'other' }),
    getEffectiveModelRef: () => null,
  };
  const client = {
    appendMessage: async (_chatId, role, content) => ({ chat: {}, message: message('u1', role, content) }),
    messagesWindow: async () => ({ messages: windowMessages, total: windowMessages.length }),
    startRun: async (chatId, snapshot) => {
      captured.chatId = chatId;
      captured.snapshot = snapshot;
      throw new Error('STOP-AFTER-CAPTURE');
    },
    createSession: async (projectId) => {
      captured.createdSessionFor.push(projectId);
      return { activeChatId: 'scratch-2' };
    },
    runRecord: async () => null,
  };
  const deps = { client, store, debug: { log() {} }, vault: {} };
  const handle = K.startQuickRun(deps, {
    text: 'question', model: null, includeNote: false, notePath: null,
    scratchChatId, onScratchCreated: (id) => { captured.scratchChatCreated = id; },
  });
  return { handle, captured };
}

async function runCapture(options) {
  const { handle, captured } = compose(options);
  await handle.done().catch(() => {});
  return captured;
}

async function testDedupesUserTurn() {
  // The engine window ALREADY contains the just-appended user turn (read-after-
  // write). The composed conversation must carry it once, not twice.
  const captured = await runCapture({
    windowMessages: [message('a0', 'assistant', 'prior answer'), message('u1', 'user', 'question')],
    scratchChatId: 'scratch-1',
  });
  const userTurns = captured.snapshot.activeMessages.filter((m) => m.role === 'user' && m.content === 'question');
  assert.equal(userTurns.length, 1, 'the user turn must be sent exactly once');
  // The prior assistant turn survives and the new turn is the last message.
  assert.equal(captured.snapshot.activeMessages.some((m) => m.role === 'assistant' && m.content === 'prior answer'), true);
  assert.equal(captured.snapshot.activeMessages.at(-1).content, 'question');
  assert.equal(captured.snapshot.activeMessagesTotal, captured.snapshot.activeMessages.length);
  assert.equal(captured.chatId, 'scratch-1');
}

async function testDedupesOnEmptyScratch() {
  const captured = await runCapture({
    windowMessages: [message('u1', 'user', 'question')],
    scratchChatId: 'scratch-1',
  });
  const userTurns = captured.snapshot.activeMessages.filter((m) => m.content === 'question');
  assert.equal(userTurns.length, 1, 'first turn still sent once');
  assert.equal(captured.snapshot.activeMessagesTotal, 1);
}

async function testScratchRecreation() {
  const captured = await runCapture({
    windowMessages: [message('u1', 'user', 'question')],
    scratchChatId: null,
  });
  // A null scratch id routes through createSession for the active project, and
  // the new id comes back so the plugin persists it; the composition still
  // carries the turn exactly once.
  assert.deepEqual(captured.createdSessionFor, ['proj-1']);
  assert.equal(captured.scratchChatCreated, 'scratch-2');
  const userTurns = captured.snapshot.activeMessages.filter((m) => m.content === 'question');
  assert.equal(userTurns.length, 1);
}

(async () => {
  await testDedupesUserTurn();
  console.log('PASS composition sends the user turn exactly once (window includes it)');
  await testDedupesOnEmptyScratch();
  console.log('PASS composition on a first turn');
  await testScratchRecreation();
  console.log('PASS scratch recreation on a null id');
  console.log('QUICK-RUN COMPOSITION SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});