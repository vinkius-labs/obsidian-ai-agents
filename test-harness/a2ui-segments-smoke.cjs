/* Behavioral smoke for the shared segment renderer: the one path the chat
 * view and every note-hosted a2ui fence ride. Covers the three duties the
 * refactor moved there — the split (markdown vs fences), the fence hosts
 * (one element per surface, never shared), and the deps (actions through to
 * the controls, markdown through the renderer). The deps carry a stub app:
 * the markdown branch hands it to the renderer, and the fake renderer refuses
 * a nullish one, so a dropped app fails this suite, not a user's vault. Run:
 * node test-harness/a2ui-segments-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Element, install, findAll } = require('./dom-shim.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const writes = [];
install(globalThis, writes);
const segments = requireFromPlugin(path.join(tmp, 'a2ui-check', 'segments-bundle.js'));

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function surface(components, dataModel) {
  return JSON.stringify({ createSurface: { surfaceId: 'answer', components, dataModel } });
}

const textSurface = (label) => surface([
  { id: 'root', component: 'Text', text: label },
], {});

async function main() {
  // 1. The split: markdown before the fences, each fence its own host.
  {
    const host = new Element('div');
    const prompts = [];
    await segments.renderSegments(
      'intro body\n\n```a2ui\n' + textSurface('first surface') + '\n```\n\n```a2ui\n' + textSurface('second surface') + '\n```',
      host,
      { actions: { onPrompt: (text) => prompts.push(text), onOpen: () => {} }, app: {}, markdownHost: {} },
    );
    const fences = findAll(host, (el) => el.classList.contains('a2ui-fence'));
    assert.strictEqual(fences.length, 2, 'each a2ui fence owns one host element');
    assert.notStrictEqual(fences[0], fences[1], 'two surfaces never share one element');
    assert.strictEqual(findAll(fences[0], (el) => el.textContent === 'first surface').length, 1, 'the first surface draws inside its fence');
    assert.strictEqual(findAll(fences[1], (el) => el.textContent === 'second surface').length, 1, 'the second surface draws inside its fence');
    assert.ok(host.textContent.includes('intro body'), 'the markdown segment rides the host');
    assert.strictEqual(prompts.length, 0, 'no control fired without a click');
  }

  // 2. The deps ride through: a control inside a fence fires onPrompt.
  {
    const host = new Element('div');
    const prompts = [];
    await segments.renderSegments(
      '```a2ui\n' + surface([
        { id: 'root', component: 'Column', children: ['go'] },
        { id: 'go', component: 'Button', label: 'Go', action: { event: { name: 'prompt', context: { text: 'Go ahead' } } } },
      ], {}) + '\n```',
      host,
      { actions: { onPrompt: (text) => prompts.push(text), onOpen: () => {} }, app: {}, markdownHost: {} },
    );
    const button = findAll(host, (el) => el.classList.contains('a2ui-button'))[0];
    assert.ok(button !== undefined, 'the Button draws inside the shared path');
    button.dispatch('click');
    assert.deepStrictEqual(prompts, ['Go ahead'], 'the deps actions reach the control');
  }

  // 3. A fence the repair cannot rebuild draws the neutral state, never raw JSON.
  {
    const host = new Element('div');
    await segments.renderSegments(
      '```a2ui\nnot json at all\n```',
      host,
      { actions: { onPrompt: () => {}, onOpen: () => {} }, app: {}, markdownHost: {} },
    );
    const fences = findAll(host, (el) => el.classList.contains('a2ui-fence'));
    assert.strictEqual(fences.length, 1, 'the broken fence still owns one host');
    const fallback = findAll(fences[0], (el) => el.classList.contains('a2ui-fallback'));
    assert.strictEqual(fallback.length, 1, 'the neutral state renders, not the JSON');
    assert.strictEqual(fallback[0].textContent, 'Surface could not be displayed.');
  }

  console.log('SEGMENTS SMOKE: all assertions passed');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});