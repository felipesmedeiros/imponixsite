import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftInsightsReports } from './report.mjs';
import { fiveMinutes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const resource = 'https://manage.devcenter.microsoft.com';
const insights = resource + '/consumer/insights/v1.1/';
const query = "SELECT ProductId, TitleName, ProductTypeName, AcquisitionType, SandboxId, DateStamp, PurchaseQuantity, PurchasePriceUSDAmount FROM Acquisitions WHERE ProductId IN ('all') TIMESPAN LAST_3_MONTHS AGGREGATED Daily";
const queryName = 'Imponix Sales Dashboard - Acquisitions';
const reportName = 'Imponix Sales Dashboard - Microsoft sales';
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function jsonResponse(response, stage) {
  let body;
  try { body = await upstreamJson(response); } catch (error) {
    if (response.ok) throw error;
  }
  const status = !response.ok ? response.status : body?.statusCode;
  if (status >= 400) {
    const codes = Array.isArray(body?.error_codes) ? body.error_codes.filter(Number.isSafeInteger).slice(0, 4) : [];
    // Error messages can contain account identifiers and request details.
    const message = [body?.error, body?.message, body?.error?.code].filter(value => typeof value === 'string').join(' ');
    console.warn('Microsoft Store Insights request failed', { stage, status, codes,
      authorization: /invalid_client|invalid_resource|unauthori[sz]ed|permission|forbidden|access denied|manager role/i.test(message),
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
  let reports;
  try { reports = microsoftInsightsReports(text, months); } catch { throw new SalesSyncError('format'); }
  return { payload: { queryId }, reports, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty', nextAt: now + oneDay };
}

function requestStage(path, input) {
  if (path === 'ScheduledQueries') return input ? 'Create report query' : 'Find report query';
  return input ? 'Queue report' : 'Check report';
}
