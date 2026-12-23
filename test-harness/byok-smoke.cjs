/* Smoke tests for the BYOK control-plane surface in the plugin.
 * Run: node test-harness/build-bundles.cjs && node test-harness/byok-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const byok = requireFromPlugin(path.join(tmp, 'a2ui-check', 'byok-bundle.js'));
const { ByokApi, ByokValidationError } = byok;
const presets = byok;

function makeApi(calls) {
  return new ByokApi({
    controlPath: async (p, method, body) => {
      calls.push({ path: p, method, body });
      return null;
    },
  });
}

async function rejects(fn) {
  let threw = null;
  try {
    await fn();
  } catch (error) {
    threw = error;
  }
  assert.ok(threw instanceof ByokValidationError, 'expected a ByokValidationError');
  return threw;
}

/* 1. The preset table mirrors the Vinkius app. */
function presetSuite() {
  assert.strictEqual(presets.BYOK_PROVIDER_PRESETS.length, 20, 'twenty provider presets');
  assert.strictEqual(presets.BYOK_PROVIDER_PRESETS[0].kind, 'openai-compatible', 'the custom preset comes first');
  const kinds = new Set(presets.BYOK_PROVIDER_PRESETS.map((preset) => preset.kind));
  assert.strictEqual(kinds.size, presets.BYOK_PROVIDER_PRESETS.length, 'kinds are unique');
  for (const preset of presets.BYOK_PROVIDER_PRESETS) {
    assert.ok(preset.label.length > 0, 'label present');
    assert.ok(preset.apiFormats.includes(preset.defaultApiFormat), 'default format is offered');
    assert.match(preset.brandColor, /^#[0-9A-Fa-f]{6}$/, 'brand color is hex');
    assert.ok(preset.brandForeground === 'light' || preset.brandForeground === 'dark', 'foreground declared');
    assert.ok(preset.logoUrl === null || preset.logoUrl.startsWith('https://cloud.vinkius.com/providers/'), 'logo lives on the app origin');
    assert.ok(preset.logoDarkUrl === null || preset.logoUrl !== null, 'dark logo needs a light one');
    assert.ok(['#ffffff', '#1f2328'].includes(presets.tileInk(preset.brandForeground)), 'tile ink is a theme value');
  }
  const openai = presets.findPreset('openai');
  assert.strictEqual(openai.requiresCredential, true);
  assert.strictEqual(openai.defaultBaseUrl, 'https://api.openai.com/v1');
  assert.ok(openai.logoUrl !== null && openai.logoDarkUrl !== null, 'openai carries both logo variants');
  assert.strictEqual(presets.findPreset('openai-compatible').logoUrl, null, 'custom endpoint has no logo asset');
  assert.strictEqual(presets.findPreset('nope'), null);

  assert.strictEqual(presets.MODEL_CONTEXT_WINDOW_OPTIONS.length, 9, 'nine context windows');
  assert.strictEqual(presets.MODEL_CONTEXT_WINDOW_OPTIONS[0].tokens, 4096);
  assert.strictEqual(presets.MODEL_CONTEXT_WINDOW_OPTIONS[8].tokens, 1048576);
  console.log('PASS presets');
}

/* 1b. Every provider carries a key guide, scrubbed of forbidden copy. */
function guideSuite() {
  for (const preset of presets.BYOK_PROVIDER_PRESETS) {
    const guide = presets.findKeyGuide(preset.kind);
    assert.ok(guide !== null, `guide present for ${preset.kind}`);
    assert.ok(guide.steps.length > 0, `steps for ${preset.kind}`);
    const text = [guide.intro, guide.note, guide.path, guide.steps.join(' ')].join(' ');
    /* Quoted fragments are external UI labels (e.g. the "Get API key" button),
     * not Vinkius copy, so the forbidden-word check skips them. */
    const copy = text.replace(/"[^"]*"|“[^”]*”/g, ' ');
    for (const word of ['give', 'get', 'put', 'every']) {
      assert.ok(!new RegExp(`\\b${word}\\w*`, 'i').test(copy), `no "${word}" in the ${preset.kind} guide`);
    }
  }
  console.log('PASS key guides');
}

/* 2. Provider CRUD maps to the control-plane endpoints. */
async function providerSuite() {
  const calls = [];
  const api = makeApi(calls);

  await api.saveProvider({
    kind: 'openai',
    name: 'My OpenAI',
    baseUrl: 'https://api.openai.com/v1///',
    apiFormat: 'openai-responses',
    apiKey: 'sk-test',
  });
  assert.deepStrictEqual(calls[0], {
    path: '/byok-models/providers',
    method: 'POST',
    body: {
      kind: 'openai',
      name: 'My OpenAI',
      base_url: 'https://api.openai.com/v1',
      api_format: 'openai-responses',
      api_key: 'sk-test',
    },
  });

  // Editing keeps the provider id and leaves the stored key alone when empty.
  await api.saveProvider({
    kind: 'openai',
    name: 'My OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiFormat: 'openai-responses',
    apiKey: '',
    providerId: 'prov-1',
    hasCredential: true,
  });
  assert.strictEqual(calls[1].body.provider_id, 'prov-1');
  assert.strictEqual('api_key' in calls[1].body, false);

  // Credential-free providers may save without a key; the field is omitted, not sent empty.
  await api.saveProvider({
    kind: 'ollama',
    name: 'Ollama',
    baseUrl: 'https://ollama.example.com',
    apiFormat: 'openai-chat-completions',
    apiKey: '',
  });
  assert.strictEqual(calls[2].body.kind, 'ollama');
  assert.strictEqual('api_key' in calls[2].body, false);

  // Local addresses cannot work: the runs call the provider from Vinkius servers.
  await rejects(() => api.saveProvider({ kind: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', apiFormat: 'openai-chat-completions', apiKey: '' }));
  await rejects(() => api.saveProvider({ kind: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434', apiFormat: 'openai-chat-completions', apiKey: '' }));
  await rejects(() => api.saveProvider({ kind: 'openai-compatible', name: 'x', baseUrl: 'http://192.168.0.10:8080', apiFormat: 'openai-chat-completions', apiKey: '' }));

  await rejects(() => api.saveProvider({ kind: 'openai', name: '', baseUrl: 'https://api.openai.com', apiFormat: 'openai-responses', apiKey: 'k' }));
  await rejects(() => api.saveProvider({ kind: 'openai', name: 'x', baseUrl: 'api.openai.com', apiFormat: 'openai-responses', apiKey: 'k' }));
  await rejects(() => api.saveProvider({ kind: 'openai', name: 'x', baseUrl: 'https://api.openai.com', apiFormat: 'openai-responses' }));
  await rejects(() => api.saveProvider({ kind: 'openai', name: 'x', baseUrl: 'https://api.openai.com', apiFormat: 'openai-responses', apiKey: '', providerId: 'prov-9', hasCredential: false }));
  await rejects(() => api.saveProvider({ kind: 'unknown-kind', name: 'x', baseUrl: 'https://x.example.com', apiFormat: 'openai-responses', apiKey: 'k' }));

  await api.deleteProvider('prov 1');
  assert.deepStrictEqual(calls[3], { path: '/byok-models/providers/prov%201', method: 'DELETE', body: undefined });
  await rejects(() => api.deleteProvider(''));

  console.log('PASS providers');
}

/* 3. Model entries map to the entries endpoints. */
async function modelSuite() {
  const calls = [];
  const api = makeApi(calls);

  await api.addModel({
    providerId: 'p1',
    modelId: 'gpt-5',
    name: 'GPT-5',
    contextWindowTokens: 131072,
    inputCostPerMillion: 2.5,
    outputCostPerMillion: null,
    supportsImageInput: true,
  });
  assert.deepStrictEqual(calls[0], {
    path: '/byok-models/entries',
    method: 'POST',
    body: {
      provider_id: 'p1',
      model_id: 'gpt-5',
      name: 'GPT-5',
      context_window_tokens: 131072,
      input_cost_per_million: 2.5,
      supports_image_input: true,
    },
  });

  await rejects(() => api.addModel({ providerId: 'p1', modelId: '', name: 'x', contextWindowTokens: 4096 }));
  await rejects(() => api.addModel({ providerId: 'p1', modelId: 'x', name: '', contextWindowTokens: 4096 }));
  await rejects(() => api.addModel({ providerId: 'p1', modelId: 'x', name: 'x', contextWindowTokens: 12345 }));

  await api.removeModel('p1', 'gpt 5');
  assert.deepStrictEqual(calls[1], { path: '/byok-models/entries/p1/gpt%205', method: 'DELETE', body: undefined });

  await api.setModelEnabled('p1', 'gpt-5', true, { contextWindowTokens: 65536 });
  assert.deepStrictEqual(calls[2], {
    path: '/byok-models/entries/toggle',
    method: 'PATCH',
    body: { provider_id: 'p1', model_id: 'gpt-5', enabled: true, configuration: { context_window_tokens: 65536 } },
  });
  await api.setModelEnabled('p1', 'gpt-5', false);
  assert.strictEqual('configuration' in calls[3].body, false);

  await api.setActiveModel({ providerId: 'p1', modelId: 'gpt-5' });
  assert.deepStrictEqual(calls[4], { path: '/byok-models/active', method: 'POST', body: { provider_id: 'p1', model_id: 'gpt-5' } });
  await api.setActiveModel(null);
  assert.deepStrictEqual(calls[5], { path: '/byok-models/active', method: 'POST', body: {} });

  console.log('PASS models');
}

/* 4. Create a provider and its first models in one shot, threading the id. */
async function provisionSuite() {
  const calls = [];
  const api = new ByokApi({
    controlPath: async (p, method, body) => {
      calls.push({ path: p, method, body });
      if (p === '/byok-models/providers' && method === 'POST') return { id: 'prov-new' };
      return null;
    },
  });
  const providerId = await api.provisionProvider(
    { kind: 'openai', name: 'My OpenAI', baseUrl: 'https://api.openai.com/v1', apiFormat: 'openai-responses', apiKey: 'sk-test' },
    [
      { modelId: 'gpt-5', name: 'GPT-5', contextWindowTokens: 131072 },
      { modelId: 'gpt-4o', name: 'GPT-4o', contextWindowTokens: 131072, supportsImageInput: true },
    ],
  );
  assert.strictEqual(providerId, 'prov-new', 'the create response id is returned');
  assert.strictEqual(calls.length, 3, 'one provider row plus two model rows');
  assert.strictEqual(calls[0].path, '/byok-models/providers');
  assert.strictEqual(calls[1].path, '/byok-models/entries');
  assert.strictEqual(calls[1].body.provider_id, 'prov-new', 'models attach to the new provider');
  assert.strictEqual(calls[1].body.model_id, 'gpt-5');
  assert.strictEqual(calls[2].body.model_id, 'gpt-4o');

  const calls2 = [];
  const api2 = new ByokApi({
    controlPath: async (p, method) => {
      calls2.push({ path: p, method });
      if (p === '/byok-models/providers') return { id: 'prov-x' };
      return null;
    },
  });
  const id2 = await api2.provisionProvider(
    { kind: 'ollama', name: 'Ollama', baseUrl: 'https://ollama.example.com', apiFormat: 'openai-chat-completions' },
    [],
  );
  assert.strictEqual(id2, 'prov-x');
  assert.strictEqual(calls2.length, 1, 'no model rows when the list is empty');

  const api3 = new ByokApi({ controlPath: async () => null });
  await rejects(() => api3.provisionProvider(
    { kind: 'openai', name: 'x', baseUrl: 'https://api.openai.com', apiFormat: 'openai-responses', apiKey: 'k' },
    [{ modelId: 'gpt-5', name: 'GPT-5', contextWindowTokens: 4096 }],
  ));
  console.log('PASS provision');
}

/* 5. Run routing prefers the workspace active model; Free locks own models. */
async function precedenceSuite() {
  const { VinkiusStore } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'state-bundle.js'));
  const snapshot = {
    providers: [{ id: 'p1', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', apiFormat: 'openai-responses', hasCredential: true }],
    configuredModels: [{ providerId: 'p1', id: 'gpt-5', name: 'GPT-5', enabled: true, source: 'manual', contextWindowTokens: 131072, inputCostPerMillion: null }],
    activeModel: { providerId: 'p1', modelId: 'gpt-5' },
    vinkiusModel: { providerId: 'vinkius', modelId: 'default', name: 'Stealth Model', available: true, contextWindowTokens: null },
  };
  const base = {
    modelsSnapshot: async () => snapshot,
    modelPrefs: async () => null,
    agentsList: async () => [],
    instructionsList: async () => [],
  };

  const paid = new VinkiusStore({ ...base, usagePlan: async () => 'paid' });
  await paid.refreshModels();
  assert.deepStrictEqual(paid.getEffectiveModelRef(), { providerId: 'p1', modelId: 'gpt-5' });
  assert.strictEqual(paid.isLockedForPlan(), false);
  const groups = paid.getModelGroups();
  const own = groups.find((group) => group.label === 'OpenAI');
  assert.ok(own !== undefined, 'provider group present');
  assert.strictEqual(own.logo, presets.findPreset('openai').logoUrl, 'group carries the provider logo');
  assert.strictEqual(own.models[0].locked, false);

  const free = new VinkiusStore({ ...base, usagePlan: async () => 'free' });
  await free.refreshModels();
  assert.strictEqual(free.isLockedForPlan(), true);
  const freeOwn = free.getModelGroups().find((group) => group.label === 'OpenAI');
  assert.strictEqual(freeOwn.models[0].locked, true, 'free plan lists but locks own models');
  console.log('PASS precedence');
}

(async () => {
  presetSuite();
  guideSuite();
  await providerSuite();
  await modelSuite();
  await provisionSuite();
  await precedenceSuite();
  console.log('BYOK SMOKE: all passed');
})().catch((error) => {
  console.error('BYOK SMOKE FAILED:', error);
  process.exit(1);
});