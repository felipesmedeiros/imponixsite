import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare } from 'miniflare';
import { strToU8, zipSync } from 'fflate';
import { mergeSalesReports, microsoftGiftCounts, wishlistSum } from '../observatory/sales/model.mjs';
import { microsoftApiReports, microsoftGiftDays, microsoftWishlistBalances } from '../observatory/sales/report.mjs';
import { syncMicrosoftGifts } from '../observatory/sales/microsoft-insights.mjs';
import { syncSteam } from '../observatory/sales/steam-sync.mjs';
import { utcMonth } from '../observatory/sales/sync-provider.mjs';
import { syncSteamWishlists, wishlistBalances, wishlistTotals } from '../observatory/sales/wishlist-sync.mjs';

const financialKey = 'test-steam-key';
const tenant = '00000000-0000-4000-8000-000000000001';
const client = '00000000-0000-4000-8000-000000000002';
const exportId = '00000000-0000-4000-8000-000000000003';
const insightsQueryId = '00000000-0000-4000-8000-000000000004';
const insightsReportId = '00000000-0000-4000-8000-000000000005';
const hourlyQueryId = '00000000-0000-4000-8000-000000000006';
const hourlyReportId = '00000000-0000-4000-8000-000000000007';
const wishlistQueryId = '00000000-0000-4000-8000-000000000008';
const wishlistReportId = '00000000-0000-4000-8000-000000000009';
const balanceQueryId = '00000000-0000-4000-8000-000000000010';
const balanceReportId = '00000000-0000-4000-8000-000000000011';
const key = '9007199254740993123';
const sale = { line_item_type: 'Package', package_sale_type: 'Steam', primary_appid: 3463400,
  gross_units_sold: 3, net_units_sold: 2, gross_sales_usd: '29.9700', gross_returns_usd: '-9.9900', net_sales_usd: '19.3200' };

test('Steam resumes a bounded batch with exact cursors and replaces corrected days', async () => {
  const month = '2026-12';
  const days = Array.from({ length: 7 }, (_, i) => month + '-0' + (i + 1));
  const storedDays = {};
  const loadDays = async months => Object.fromEntries(Object.entries(storedDays).filter(([day]) => months.includes(day.slice(0, 7))));
  let correction = false;
  const fetcher = async (url, init) => {
    assert.equal(init.headers['x-webapi-key'], financialKey);
    assert.equal(url.searchParams.get('key'), null);
    const change = url.pathname.includes('GetChangedDates');
    if (change) {
      assert.equal(url.searchParams.get('highwatermark'), correction ? key : '0');
      return Response.json({ response: { dates: correction ? [days[2]] : days, result_highwatermark: correction ? '9007199254740993124' : key } });
    }
    const next = url.searchParams.get('highwatermark_id');
    assert.ok(['0', key].includes(next));
    const results = next === '0' && !correction ? [sale] : [];
    return Response.json({ response: { max_id: results.length ? key : next, results } });
  };
  const now = Date.parse('2026-12-08T12:00:00Z');
  const first = await syncSteam({}, financialKey, now, fetcher, loadDays);
  assert.equal(first.state, 'running');
  assert.deepEqual(first.reports, {});
  assert.equal(Object.keys(first.daily).length, 6);
  Object.assign(storedDays, first.daily);
  assert.equal(first.payload.pending.dates.length, 1);
  const checkpoint = structuredClone(first.payload);
  const finished = await syncSteam(first.payload, financialKey, now + 300_000, fetcher, loadDays);
  assert.deepEqual(first.payload, checkpoint, 'A retry must start from the stored pending dates and pages.');
  assert.equal(finished.payload.cursor, key);
  assert.equal(finished.reports[month][0].units, 21);
  assert.equal(finished.reports[month][0].net, 7 * 193200);
  Object.assign(storedDays, finished.daily);
  correction = true;
  const corrected = await syncSteam(finished.payload, financialKey, now + 86_400_000, fetcher, loadDays);
  assert.equal(corrected.reports[month][0].units, 18);
  assert.equal(corrected.reports[month][0].earnings, null);
});

