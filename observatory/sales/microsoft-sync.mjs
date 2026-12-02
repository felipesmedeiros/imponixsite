import { unzipSync } from 'fflate';
import { openToken, requestToken, sealToken } from './microsoft-auth.mjs';
import { microsoftApiReports } from './report.mjs';
import { rotateCredential } from './sync-storage.mjs';
import { fiveMinutes, limitedBytes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const earningsUrl = 'https://api.partner.microsoft.com/v1.0/payouts/transactionhistory';
const exportLimit = 4 * 1024 * 1024;

export async function downloadMicrosoftCsv(location, fetcher) {
  let url;
  try { url = new URL(location); } catch { throw new SalesSyncError('format'); }
  if (url.protocol !== 'https:' || !/^[a-z0-9]+\.blob\.core\.windows\.net$/.test(url.hostname)
    || url.port || url.username || url.password) throw new SalesSyncError('format');
  const response = await upstream(fetcher, url);
  if (!response.ok) throw new SalesSyncError(response.status === 403 ? 'export-expired' : 'provider');
  let bytes = await limitedBytes(response, exportLimit);
  if (bytes[0] === 80 && bytes[1] === 75) {
    let entries = 0, size = 0;
    const files = unzipSync(bytes, { filter(file) {
      if (!/\.(csv|tsv)$/i.test(file.name)) return false;
      size += file.originalSize;
      if (++entries > 1 || size > exportLimit) throw new SalesSyncError('too-large');
      return true;
    } });
    bytes = Object.values(files)[0];
    if (!bytes) throw new SalesSyncError('format');
  }
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export async function syncMicrosoft(db, row, config, now, fetcher = fetch) {
  const refreshToken = await openToken(config, row.credential);
  const token = await requestToken(config, { grant_type: 'refresh_token', refresh_token: refreshToken }, fetcher);
  await rotateCredential(db, row, await sealToken(config, token.refresh_token));
  const headers = { Authorization: 'Bearer ' + token.access_token, 'ms-correlationid': crypto.randomUUID() };
  const pending = row.payload.export;
  const url = new URL(earningsUrl);
  if (pending) url.pathname += '/' + pending.id;
  else {
    const today = new Date(now).toISOString().slice(0, 10);
    url.searchParams.set('$filter', 'earningForDate ge ' + utcMonth(now, -2) + '-01 and earningForDate le ' + today);
    url.searchParams.set('fileformat', 'csv');
  }
  const response = await upstream(fetcher, url, { method: pending ? 'GET' : 'POST', headers });
  if ([401, 403].includes(response.status)) throw new SalesSyncError('permission');
  if (pending && response.status === 404) return { payload: {}, state: 'running', nextAt: now + fiveMinutes };
  if (!response.ok) throw new SalesSyncError('provider');
  const body = await upstreamJson(response);
  if (!pending && response.status === 200 && body?.totalCount === 0 && Array.isArray(body.value)
    && body.value.length === 0 && !body.nextLink) {
    return { payload: {}, complete: true, state: 'empty', nextAt: now + oneDay };
  }
  // Partner Center documents a bare export object on creation and an array on
  // polling. The developer guide also shows these wrapped in a value array.
  const value = body?.value ?? body;
  if (Array.isArray(value) && value.length !== 1) throw new SalesSyncError('format');
  const report = Array.isArray(value) ? value[0] : value;
  if (!report || typeof report.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(report.requestId)
    || (pending && report.requestId !== pending.id)) {
    throw new SalesSyncError('format');
  }
  const status = String(report.status).toLowerCase();
  const months = pending?.months ?? [utcMonth(now, -1), utcMonth(now)];
  if (status === 'queued' || status === 'processing') {
    if (pending && now - pending.requestedAt >= oneDay) return { payload: {}, state: 'provider', nextAt: now + oneDay };
    return {
      payload: { export: pending ?? { id: report.requestId, months, requestedAt: now } },
      state: 'running', nextAt: now + fiveMinutes,
    };
  }
  if (status === 'failed') return { payload: {}, state: 'provider', nextAt: now + oneDay };
  if (status !== 'completed') throw new SalesSyncError('format');
  const text = await downloadMicrosoftCsv(report.blobLocation, fetcher);
  let reports;
  try { reports = microsoftApiReports(text, months); } catch { throw new SalesSyncError('format'); }
  return {
    payload: {}, reports, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty',
    nextAt: now + oneDay,
  };
}
