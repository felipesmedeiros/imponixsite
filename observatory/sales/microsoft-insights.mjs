import { downloadMicrosoftCsv } from './microsoft-sync.mjs';
import { microsoftInsightsReports } from './report.mjs';
import { fiveMinutes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const resource = 'https://manage.devcenter.microsoft.com';
const insights = resource + '/consumer/insights/v1.1/';
const query = "SELECT ProductId, TitleName, ProductTypeName, AcquisitionType, SandboxId, DateStamp, PurchaseQuantity, PurchasePriceUSDAmount FROM Acquisitions WHERE ProductId IN ('all') TIMESPAN LAST_3_MONTHS AGGREGATED Daily";
const queryName = 'Imponix Sales Dashboard - Acquisitions';
const reportName = 'Imponix Sales Dashboard - Microsoft sales';
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function jsonResponse(response) {
  if ([401, 403].includes(response.status)) throw new SalesSyncError('permission');
  if (!response.ok) throw new SalesSyncError('provider');
  return upstreamJson(response);
}

async function getToken(config, fetcher) {
  const response = await upstream(fetcher, `https://login.microsoftonline.com/${config.tenant}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: config.client, client_secret: config.secret, resource,
    }),
  });
  const body = await jsonResponse(response);
  if (typeof body.access_token !== 'string' || !body.access_token) throw new SalesSyncError('permission');
  return body.access_token;
}

export async function syncMicrosoftInsights(db, row, config, now, fetcher = fetch) {
  const accessToken = await getToken(config, fetcher);
  async function call(path, input, { pending = false } = {}) {
    const headers = { Authorization: 'Bearer ' + accessToken };
    const response = await upstream(fetcher, insights + path, input
      ? { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
      : { headers });
    if (pending && response.status === 404) return [];
    const body = await jsonResponse(response);
    if ([401, 403].includes(body.statusCode)) throw new SalesSyncError('permission');
    if (body.statusCode >= 400) throw new SalesSyncError('provider');
    if (!Array.isArray(body.value)) throw new SalesSyncError('format');
    return body.value;
  }

  const { reportId, requestedAt } = row.payload;
  let { queryId } = row.payload;
  const waiting = payload => ({ payload, state: 'running', nextAt: now + fiveMinutes });
  if (!queryId) {
    const queries = await call('ScheduledQueries');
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
  const [execution] = await call('ScheduledReport/execution/' + reportId, null, { pending: true });
  const status = execution?.executionStatus?.toLowerCase();
  if (!['completed', 'failed'].includes(status) && now - requestedAt < oneDay) return waiting(row.payload);
  if (status !== 'completed') return { payload: { queryId }, state: 'provider', nextAt: now + oneDay };

  const text = await downloadMicrosoftCsv(execution.reportAccessSecureLink, fetcher);
  const months = [utcMonth(requestedAt, -2), utcMonth(requestedAt, -1), utcMonth(requestedAt)];
  let reports;
  try { reports = microsoftInsightsReports(text, months); } catch { throw new SalesSyncError('format'); }
  return { payload: { queryId }, reports, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty', nextAt: now + oneDay };
}
