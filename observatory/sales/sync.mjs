import { callbackPath, clearOauthCookie, microsoftConfig, receiveMicrosoft, sealToken, startMicrosoft } from './microsoft-auth.mjs';
import { syncMicrosoft } from './microsoft-sync.mjs';
import { syncMicrosoftInsights } from './microsoft-insights.mjs';
import { syncSteam } from './steam-sync.mjs';
import { acquire, authorizeStore, finishSync, readDailyMonths, release, syncRows } from './sync-storage.mjs';
import { fiveMinutes, oneDay, SalesSyncError } from './sync-provider.mjs';

const syncPath = '/observatory/sales/api/sync';
const connectPath = '/observatory/sales/api/connect-microsoft';
const syncProviders = {
  steam: (db, row, config, now, fetcher) => syncSteam(row.payload, config, now, fetcher, months => readDailyMonths(db, 'steam', months)),
  microsoft: syncMicrosoft,
  'microsoft-insights': syncMicrosoftInsights,
};
export const salesSyncPaths = new Set([syncPath, connectPath, callbackPath]);

function configs(env) {
  const key = env.STEAM_FINANCIAL_API_KEY?.trim();
  const microsoft = microsoftConfig(env);
  return { steam: key || null, microsoft, 'microsoft-insights': microsoft };
}

export async function runSalesSync(env, { now = Date.now(), fetcher = fetch } = {}) {
  const db = env.OBSERVATORY_DB;
  if (!db) return;
  await Promise.all(Object.entries(configs(env)).filter(([, config]) => config).map(async ([store, config]) => {
    const row = await acquire(db, store, now);
    if (!row) return;
    try {
      if (store === 'microsoft' && (!row.credential || row.state === 'authorization')) {
        await finishSync(db, row, { state: 'authorization', nextAt: now + oneDay }, now);
        return;
      }
      const result = await syncProviders[store](db, row, config, now, fetcher);
      await finishSync(db, row, result, now);
    } catch (error) {
      const state = error instanceof SalesSyncError ? error.message : 'provider';
      await finishSync(db, row, {
        state, nextAt: now + (state === 'export-expired' ? fiveMinutes : oneDay),
        payload: state === 'export-expired' ? {} : row.payload,
      }, now);
    } finally {
      await release(db, row);
    }
  }));
}

async function publicStatus(db, settings) {
  const records = new Map((await syncRows(db)).map(row => [row.store, row]));
  return Object.fromEntries(Object.entries(settings).map(([store, configuration]) => {
    const row = records.get(store);
    const state = configuration ? row?.state ?? (store === 'microsoft' && !row?.authorized ? 'authorization' : 'queued') : 'not-configured';
    return [store, { state, lastSuccess: row?.last_success ?? null }];
  }));
}

export async function handleSalesSync(request, env, { headers, json, readJson, fetcher = fetch }) {
  const path = new URL(request.url).pathname;
  const db = env.OBSERVATORY_DB;
  if (!db) return json({ error: 'Sales sync storage is unavailable.' }, 503);
  const settings = configs(env);
  if (path === callbackPath) {
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    let result = 'failed', row;
    try {
      if (!settings.microsoft) throw new SalesSyncError('authorization');
      row = await acquire(db, 'microsoft', Date.now(), true);
      if (!row) throw new SalesSyncError('busy');
      const token = await receiveMicrosoft(request, settings.microsoft, fetcher);
      await authorizeStore(db, row, await sealToken(settings.microsoft, token.refresh_token));
      result = 'connected';
    } catch {
      // Credentials, OAuth codes and provider error details stay out of responses and logs.
    } finally {
      if (row) await release(db, row);
    }
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: '/observatory/sales/?microsoft=' + result, 'Set-Cookie': clearOauthCookie(), 'Referrer-Policy': 'no-referrer' },
    });
  }
  if (path === connectPath) {
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    if (!settings.microsoft) return json({ error: 'Add the Microsoft application settings in Cloudflare first.' }, 409);
    const connection = await startMicrosoft(settings.microsoft);
    return new Response(JSON.stringify({ url: connection.url }), {
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': connection.cookie },
    });
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    return json(request.method === 'HEAD' ? {} : await publicStatus(db, settings));
  }

  let store;
  try { ({ store } = await readJson(request)); } catch { return json({ error: 'Select a storefront.' }, 400); }
  if (!Object.hasOwn(settings, store) || !settings[store]) return json({ error: 'Connect this storefront first.' }, 409);
  const now = Date.now();
  const row = await acquire(db, store, now, true);
  if (!row) return json({ error: 'A sync is already running.' }, 409);
  try {
    if (store === 'microsoft' && (!row.credential || row.state === 'authorization')) {
      return json({ error: 'Sign in to Microsoft to authorize sync.' }, 409);
    }
    await finishSync(db, row, { state: 'queued', nextAt: now }, now);
    return json({ queued: true }, 202);
  } finally {
    await release(db, row);
  }
}
