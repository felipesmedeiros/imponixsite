import { firstSalesDay, games, groupByGame, matchingGame, moneyScale } from './model.mjs';
import { fiveMinutes, oneDay, SalesSyncError, upstream, upstreamJson } from './sync-provider.mjs';

const base = 'https://partner.steam-api.com/IPartnerFinancialsService/';
const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

function watermark(value) {
  const id = String(value);
  if (!/^\d{1,20}$/.test(id) || (typeof value === 'number' && !Number.isSafeInteger(value))) {
    throw new SalesSyncError('format');
  }
  return id;
}

function day(value) {
  const date = String(value).replaceAll('/', '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new SalesSyncError('format');
  }
  return date;
}

function amount(value, scale) {
  const raw = String(value);
  if (!(scale === 1 ? /^-?\d+$/ : /^-?\d+(?:\.\d{1,4})?$/).test(raw)) throw new SalesSyncError('format');
  const number = Math.round(Number(raw) * scale);
  if (!Number.isSafeInteger(number)) throw new SalesSyncError('format');
  return number;
}

function salesRows(page) {
  const names = new Map((page.app_info ?? []).map(app => [String(app.appid), app.app_name]));
  const packages = new Map((page.package_info ?? []).map(pack => [String(pack.packageid), pack.package_name]));
  const rows = [];
  for (const line of page.results ?? []) {
    const pack = line.line_item_type === 'Package' && line.package_sale_type === 'Steam';
    if (!pack && line.line_item_type !== 'MicroTxn') continue;
    const gross = amount(line.gross_sales_usd, moneyScale);
    const refunds = -amount(line.gross_returns_usd, moneyScale);
    if (!gross && !refunds) continue;
    const id = String(Number(line.primary_appid) ? line.primary_appid : line.appid ?? '');
    const name = names.get(id) || packages.get(String(line.packageid)) || (id ? 'Steam app ' + id : 'Steam package ' + line.packageid);
    const game = matchingGame('steam', id, name) || name;
    const baseGame = games.some(entry => entry.steam?.[0] === id);
    rows.push({
      game, gross, refunds, earnings: null, net: amount(line.net_sales_usd, moneyScale),
      units: pack ? (baseGame ? amount(line.gross_units_sold, 1) : null) : 0,
      netUnits: pack ? (baseGame ? amount(line.net_units_sold, 1) : null) : 0,
    });
  }
  return rows;
}

export function steamFinancialClient(key, fetcher) {
  return async (method, params) => {
    const url = new URL(method + '/v001/', base);
    url.search = new URLSearchParams(params);
    const response = await upstream(fetcher, url, { headers: { 'x-webapi-key': key } });
    if ([401, 403].includes(response.status)) throw new SalesSyncError('permission');
    if (response.status === 429) {
      const error = new SalesSyncError('rate-limit');
      const retry = response.headers.get('Retry-After');
      error.retryAt = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
      throw error;
    }
    if (!response.ok) throw new SalesSyncError('provider');
    const body = await upstreamJson(response);
    if (!body.response || typeof body.response !== 'object') throw new SalesSyncError('format');
    return body.response;
  };
}

export async function syncSteam(payload, key, now, fetcher, loadDays) {
  const read = steamFinancialClient(key, fetcher);
  const state = structuredClone(payload);
  const legacyDays = state.days ?? {};
  delete state.days;
  if (!state.historyStarted) {
    // The previous sync advanced its cursor past dates outside its rolling window.
    state.cursor = '0';
    delete state.pending;
    state.historyStarted = true;
  }
  if (!state.pending) {
    const latest = day(pacificDate.format(new Date(now)));
    const cursor = state.cursor ?? '0';
    const changes = await read('GetChangedDatesForPartner', { highwatermark: cursor });
    const latestCursor = watermark(changes.result_highwatermark);
    if (BigInt(latestCursor) < BigInt(cursor)) throw new SalesSyncError('format');
    const priority = new Set((state.priorityDays ?? []).map(day));
    const dates = [...new Set([...(changes.dates ?? []).map(day), ...priority])]
      .filter(date => date >= firstSalesDay && date <= latest)
      .sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)) || b.localeCompare(a));
    delete state.priorityDays;
    state.pending = { cursor: latestCursor, dates, page: '0', partial: [], touched: [] };
  }

  const job = state.pending;
  const finishedDays = {};
  for (let request = 0; request < 12 && job.dates.length; request++) {
    const date = job.dates[0];
    const page = await read('GetDetailedSales', { date: date.replaceAll('-', '/'), highwatermark_id: job.page });
    const nextPage = watermark(page.max_id);
    if (BigInt(nextPage) < BigInt(job.page)) throw new SalesSyncError('format');
    if (nextPage === job.page) {
      if (page.results?.length) throw new SalesSyncError('format');
      finishedDays[date] = job.partial;
      job.touched.push(date.slice(0, 7));
      job.dates.shift();
      job.page = '0';
      job.partial = [];
    } else {
      job.partial = groupByGame([...job.partial, ...salesRows(page)]);
      job.page = nextPage;
    }
  }
  const remainingMonths = new Set(job.dates.map(date => date.slice(0, 7)));
  const readyMonths = [...new Set(job.touched)].filter(month => !remainingMonths.has(month));
  job.touched = [...new Set(job.touched)].filter(month => remainingMonths.has(month));
  const changedMonths = [...new Set([...Object.keys(legacyDays), ...Object.keys(finishedDays)].map(date => date.slice(0, 7)).concat(readyMonths))];
  const daily = { ...legacyDays, ...await loadDays(changedMonths), ...finishedDays };
  const reports = {};
  for (const month of readyMonths) {
    reports[month] = groupByGame(Object.entries(daily).filter(([date]) => date.startsWith(month)).flatMap(([, rows]) => rows));
  }
  if (job.dates.length) return { payload: state, daily, reports, complete: Object.keys(finishedDays).length > 0,
    state: 'running', nextAt: (Math.floor(now / fiveMinutes) + 1) * fiveMinutes };
  state.cursor = job.cursor;
  delete state.pending;
  return { payload: state, reports, daily, complete: true, state: 'ready', nextAt: now + oneDay };
}
