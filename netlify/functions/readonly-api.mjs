// GET /api/readonly/v1[/...] — read-only API for the management dashboard's server (contract: netlify/lib/readonly-api.mjs).
//
// Reports the LAST COMPLETE CHECK only: the result /api/check saves in this site's private store ("check/last")
// after a signed-in user ran a complete comparison. Incomplete checks are never saved by the app, so they never
// appear here. This path never runs a check, never calls HPD, Google Sheets or the storefront, takes no lock and
// writes nothing. The age of the check is reported (data_updated_at); the app defines no freshness window beyond
// its own short re-use cache, so no stale/fresh label is invented.
import { openStore as realOpenStore } from '../lib/store.mjs';
import { createReadonlyApi, paginate, unavailable } from '../lib/readonly-api.mjs';

const CACHE_KEY = 'check/last';   // same key as netlify/functions/check.mjs
export const app = { id: 'sb-hpd-sync-check', name: 'HPD Missing Products', url: 'https://sb-hpd-check.netlify.app/' };

const hash = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

export async function readLastCheck(openStore = realOpenStore) {
  let saved;
  try { saved = await openStore().get(CACHE_KEY, { type: 'json', consistency: 'strong' }); }
  catch { throw unavailable('The saved check could not be read.'); }
  if (!saved || !saved.data || saved.data.complete !== true) return null;
  const d = saved.data;
  const at = Number.isFinite(saved.at) && saved.at > 0 ? new Date(saved.at).toISOString() : (str(d.ts, 40) || null);
  const rows = async (list, kind) => Promise.all((Array.isArray(list) ? list : []).map(async (x) => ({
    id: `${kind}:${await hash(String(x?.title ?? '').toLowerCase())}`, title: str(x?.title, 300), common_name: str(x?.commonName, 200),
    ...(kind === 'review' ? { note: str(x?.note, 300) } : {}),
  })));
  return {
    checkedAt: at,
    summary: {
      checked_at: at, complete: true, missing_count: count(d.count),
      needs_review_count: Array.isArray(d.review) ? d.review.length : null,
      hpd_products: count(d.stats?.hpd), in_stock_skus: count(d.stats?.inStockSkus), shopify_mapped_products: count(d.stats?.shopifyMapped),
    },
    missing: await rows(d.results, 'missing'),
    review: await rows(d.review, 'review'),
  };
}

const NONE = { status: 'empty', status_reasons: ['no_complete_check_saved'] };

export function buildHandler(openStore) {
  const list = (key, description) => ({
    description, pollMinutes: 60, cacheMs: 60_000,
    query: { page: { default: 100, max: 500 } },
    list: async ({ query }) => {
      const c = await readLastCheck(openStore);
      if (!c) return { ...NONE, data: [] };
      const { page, pagination } = paginate(c[key], query);
      return { data: page, pagination, data_updated_at: c.checkedAt };
    },
  });
  return createReadonlyApi({
    app,
    otherSecrets: ['SITE_PASSWORD', 'SESSION_SECRET', 'GOOGLE_SHEETS_API_KEY'],
    datasets: {
      'latest-check': {
        description: 'Summary of the last complete HPD vs Shopify comparison.', query: {}, pollMinutes: 60, cacheMs: 60_000,
        list: async () => { const c = await readLastCheck(openStore); return c ? { data: c.summary, data_updated_at: c.checkedAt } : { ...NONE, data: null }; },
      },
      'missing-products': list('missing', 'HPD products in stock but not on the Succulents Box store, from the last complete check.'),
      'needs-review': list('review', 'Products with a store page that is out of stock (verify the sync), from the last complete check.'),
    },
  });
}

export const readonlyHandler = buildHandler();
export default async (req) => readonlyHandler(req, process.env);
export const config = { path: ['/api/readonly/v1', '/api/readonly/v1/*'] };
