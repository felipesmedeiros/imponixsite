import { unzipSync } from 'fflate';
import { openToken, requestToken, sealToken } from './microsoft-auth.mjs';
import { microsoftApiReports } from './report.mjs';
import { rotateCredential } from './sync-storage.mjs';
import { fiveMinutes, limitedBytes, oneDay, SalesSyncError, upstream, upstreamJson, utcMonth } from './sync-provider.mjs';

const earningsUrl = 'https://api.partner.microsoft.com/v1.0/payouts/transactionhistory';
const exportLimit = 4 * 1024 * 1024;
const exportFields = /^(value|results?|data|items?|exports?|request_?id|transactionHistoryRequestId|status|exportStatus|state|blobLocation|downloadUrl|error|code|message|totalCount)$/i;

function fieldTypes(object) {
  if (Array.isArray(object)) return 'array (' + object.length + ')';
  if (!object || typeof object !== 'object') return typeof object;
  return Object.fromEntries(Object.keys(object).filter(key => exportFields.test(key)).map(key => [key,
    Array.isArray(object[key]) ? 'array (' + object[key].length + ')' : typeof object[key],
  ]));
}

function unexpectedExport(stage, diagnostics) {
  // Never log report rows, authorization credentials, or signed download URLs.
  console.warn('Microsoft earnings export format', { stage, ...diagnostics });
  return new SalesSyncError('format');
}

async function download(location, fetcher) {
  let url;
  try { url = new URL(location); } catch { throw unexpectedExport('download URL', { missing: !location }); }
  if (url.protocol !== 'https:' || !/^[a-z0-9]+\.blob\.core\.windows\.net$/.test(url.hostname)
    || url.port || url.username || url.password) throw unexpectedExport('download origin');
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
    if (!bytes) throw unexpectedExport('empty archive');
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
  // Partner Center documents a bare export object on creation and an array on
  // polling. The developer guide also shows these wrapped in a value array.
  const value = body?.value ?? body;
  const report = Array.isArray(value) && value.length === 1 ? value[0] : value;
  if (!report || typeof report.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(report.requestId)
    || (pending && report.requestId !== pending.id)) {
    throw unexpectedExport('export descriptor', {
      httpStatus: response.status, polling: Boolean(pending), envelope: fieldTypes(body), descriptor: fieldTypes(report),
      requestIdLength: typeof report?.requestId === 'string' ? report.requestId.length : null,
    });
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
  if (status !== 'completed') throw unexpectedExport('export status', {
    descriptor: fieldTypes(report), statusNumber: Number.isInteger(report.status) ? report.status : null,
    noData: /^(no[ _-]?data|empty)$/i.test(status),
  });
  const text = await download(report.blobLocation, fetcher);
  let reports;
  try { reports = microsoftApiReports(text, months); }
  catch { throw unexpectedExport('report columns', { empty: text.trim().length === 0 }); }
  return {
    payload: {}, reports, complete: true, state: Object.keys(reports).length ? 'ready' : 'empty',
    nextAt: now + oneDay,
  };
}
