/* Behavioral smoke for the sidebar view: the loads it starts emit
 * synchronously, so a render that lets them re-enter would draw its pane twice
 * (two spinners, two trees). One pass runs at a time and the DOM holds exactly
 * one pane. Run: node test-harness/build-bundles.cjs && node
 * test-harness/sidebar-view-smoke.cjs */
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { install, findAll } = require('./dom-shim.cjs');
install(globalThis, []);

const { mountSidebar } = require(path.join(os.tmpdir(), 'a2ui-check', 'sidebar-view-bundle.js'));

function space(id, name) {
  return {
    id,
    name,
    isDefault: id === 'project',
    sessionCount: 0,
    webhookCount: 0,
    color: null,
    tags: [],
    createdAt: '2026-12-22 10:00:00',
    updatedAt: '2026-12-22 10:00:00',
  };
}

/* A store double with the real emit contract: listeners run synchronously,
 * and loadSpaces flips its flag and emits before its answer lands. */
function store() {
  const listeners = new Set();
  const state = { spaces: [], spacesLoading: false, pinnedPending: true };
  const view = () => ({
    status: state.spacesLoading ? 'loading' : 'ready',
    spaces: state.spaces,
    spacesLoading: state.spacesLoading,
    spacesError: null,
    spacesHasMore: false,
    pinned: [],
    pinnedPending: state.pinnedPending,
    pinnedError: null,
    nodes: {},
  });
  const api = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit() {
      for (const listener of [...listeners]) listener('changed');
    },
    getTreeView: view,
    getActiveChatId: () => null,
    getPendingChatId: () => null,
    getLiveRun: () => null,
    isSpaceExpanded: () => false,
    isGroupedByDate: () => false,
    loadSpaces() {
      state.spacesLoading = true;
      api.emit();
      return new Promise((resolve) => {
        setTimeout(() => {
          state.spacesLoading = false;
          state.spaces = [space('project', 'Project')];
          api.emit();
          resolve();
        }, 20);
      });
    },
    loadPinned() {
      return new Promise((resolve) => {
        setTimeout(() => {
          state.pinnedPending = false;
          api.emit();
          resolve();
        }, 10);
      });
    },
  };
  return api;
}

const count = (host, cls) => findAll(host, (node) => node.classList.contains(cls)).length;

async function main() {
  const fake = store();
  const sidebar = mountSidebar(fake);
  await sidebar.onOpen();

  const host = sidebar.contentEl;
  assert.strictEqual(count(host, 'vink-sb-content'), 1, 'the first paint draws one pane');
  assert.strictEqual(count(host, 'vink-sb-loading'), 1, 'one centered spinner, not two');
  assert.strictEqual(count(host, 'vink-loader'), 1, 'one glyph');
  assert.strictEqual(count(host, 'vink-sb-header'), 0, 'no header while loading');
  assert.strictEqual(count(host, 'vink-sb-footer'), 0, 'no footer while loading');

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.strictEqual(count(host, 'vink-sb-content'), 1, 'the tree replaces the spinner, not stacks on it');
  assert.strictEqual(count(host, 'vink-sb-loading'), 0, 'the spinner leaves with the first page');
  assert.strictEqual(count(host, 'vink-sb-header'), 1, 'the header returns with the tree');
  assert.strictEqual(count(host, 'vink-sb-footer'), 1, 'the footer returns with the tree');

  await sidebar.onClose();
  console.log('SIDEBAR VIEW SMOKE PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
