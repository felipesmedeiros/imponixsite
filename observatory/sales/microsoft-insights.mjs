import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftInsightsReports } from './report.mjs';
import { groupByGame } from './model.mjs';
import { fiveMinutes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const resource = 'https://manage.devcenter.microsoft.com';
const insights = resource + '/consumer/insights/v1.1/';
const query = "SELECT ProductId, TitleName, ProductTypeName, AcquisitionType, SandboxId, DateStamp, PurchaseQuantity, PurchasePriceUSDAmount FROM Acquisitions WHERE ProductId IN ('all') TIMESPAN LAST_3_MONTHS AGGREGATED Daily";
const queryName = 'ImponixSalesAcquisitions';
const reportName = 'ImponixMicrosoftStoreSales';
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

  const { reportId, requestedAt } = row.payload;
  let { queryId } = row.payload;
  const waiting = payload => ({ payload, state: 'running', nextAt: now + fiveMinutes });
  if (!queryId) {
    const queries = await call('ScheduledQueries', null, { allowMissing: true });
    const existing = queries.find(item => item?.query === query && item.name === queryName);
    const entry = existing ?? (await call('ScheduledQueries', { Query: query, Name: queryName, Description: 'Daily game sales for the private Imponix dashboard.' }))[0];
    if (!idPattern.test(entry?.queryId ?? '')) throw new SalesSyncError('format');
    queryId = entry.queryId;
  }
  if (!reportId) {
    const [report] = await call('ScheduledReport', { QueryId: queryId, ReportName: reportName, Description: 'Paid game acquisitions and gross sales.', executeNow: true });
    if (!idPattern.test(report?.reportId ?? '')) throw new SalesSyncError('format');
    return waiting({ queryId, reportId: report.reportId, requestedAt: now });
  }
  if (!idPattern.test(reportId)) throw new SalesSyncError('format');
  const [execution] = await call('ScheduledReport/execution/' + reportId, null, { allowMissing: true });
  const status = execution?.executionStatus?.toLowerCase();
  if (!['completed', 'failed'].includes(status) && now - requestedAt < oneDay) return waiting(row.payload);
  if (status !== 'completed') return { payload: { queryId }, state: 'provider', nextAt: now + oneDay };

  const text = await downloadMicrosoftCsv(execution.reportAccessSecureLink, fetcher);
  const months = [utcMonth(requestedAt, -2), utcMonth(requestedAt, -1), utcMonth(requestedAt)];
  let daily;
  try { daily = microsoftInsightsReports(text, months, { daily: true }); } catch { throw new SalesSyncError('format'); }
  const days = Object.entries(daily);
  const reports = Object.fromEntries(months.flatMap(month => {
    const rows = days.filter(([day]) => day.startsWith(month)).flatMap(([, entries]) => entries);
    return rows.length ? [[month, groupByGame(rows)]] : [];
  }));
  return { payload: { queryId }, reports, daily, complete: true, state: days.length ? 'ready' : 'empty', nextAt: now + oneDay };
}

function requestStage(path, input) {
  if (path === 'ScheduledQueries') return input ? 'Create report query' : 'Find report query';
  return input ? 'Queue report' : 'Check report';
}
