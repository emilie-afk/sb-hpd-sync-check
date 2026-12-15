// Read-only API: last complete check (synthetic data only). Never runs a check, never writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandler, config } from '../netlify/functions/readonly-api.mjs';

const TOKEN = 'synthetic-readonly-token-aaaaaaaaaaaaaaaaaaaa';
const env = { READONLY_API_ENABLED: 'true', READONLY_API_TOKEN: TOKEN, SITE_PASSWORD: 'synthetic-site-password-zzzzzzzzzzzzzzzzzzzz', SESSION_SECRET: 'synthetic-session-secret-yyyyyyyyyyyyyyyyyyyy' };
const AT = Date.parse('2026-03-02T10:00:00Z');
const SAVED = { at: AT, data: { ts: '2026-03-02T09:59:58.000Z', complete: true, warnings: [], count: 2,
  stats: { hpd: 40, inStockSkus: 55, shopifyMapped: 30 },
  results: [{ title: 'Synthetic Plant One 4in', commonName: 'Synthetic One' }, { title: 'Synthetic Plant Two', commonName: null }],
  review: [{ title: 'Synthetic Plant Three', commonName: 'Three', note: 'Page exists at example/x but out of stock — verify' }], unverified: [] } };

function store(value, { fail = false } = {}) {
  const calls = [];
  return { calls, open: () => ({
    async get(k) { calls.push(['get', k]); if (fail) throw new Error('down'); return k === 'check/last' ? value : null; },
    async setJSON() { calls.push(['setJSON']); throw new Error('must not write'); },
    async set() { calls.push(['set']); throw new Error('must not write'); },
    async delete() { calls.push(['delete']); throw new Error('must not write'); },
  }) };
}
const call = async (s, p, token = TOKEN) => { const r = await buildHandler(s.open)(new Request('https://example.test/api/readonly/v1' + p, { headers: { authorization: 'Bearer ' + token } }), env); return { r, j: await r.json() }; };

test('mounted on the read-only path', () => assert.deepEqual(config.path, ['/api/readonly/v1', '/api/readonly/v1/*']));

test('summary and lists from the saved complete check; allowlisted fields; no writes', async () => {
  const s = store(SAVED);
  const { j } = await call(s, '/datasets/latest-check');
  assert.deepEqual(j.data, { checked_at: '2026-03-02T10:00:00.000Z', complete: true, missing_count: 2, needs_review_count: 1, hpd_products: 40, in_stock_skus: 55, shopify_mapped_products: 30 });
  assert.equal(j.data_updated_at, '2026-03-02T10:00:00.000Z'); assert.equal(j.status, 'ok');
  const m = (await call(s, '/datasets/missing-products')).j;
  assert.equal(m.data.length, 2); assert.deepEqual(Object.keys(m.data[0]).sort(), ['common_name', 'id', 'title']);
  assert.match(m.data[0].id, /^missing:[0-9a-f]{16}$/);
  const v = (await call(s, '/datasets/needs-review')).j;
  assert.deepEqual(Object.keys(v.data[0]).sort(), ['common_name', 'id', 'note', 'title']);
  assert.deepEqual(s.calls.map((c) => c[0]), ['get', 'get', 'get'], 'reads only check/last');
});

test('incomplete or missing results are empty, never zero; store failure is 503', async () => {
  for (const v of [null, { at: AT, data: { ...SAVED.data, complete: false } }]) {
    const { j } = await call(store(v), '/datasets/latest-check');
    assert.equal(j.status, 'empty'); assert.equal(j.data, null); assert.deepEqual(j.status_reasons, ['no_complete_check_saved']);
    const l = (await call(store(v), '/datasets/missing-products')).j;
    assert.equal(l.status, 'empty'); assert.deepEqual(l.data, []);
  }
  const { r, j } = await call(store(null, { fail: true }), '/datasets/latest-check');
  assert.equal(r.status, 503); assert.equal(j.error.code, 'source_unavailable');
});

test('the site password and session secret are not read-only credentials', async () => {
  assert.equal((await call(store(SAVED), '/datasets/latest-check', env.SITE_PASSWORD)).r.status, 401);
  assert.equal((await call(store(SAVED), '/datasets/latest-check', env.SESSION_SECRET)).r.status, 401);
});
