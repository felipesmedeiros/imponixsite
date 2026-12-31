import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftGiftDays, microsoftInsightsReports, microsoftXboxAcquisitionReports } from './report.mjs';
import { games, groupByGame, nameKey, onlyPrepaidCodes } from './model.mjs';
import { readDailyMonths } from './sync-storage.mjs';
import { fiveMinutes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const resource = 'https://manage.devcenter.microsoft.com';
const insights = resource + '/consumer/insights/v1.1/';
const acquisitionQuery = "SELECT ProductId, TitleName, ProductTypeName, AcquisitionType, SandboxId, DateStamp, PurchaseQuantity, PurchasePriceUSDAmount, PurchaseTaxType, PurchaseTaxUSDAmount, SupportedPlatform, DeviceType FROM Acquisitions WHERE ProductId IN ('all') TIMESPAN ";
const exports = {
  daily: { key: 'queryId', query: acquisitionQuery + 'LAST_3_MONTHS AGGREGATED Daily', name: 'ImponixSalesWithTax', report: 'ImponixMicrosoftStoreSales' },
  hourly: { key: 'hourlyQueryId', query: acquisitionQuery + 'LAST_72_HOURS AGGREGATED Hourly', name: 'ImponixRecentSalesWithTax', report: 'ImponixRecentStoreSales' },
};
const refreshInterval = 60 * 60_000;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const diagnosticWords = new Set(('a access account aggregation all allowed an and api app application available ' +
  'bad be cannot client column combination consumer create date dataset days denied dev does empty endpoint error ' +
  'exist failed filter for found have id identifier incorrect invalid is limit management manager maximum minimum ' +
  'missing must name no not null of on or partner permission please product provided publisher query range report ' +
  'request required rights role seller service settings should specified supported syntax template tenant that the this ' +
  'timespan to token too unable unauthorized unknown unsupported user valid value was with words you your').split(' '));

async function jsonResponse(response, stage) {
  let body;
  try { body = await upstreamJson(response); } catch (error) {
    if (response.ok) throw error;
  }
  const status = !response.ok ? response.status : body?.statusCode;
  if (status >= 400) {
    const codes = Array.isArray(body?.error_codes) ? body.error_codes.filter(Number.isSafeInteger).slice(0, 4) : [];
    // Error messages can contain account identifiers and request details.
    const message = [body?.error, body?.message, body?.Message, body?.error?.code, body?.error?.message]
      .filter(value => typeof value === 'string').join(' ');
    const reason = (message.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 60)
      .map(word => diagnosticWords.has(word) ? word : '…').join(' ');
    console.warn('Microsoft Store Insights request failed', { stage, status, codes, reason,
      contentType: response.headers.get('Content-Type')?.split(';')[0],
    });
    throw new SalesSyncError([401, 403].includes(status) ? 'permission' : 'provider');
  }
  if (!response.ok) throw new SalesSyncError('provider');
  return body;
}

async function request(fetcher, url, options, stage) {
  try { return await upstream(fetcher, url, options); }
  catch (error) {
    console.warn('Microsoft Store Insights request failed', { stage, timeout: error?.name === 'TimeoutError' });
    throw new SalesSyncError('provider');
  }
}

async function getToken(config, fetcher) {
  const stage = 'Entra token';
  const response = await request(fetcher, `https://login.microsoftonline.com/${config.tenant}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: config.client, client_secret: config.secret, resource,
    }),
  }, stage);
  const body = await jsonResponse(response, stage);
  if (typeof body.access_token !== 'string' || !body.access_token) throw new SalesSyncError('permission');
  return body.access_token;
}

export async function syncMicrosoftInsights(db, row, config, now, fetcher = fetch) {
  const { reportId, requestedAt, mode: pendingMode, ...payload } = row.payload;
  if (Object.hasOwn(payload, 'chartChecks')) {
    delete payload.chartChecks;
    payload.nextHistoryAt = now;
  }
  if (!reportId && !payload.financeQueries) {
    delete payload.queryId;
    delete payload.hourlyQueryId;
    payload.nextHistoryAt = now;
    payload.financeQueries = true;
  }
  // Re-read the three-month history once for accounts that saved only code totals.
  if (!payload.prepaidSplitLoaded) payload.nextHistoryAt = now;
  const mode = reportId ? pendingMode ?? 'daily'
    : !payload.queryId || now >= (payload.nextHistoryAt ?? Infinity) ? 'daily' : 'hourly';
  try {
    return await syncAcquisitions(db, config, now, fetcher, mode, payload, reportId, requestedAt);
  } catch (error) {
    if (mode !== 'hourly' || !(error instanceof SalesSyncError)) throw error;
    // Continue with the daily export if Microsoft cannot supply the hourly report.
    return { payload: { ...payload, nextHistoryAt: now }, state: error.message, nextAt: now + refreshInterval };
  }
}

export async function microsoftInsightsClient(config, fetcher) {
  const accessToken = await getToken(config, fetcher);
  async function call(path, input, { allowMissing = false } = {}) {
    const headers = { Authorization: 'Bearer ' + accessToken };
    const stage = requestStage(path, input);
    const response = await request(fetcher, insights + path, input
      ? { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
      : { headers }, stage);
    if (allowMissing && response.status === 404) return [];
    const body = await jsonResponse(response, stage);
    if (!Array.isArray(body.value)) throw new SalesSyncError('format');
    return body.value;
  }
  return { call, accessToken };
}

export async function insightsQueryId(call, { query, name, description }) {
  const queries = await call('ScheduledQueries', null, { allowMissing: true });
  const existing = queries.find(item => item?.query === query && item.name === name);
  const entry = existing ?? (await call('ScheduledQueries', { Query: query, Name: name, Description: description }))[0];
  if (!idPattern.test(entry?.queryId ?? '')) throw new SalesSyncError('format');
  return entry.queryId;
}

export async function queueInsightsReport(call, queryId, name, description) {
  const [report] = await call('ScheduledReport', { QueryId: queryId, ReportName: name, Description: description, executeNow: true });
  if (!idPattern.test(report?.reportId ?? '')) throw new SalesSyncError('format');
  return report.reportId;
}

export async function insightsExecution(call, reportId, elapsed) {
  if (!idPattern.test(reportId)) throw new SalesSyncError('format');
  const path = 'ScheduledReport/execution/' + reportId;
  const [execution] = await call(path, null, { allowMissing: true });
  if (execution?.executionStatus || elapsed < 15 * 60_000) return execution;
  // Without a status filter Microsoft only returns completed exports.
  const [failed] = await call(path + '?executionStatus=Failed', null, { allowMissing: true }).catch(error => {
    if (!(error instanceof SalesSyncError)) throw error;
    return [];
  });
  return failed?.executionStatus?.toLowerCase() === 'failed' ? failed : execution;
}

// Only the transaction dataset carries the gift flag. Sync it independently
// so permissions, shorter coverage or delays never interrupt sales reporting.
export async function syncMicrosoftGifts(_db, { payload }, config, now, fetcher) {
  const { reportId, requestedAt, ...saved } = payload;
  const products = games.flatMap(game => game.microsoft ?? []);
  const name = 'ImponixGiftPurchases';
  const description = 'Gift flags for game purchases and code redemptions.';
  const { call } = await microsoftInsightsClient(config, fetcher);
  if (!saved.queryId) {
    const fields = ['ProductId', 'SandboxId', 'AcquisitionType', 'DateStamp', 'IsGiftPurchase', 'PurchaseQuantity'];
    const dataset = (await call('ScheduledDataset')).find(item =>
      /^Acquisitions?_?Transactions?$/i.test(item.datasetName) && item.availableDateRanges?.includes('LAST_30_DAYS')
      && fields.every(field => item.selectableColumns?.some(column => column.toLowerCase() === field.toLowerCase())));
    if (!dataset) throw new SalesSyncError('dataset');
    const ids = products.map(id => "'" + id + "'").join(', ');
    const query = `SELECT ${fields.join(', ')} FROM ${dataset.datasetName} WHERE ProductId IN (${ids}) TIMESPAN LAST_30_DAYS`;
    saved.queryId = await insightsQueryId(call, { query, name, description });
  }
  const nextAt = (Math.floor(now / fiveMinutes) + 1) * fiveMinutes;
  if (!reportId) {
    const id = await queueInsightsReport(call, saved.queryId, name, description);
    return { payload: { ...saved, reportId: id, requestedAt: now }, state: 'running', nextAt };
  }
  const elapsed = now - requestedAt;
  const execution = await insightsExecution(call, reportId, elapsed);
  const status = execution?.executionStatus?.toLowerCase();
  if (status !== 'completed') {
    if (status !== 'failed' && elapsed < oneDay) return { payload, state: 'running', nextAt };
    return { payload: saved, state: 'provider', nextAt: now + refreshInterval };
  }
  try {
    const text = await downloadMicrosoftCsv(execution.reportAccessSecureLink, fetcher);
    const days = microsoftGiftDays(text, products);
    return { payload: { ...saved, days }, complete: true, state: 'ready', nextAt: now + oneDay };
  } catch (error) {
    const state = error instanceof SalesSyncError ? error.message : 'format';
    return { payload: saved, state, nextAt: state === 'export-expired' ? nextAt : now + oneDay };
  }
}

async function syncAcquisitions(db, config, now, fetcher, mode, payload, reportId, requestedAt) {
  const { call, accessToken } = await microsoftInsightsClient(config, fetcher);
  const { key, query, name, report: reportName } = exports[mode];
  const waiting = payload => ({ payload, state: 'running', nextAt: (Math.floor(now / fiveMinutes) + 1) * fiveMinutes });
  const queryId = payload[key] ??= await insightsQueryId(call, { query, name, description: 'Game sales for the private Imponix dashboard.' });
  if (!reportId) {
    const reportId = await queueInsightsReport(call, queryId, reportName, 'Paid game acquisitions, prepaid codes and gross sales.');
    const pending = waiting({ ...payload, mode, reportId, requestedAt: now });
    const months = [utcMonth(now, -1), utcMonth(now)];
    const daily = await readDailyMonths(db, 'microsoft', months);
    const updated = await refreshMissingEstimates(daily, months, now, accessToken, fetcher);
    const hasEstimates = Object.values(daily).some(rows => rows.some(row => row.estimatedNet != null));
    if (!hasEstimates) return pending;
    const reports = monthlyAcquisitions(daily, months);
    return updated ? { ...pending, reports, daily, complete: true } : { ...pending, reports };
  }
  const execution = await insightsExecution(call, reportId, now - requestedAt);
  const status = execution?.executionStatus?.toLowerCase();
  if (!['completed', 'failed'].includes(status) && now - requestedAt < oneDay) return waiting({ ...payload, mode, reportId, requestedAt });
  if (status !== 'completed') {
    if (mode === 'hourly') payload.nextHistoryAt = now;
    return { payload, state: 'provider', nextAt: now + refreshInterval };
  }

  const text = await downloadMicrosoftCsv(execution.reportAccessSecureLink, fetcher);
  const months = [utcMonth(requestedAt, -2), utcMonth(requestedAt, -1), utcMonth(requestedAt)];
  let incoming;
  try { incoming = microsoftInsightsReports(text, months, { daily: true }); } catch { throw new SalesSyncError('format'); }
  const received = Object.values(incoming).flat();
  console.info('Microsoft Store acquisitions coverage', { mode, gameDays: received.length,
    gameDaysWithSalesBasis: received.filter(row => row.estimatedNet != null).length });
  // The first calendar day in a rolling 72-hour export is usually incomplete.
  const recentFrom = new Date(requestedAt - 2 * oneDay).toISOString().slice(0, 10);
  const recentThrough = new Date(requestedAt).toISOString().slice(0, 10);
  const { daily, hourlyGames } = await mergeAcquisitions(db, incoming, months, mode, recentFrom, recentThrough, payload.hourlyGames);
  const reports = monthlyAcquisitions(daily, months);
  if (mode === 'daily') payload.prepaidSplitLoaded = true;
  if (mode === 'daily' || !payload.nextHistoryAt) payload.nextHistoryAt = now + oneDay;
  return { payload: { ...payload, hourlyGames }, reports, daily, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty',
    nextAt: now + (mode === 'daily' || payload.nextHistoryAt <= now ? fiveMinutes : refreshInterval) };
}

function monthlyAcquisitions(daily, months) {
  const days = Object.entries(daily);
  return Object.fromEntries(months.flatMap(month => {
    const rows = days.filter(([day]) => day.startsWith(month)).flatMap(([, entries]) => entries);
    return rows.length ? [[month, groupByGame(rows)]] : [];
  }));
}

async function refreshMissingEstimates(daily, months, now, token, fetcher) {
  const from = new Date(now - 6 * oneDay).toISOString().slice(0, 10);
  const to = new Date(now).toISOString().slice(0, 10);
  const dates = Object.keys(daily).filter(day => day >= from && day <= to);
  const missing = new Set(dates.flatMap(day => daily[day].filter(row => row.gross > 0 && row.estimatedEarnings == null)
    .map(row => nameKey(row.game))));
  const updates = await Promise.all(games.filter(game => game.microsoft?.length === 1 && missing.has(nameKey(game.name)))
    .map(async game => {
      const [productId] = game.microsoft;
      const url = new URL('/v1.0/my/analytics/acquisitions', resource);
      url.search = new URLSearchParams({ applicationId: productId, startDate: from, endDate: to,
        aggregationLevel: 'day', filter: "acquisitionType eq 'Paid'", top: '1000' });
      try {
        const response = await upstream(fetcher, url, { headers: { Authorization: 'Bearer ' + token } });
        if (!response.ok) {
          console.info('Microsoft Xbox acquisition details unavailable', { status: response.status });
          return false;
        }
        const body = await upstreamJson(response);
        const rows = body?.Value ?? body?.value;
        if (!Array.isArray(rows) || body['@nextLink'] || body['@odata.nextLink'] || body.TotalCount > rows.length) return false;
        const details = microsoftXboxAcquisitionReports(rows, productId, game.name, months);
        let changed = false;
        for (const day of dates) {
          const [detail] = details[day] ?? [];
          const row = daily[day].find(row => nameKey(row.game) === nameKey(game.name));
          if (!row || row.estimatedEarnings != null || !row.gross || !detail?.gross || !detail.units
            || detail.estimatedNet == null || detail.estimatedEarnings == null) continue;
          // Both APIs describe the same game's paid acquisitions on this date.
          // Use the detailed feed's tax ratio when its coverage differs.
          const estimatedNet = row.estimatedNet ?? Math.round(row.gross * detail.estimatedNet / detail.gross);
          row.estimatedNet = estimatedNet;
          row.estimatedEarnings = detail.estimatedNet ? Math.round(estimatedNet * detail.estimatedEarnings / detail.estimatedNet) : 0;
          changed = true;
        }
        console.info('Microsoft Xbox acquisition detail coverage', { gameDays: Object.keys(details).length, applied: changed });
        return changed;
      } catch {
        console.info('Microsoft Xbox acquisition details unavailable', { invalidResponse: true });
        return false;
      }
    }));
  return updates.some(Boolean);
}

async function mergeAcquisitions(db, incoming, months, mode, from, to, savedHourlyGames = {}) {
  const recent = day => day >= from && day <= to;
  const hourlyGames = Object.fromEntries(Object.entries(savedHourlyGames).filter(([day]) => recent(day)));
  const daily = await readDailyMonths(db, 'microsoft', months);
  for (const [day, rows] of Object.entries(incoming)) {
    if (mode === 'hourly' && !recent(day)) continue;
    const historical = daily[day] ?? [];
    const knownHourly = new Set(hourlyGames[day]);
    const combined = new Map(rows.map(row => [nameKey(row.game), row]));
    for (const old of historical) {
      const row = combined.get(nameKey(old.game));
      if (row && old.units === row.units && old.gross === row.gross) {
        for (const key of ['estimatedNet', 'estimatedEarnings']) {
          if (old[key] == null || (row[key] != null && !(row[key + 'Partial'] && !old[key + 'Partial']))) continue;
          row[key] = old[key];
          row[key + 'Partial'] = old[key + 'Partial'];
        }
      }
    }
    if (mode === 'hourly') {
      for (const key of combined.keys()) knownHourly.add(key);
      hourlyGames[day] = [...knownHourly];
      for (const row of historical) {
        const key = nameKey(row.game);
        const next = combined.get(key);
        if (!next) combined.set(key, row);
        else if (onlyPrepaidCodes(next) && row.units > 0) {
          combined.set(key, { ...row, prepaid: next.prepaid, prepaidSplit: next.prepaidSplit, prepaidPartial: next.prepaidPartial });
        }
      }
    } else if (day === to) {
      // The current day's hourly figures can lead the daily export. For closed
      // days, let Microsoft revise the previously saved sales in either direction.
      for (const row of historical) {
        const key = nameKey(row.game);
        const next = combined.get(key);
        if (knownHourly.has(key) && (!next || next.units !== row.units || next.gross !== row.gross)) combined.set(key, row);
      }
    }
    daily[day] = [...combined.values()];
  }
  return { daily, hourlyGames };
}

function requestStage(path, input) {
  if (path.startsWith('ScheduledDataset')) return 'Check available datasets';
  if (path === 'ScheduledQueries') return input ? 'Create report query' : 'Find report query';
  return input ? 'Queue report' : 'Check report';
}
