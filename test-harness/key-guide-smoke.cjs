/* Renders each provider key-guide with the real KeyGuideModal against the DOM
 * shim and asserts it produces content (not an empty modal).
 * Run: node test-harness/build-bundles.cjs && node test-harness/key-guide-smoke.cjs */
const assert = require('node:assert');
const path = require('node:path');
const { Element, install } = require('./dom-shim.cjs');

// The modal needs a `document` at render time: the shims document.createElement.
const target = globalThis;
install(target, []);

const mod = require(path.join(process.env.TMPDIR ?? require('node:os').tmpdir(), 'a2ui-check', 'key-guide-bundle.js'));
const { KeyGuideModal, findKeyGuide, BYOK_PROVIDER_PRESETS, findPreset } = mod;

/** Gather every text node under an element, so one string covers the whole panel. */
function collectText(el) {
  let text = el.textContent ?? '';
  for (const child of el.children) text += ' ' + collectText(child);
  return text.trim().replace(/\s+/g, ' ');
}

/** Renders one preset and returns the panel text. */
function renderKit(kind) {
  const preset = findPreset(kind);
  assert.ok(preset !== null, `preset present for ${kind}`);
  const modal = new KeyGuideModal({}, preset);
  modal.onOpen();
  return collectText(modal.contentEl);
}

/* The heading, intro, path and steps for each credential provider. */
function credentialGuides() {
  const cases = {
    openai: ['Get your OpenAI API key', 'OpenAI issues project or organization', 'Dashboard → API Keys', 'What to paste', 'platform.openai.com'],
    anthropic: ['Get your Anthropic API key', 'Claude Console', 'sk-ant-', 'What to paste'],
    google: ['Get your Google Gemini API key', 'AI Studio', 'AIza'],
    'aws-bedrock': ['Get your AWS Bedrock API key', 'Bedrock console', 'What to paste'],
  };
  for (const [kind, expected] of Object.entries(cases)) {
    const text = renderKit(kind);
    for (const needle of expected) {
      assert.ok(text.includes(needle), `${kind} guide includes "${needle}" — got: ${text.slice(0, 160)}`);
    }
    assert.ok(text.length > 120, `${kind} guide is not empty (len ${text.length})`);
  }
  console.log('PASS credential guides');
}

/* No-key providers get the "No API key needed" heading and a note. */
function noKeyGuides() {
  const ollama = renderKit('ollama');
  assert.ok(ollama.includes('No API key needed for Ollama'), `ollama heading — got: ${ollama.slice(0, 160)}`);
  assert.ok(ollama.includes('Local, no key needed'), 'ollama path');
  assert.ok(ollama.length > 80, 'ollama guide is not empty');

  const custom = renderKit('openai-compatible');
  assert.ok(custom.includes('No API key needed for Custom'), 'custom heading');
  assert.ok(custom.includes('Depends on your host'), 'custom path');
  console.log('PASS no-key guides');
}

/* Every preset has a guide and its rendered panel is populated. */
function everyPresetPopulated() {
  for (const preset of BYOK_PROVIDER_PRESETS) {
    const guide = findKeyGuide(preset.kind);
    assert.ok(guide !== null, `guide present for ${preset.kind}`);
    const text = renderKit(preset.kind);
    assert.ok(text.length > 60, `${preset.kind} guide populated (len ${text.length})`);
  }
  console.log('PASS all presets populated');
}

credentialGuides();
noKeyGuides();
everyPresetPopulated();
console.log('KEY GUIDE SMOKE: all passed');