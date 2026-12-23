/* Exercise the real page handlers with a small DOM and storage double. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { ROOT, S, readJson } from '../scripts/lib.mjs';

const data = readJson(join(ROOT, 'public/data/schools.json'));
const script = readFileSync(join(ROOT, 'public/app.js'), 'utf8');

async function openPage(saved = null, hash = '') {
  const elements = new Map();
  function element() {
    return {
      style: {}, children: [], setAttribute() {}, addEventListener(event, fn) { this[event] = fn; },
      append(...nodes) { this.children.push(...nodes); }, replaceChildren() { this.children = []; },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  const location = { pathname: '/', search: '', hash, get href() { return '/' + this.hash; } };
  const page = {
    get, saved, location,
    async paste(obj) {
      get('pasteArea').value = JSON.stringify(obj);
      get('pasteImport').click();
    },
    slide(index, value) {
      const input = get('weights').children[index].children[1];
      input.value = value;
      input.input();
    },
  };
  vm.runInNewContext(script, {
    URL, URLSearchParams, location, window: { AlumniScore: S, addEventListener() {} },
    history: { replaceState(a, b, url) { location.hash = url.startsWith('#') ? url : ''; } },
    document: { getElementById: get, createElement: element, createTextNode: String },
    localStorage: {
      getItem: () => page.saved, setItem(k, v) { page.saved = v; }, removeItem() { page.saved = null; },
    },
    navigator: { clipboard: { async writeText(value) { page.copied = value; } } },
    fetch: async () => ({ ok: true, json: async () => data }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  return page;
}

test('reject malformed imports before writing and recover from an old malformed layer', async () => {
  const page = await openPage();
  page.slide(0, 34);
  const before = page.saved;
  for (const bad of [{ stories: {} }, { stories: [null] }, { confidence: {} }, { ratings: { career: { max: {} } } }]) {
    const obj = { schema_version: 1, schools: [{ ...data.schools[0], ...bad }] };
    await page.paste(obj);
    assert.equal(page.get('msg').className, 'err');
    assert.equal(page.saved, before);
    const recovered = await openPage(JSON.stringify(obj));
    assert.equal(recovered.get('summary').textContent, (await openPage()).get('summary').textContent);
  }
});

test('a copied default view overrides saved weights and cutoff without changing them', async () => {
  const sender = await openPage();
  await sender.get('shareBtn').click();
  const saved = JSON.stringify({ schools: [], list_cutoff: 0, weights: { ...data.method.weights, size: 40 } });
  const recipient = await openPage(saved, sender.copied.slice(1));
  assert.equal(recipient.get('cutoff').value, String(data.method.list_cutoff));
  assert.equal(recipient.get('summary').textContent, sender.get('summary').textContent);
  assert.equal(recipient.saved, saved);
});

test('a full export restores its view even over a shared link, while a school batch keeps it', async () => {
  const page = await openPage(null, '#list=0&w=40.20.20.20.20');
  await page.get('copyBtn').click();
  const exported = JSON.parse(page.copied);
  const recipient = await openPage(null, '#list=100&w=1.1.1.1.1');
  await recipient.paste(exported);
  await recipient.paste({ schema_version: 1, schools: [exported.schools[0]] });
  await recipient.get('copyBtn').click();
  assert.deepEqual(JSON.parse(recipient.copied), exported);
  const reloaded = await openPage(recipient.saved);
  assert.equal(reloaded.get('summary').textContent, page.get('summary').textContent);
  const before = recipient.saved;
  exported.method.weights.size = 50;
  await recipient.paste(exported);
  assert.equal(recipient.get('msg').className, 'err');
  assert.equal(recipient.saved, before);
});