test('Steam revisits history skipped by the old cursor and prioritizes dates missing from the dashboard', async () => {
  const launch = '2026-07-13';
  const existing = '2026-07-29';
  const today = '2026-12-02';
  const queryDates = [];
  const fetcher = async url => {
    if (url.pathname.includes('GetChangedDates')) {
      assert.equal(url.searchParams.get('highwatermark'), '0');
      return Response.json({ response: { dates: [today], result_highwatermark: key } });
    }
    const date = url.searchParams.get('date').replaceAll('/', '-');
    queryDates.push(date);
    const page = url.searchParams.get('highwatermark_id');
    return Response.json({ response: { max_id: key, results: page === '0' ? [sale] : [] } });
  };
  const oldRow = { game: 'Game Store Chronicle', units: 4, gross: 400_000 };
  const loadDays = async months => months.includes('2026-07') ? { [existing]: [oldRow] } : {};
  const result = await syncSteam({ cursor: key, priorityDays: [launch] }, financialKey,
    Date.parse(today + 'T20:00:00Z'), fetcher, loadDays);
  assert.deepEqual(queryDates, [launch, launch, today, today]);
  assert.equal(result.daily[launch][0].units, 3);
  assert.equal(result.daily[existing][0].units, 4);
  assert.equal(result.reports['2026-07'][0].units, 7);
  assert.equal(result.payload.cursor, key);
  assert.equal(result.payload.historyStarted, true);
  assert.equal(result.payload.priorityDays, undefined);
});

test('the Microsoft earnings API limits reports to game products and preserves missing transaction data', () => {
  const header = 'earningId,earningAmountUSD,productId,productName,transactionDate';
  const report = header + '\nsale-one,1.25,9NPNG9SC6W4W,Game Store Chronicle,2026-12-01\nother,200,Azure,Azure app,2026-12-01';
  const rows = microsoftApiReports(report, ['2026-12'])['2026-12'];
  assert.deepEqual(rows, [{ game: 'Game Store Chronicle', units: null, gross: null, refunds: null, earnings: 12500, netUnits: null, net: null }]);
  assert.deepEqual(microsoftApiReports(header, ['2026-12']), {});
});

test('Microsoft gift flags only describe their own transactions, independent of redemption price', async () => {
  const csv = [
    'ProductId,SandboxId,AcquisitionType,DateStamp,IsGiftPurchase,PurchaseQuantity',
    '9P8B0VS2RP9N,RETAIL,Paid,2026-12-02T00:00:00Z,true,2',
    '9P8B0VS2RP9N,RETAIL,Paid,2026-12-02,false,3',
    '9P8B0VS2RP9N,RETAIL,Prepaid Code,12/2/2026,false,39',
    '9P8B0VS2RP9N,RETAIL,Prepaid Code,12/2/2026,,1',
    '9P8B0VS2RP9N,TEST,Prepaid Code,12/2/2026,true,2',
    '9P8B0VS2RP9N,RETAIL,Free,12/2/2026,false,5',
    'OTHER,RETAIL,Paid,12/2/2026,true,50',
  ].join('\n');
  assert.throws(() => microsoftGiftDays(csv.replace('IsGiftPurchase', 'Price'), []), /gift purchase details/);
  const fetcher = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/token')) return Response.json({ access_token: 'fixture' });
    if (path.endsWith('/ScheduledDataset')) return Response.json({ value: [
      { datasetName: 'Acquisitions', selectableColumns: ['ProductId'] },
      { datasetName: 'AcquisitionsTransaction', selectableColumns: csv.split('\n')[0].split(','), availableDateRanges: ['LAST_30_DAYS'] },
    ] });
    if (path.endsWith('/ScheduledQueries')) {
      if (!init.body) return Response.json({ value: [] });
      const { Query } = JSON.parse(init.body);
      assert.match(Query, /IsGiftPurchase, PurchaseQuantity FROM AcquisitionsTransaction .* TIMESPAN LAST_30_DAYS$/);
      assert.doesNotMatch(Query, /OrderId|Owner/i);
      return Response.json({ value: [{ queryId: insightsQueryId }] });
    }
    if (path.endsWith('/ScheduledReport')) return Response.json({ value: [{ reportId: insightsReportId }] });
    if (path.endsWith('/' + insightsReportId)) return Response.json({ value: [{
      executionStatus: 'Completed', reportAccessSecureLink: 'https://reports.blob.core.windows.net/store/gifts.csv?sig=fixture',
    }] });
    assert.equal(path, '/store/gifts.csv');
    return new Response(csv);
  };
  const now = Date.parse('2026-12-31T00:00:00Z');
  const start = await syncMicrosoftGifts(null, { payload: {} }, { tenant, client }, now, fetcher);
  assert.equal(start.state, 'running');
  const result = await syncMicrosoftGifts(null, start, { tenant, client }, start.nextAt, fetcher);
  assert.equal(result.state, 'ready');
  assert.equal(result.reports, undefined);
  assert.deepEqual(result.payload.days, { '2026-12-02': { '9P8B0VS2RP9N': {
    paid: { total: 5, flagged: 2, unknown: 0 }, codes: { total: 40, flagged: 0, unknown: 1 },
  } } });
  const selection = { from: '2026-12-01', to: '2026-12-31' };
  const row = { store: 'microsoft', game: 'NOEMA', units: 5, prepaid: 40 };
  const steam = { store: 'steam', game: 'NOEMA', units: 8 };
  const { days } = result.payload;
  assert.deepEqual(microsoftGiftCounts([row, steam], days, selection), { units: 2 });
  assert.deepEqual(microsoftGiftCounts([steam], days, selection), {});
  assert.deepEqual(microsoftGiftCounts([row], days, { ...selection, from: '2026-12-03' }), {});
  assert.deepEqual(microsoftGiftCounts([{ ...row, units: 6 }], days, selection), {});
  assert.deepEqual(microsoftGiftCounts([{ ...row, game: 'Game Store Chronicle' }], days, selection), {});
});

