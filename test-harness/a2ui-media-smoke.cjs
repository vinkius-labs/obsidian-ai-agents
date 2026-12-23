/* Smoke for Media and Image, the gold laws (the web app Media/Image views):
 * a missing or foreign src renders nothing, a photo that fails is dropped,
 * a photoless Media with a query finds openly-licensed photos of that query,
 * and a settled search never re-paints itself in a loop. Run:
 * node test-harness/a2ui-media-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
const { Element, install, findAll } = require('./dom-shim.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
install(globalThis);
const render = requireFromPlugin(path.join(tmp, 'a2ui-check', 'render-bundle.js'));

// The Openverse client runs through the global fetch: a stub that answers
// each query's phrasings with two open photos, and counts the calls.
const fetches = [];
const OPEN_PHOTOS = {
  'sim-faz-sentido': [
    { thumbnail: 'https://open.example/6a.jpg', title: 'Six A', creator: 'Ana' },
    { thumbnail: 'https://open.example/6b.jpg', url: 'https://open.example/6b-full.jpg', title: 'Six B', creator: 'Bruno' },
  ],
  'q7': [
    { thumbnail: 'https://open.example/7a.jpg', url: 'https://open.example/7a-full.jpg' },
    { thumbnail: 'https://open.example/7b.jpg', url: 'https://open.example/7b-full.jpg' },
  ],
};
const realFetch = globalThis.fetch;
globalThis.fetch = (url) => {
  const query = new URL(url).searchParams.get('q');
  fetches.push(query);
  const results = (OPEN_PHOTOS[query] ?? []).map((photo) => ({ ...photo }));
  return Promise.resolve({ ok: true, json: () => Promise.resolve({ results }) });
};

const actions = { onPrompt: () => {}, onOpen: () => {} };
const flush = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

function mount(components, dataModel = {}) {
  const host = new Element('div');
  const repair = render.buildSurface(JSON.stringify({ createSurface: { surfaceId: 'answer', components, dataModel } }));
  assert.ok(repair.document !== null, 'the surface builds');
  const renderer = new render.SurfaceRenderer(host, new render.SurfaceBinder(repair.document), repair.document, actions);
  renderer.mount();
  return { host, renderer };
}

const mediaBox = (host) => findAll(host, (el) => el.classList.contains('a2ui-media'))[0];

function after() { globalThis.fetch = realFetch; }

async function main() {
  // 1. The user's exact defect: a Media whose whole payload is a query with
  //    no photos never leaves an empty frame labelled by the query.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Media', query: 'Sim, faz sentido: o plugin fica como cliente' },
    ]);
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-media')).length, 0, 'no media frame before the search');
    await flush();
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-media')).length, 0, 'a query with no open photos draws no frame');
    assert.strictEqual(findAll(host, (el) => /void/.test(el.classList.value ?? '')).length, 0, 'no void box anywhere');
  }

  // 2. A text masquerading as an image src renders nothing (the gold ImageView
  //    returns null for a src that is not a media URL).
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['i'] },
      { id: 'i', component: 'Image', url: 'Sim, faz sentido: o plugin fica como cliente' },
    ]);
    assert.strictEqual(findAll(host, (el) => el.tagName === 'img').length, 0, 'a text src never becomes an <img>');
  }

  // 3. A real http(s) src draws the photo.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['i'] },
      { id: 'i', component: 'Image', url: 'https://pics.example/one.jpg', description: 'One' },
    ]);
    const img = findAll(host, (el) => el.tagName === 'img')[0];
    assert.strictEqual(img.attributes.src, 'https://pics.example/one.jpg');
    assert.strictEqual(img.attributes.alt, 'One', 'the alt reads the description');
  }

  // 4. A photo that fails to load drops its frame.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['i'] },
      { id: 'i', component: 'Image', url: 'https://dead.example/one.jpg' },
    ]);
    findAll(host, (el) => el.tagName === 'img')[0].dispatch('error');
    assert.strictEqual(findAll(host, (el) => el.classList.contains('a2ui-image')).length, 0, 'the failed frame is gone');
  }

  // 5. The evidence's own photos win: URLs or {url} records, deduplicated.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Media', images: ['https://pics.example/a.jpg', { url: 'https://pics.example/b.jpg' }, 'https://pics.example/a.jpg'] },
    ]);
    const box = mediaBox(host);
    assert.strictEqual(box.children.length, 2, 'two distinct photos, in order');
    assert.strictEqual(box.children[0].attributes.src, 'https://pics.example/a.jpg');
  }

  // 6. No own photos: the query finds them. One search, a stable draw.
  {
    const before = fetches.length;
    const { host, renderer } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Media', query: 'sim-faz-sentido' },
    ]);
    assert.strictEqual(mediaBox(host), undefined, 'before the search settles the frame is empty, not a void');
    await flush();
    assert.strictEqual(fetches.length, before + 1, 'the search runs once for the query');
    const box = mediaBox(host);
    assert.strictEqual(box.children.length, 2, 'the query\u2019s open photos draw');
    assert.strictEqual(box.children[0].attributes.src, 'https://open.example/6a.jpg', 'the thumbnail');
    assert.strictEqual(box.children[1].attributes.src, 'https://open.example/6b-full.jpg', 'a full-size url wins over its thumbnail');
    const calls = fetches.length;
    await flush();
    assert.strictEqual(fetches.length, calls, 'a settled search never re-runs');
    renderer.mount();
    assert.strictEqual(mediaBox(host).children.length, 2, 'a full re-draw keeps the photos');
    assert.strictEqual(fetches.length, calls, 'the re-draw asks nothing new');
  }

  // 7. Own photos all fail: the frame falls back to the query's photos.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Media', images: ['https://dead.example/x.jpg'], query: 'q7' },
    ]);
    const box = mediaBox(host);
    const before = fetches.length;
    box.children[0].dispatch('error');
    assert.strictEqual(box.children.length, 0, 'the failed photo is dropped');
    await flush();
    assert.strictEqual(fetches.length, before + 1, 'the exhaustion search runs once');
    const settled = mediaBox(host);
    assert.strictEqual(settled.children.length, 2, 'the query\u2019s photos replace the dead set');
  }

  // 8. No query, no photos: still nothing, not a frame.
  {
    const { host } = mount([
      { id: 'root', component: 'Column', children: ['m'] },
      { id: 'm', component: 'Media' },
    ]);
    assert.strictEqual(mediaBox(host), undefined, 'an empty set renders nothing');
  }

  after();
  console.log('MEDIA SMOKE: all assertions passed');
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
