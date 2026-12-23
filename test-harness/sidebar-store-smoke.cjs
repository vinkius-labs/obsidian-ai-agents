/* Behavioral smoke for the sidebar tree store: a session created into a space
 * that was not open yet must show up in that space's folder, and a refresh
 * asked for while a page request is still in flight must fetch again instead
 * of reusing the stale page. Run:
 * node test-harness/build-bundles.cjs && node test-harness/sidebar-store-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const { VinkiusStore } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'state-bundle.js'));

function space(id, name, isDefault) {
  return {
    id,
    name,
    isDefault,
    sessionCount: 0,
    webhookCount: 0,
    createdAt: '2026-12-21 10:00:00',
    updatedAt: '2026-12-21 10:00:00',
  };
}

function chat(id, projectId, pinned = false) {
  return {
    id,
    title: 'New chat',
    pinned,
    projectId,
    createdAt: '2026-12-21 10:00:00',
    updatedAt: '2026-12-21 10:00:00',
  };
}

function page(data, current = 1, last = 1) {
  return { data, meta: { current_page: current, last_page: last, per_page: 15, total: data.length } };
}

/* A control-plane double: spaces and their session lists, with the create
 * endpoint appending to the same list the list endpoint reads. */
function client(overrides = {}) {
  const spaces = [space('project', 'Project', true), space('obsidian', 'Obsidian', false)];
  const lists = { project: [], obsidian: [] };
  const calls = [];
  return {
    lists,
    calls,
    listSpaces: async () => page(spaces),
    listPinnedSessions: async () => {
      if (overrides.listPinnedSessions !== undefined) return overrides.listPinnedSessions();
      return page([]);
    },
    listSpaceSessions: async (spaceId, at) => {
      calls.push(`${spaceId}:${at}`);
      if (overrides.listSpaceSessions !== undefined) return overrides.listSpaceSessions(spaceId, at, lists);
      return page(lists[spaceId].slice());
    },
    createSession: async (projectId) => {
      const created = chat(`chat-${lists[projectId].length + 1}`, projectId);
      lists[projectId].push(created);
      return {
        projects: [],
        activeProjectId: projectId,
        activeChatId: created.id,
        activeMessagesTotal: 0,
        activeMessages: [],
      };
    },
    messagesWindow: async () => ({ messages: [] }),
    modelPrefs: async () => null,
  };
}

async function main() {
  // 1. The reported path: a session created from a space that was never opened
  //    lands in that space's folder, which opens with a loaded page.
  {
    const fake = client();
    const store = new VinkiusStore(fake);
    await store.loadSpaces(false);
    assert.strictEqual(store.getTreeView().nodes.obsidian, undefined, 'an unopened space has no node');

    await store.createSessionIn('obsidian');

    const node = store.getTreeView().nodes.obsidian;
    assert.notStrictEqual(node, undefined, 'creating a session opens the space it lands in');
    assert.strictEqual(store.isSpaceExpanded('obsidian'), true);
    assert.strictEqual(node.loading, false);
    assert.strictEqual(node.page, 1, 'the opened folder holds a loaded page, not an unknown list');
    assert.deepStrictEqual(node.sessions.map((session) => session.id), ['chat-1'], 'the new session is listed');
  }

  // 2. A refresh requested while a page is in flight waits for it and fetches
  //    again: the held page predates the creation and must not be kept.
  {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let held = false;
    const fake = client({
      listSpaceSessions: async (spaceId, at, lists) => {
        const snapshot = lists[spaceId].slice();
        if (!held) {
          held = true;
          await gate;
        }
        return page(snapshot);
      },
    });
    const store = new VinkiusStore(fake);
    await store.loadSpaces(false);
    const opening = store.toggleSpace('obsidian');
    const creating = store.createSessionIn('obsidian');
    release();
    await Promise.all([opening, creating]);

    const node = store.getTreeView().nodes.obsidian;
    assert.deepStrictEqual(node.sessions.map((session) => session.id), ['chat-1'], 'the refresh replaces the stale page');
    assert.deepStrictEqual(fake.calls, ['obsidian:1', 'obsidian:1'], 'two requests: the held page and the refresh');
  }

  // 3. Concurrent loads share one request; a later page appends to the list.
  {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let held = false;
    const fake = client({
      listSpaceSessions: async (spaceId, at) => {
        if (!held) {
          held = true;
          await gate;
        }
        return at === 1 ? page([chat('a', 'project'), chat('b', 'project')], 1, 2) : page([chat('c', 'project')], 2, 2);
      },
    });
    const store = new VinkiusStore(fake);
    await store.loadSpaces(false);
    const opening = store.toggleSpace('project');
    const joined = Promise.all([store.loadSpaceSessions('project'), store.loadSpaceSessions('project')]);
    assert.deepStrictEqual(fake.calls, ['project:1'], 'a plain load joins the request in flight');
    release();
    await Promise.all([opening, joined]);

    const node = store.getTreeView().nodes.project;
    assert.deepStrictEqual(node.sessions.map((session) => session.id), ['a', 'b'], 'the page lands');
    assert.strictEqual(node.hasMore, true);
    await store.loadMoreSessions('project');
    assert.deepStrictEqual(node.sessions.map((session) => session.id), ['a', 'b', 'c'], 'a later page appends');
    assert.strictEqual(node.hasMore, false);
    assert.strictEqual(node.loading, false);
  }

  // 4. A failed page is recorded as an error, not as an empty space.
  {
    const fake = client({
      listSpaceSessions: async () => {
        throw new Error('boom');
      },
    });
    const store = new VinkiusStore(fake);
    await store.loadSpaces(false);
    await store.toggleSpace('obsidian');
    const node = store.getTreeView().nodes.obsidian;
    assert.strictEqual(node.page, 0, 'a failed page leaves the list unknown');
    assert.notStrictEqual(node.error, null, 'the failure is reported');
    assert.strictEqual(node.sessions.length, 0);
  }

  // 5. The tree's first paint waits for the pinned list: the pinned section
  //    sits above the spaces, so a sidebar that drew the spaces first would
  //    have them shoved down when the pinned answer landed.
  {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fake = client({
      listPinnedSessions: async () => {
        await gate;
        return page([chat('pinned-1', 'project', true)]);
      },
    });
    const store = new VinkiusStore(fake);
    const spaces = store.loadSpaces(false);
    const pinned = store.loadPinned();
    await spaces;
    assert.strictEqual(store.getTreeView().pinnedPending, true, 'spaces landed, pinned did not');

    release();
    await pinned;
    const tree = store.getTreeView();
    assert.strictEqual(tree.pinnedPending, false, 'the first paint can draw once pinned settles');
    assert.deepStrictEqual(tree.pinned.map((session) => session.id), ['pinned-1']);

    // A later refresh of the pinned list is not a first paint: the tree stays.
    const refreshing = store.loadPinned();
    assert.strictEqual(store.getTreeView().pinnedPending, false, 'a known pinned list never blocks the tree');
    await refreshing;
  }

  console.log('SIDEBAR STORE SMOKE PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