test('Steam wishlist sync keeps additions separate and resumes without repeating completed dates', async () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const requested = new Set();
  const read = async (url, options) => {
    assert.equal(options.headers['x-webapi-key'], financialKey);
    assert.match(url.pathname, /GetAppWishlistReporting/);
    const date = url.searchParams.get('date');
    const appid = Number(url.searchParams.get('appid'));
    const key = `${appid}:${date}`;
    assert.ok(!requested.has(key));
    assert.ok(![5254450, 5372510].includes(appid), 'Query the base games only.');
    requested.add(key);
    return Response.json({ response: { appid, date, wishlist_summary: { wishlist_adds: 2, wishlist_deletes: 1 } } });
  };
  const first = await syncSteamWishlists(null, { payload: {} }, financialKey, now, read);
  assert.equal(requested.size, 15);
  assert.equal(first.state, 'running');
  assert.deepEqual(wishlistTotals(first.payload, 'steam', now).NOEMA, { count: 6, partial: true, days: 3 });
  assert.equal(wishlistBalances(first.payload, 'steam', now).NOEMA, null);
  const second = await syncSteamWishlists(null, first, financialKey, now + 300_000, read);
  assert.equal(requested.size, 30);
  assert.deepEqual(wishlistTotals(second.payload, 'steam', now).NOEMA, { count: 12, partial: true, days: 6 });
});

test('Steam balances wait for history, then retain older changes when the additions window rolls', async () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  const requested = new Set();
  const read = async url => {
    const appid = url.searchParams.get('appid'), date = url.searchParams.get('date');
    const key = appid + date;
    assert.ok(!requested.has(key));
    requested.add(key);
    const app_min_date = '2026/11/30';
    if (date === '2026-12-01' && appid === '5372120') return Response.json({ response: { app_min_date } });
    return Response.json({ response: { appid, date, app_min_date, wishlist_summary: {
      wishlist_adds: 9, wishlist_deletes: 1, wishlist_purchases: 2, wishlist_gifts: 3,
    } } });
  };
  let result = await syncSteamWishlists(null, { payload: {} }, financialKey, now, read);
  assert.deepEqual(wishlistBalances(result.payload, 'steam', now).NOEMA, { count: null, checked: 3, totalDays: 31 });
  for (let i = 0; i < 12 && result.state === 'running'; i++) result = await syncSteamWishlists(null, result, financialKey, now, read);
  assert.equal(result.state, 'ready');
  assert.equal(requested.size, 155);
  const balances = wishlistBalances(result.payload, 'steam', now);
  assert.equal(balances.NOEMA.count, 93);
  assert.equal(balances.Photoncytosis.count, 90);
  assert.equal(balances.Photoncytosis.partial, true);
  const tomorrow = now + 86_400_000;
  const next = await syncSteamWishlists(null, result, financialKey, tomorrow, read);
  assert.equal(requested.size, 160);
  assert.equal(wishlistBalances(next.payload, 'steam', tomorrow).NOEMA.count, 96);
  assert.equal(wishlistTotals(next.payload, 'steam', tomorrow).NOEMA.count, 270);
  const old = { daily: result.payload.daily, through: result.payload.through };
  requested.clear();
  const migrated = await syncSteamWishlists(null, { payload: old }, financialKey, now, read);
  assert.equal(wishlistTotals(migrated.payload, 'steam', now).NOEMA.count, 270);
  assert.equal(wishlistBalances(migrated.payload, 'steam', now).NOEMA.count, null);
});

test('Steam pauses history requests on rate limits and retains completed app dates', async () => {
  const now = Date.now();
  let calls = 0;
  const read = async url => {
    if (++calls === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '1800' } });
    return Response.json({ response: { appid: url.searchParams.get('appid'), date: url.searchParams.get('date'),
      wishlist_summary: { wishlist_adds: 1 } } });
  };
  const result = await syncSteamWishlists(null, { payload: {} }, financialKey, now, read);
  assert.equal(calls, 3);
  assert.equal(result.state, 'rate-limit');
  assert.ok(result.nextAt >= now + 1800000);
  assert.equal(wishlistTotals(result.payload, 'steam', now)['Game Store Chronicle'].count, 1);
  assert.equal(wishlistTotals(result.payload, 'steam', now).NOEMA.count, null);
});

