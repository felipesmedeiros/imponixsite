import { games, isSalesDay } from './model.mjs';
import { insightsExecution, insightsQueryId, microsoftInsightsClient, queueInsightsReport } from './microsoft-insights.mjs';
import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftWishlistBalances, microsoftWishlistDays } from './report.mjs';
import { steamFinancialClient } from './steam-sync.mjs';
import { fiveMinutes, oneDay, SalesSyncError } from './sync-provider.mjs';

const trackingDays = 30;
const steamBatchLimit = 15;
const microsoftProductIds = [...new Set(games.flatMap(game => game.microsoft ?? []))];
const steamApps = games.flatMap(game => game.steam?.length ? [game.steam[0]] : []);
const reportName = 'ImponixGameWishlists';
const reportDescription = 'Wishlist additions for the private Imponix dashboard.';
const dayAt = (now, offset) => new Date(now + offset * oneDay).toISOString().slice(0, 10);
const nextCheck = now => (Math.floor(now / fiveMinutes) + 1) * fiveMinutes;
export const wishlistWindow = now => ({ from: dayAt(now, -trackingDays), through: dayAt(now, -1) });

function steamActivity(result, app, date) {
  const first = result.app_min_date?.replaceAll('/', '-');
  if (first && !isSalesDay(first)) throw new SalesSyncError('format');
  if (result.wishlist_summary == null && result.appid == null && result.date == null) {
    return { first, adds: null, change: null };
  }
  if (String(result.appid) !== app || result.date?.replaceAll('/', '-') !== date) throw new SalesSyncError('format');
  const { wishlist_adds: adds = 0, wishlist_deletes: deletes = 0, wishlist_purchases: purchases = 0,
    wishlist_gifts: gifts = 0 } = result.wishlist_summary ?? {};
  if (![adds, deletes, purchases, gifts].every(n => Number.isSafeInteger(n) && n >= 0)) throw new SalesSyncError('format');
  return { first, adds, change: adds - deletes - purchases - gifts };
}

function steamJobs(daily, history, now) {
  const jobs = [];
  // Fetch the rolling window first. Older installations have additions but
  // need to read these dates again to get deletions, purchases and gifts.
  for (let offset = -1; offset >= -trackingDays; offset--) {
    const date = dayAt(now, offset);
    for (const app of steamApps) {
      if (!Object.hasOwn(daily[app], date) || (!history[app].first && !Object.hasOwn(history[app].changes, date))) {
        jobs.push({ app, date });
        if (jobs.length === steamBatchLimit) return jobs;
      }
    }
  }
  // Start at Valve's earliest reporting date, including pre-release wishlists.
  // Complete the shortest histories first without starving new daily data.
  const ordered = steamApps.filter(app => history[app].first)
    .sort((a, b) => history[b].first.localeCompare(history[a].first));
  const { from, through } = wishlistWindow(now);
  for (const app of ordered) {
    const { first, changes } = history[app];
    const start = Date.parse(first);
    for (let day = Date.parse(through); day >= start; day -= oneDay) {
      const date = dayAt(day, 0);
      if (Object.hasOwn(changes, date) || (date >= from && !Object.hasOwn(daily[app], date))) continue;
      jobs.push({ app, date });
      if (jobs.length === steamBatchLimit) return jobs;
    }
  }
  return jobs;
}

