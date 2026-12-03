import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftInsightsReports, microsoftXboxAcquisitionReports } from './report.mjs';
import { games, groupByGame, nameKey } from './model.mjs';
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
  if (!reportId && !payload.financeQueries) {
    delete payload.queryId;
    delete payload.hourlyQueryId;
    payload.nextHistoryAt = now;
    payload.financeQueries = true;
  }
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

async function syncAcquisitions(db, config, now, fetcher, mode, payload, reportId, requestedAt) {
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

  const { key, query, name, report: reportName } = exports[mode];
  let queryId = payload[key];
  const waiting = payload => ({ payload, state: 'running', nextAt: (Math.floor(now / fiveMinutes) + 1) * fiveMinutes });
  if (!queryId) {
    const queries = await call('ScheduledQueries', null, { allowMissing: true });
    const existing = queries.find(item => item?.query === query && item.name === name);
    const entry = existing ?? (await call('ScheduledQueries', { Query: query, Name: name, Description: 'Game sales for the private Imponix dashboard.' }))[0];
    if (!idPattern.test(entry?.queryId ?? '')) throw new SalesSyncError('format');
    queryId = entry.queryId;
    payload[key] = queryId;
  }
  if (!reportId) {
    const [report] = await call('ScheduledReport', { QueryId: queryId, ReportName: reportName, Description: 'Paid game acquisitions and gross sales.', executeNow: true });
    if (!idPattern.test(report?.reportId ?? '')) throw new SalesSyncError('format');
    const pending = waiting({ ...payload, mode, reportId: report.reportId, requestedAt: now });
    const months = [utcMonth(now, -1), utcMonth(now)];
    const daily = await readDailyMonths(db, 'microsoft', months);
    const updated = await refreshMissingEstimates(daily, months, now, accessToken, fetcher);
    const hasEstimates = Object.values(daily).some(rows => rows.some(row => row.estimatedNet != null));
    if (!hasEstimates) return pending;
    const reports = monthlyAcquisitions(daily, months);
    return updated ? { ...pending, reports, daily, complete: true } : { ...pending, reports };
  }
  if (!idPattern.test(reportId)) throw new SalesSyncError('format');
  const executionPath = 'ScheduledReport/execution/' + reportId;
  const [execution] = await call(executionPath, null, { allowMissing: true });
  let status = execution?.executionStatus?.toLowerCase();
  if (!status && now - requestedAt >= 15 * 60_000) {
    // Microsoft filters executions to Completed by default, even for failed exports.
    const [failed] = await call(executionPath + '?executionStatus=Failed', null, { allowMissing: true }).catch(error => {
      if (!(error instanceof SalesSyncError)) throw error;
      return [];
    });
    if (failed?.executionStatus?.toLowerCase() === 'failed') status = 'failed';
  }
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
  const chartChecks = preserveChartChecks(daily, incoming, payload.chartChecks ?? [], now,
    day => mode === 'daily' || (day >= recentFrom && day <= recentThrough));
  const reports = monthlyAcquisitions(daily, months);
  if (mode === 'daily' || !payload.nextHistoryAt) payload.nextHistoryAt = now + oneDay;
  return { payload: { ...payload, hourlyGames, chartChecks }, reports, daily, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty',
    nextAt: now + (mode === 'daily' ? fiveMinutes : refreshInterval) };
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

// A verified chart snapshot can bridge a lagging export until the API catches up.
function preserveChartChecks(daily, incoming, checks, now, covered) {
  return checks.filter(({ day, game, units, gross, expiresAt }) => {
    if (now >= expiresAt) return false;
    const key = nameKey(game);
    const exported = covered(day) && incoming[day]?.find(row => nameKey(row.game) === key);
    const caughtUp = exported && exported.units !== null && exported.gross !== null
      && exported.units >= units && exported.gross >= gross;
    const rows = daily[day] ?? [];
    const index = rows.findIndex(row => nameKey(row.game) === key);
    const verified = caughtUp ? exported : { game, units, gross };
    daily[day] = index === -1 ? [...rows, verified] : rows.map((row, i) => i === index ? verified : row);
    return !caughtUp;
  });
}

async function mergeAcquisitions(db, incoming, months, mode, from, to, savedHourlyGames = {}) {
  let previous = {};
  try {
    const { results } = await db.prepare("SELECT body FROM sales_daily_reports WHERE store='microsoft' AND month BETWEEN ? AND ?")
      .bind(months[0], months.at(-1)).all();
    previous = Object.assign({}, ...results.map(row => JSON.parse(row.body)));
  } catch (error) {
    if (!/no such table:\s*(?:main\.)?sales_daily_reports\b/i.test(error.message)) throw error;
  }
  const recent = day => day >= from && day <= to;
  const hourlyGames = Object.fromEntries(Object.entries(savedHourlyGames).filter(([day]) => recent(day)));
  const daily = { ...previous };
  for (const [day, rows] of Object.entries(incoming)) {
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
      if (!recent(day)) continue;
      for (const key of combined.keys()) knownHourly.add(key);
      hourlyGames[day] = [...knownHourly];
      for (const row of historical) {
        const key = nameKey(row.game);
        if (!combined.has(key)) combined.set(key, row);
      }
    } else {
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
  if (path === 'ScheduledQueries') return input ? 'Create report query' : 'Find report query';
  return input ? 'Queue report' : 'Check report';
}