test('Microsoft balances deduplicate owners, respect purchases, removals and re-additions, and preserve zero', () => {
  const csv = ['ProductId,HashedOwner,AddedDate,PurchasedDate,RemovedDate',
    'A,one,12/1/2026,,', 'A,one,12/1/2026,12/2/2026,', 'A,one,12/3/2026,,',
    'A,two,2026-12-01,,2026-12-02', 'A,three,2026-12-01,2026-12-10,', 'A,three,2026-12-01,,',
    'B,one,2026-12-01,2026-12-01,', 'C,later,2026-12-11,,'].join('\n');
  assert.deepEqual(microsoftWishlistBalances(csv, ['A', 'B', 'C'], '2026-12-09'), { A: 2, B: 0 });
  assert.throws(() => microsoftWishlistBalances(csv.replace('PurchasedDate', 'Other'), ['A'], '2026-12-09'), /purchase/);
  assert.deepEqual(wishlistSum([{ count: 2 }, { count: 0 }]), { count: 2, partial: false, pending: false });
  assert.deepEqual(wishlistSum([{ count: 2 }, null]), { count: 2, partial: true, pending: false });
  assert.equal(wishlistSum([{ count: null }]).count, null);
  assert.equal(wishlistSum([{ count: 9, partial: true }, { count: 3 }]).partial, true);
});