export async function syncSteamWishlists(_db, { payload }, key, now, fetcher) {
  const { from, through } = wishlistWindow(now);
  const history = {}, daily = {};
  for (const app of steamApps) {
    const saved = payload.history?.[app];
    history[app] = { first: saved?.first, changes: { ...saved?.changes } };
    daily[app] = Object.fromEntries(Object.entries(payload.daily?.[app] ?? {}).filter(([date, count]) =>
      date >= from && date <= through && (count !== null || date < dayAt(now, -3) || payload.through === through)));
  }
  const read = steamFinancialClient(key, fetcher);
  const batch = steamJobs(daily, history, now);
  const results = [];
  // Keep the burst small and stop issuing requests if Steam asks us to wait.
  for (let index = 0; index < batch.length; index += 3) {
    const part = await Promise.allSettled(batch.slice(index, index + 3).map(async ({ app, date }) =>
      steamActivity(await read('GetAppWishlistReporting', { appid: app, date }), app, date)));
    results.push(...part);
    if (part.some(item => item.status === 'rejected')) break;
  }
  let error;
  let saved = 0;
  for (const [index, result] of results.entries()) {
    const { app, date } = batch[index];
    if (result.status === 'fulfilled') {
      const { first, adds, change } = result.value;
      const entry = history[app];
      if (first && (!entry.first || first < entry.first)) entry.first = first;
      entry.changes[date] = change;
      if (date >= from) daily[app][date] = adds ?? daily[app][date] ?? null;
      saved++;
    } else {
      if (!error || result.reason?.message === 'rate-limit') error = result.reason;
    }
  }
  const waiting = steamJobs(daily, history, now).length > 0;
  const state = error ? (error instanceof SalesSyncError ? error.message : 'provider') : waiting ? 'running' : 'ready';
  const retryAt = state === 'rate-limit' ? Math.max(now + 3 * fiveMinutes, error.retryAt || 0) : now + 60 * 60_000;
  return { payload: { daily, history, from, through }, complete: saved > 0, state,
    nextAt: error ? retryAt : waiting ? nextCheck(now) : now + oneDay };
}

export function steamWishlistBalance(entry, through) {
  if (!entry?.first || entry.first > through) return null;
  const totalDays = 1 + (Date.parse(through) - Date.parse(entry.first)) / oneDay;
  let sum = 0, checked = 0, reported = 0;
  for (const [date, value] of Object.entries(entry.changes)) {
    if (date < entry.first || date > through) continue;
    checked++;
    if (value == null) continue;
    sum += value;
    reported++;
  }
  // A month of net changes alone is never the outstanding balance.
  if (checked < totalDays) return { count: null, checked, totalDays };
  if (!reported || sum < 0) return null;
  return { count: sum, partial: reported < totalDays, checked, totalDays };
}

const historyRanges = ['LAST_4_YEARS', 'LAST_3_YEARS', 'LAST_2_YEARS', 'LAST_12_MONTHS', 'LAST_1_YEAR',
  'LAST_365_DAYS', 'LAST_6_MONTHS', 'LAST_180_DAYS', 'LAST_3_MONTHS', 'LAST_90_DAYS', 'LAST_30_DAYS'];

