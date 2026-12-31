import { games, isSalesDay } from './model.mjs';
import { insightsExecution, insightsQueryId, microsoftInsightsClient, queueInsightsReport } from './microsoft-insights.mjs';
import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftWishlistDays } from './report.mjs';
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

export async function syncSteamWishlists(_db, { payload }, key, now, fetcher) {
  const { from, through } = wishlistWindow(now);
  const daily = Object.fromEntries(steamApps.map(app => [app, Object.fromEntries(
    Object.entries(payload.daily?.[app] ?? {}).filter(([date, value]) => date >= from && (value !== null || date < dayAt(now, -2) || payload.through === through)),
  )]));
  const jobs = [];
  // Fetch every game's newest dates first. Refresh a recently unavailable day
  // when the UTC date advances, since Valve may still be preparing it.
  for (let offset = -1; offset >= -trackingDays; offset--) {
    const date = dayAt(now, offset);
    for (const app of steamApps) {
      if (!Object.hasOwn(daily[app], date)) jobs.push({ app, date });
    }
  }
  const read = steamFinancialClient(key, fetcher);
  const batch = jobs.slice(0, steamBatchLimit);
  const results = await Promise.allSettled(batch.map(async ({ app, date }) => {
    const result = await read('GetAppWishlistReporting', { appid: app, date });
    if (result.wishlist_summary == null) {
      if (result.appid == null && result.date == null) return null;
    }
    if (String(result.appid) !== app || result.date?.replaceAll('/', '-') !== date) throw new SalesSyncError('format');
    const count = result.wishlist_summary?.wishlist_adds ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) throw new SalesSyncError('format');
    return count;
  }));
  let error;
  let saved = 0;
  for (const [index, result] of results.entries()) {
    const { app, date } = batch[index];
    if (result.status === 'fulfilled') {
      daily[app][date] = result.value;
      saved++;
    } else {
      error ??= result.reason;
    }
  }
  const waiting = jobs.length > saved;
  const state = error ? (error instanceof SalesSyncError ? error.message : 'provider') : waiting ? 'running' : 'ready';
  return { payload: { daily, from, through }, complete: saved > 0, state,
    nextAt: error ? now + 60 * 60_000 : waiting ? nextCheck(now) : now + oneDay };
}

export async function syncMicrosoftWishlists(_db, { payload }, config, now, fetcher) {
  const { reportId, requestedAt, ...saved } = payload;
  const { call } = await microsoftInsightsClient(config, fetcher);
  if (!saved.queryId) {
    const datasets = await call('ScheduledDataset');
    const dataset = datasets.find(item => item.datasetName?.toLowerCase() === 'wishlist');
    if (!dataset) throw new SalesSyncError('dataset');
    const columns = ['ProductId', 'HashedOwner', 'AddedDate'];
    const available = new Set((dataset.selectableColumns ?? []).map(column => column.toLowerCase()));
    if (!columns.every(column => available.has(column.toLowerCase()))) throw new SalesSyncError('format');
    const ranges = dataset.availableDateRanges ?? [];
    if (!ranges.includes('LAST_30_DAYS')) throw new SalesSyncError('format');
    const products = microsoftProductIds.map(id => `'${id}'`).join(', ');
    const aggregation = dataset.aggregationToDateRangeMapping?.Daily;
    const daily = typeof aggregation === 'string' ? aggregation.split(',') : aggregation ?? [];
    const suffix = daily.includes('LAST_30_DAYS') ? ' AGGREGATED Daily' : '';
    const query = `SELECT ${columns.join(', ')} FROM Wishlist WHERE ProductId IN (${products}) TIMESPAN LAST_30_DAYS${suffix}`;
    saved.queryId = await insightsQueryId(call, { query, name: reportName, description: reportDescription });
  }
  if (!reportId) {
    const id = await queueInsightsReport(call, saved.queryId, reportName, reportDescription);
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
    const daily = microsoftWishlistDays(text, microsoftProductIds, from, through);
    return { payload: { ...saved, daily, from, through }, complete: true, state: 'ready', nextAt: now + oneDay };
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
    return [game.name, { count: days ? total : null, partial: days > 0 && days < ids.length * trackingDays }];
  }));
}