test('the built Worker protects sync, completes each cron flow and preserves statement data', async () => {
  const build = resolve(import.meta.dirname, '..', 'dist/server');
  const config = JSON.parse(await readFile(resolve(build, 'wrangler.json'), 'utf8'));
  const modules = (await readdir(build, { recursive: true })).filter(path => path.endsWith('.js'))
    .sort((a, b) => a === 'index.js' ? -1 : b === 'index.js' ? 1 : a.localeCompare(b));
  assert.deepEqual(config.triggers.crons, ['*/5 * * * *']);
  const month = utcMonth(Date.now(), -1);
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const incompleteDay = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  let tokenCalls = 0, exportCalls = 0, steamCalls = 0, hourlyUnits = 3;
  let hourlyPriorDay = false, dailyCorrection = false, hourlyCodeOnly = false;
  const runtime = new Miniflare({
    modules: modules.map(path => ({ type: 'ESModule', path: resolve(build, path) })),
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    unsafeTriggerHandlers: true, d1Databases: { OBSERVATORY_DB: 'sales-sync-regression' }, d1Persist: false,
    bindings: {
      OBSERVATORY_LOCAL_DEV: '1', STEAM_FINANCIAL_API_KEY: financialKey, MS_EARNINGS_TENANT_ID: tenant,
      MS_EARNINGS_CLIENT_ID: client, MS_EARNINGS_CLIENT_SECRET: 'test-entra-secret',
    },
    async outboundService(request) {
      const url = new URL(request.url);
      if (url.hostname === 'partner.steam-api.com') {
        assert.equal(request.headers.get('x-webapi-key'), financialKey);
        if (url.pathname.includes('GetAppWishlistReporting')) {
          return Response.json({ response: { appid: Number(url.searchParams.get('appid')), date: url.searchParams.get('date'), wishlist_summary: { wishlist_adds: 2 } } });
        }
        steamCalls++;
        if (url.pathname.includes('GetChangedDates')) {
          return Response.json({ response: { dates: [month + '-15'], result_highwatermark: key } });
        }
        const next = url.searchParams.get('highwatermark_id');
        return Response.json({ response: { max_id: key, results: next === '0' ? [sale] : [] } });
      }
      if (url.hostname === 'login.microsoftonline.com') {
        const form = new URLSearchParams(await request.text());
        assert.equal(form.get('client_secret'), 'test-entra-secret');
        assert.equal(form.get('client_id'), client);
        if (url.pathname.endsWith('/oauth2/token')) {
          assert.equal(form.get('grant_type'), 'client_credentials');
          assert.equal(form.get('resource'), 'https://manage.devcenter.microsoft.com');
          return Response.json({ access_token: 'test-insights-access' });
        }
        tokenCalls++;
        assert.equal(form.get('grant_type'), tokenCalls === 1 ? 'authorization_code' : 'refresh_token');
        if (tokenCalls === 1) assert.match(form.get('code_verifier'), /^[A-Za-z0-9_-]{43}$/);
        else assert.equal(form.get('refresh_token'), 'test-refresh-' + (tokenCalls - 1));
        return Response.json({ access_token: 'test-access', refresh_token: 'test-refresh-' + tokenCalls });
      }
      if (url.hostname === 'api.partner.microsoft.com') {
        exportCalls++;
        assert.equal(request.headers.get('Authorization'), 'Bearer test-access');
        if (request.method === 'POST') {
          assert.match(url.searchParams.get('$filter'), /^earningForDate ge \d{4}-\d{2}-01 and earningForDate le \d{4}-\d{2}-\d{2}$/);
          if (exportCalls > 2) return Response.json({ value: [], nextLink: null, totalCount: 0 });
          return Response.json({ requestId: exportId, status: 'Queued' }, { status: 202 });
        }
        assert.ok(url.pathname.endsWith('/' + exportId));
        return Response.json([{ requestId: exportId, status: 'Completed', blobLocation: 'https://reports.blob.core.windows.net/store/earnings.zip?sig=fixture' }]);
      }
      if (url.hostname === 'manage.devcenter.microsoft.com') {
        assert.equal(request.headers.get('Authorization'), 'Bearer test-insights-access');
        if (url.pathname.endsWith('/ScheduledDataset')) {
          return Response.json({ value: [{ datasetName: 'Wishlist', selectableColumns: ['ProductID', 'HashedOwner', 'AddedDate', 'PurchasedDate'],
            availableDateRanges: ['LAST_30_DAYS', 'LAST_2_YEARS'], aggregationToDateRangeMapping: { Monthly: 'LAST_2_YEARS' } }] });
        }
        if (url.pathname === '/v1.0/my/analytics/acquisitions') {
          assert.equal(url.searchParams.get('applicationId'), '9P8B0VS2RP9N');
          return Response.json({ Value: [], TotalCount: 0 });
        }
        if (url.pathname.endsWith('/ScheduledQueries')) {
          if (request.method === 'GET') return new Response(null, { status: 404 });
          const template = await request.json();
          assert.match(template.Name, /^[A-Za-z0-9]+$/);
          if (template.Query.includes('FROM Wishlist')) {
            if (template.Query.includes('PurchasedDate')) {
              assert.match(template.Query, /TIMESPAN LAST_2_YEARS AGGREGATED Monthly$/);
              return Response.json({ value: [{ queryId: balanceQueryId }] });
            }
            assert.match(template.Query, /^SELECT ProductId, HashedOwner, AddedDate FROM Wishlist WHERE ProductId IN \('9NPNG9SC6W4W', '9P8B0VS2RP9N', '9NHT5H6MSQT0'\) TIMESPAN LAST_30_DAYS$/);
            return Response.json({ value: [{ queryId: wishlistQueryId }] });
          }
          assert.match(template.Query, /FROM Acquisitions .*TIMESPAN (LAST_3_MONTHS AGGREGATED Daily|LAST_72_HOURS AGGREGATED Hourly)$/);
          if (template.Query.endsWith('Hourly')) return Response.json({ value: [{ queryId: hourlyQueryId }] });
          return Response.json({ value: [{ queryId: insightsQueryId }] });
        }
        if (url.pathname.endsWith('/ScheduledReport')) {
          const query = await request.json();
          assert.match(query.ReportName, /^[A-Za-z0-9]+$/);
          assert.equal(query.executeNow, true);
          if (query.QueryId === balanceQueryId) return Response.json({ value: [{ reportId: balanceReportId }] });
          if (query.QueryId === wishlistQueryId) return Response.json({ value: [{ reportId: wishlistReportId }] });
          if (query.QueryId === hourlyQueryId) return Response.json({ value: [{ reportId: hourlyReportId }] });
          assert.equal(query.QueryId, insightsQueryId);
          return Response.json({ value: [{ reportId: insightsReportId }] });
        }
        if (url.pathname.endsWith('/execution/' + hourlyReportId)) {
          return Response.json({ value: [{ executionStatus: 'Completed', reportAccessSecureLink: 'https://reports.blob.core.windows.net/store/hourly.csv?sig=fixture' }] });
        }
        if (url.pathname.endsWith('/execution/' + balanceReportId)) {
          return Response.json({ value: [{ executionStatus: 'Completed', reportAccessSecureLink: 'https://reports.blob.core.windows.net/store/balances.csv?sig=fixture' }] });
        }
        if (url.pathname.endsWith('/execution/' + wishlistReportId)) {
          return Response.json({ value: [{ executionStatus: 'Completed', reportAccessSecureLink: 'https://reports.blob.core.windows.net/store/wishlist.csv?sig=fixture' }] });
        }
        assert.ok(url.pathname.endsWith('/execution/' + insightsReportId));
        return Response.json({ value: [{ executionStatus: 'Completed', reportAccessSecureLink: 'https://reports.blob.core.windows.net/store/acquisitions.csv?sig=fixture' }] });
      }
      assert.equal(url.hostname, 'reports.blob.core.windows.net');
      assert.equal(request.headers.has('Authorization'), false);
      if (url.pathname.endsWith('/balances.csv')) return new Response([
        'ProductId,HashedOwner,AddedDate,PurchasedDate',
        `9NPNG9SC6W4W,private-wishlist-owner-a,${yesterday},${today}`,
        `9NPNG9SC6W4W,private-wishlist-owner-b,${yesterday},${yesterday}`,
      ].join('\n'));
      if (url.pathname.endsWith('/wishlist.csv')) return new Response([
        'ProductId,HashedOwner,AddedDate',
        `9NPNG9SC6W4W,private-wishlist-owner-a,${yesterday}T01:00:00Z`,
        `9NPNG9SC6W4W,private-wishlist-owner-a,${yesterday}T02:00:00Z`,
        `9NPNG9SC6W4W,private-wishlist-owner-b,${yesterday}`,
        `9NPNG9SC6W4W,private-wishlist-owner-c,${today}`,
        `other-product,private-wishlist-owner-a,${yesterday}`,
      ].join('\n'));
      if (url.pathname.endsWith('/hourly.csv')) return new Response([
        'ProductId,TitleName,ProductTypeName,AcquisitionType,SandboxId,DateStamp,PurchaseQuantity,PurchasePriceUSDAmount',
        `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${incompleteDay}T21:00:00Z,200,800`,
        `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${today}T00:00:00Z,2,8.120032`,
        `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${today}T01:00:00Z,${hourlyUnits},${hourlyUnits * 4.08}`,
        `9P8B0VS2RP9N,NOEMA,Game,Prepaid code,RETAIL,${today}T00:00:00Z,1,0`,
        ...(hourlyPriorDay ? [hourlyCodeOnly
          ? `9P8B0VS2RP9N,NOEMA,Game,Prepaid Code,RETAIL,${yesterday}T23:00:00Z,3,0`
          : `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${yesterday}T23:00:00Z,7,28.56`] : []),
      ].join('\n'));
      if (url.pathname.endsWith('/acquisitions.csv')) return new Response([
        'ProductId,TitleName,ProductTypeName,AcquisitionType,SandboxId,DateStamp,PurchaseQuantity,PurchasePriceUSDAmount,PurchaseTaxUSDAmount',
        `9NPNG9SC6W4W,Game Store Chronicle,Game,Paid,RETAIL,${month}-15,3,30.123456,`,
        `9NPNG9SC6W4W,Game Store Chronicle,Game,Free,RETAIL,${month}-15,9,0,`,
        `9NPNG9SC6W4W,Game Store Chronicle,Game,Paid,TEST,${month}-15,9,90,`,
        `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${month}-16,1,5.55,`,
        ...(dailyCorrection ? [
          `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${yesterday},4,16,1`,
          `9P8B0VS2RP9N,NOEMA,Game,Paid,RETAIL,${today},1,4,0.2`,
        ] : []),
      ].join('\n'));
      const csv = [
        'earningId,earningAmountUSD,productId,productName,productType,transactionDate,transactionId,transactionType,transactionAmountUSD,quantity',
        'earn-1,14.25,9NPNG9SC6W4W,Game Store Chronicle,Game,' + month + '-15,purchase-1,Purchase,20.00,2',
      ].join('\n');
      return new Response(zipSync({ 'store.csv': strToU8(csv) }));
    },
  });
  const base = 'http://localhost';
  const api = '/observatory/sales/api/';
  const get = path => runtime.dispatchFetch(base + api + path);
  const post = (path, body) => runtime.dispatchFetch(base + api + path, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const cron = () => runtime.dispatchFetch(base + '/cdn-cgi/handler/scheduled');
  try {
    assert.equal((await runtime.dispatchFetch('https://imponix.com' + api + 'sync')).status, 401);
    assert.equal((await runtime.dispatchFetch('https://imponix.com' + api + 'wishlists')).status, 401);
    assert.equal((await post('wishlists', {})).status, 405);
    assert.equal((await runtime.dispatchFetch(base + api + 'connect-microsoft', { method: 'POST', headers: { Origin: 'https://other.example' } })).status, 403);
    const manual = { kind: 'sales', store: 'steam', month, revision: 0,
      rows: [{ game: 'Game Store Chronicle', units: 9, gross: 990000, refunds: 0, earnings: 630000 }] };
    assert.equal((await post('reports', manual)).status, 201);
    assert.equal((await post('reports', { ...manual, kind: 'steam-api' })).status, 400);
    const connection = await post('connect-microsoft', {});
    assert.equal(connection.status, 200);
    const cookie = connection.headers.get('Set-Cookie').split(';')[0];
    const authorize = new URL((await connection.json()).url);
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://imponix.com' + api + 'microsoft-callback');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const callback = (state, headers = {}) => runtime.dispatchFetch(base + api + 'microsoft-callback?code=fixture&state=' + state, {
      headers: { Cookie: cookie, ...headers }, redirect: 'manual',
    });
    const redirectMetadata = { 'Sec-Fetch-Site': 'cross-site' };
    const state = authorize.searchParams.get('state');
    assert.equal((await callback('wrong', redirectMetadata)).status, 403);
    assert.equal((await callback(state, { ...redirectMetadata, Cookie: '' })).status, 403);
    assert.match((await callback('wrong')).headers.get('Location'), /microsoft=failed/);
    assert.equal(tokenCalls, 0);
    assert.match((await callback(state, redirectMetadata)).headers.get('Location'), /microsoft=connected/);
    assert.equal((await (await get('sync')).json()).microsoft.state, 'queued');
    assert.equal((await cron()).status, 200);
    const started = await (await get('sync')).json();
    assert.equal(started.steam.state, 'ready');
    assert.equal(started.microsoft.state, 'running');
    assert.equal(started['microsoft-insights'].state, 'running');
    assert.equal((await (await get('wishlists')).json()).stores.microsoft.state, 'running');
    assert.equal((await post('sync', { store: 'microsoft' })).status, 202);
    assert.equal((await post('sync', { store: 'microsoft-insights' })).status, 202);
    assert.equal((await post('sync', { store: 'microsoft-wishlist' })).status, 202);
    assert.equal((await post('sync', { store: 'microsoft-wishlist-balance' })).status, 202);
    assert.equal((await cron()).status, 200);
    const finished = await (await get('sync')).json();
    assert.equal(finished.microsoft.state, 'ready');
    assert.equal(finished['microsoft-insights'].state, 'ready');
    const { reports } = await (await get('reports')).json();
    assert.equal(reports.length, 4);
    const merged = mergeSalesReports(reports);
    const steam = merged.find(item => item.store === 'steam').rows[0];
    assert.deepEqual(steam, { ...manual.rows[0], netUnits: 2, net: 193200 });
    const microsoft = merged.find(item => item.store === 'microsoft').rows;
    const gsc = microsoft.find(row => row.game === 'Game Store Chronicle');
    assert.deepEqual({ units: gsc.units, gross: gsc.gross, earnings: gsc.earnings }, { units: 3, gross: 301235, earnings: 142500 });
    assert.equal(microsoft.find(row => row.game === 'NOEMA').units, 1);
    const day = month + '-16';
    const { daily } = await (await get('reports?from=' + day + '&to=' + day)).json();
    assert.deepEqual(daily.map(report => [report.store, report.day, report.rows[0].game, report.rows[0].units]), [['microsoft', day, 'NOEMA', 1]]);
    assert.equal((await get('reports?from=2026-02-30&to=2026-03-01')).status, 400);
    assert.equal((await runtime.dispatchFetch('https://imponix.com' + api + 'reports?from=' + day + '&to=' + day)).status, 401);
    assert.equal(tokenCalls, 3);
    assert.equal(steamCalls, 3);
    assert.equal(exportCalls, 2);
    const database = await runtime.getD1Database('OBSERVATORY_DB');
    const giftDays = { [day]: { '9P8B0VS2RP9N': { paid: { total: 1, flagged: 1, unknown: 0 } } } };
    await database.prepare("UPDATE sales_sync_state SET state='ready', payload=? WHERE store='microsoft-gifts'")
      .bind(JSON.stringify({ queryId: 'private-query', days: giftDays })).run();
    const status = await (await get('sync')).json();
    assert.deepEqual(status['microsoft-insights'].gifts.days, giftDays);
    assert.doesNotMatch(JSON.stringify(status), /private-query/);
    const { credential } = await database.prepare("SELECT credential FROM sales_sync_state WHERE store='microsoft'").first();
    assert.ok(credential && !credential.includes('test-refresh'));
    assert.doesNotMatch(JSON.stringify(finished), /test-entra|test-access|test-refresh|fixture/);
    const wishlists = await (await get('wishlists')).json();
    assert.equal(wishlists.stores.microsoft.state, 'ready');
    assert.deepEqual(wishlists.stores.steam.games.NOEMA, { count: 6, partial: true, days: 3 });
    assert.deepEqual(wishlists.stores.microsoft.games['Game Store Chronicle'], { count: 2, partial: false, days: 30 });
    assert.equal(wishlists.stores.microsoft.balanceRange, 'LAST_2_YEARS');
    assert.deepEqual(wishlists.stores.microsoft.balances['Game Store Chronicle'], { count: 1, partial: false });
    assert.equal(wishlists.stores.microsoft.games.NOEMA.count, null);
    const advance = { store: 'steam-wishlist', continueHistory: true };
    assert.equal((await post('sync', { ...advance, store: 'steam' })).status, 400);
    await database.prepare("UPDATE sales_sync_state SET last_success='2025-01-01T00:00:00Z' WHERE store='steam-wishlist'").run();
    assert.deepEqual(await (await post('sync', advance)).json(), { state: 'running' });
    assert.equal((await (await get('wishlists')).json()).stores.steam.games.NOEMA.days, 6);
    assert.deepEqual(await (await post('sync', advance)).json(), { state: 'running' });
    assert.equal((await (await get('wishlists')).json()).stores.steam.games.NOEMA.days, 6, 'Rate-limit overlapping browser requests.');
    const wishlistRows = await database.prepare("SELECT payload FROM sales_sync_state WHERE store LIKE 'microsoft-wishlist%'").all();
    assert.doesNotMatch(JSON.stringify([wishlistRows.results, wishlists]), /private-wishlist-owner|fixture|test-access/);

    assert.equal((await post('sync', { store: 'microsoft' })).status, 202);
    assert.equal((await cron()).status, 200);
    const empty = (await (await get('sync')).json()).microsoft;
    assert.equal(empty.state, 'empty');
    assert.ok(empty.lastSuccess);
    assert.deepEqual((await (await get('reports')).json()).reports, reports);

    assert.equal((await post('sync', { store: 'microsoft-insights' })).status, 202);
    assert.equal((await cron()).status, 200);
    assert.equal((await post('sync', { store: 'microsoft-insights' })).status, 202);
    assert.equal((await cron()).status, 200);
    const insightsRefresh = await database.prepare("SELECT last_success, next_at FROM sales_sync_state WHERE store='microsoft-insights'").first();
    assert.equal(insightsRefresh.next_at - Date.parse(insightsRefresh.last_success), 60 * 60_000);
    const { daily: recent } = await (await get('reports?from=' + incompleteDay + '&to=' + today)).json();
    assert.deepEqual(recent.filter(row => row.store === 'microsoft').map(row => [row.day, row.rows[0].units, row.rows[0].gross, row.rows[0].prepaid]),
      [[today, 5, 203600, 1]]);
    const currentReports = (await (await get('reports')).json()).reports;
    const currentMicrosoft = currentReports.find(report => report.kind === 'microsoft-insights' && report.month === today.slice(0, 7));
    assert.equal(currentMicrosoft.rows.find(row => row.game === 'NOEMA').prepaid, 1);
    assert.deepEqual(currentMicrosoft.rows.find(row => row.game === 'NOEMA').prepaidSplit, { paid: 0, free: 1 });
    const oldAfterHourly = await (await get('reports?from=' + day + '&to=' + day)).json();
    assert.deepEqual(oldAfterHourly.daily, daily);

    const refreshAcquisitions = async () => {
      for (let step = 0; step < 2; step++) {
        assert.equal((await post('sync', { store: 'microsoft-insights' })).status, 202);
        assert.equal((await cron()).status, 200);
      }
      const { daily } = await (await get('reports?from=' + yesterday + '&to=' + today)).json();
      return Object.fromEntries(daily.filter(report => report.store === 'microsoft').map(report => [report.day, report.rows[0]]));
    };
    hourlyPriorDay = true;
    assert.equal((await refreshAcquisitions())[yesterday].units, 7);
    const chartCheck = { day: yesterday, game: 'NOEMA', units: 7, gross: 285600, expiresAt: Date.now() + 86_400_000 };
    await database.prepare("UPDATE sales_sync_state SET payload=json_set(payload,'$.chartChecks',json(?)) WHERE store='microsoft-insights'")
      .bind(JSON.stringify([chartCheck])).run();
    dailyCorrection = true;
    const corrected = await refreshAcquisitions();
    assert.equal(corrected[yesterday].units, 4);
    assert.equal(corrected[yesterday].estimatedNet, 150000);
    assert.equal(corrected[yesterday].estimatedEarnings, 105000);
    assert.equal(corrected[today].units, 5, 'The daily export should preserve the newer hourly data for the current day.');
    const { count } = await database.prepare("SELECT json_array_length(payload,'$.chartChecks') AS count FROM sales_sync_state WHERE store='microsoft-insights'").first();
    assert.equal(count, null);
    hourlyCodeOnly = true;
    const withCodes = (await refreshAcquisitions())[yesterday];
    assert.deepEqual([withCodes.prepaid, withCodes.units, withCodes.gross, withCodes.estimatedEarnings], [3, 4, 160000, 105000]);
    assert.deepEqual(withCodes.prepaidSplit, { paid: 0, free: 3 });
    await database.prepare("UPDATE sales_sync_state SET payload=json_remove(json_set(payload,'$.prepaidHistoryLoaded',1),'$.prepaidSplitLoaded') WHERE store='microsoft-insights'").run();
    const backfilled = await refreshAcquisitions();
    assert.equal(backfilled[yesterday].prepaid, 0, 'An installation with only past totals must re-read the full daily history.');
    assert.deepEqual(backfilled[today].prepaidSplit, { paid: 0, free: 1 }, 'Preserve current hourly pricing during a daily refresh.');
  } finally { await runtime.dispose(); }
});