export async function syncMicrosoftWishlists(_db, { store, payload }, config, now, fetcher) {
  const balance = store === 'microsoft-wishlist-balance';
  const name = balance ? 'ImponixWishlistBalances' : reportName;
  const description = balance ? 'Wishlist owners and matched purchases by game.' : reportDescription;
  const { reportId, requestedAt, ...saved } = payload;
  const { call } = await microsoftInsightsClient(config, fetcher);
  if (!saved.queryId) {
    const datasets = await call('ScheduledDataset');
    const dataset = datasets.find(item => item.datasetName?.toLowerCase() === 'wishlist');
    if (!dataset) throw new SalesSyncError('dataset');
    const columns = ['ProductId', 'HashedOwner', 'AddedDate'];
    const available = new Set((dataset.selectableColumns ?? []).map(column => column.toLowerCase()));
    if (balance) {
      if (!available.has('purchaseddate')) throw new SalesSyncError('dataset');
      columns.push('PurchasedDate');
      const removed = ['RemovedDate', 'DeletedDate'].find(column => available.has(column.toLowerCase()));
      if (removed) columns.push(removed);
    }
    if (!columns.every(column => available.has(column.toLowerCase()))) throw new SalesSyncError('format');
    const ranges = dataset.availableDateRanges ?? [];
    const range = balance ? historyRanges.find(item => ranges.includes(item)) : 'LAST_30_DAYS';
    if (!range || !ranges.includes(range)) throw new SalesSyncError('format');
    if (balance) saved.range = range;
    const products = microsoftProductIds.map(id => `'${id}'`).join(', ');
    const aggregation = ['Daily', 'Weekly', 'Monthly'].find(key => {
      const options = dataset.aggregationToDateRangeMapping?.[key] ?? [];
      return (typeof options === 'string' ? options.split(/,\s*/) : options).includes(range);
    });
    const suffix = aggregation ? ' AGGREGATED ' + aggregation : '';
    const query = `SELECT ${columns.join(', ')} FROM Wishlist WHERE ProductId IN (${products}) TIMESPAN ${range}${suffix}`;
    saved.queryId = await insightsQueryId(call, { query, name, description });
  }
  if (!reportId) {
    const id = await queueInsightsReport(call, saved.queryId, name, description);
    return { payload: { ...saved, reportId: id, requestedAt: now }, state: 'running', nextAt: nextCheck(now) };
  }

  const elapsed = now - requestedAt;
  const execution = await insightsExecution(call, reportId, elapsed);
  const status = execution?.executionStatus?.toLowerCase();
  if (status === 'failed' || (status !== 'completed' && elapsed >= oneDay)) {
    return { payload: saved, state: 'provider', nextAt: now + 60 * 60_000 };
  }
  if (status !== 'completed') return { payload, state: 'running', nextAt: nextCheck(now) };

  try {
    const text = await downloadMicrosoftCsv(execution.reportAccessSecureLink, fetcher);
    const { from, through } = wishlistWindow(requestedAt);
    const data = balance ? { balances: microsoftWishlistBalances(text, microsoftProductIds, through) }
      : { daily: microsoftWishlistDays(text, microsoftProductIds, from, through), from };
    return { payload: { ...saved, ...data, through }, complete: true, state: 'ready', nextAt: now + oneDay };
  } catch (error) {
    const state = error instanceof SalesSyncError ? error.message : 'format';
    return { payload: saved, state, nextAt: state === 'export-expired' ? nextCheck(now) : now + oneDay };
  }
}

export function wishlistTotals(payload, store, now) {
  const window = wishlistWindow(now);
  return Object.fromEntries(games.map(game => {
    const ids = store === 'steam' ? (game.steam ?? []).slice(0, 1) : game.microsoft ?? [];
    const from = payload.from > window.from ? payload.from : window.from;
    const through = payload.through < window.through ? payload.through : window.through;
    const periodLength = Math.max(0, (Date.parse(through) - Date.parse(from)) / oneDay + 1);
    let total = 0;
    let days = 0;
    for (const id of ids) {
      const daily = payload.daily?.[id];
      if (!daily || !periodLength) continue;
      const counts = Object.entries(daily).filter(([date, count]) => isSalesDay(date) && date >= from && date <= through && Number.isSafeInteger(count));
      total += counts.reduce((sum, [, count]) => sum + count, 0);
      days += store === 'microsoft' ? periodLength : counts.length;
    }
    return [game.name, { count: days ? total : null, partial: days > 0 && days < ids.length * trackingDays, days }];
  }));
}

export function wishlistBalances(payload, store, now) {
  const { through } = wishlistWindow(now);
  const asOf = payload.through && payload.through < through ? payload.through : through;
  return Object.fromEntries(games.map(game => {
    let balance = null;
    if (store === 'steam') balance = steamWishlistBalance(payload.history?.[game.steam?.[0]], asOf);
    else {
      const ids = game.microsoft ?? [];
      const values = ids.map(id => payload.balances?.[id]).filter(Number.isSafeInteger);
      if (values.length) balance = { count: values.reduce((n, value) => n + value, 0), partial: values.length < ids.length };
    }
    if (balance && asOf < through) balance.partial = true;
    return [game.name, balance];
  }));
}
