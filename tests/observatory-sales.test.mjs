import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare } from 'miniflare';
import { microsoftInsightsReports, microsoftXboxAcquisitionReports, parseReport, reportWithMapping } from '../observatory/sales/report.mjs';
import { currentSalesMonth, firstSalesDay, groupByGame, isSalesDay, isSelectableSalesDay, mergeSalesReports, refundShare, salesInRange, salesTrendPeriods, salesWithEarnings, summarizeReportedMetrics, sumMetrics, validateReport } from '../observatory/sales/model.mjs';
import { thresholdSummary } from '../observatory/sales/threshold.mjs';

const steam = [
  'report_month,product_id,product_name,paid_units,gross_sales_usd,refunds_usd,publisher_earnings_usd',
  '2026-11,3463400,"Steam title, Deluxe",12,"$1,006.25",15.25,649.54',
  '2026-11,2613120,Veil of Shadows,0,0,0,0',
].join('\r\n');

const microsoft = [
  'earningId,earningAmountUSD,productId,productName,productType,parentProductId,parentProductName,transactionDate,transactionId,transactionType,transactionAmountUSD,quantity,programName',
  'E1,14,store-game,Game Store Chronicle,Game,,,2026-11-02T00:00:00Z,T1,Purchase,20,2,Store',
  'E2,1,store-game,Game Store Chronicle,Game,,,2026-11-02T00:00:00Z,T1,Purchase,20,2,Store',
  'E2,1,store-game,Game Store Chronicle,Game,,,2026-11-02T00:00:00Z,T1,Purchase,20,2,Store',
  'E3,-7,store-game,Game Store Chronicle,Game,,,2026-11-09T00:00:00Z,T2,Refund,-10,-1,Store',
  'E4,3.5,store-addon,Soundtrack,Add-on,store-game,Game Store Chronicle,2026-11-15T00:00:00Z,T3,Purchase,5,1,Store',
  'E5,17,store-game,Game Store Chronicle,Game,,,2026-11-16T00:00:00Z,T4,Purchase,20,1,Game Pass',
].join('\n');

const month = '2026-11';
const countryCsv = [
  'sep=,',
  'Steam Sales by Country for 2026-11-01 to 2026-11-30',
  '',
  'Country,Sku,Platform,Net Units Sold,Net Steam Sales (USD)',
  'Canada,Game Store Chronicle (1223598),Windows,10,200.5998',
  'Canada,Game Store Chronicle (1223598),Linux,1,7.8002',
  'Canada,Veil of Shadows (937505),Windows,-1,-0.25',
].join('\r\n');
const countryReport = () => reportWithMapping({ store: 'steam', month, revision: 0, ...parseReport(countryCsv, 'steam', month, 'sales') });

function fromCsv(contents, store) {
  return reportWithMapping({ kind: 'sales', store, month, revision: 0, ...parseReport(contents, store, month, 'sales') });
}

test('monthly imports match games across storefronts and count distinct Microsoft purchases', () => {
  const valve = fromCsv(steam, 'steam');
  const ms = fromCsv(microsoft, 'microsoft');
  assert.deepEqual(valve.rows[0], { game: 'Game Store Chronicle', units: 12, gross: 10062500, refunds: 152500, earnings: 6495400, netUnits: null, net: null });
  assert.deepEqual(ms.rows, [{ game: 'Game Store Chronicle', units: 2, gross: 250000, refunds: 100000, earnings: 285000, netUnits: null, net: null }]);
  assert.deepEqual(sumMetrics([...valve.rows, ...ms.rows]), { units: 14, gross: 10312500, refunds: 252500, earnings: 6780400, netUnits: null, net: null });
  assert.throws(() => parseReport(steam, 'steam', '2026-10', 'sales'), /outside 2026-10/);
  assert.throws(() => fromCsv(steam.replace('649.54', '649.54949'), 'steam'), /invalid number/i);
  assert.throws(() => fromCsv(microsoft.replace('T1,Purchase,20,2,Store', 'T1,Purchase,30,2,Store'), 'microsoft'), /conflicting amounts/);
});

test('TSV imports retain unknown inputs and confirmed zeroes as distinct figures', () => {
  const report = fromCsv('product_name\tpaid_units\tgross_sales_usd\trefunds_usd\tpublisher_earnings_usd\r\nNew Game\t3\t14.50\t0\t\r\n', 'steam');
  assert.deepEqual(report.rows, [{ game: 'New Game', units: 3, gross: 145000, refunds: 0, earnings: null, netUnits: null, net: null }]);
  assert.deepEqual(parseReport('report_month,payout_usd\n2026-11,911.1325\n', 'steam', month, 'payout'), { payout: 9111325 });
});

test('reported dashboard totals retain partial figures, confirmed zeroes and entirely unavailable fields', () => {
  const rows = [{ gross: 125000, earnings: 90000, refunds: 0 }, { gross: 50000, earnings: -15000 }, { gross: 30000 }];
  const summary = summarizeReportedMetrics(rows);
  assert.deepEqual(summary.gross, { value: 205000, reported: 3, total: 3 });
  assert.deepEqual(summary.earnings, { value: 75000, reported: 2, total: 3 });
  assert.deepEqual(summary.refunds, { value: 0, reported: 1, total: 3 });
  assert.deepEqual(summary.net, { value: null, reported: 0, total: 3 });
  assert.equal(sumMetrics(rows).earnings, null);
});

test('live Steam and Xbox sales show tax-adjusted amounts and indicate estimated earnings', () => {
  const day = month + '-02';
  const columns = 'DateStamp,TitleName,ProductId,AcquisitionType,PurchaseQuantity,PurchasePriceUSDAmount,PurchaseTaxType,PurchaseTaxUSDAmount,SupportedPlatform';
  const csv = [columns,
    `${day},NOEMA,9P8B0VS2RP9N,Paid,1,14.26,TaxesIncluded,1.27,Xbox`,
    `${day},Game Store Chronicle,9NPNG9SC6W4W,Paid,1,12.99,TaxesNotIncluded,1.27,PC`,
    `${day},Veil of Shadows,9NHT5H6MSQT0,Paid,1,12.99,,,`,
  ].join('\n');
  const [steam, xbox] = salesWithEarnings([
    { store: 'steam', rows: [{ net: 129900 }] },
    { store: 'microsoft', rows: microsoftInsightsReports(csv, [month], { daily: true })[day] },
  ]);
  assert.deepEqual(summarizeReportedMetrics(steam.rows).earnings, { value: 90930, reported: 1, total: 1, estimated: true });
  assert.deepEqual(xbox.rows.map(({ game, net, earnings, estimated }) => [game, net, earnings, estimated.earnings]), [
    ['NOEMA', 129900, 90930, true],
    ['Game Store Chronicle', 129900, 114312, true],
    ['Veil of Shadows', null, null, false],
  ]);
});

test('Xbox acquisition details estimate sales from API tax when the tax treatment is missing', () => {
  const day = month + '-02';
  const reports = microsoftXboxAcquisitionReports([{ date: day, acquisitionType: 'Paid', acquisitionQuantity: 1,
    purchasePriceUSDAmount: 14.26, purchaseTaxUSDAmount: 1.27 }], '9P8B0VS2RP9N', 'NOEMA', [month]);
  assert.equal(reports[day][0].estimatedNet, 129900);
  assert.equal(reports[day][0].estimatedEarnings, 90930);
});

test('Microsoft code redemptions stay separate from paid copies and sales amounts', () => {
  const day = month + '-02';
  const codeOnlyDay = month + '-03';
  const csv = [
    'DateStamp,TitleName,ProductId,AcquisitionType,PurchaseQuantity,PurchasePriceUSDAmount,PurchaseTaxUSDAmount',
    `${day},NOEMA,9P8B0VS2RP9N,Paid,4,20,2`,
    `${day},NOEMA,9P8B0VS2RP9N,Prepaid Code,2,50,5`,
    `${codeOnlyDay},NOEMA,9P8B0VS2RP9N,Prepaid code,3,,`,
  ].join('\n');
  const daily = microsoftInsightsReports(csv, [month], { daily: true });
  const [paid] = daily[day];
  const [redeemed] = daily[codeOnlyDay];
  assert.deepEqual([paid.units, paid.prepaid, paid.gross, paid.estimatedNet, paid.estimatedEarnings], [4, 2, 200000, 180000, 126000]);
  assert.deepEqual([redeemed.units, redeemed.prepaid, redeemed.gross, redeemed.estimatedEarnings], [0, 3, 0, undefined]);
  const [monthly] = microsoftInsightsReports(csv, [month])[month];
  assert.deepEqual([monthly.units, monthly.prepaid, monthly.estimatedNet, monthly.estimatedEarnings, monthly.estimatedNetPartial],
    [4, 5, 180000, 126000, undefined]);
  const [report] = salesWithEarnings([{ store: 'microsoft', rows: [paid, redeemed] }]);
  const totals = summarizeReportedMetrics([...report.rows, { store: 'steam', units: 1 }]);
  assert.deepEqual(totals.prepaid, { value: 5, reported: 2, total: 2, prepaidSplit: { paid: 0, free: 0 } },
    'A positive aggregate without individual prices and a missing price are both unclassified.');
});

test('Microsoft code totals retain paid, zero-price and unclassified redemptions across days and games', () => {
  const csv = [
    'DateStamp,TitleName,ProductId,AcquisitionType,PurchaseQuantity,PurchasePriceUSDAmount,SandboxId',
    `${month}-01,NOEMA,9P8B0VS2RP9N,Prepaid Code,1,4.99,RETAIL`,
    `${month}-01,NOEMA,9P8B0VS2RP9N,Prepaid code,3,0.0000,RETAIL`,
    `${month}-01,NOEMA,9P8B0VS2RP9N,Free,11,0,RETAIL`,
    `${month}-01,NOEMA,9P8B0VS2RP9N,Prepaid Code,30,0,TEST`,
    `${month}-02,NOEMA,9P8B0VS2RP9N,Prepaid Code,1,,RETAIL`,
    `${month}-02,NOEMA,9P8B0VS2RP9N,Prepaid Code,1,0.000001,RETAIL`,
    `${month}-02,Game Store Chronicle,9NPNG9SC6W4W,Prepaid Code,1,0,RETAIL`,
  ].join('\n');
  const daily = microsoftInsightsReports(csv, [month], { daily: true });
  const rows = groupByGame(Object.values(daily).flat());
  assert.deepEqual(rows, microsoftInsightsReports(csv, [month])[month]);
  assert.deepEqual(rows[0].prepaidSplit, { paid: 2, free: 3 });
  assert.equal(rows[0].prepaid, 6);
  const snapshot = rows => validateReport({ store: 'microsoft', kind: 'microsoft-insights', month, revision: 0, rows }, { automatic: true });
  const [report] = mergeSalesReports([snapshot(rows)]);
  const totals = summarizeReportedMetrics(report.rows);
  assert.deepEqual(totals.prepaid, { value: 7, reported: 2, total: 2, prepaidSplit: { paid: 2, free: 4 } });
  assert.equal(totals.units.value, 0);
  assert.equal(totals.gross.value, 0);
  const legacy = { game: 'NOEMA', prepaid: 9, units: 0, gross: 0 };
  assert.deepEqual(summarizeReportedMetrics([rows[0], legacy]).prepaid,
    { value: 15, reported: 2, total: 2, prepaidSplit: { paid: 2, free: 3 } });
  assert.throws(() => snapshot([{ ...legacy, prepaidSplit: { paid: 2, free: 8 } }]), /redemption price/);
  assert.throws(() => snapshot([{ ...legacy, prepaidSplit: { paid: -1, free: 3 } }]), /redemption price/);
});

test('Xbox monthly estimates retain the dates with known amounts and mark missing coverage', () => {
  const rows = [
    { game: 'NOEMA', units: 2, gross: 100000 },
    { game: 'NOEMA', units: 1, gross: 50000, estimatedNet: 45000, estimatedEarnings: 31500 },
  ];
  const reports = [{ store: 'microsoft', kind: 'microsoft-insights', month, rows: groupByGame(rows) }];
  const [report] = salesWithEarnings(mergeSalesReports(reports));
  const totals = summarizeReportedMetrics(report.rows);
  assert.equal(totals.units.value, 3);
  assert.deepEqual(totals.net, { value: 45000, reported: 1, total: 1, estimated: true, partial: true });
  assert.deepEqual(totals.earnings, { value: 31500, reported: 1, total: 1, estimated: true, partial: true });
});

test('Microsoft settled sales deduct remitted tax and deduct each refund once', () => {
  const report = microsoft.split('\n').map((line, i) => line + ',' + [
    'transactionCurrency,transactionAmount,taxRemitted',
    'CAD,25,2.50', 'CAD,25,2.50', 'CAD,25,2.50', 'CAD,-12.50,-1.25', 'USD,5,0', 'USD,20,0',
  ][i]).join('\n');
  assert.deepEqual(fromCsv(report, 'microsoft').rows[0], {
    game: 'Game Store Chronicle', units: 2, gross: 250000, refunds: 100000, earnings: 285000, netUnits: null, net: 140000,
  });
});

test('refund percentage compares entries with both figures and keeps confirmed zeroes', () => {
  const rows = [{ gross: 100_000, refunds: 20_000 }, { gross: 100_000, refunds: 0 },
    { gross: 0, refunds: 10_000 }, { gross: 600_000, refunds: null }, { refunds: 50_000 }];
  assert.deepEqual(refundShare(rows), { value: 0.15, gross: 200_000, refunds: 30_000, partial: true });
  assert.deepEqual(refundShare([rows[1]]), { value: 0, gross: 100_000, refunds: 0, partial: false });
  assert.equal(refundShare([rows[2], rows[3]]), null);
});

test('sales default to the entire local calendar month, including leap years and year boundaries', () => {
  assert.deepEqual(currentSalesMonth(new Date(2026, 11, 31, 23, 59)), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(currentSalesMonth(new Date(2027, 0, 1)), { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(currentSalesMonth(new Date(2028, 1, 4)), { from: '2028-02-01', to: '2028-02-29' });
});

test('custom dates include both endpoints and never count a daily row again inside a complete statement month', () => {
  const monthly = [{ store: 'steam', month: '2026-10' }, { store: 'steam', month: '2026-11' }];
  const daily = [
    { store: 'steam', month: '2026-11', day: '2026-11-01' },
    { store: 'microsoft', month: '2026-11', day: '2026-11-30' },
    { store: 'microsoft', month: '2026-12', day: '2026-12-02' },
    { store: 'microsoft', month: '2026-12', day: '2026-12-03' },
  ];
  assert.deepEqual(salesInRange(monthly, daily, '2026-10-30', '2026-12-02'), [monthly[1], daily[1], daily[2]]);
  assert.deepEqual(salesInRange(monthly, daily, '2026-12-02', '2026-12-02'), [daily[2]]);
  assert.equal(isSalesDay('2026-02-29'), false);
  assert.equal(isSalesDay('2028-02-29'), true);
});

test('the launch is the earliest selectable date and includes its statement when the range reaches month end', () => {
  const launchStatement = { store: 'steam', month: '2024-09' };
  const launchDay = { ...launchStatement, day: '2024-09-12' };
  assert.equal(firstSalesDay, '2024-09-12');
  assert.equal(isSelectableSalesDay('2024-09-11'), false);
  assert.equal(isSelectableSalesDay(firstSalesDay), true);
  assert.deepEqual(salesInRange([launchStatement], [launchDay], firstSalesDay, '2024-09-30'), [launchStatement]);
  assert.deepEqual(salesInRange([launchStatement], [launchDay], firstSalesDay, '2024-09-29'), [launchDay]);
  assert.deepEqual(salesInRange([launchStatement], [launchDay], '2024-09-13', '2024-09-30'), []);
});

test('sales trends show all periods, including gaps and ranges beyond the old limits', () => {
  const monthly = [{ month: '2024-09' }, { month: '2026-10' }];
  const trend = salesTrendPeriods(monthly, { from: firstSalesDay, to: '2026-12-02' });
  assert.equal(trend.byDay, false);
  assert.equal(trend.periods.length, 28);
  assert.deepEqual(trend.periods.slice(0, 2), ['2024-09', '2024-10']);
  assert.equal(trend.periods.at(-1), '2026-12');
  assert.equal(salesTrendPeriods(monthly).periods.length, 26);

  const daily = [{ day: '2026-10-02', month: '2026-10' }, { day: '2026-11-21', month: '2026-11' }];
  const byDay = salesTrendPeriods(daily, { from: '2026-10-01', to: '2026-12-02' });
  assert.equal(byDay.byDay, true);
  assert.equal(byDay.periods.length, 63);
  assert.equal(byDay.periods[0], '2026-10-01');
  assert.equal(byDay.periods.at(-1), '2026-12-02');
  assert.equal(salesTrendPeriods(daily, { from: firstSalesDay, to: '2026-12-02' }).byDay, false);
});

test('the chart can group the same selected dates by day or month', () => {
  const range = { from: '2026-11-01', to: '2026-11-30' };
  const statement = { month: '2026-11', store: 'steam' };
  const daily = [{ ...statement, day: '2026-11-02' }];
  const totals = salesInRange([statement], daily, range.from, range.to);
  assert.deepEqual(totals, [statement]);
  const days = salesTrendPeriods(daily, range, 'day');
  assert.equal(days.byDay, true);
  assert.equal(days.periods.length, 30);
  assert.equal(days.periods[0], range.from);
  assert.equal(days.periods.at(-1), range.to);
  assert.deepEqual(salesTrendPeriods(totals, range, 'month'), { byDay: false, periods: ['2026-11'] });
  assert.deepEqual(salesTrendPeriods(daily, range, 'month'), { byDay: false, periods: ['2026-11'] });
  assert.deepEqual(salesTrendPeriods([], range, 'day'), { byDay: true, periods: [] });
});

test('the native Steam country CSV adds net figures without replacing statement totals', () => {
  const supplement = countryReport();
  assert.equal(supplement.kind, 'steam-net');
  assert.deepEqual(supplement.rows.map(({ netUnits, net }) => [netUnits, net]), [[11, 2084000], [-1, -2500]]);
  assert.throws(() => parseReport(countryCsv, 'steam', '2026-10', 'sales'), /Choose the complete month/);
  assert.throws(() => parseReport(countryCsv.replace('11-30', '11-22'), 'steam', month, 'sales'), /Choose the complete month/);
  const [steamPeriod] = mergeSalesReports([supplement, fromCsv(steam, 'steam')]);
  assert.deepEqual(steamPeriod.rows[0], { game: 'Game Store Chronicle', units: 12, gross: 10062500, refunds: 152500, earnings: 6495400, netUnits: 11, net: 2084000 });
});

function royaltyDay(day, usd, store = 'steam') {
  return { store, day, month: day.slice(0, 7), rows: [{ game: 'Test', earnings: Math.round(usd * 10000) }] };
}

test('GST/QST uses historical CAD rates, studio earnings and threshold warnings at the cent', () => {
  const today = '2026-12-31';
  for (const [usd, level] of [[24999.99, 'normal'], [25000, 'watch'], [28000, 'near'], [30000, 'at'], [30000.01, 'over']]) {
    const { sales } = thresholdSummary([], [royaltyDay(today, usd)], { [today]: 10000 }, today);
    assert.equal(sales.running.level, level);
    assert.equal(sales.crossing?.kind, usd > 30000 ? 'single' : undefined);
  }
  const daily = [
    { store: 'steam', day: '2026-12-12', month: '2026-12', rows: [{ game: 'Test', net: 1000000, gross: 1600000 }] },
    { store: 'steam', day: '2026-12-14', month: '2026-12', rows: [{ game: 'Test', net: -100000 }] },
    { store: 'microsoft', month: '2026-12', day: '2026-12-14', rows: [{ game: 'Test', estimatedEarnings: 350000, units: 5 }] },
  ];
  const reports = [
    { kind: 'steam-api', ...daily[0], rows: [{ game: 'Test', net: 900000 }] },
    { kind: 'payout', store: 'steam', month: '2026-12', payout: 2000000 },
    { kind: 'sales', ...royaltyDay(today, 7000) },
    { kind: 'microsoft-insights', ...daily[2] },
    { kind: 'microsoft-api', ...royaltyDay(today, 30, 'microsoft') },
  ];
  const { sales, due } = thresholdSummary(reports, daily, {
    '2026-12-11': 14000, '2026-12-14': 13500, '2026-12-31': 14500,
  }, today);
  // Saturday uses Friday, refunds keep their sign and reported MS earnings replace estimates.
  assert.equal(sales.running.steam, 8855);
  assert.equal(sales.running.microsoft, 4350);
  assert.equal(sales.running.total, 13205);
  assert.equal(due.running.total, null);
});

test('GST/QST rolls calendar quarters separately, preserves prior crossings and shifts royalty deadlines', () => {
  const days = ['2026-01-15', '2026-04-10', '2026-09-01', '2026-12-05', '2027-01-01'];
  const daily = days.map((day, i) => royaltyDay(day, i === 4 ? 500 : 8000, i === 3 ? 'microsoft' : 'steam'));
  const rates = Object.fromEntries([...days, '2026-03-02', '2026-05-30', '2026-10-30', '2027-02-12'].map(d => [d, 10000]));
  const { sales, due } = thresholdSummary([], daily, rates, '2027-01-01');
  assert.deepEqual([sales.completed.from, sales.completed.to, sales.completed.total], ['2026-01-01', '2026-12-31', 3200000]);
  assert.equal(sales.running.from, '2026-04-01');
  assert.equal(sales.running.total, 2450000);
  assert.equal(sales.quarters.at(-1).total, 50000);
  assert.deepEqual(sales.crossing, { kind: 'four', day: '2026-12-31' });
  assert.equal(due.running.total, 1600000);
  assert.equal(due.completed.total, 2400000);
  assert.equal(due.crossing, undefined);
  assert.equal(thresholdSummary([], daily, rates, '2027-02-14').due.running.microsoft, 800000);
  const reversal = thresholdSummary([], [royaltyDay(days[0], 30001), royaltyDay('2026-01-16', -1000)], rates, '2027-01-01');
  assert.deepEqual(reversal.sales.crossing, { kind: 'single', day: days[0] });
});

test('GST/QST marks incomplete earnings and stale FX gaps without substituting a future rate or zero', () => {
  const days = [royaltyDay('2026-11-01', 200), royaltyDay('2026-11-10', 1)];
  const rates = { '2026-11-02': 13500 };
  const noRate = thresholdSummary([], days, rates, '2026-11-10');
  assert.equal(noRate.sales.running.total, null);
  assert.equal(noRate.sales.running.partial, true);
  days.push({ ...royaltyDay('2026-11-03', 0), rows: [{ game: 'Other', units: 1, earnings: null }] });
  const partial = thresholdSummary([], days, { ...rates, '2026-11-10': 14000 }, '2026-11-10');
  assert.equal(partial.sales.running.total, 140);
  assert.equal(partial.sales.running.partial, true);
});

test('built Worker serves private sales, isolates D1 data and safely handles repeated or concurrent imports', async () => {
  const build = resolve(import.meta.dirname, '..', 'dist', 'server');
  const config = JSON.parse(await readFile(resolve(build, 'wrangler.json'), 'utf8'));
  const paths = (await readdir(build, { recursive: true })).filter(path => path.endsWith('.js'))
    .sort((a, b) => a === 'index.js' ? -1 : b === 'index.js' ? 1 : a.localeCompare(b));
  let fxRequests = 0;
  const saleDay = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const runtime = new Miniflare({
    outboundService: async request => {
      const url = new URL(request.url);
      assert.equal(url.origin + url.pathname, 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json');
      assert.deepEqual([...url.searchParams.keys()], ['start_date', 'end_date']);
      assert.equal(request.headers.has('Cookie'), false);
      fxRequests++;
      if (fxRequests !== 2) return new Response('Unavailable', { status: 503 });
      return Response.json({ observations: [{ d: saleDay, FXUSDCAD: { v: '1.4150' } }] });
    },
    modules: paths.map(path => ({ type: 'ESModule', path: resolve(build, path) })),
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    bindings: { OBSERVATORY_LOCAL_DEV: '1' }, d1Databases: { OBSERVATORY_DB: 'sales-regression' }, d1Persist: false,
  });
  const base = 'http://localhost';
  const page = '/observatory/sales/';
  const api = page + 'api/reports';
  const get = path => runtime.dispatchFetch(base + path);
  const submit = (report, origin = base) => runtime.dispatchFetch(base + api, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(report),
  });
  try {
    const tracker = page + 'api/threshold';
    for (const path of [page, page + 'model.mjs', page + 'calendar.mjs', api, tracker]) {
      const response = await runtime.dispatchFetch('https://imponix.com' + path);
      assert.equal(response.status, 401);
      assert.match(response.headers.get('Cache-Control'), /no-store/);
    }
    const html = await (await get(page)).text();
    assert.match(html, /GST\/QST threshold/);
    assert.deepEqual(await (await get(tracker)).json(), { empty: true });
    assert.equal((await runtime.dispatchFetch(base + tracker, { method: 'POST', headers: { Origin: base } })).status, 405);
    assert.match(html, /Game sales/);
    assert.match(html, /Imponix earnings/);
    assert.match(html, /id="release-calendar"/);
    assert.doesNotMatch(html, /id="period"/);
    assert.match(html, /id="date-from"/);
    assert.match(html, /id="date-to"/);
    assert.match(html, /id="trend-group"/);
    assert.match(html, /id="prepaid-split"/);
    assert.match(html, /id="code-note"/);
    assert.match(html, /\$0 redemption can come from a paid gift/);
    assert.doesNotMatch(html, /Free means|Paid codes have/);
    assert.match(html, /<select id="trend-metric">[^\n]*<option value="units">Paid copies<\/option>/);
    assert.match(html, /<select id="trend-metric">[^\n]*<option value="prepaid">Prepaid codes<\/option>/);
    assert.match((await get(page + 'calendar.mjs')).headers.get('Content-Type'), /javascript/);
    assert.match(await (await get('/observatory/')).text(), /href="\/observatory\/sales\/"/);
    assert.match((await get(page + 'report.mjs')).headers.get('Content-Type'), /javascript/);
    assert.deepEqual(await (await get(api)).json(), { reports: [] });
    const valve = fromCsv(steam, 'steam');
    assert.equal((await submit(valve, 'https://example.com')).status, 403);
    assert.equal((await submit({ ...valve, rows: [] })).status, 400);
    assert.equal((await submit(valve)).status, 201);
    assert.equal((await (await submit(valve)).json()).unchanged, true);
    const amended = { ...valve, revision: 1, rows: valve.rows.map(row => ({ ...row, units: row.units + 1 })) };
    const competing = { ...amended, rows: valve.rows.map(row => ({ ...row, units: row.units + 2 })) };
    assert.deepEqual((await Promise.all([submit(amended), submit(competing)])).map(response => response.status).sort(), [200, 409]);
    assert.equal((await submit(fromCsv(microsoft, 'microsoft'))).status, 201);
    assert.equal((await submit({ kind: 'payout', store: 'steam', month, revision: 0, payout: 1e6 })).status, 201);
    assert.equal((await submit(countryReport())).status, 201);
    const { reports } = await (await get(api)).json();
    assert.equal(reports.length, 4);
    assert.equal(reports.find(report => report.kind === 'payout').payout, 1e6);
    assert.equal(reports.find(report => report.kind === 'sales' && report.store === 'steam').revision, 2);
    const db = await runtime.getD1Database('OBSERVATORY_DB');
    await db.prepare(`INSERT INTO sales_monthly_reports VALUES ('steam-api', 'steam', ?, 1, ?, ?)`)
      .bind(saleDay.slice(0, 7), saleDay, JSON.stringify({ rows: [{ game: 'Test', net: 1000000 }] })).run();
    assert.equal((await get(tracker)).status, 502);
    const response = await get(tracker);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.equal((await response.json()).sales.running.total, 9905);
    assert.equal((await (await get(tracker)).json()).rate, 1.415);
    assert.equal(fxRequests, 2);
    await db.prepare('UPDATE sales_fx SET checked=0').run();
    const fallback = await (await get(tracker)).json();
    assert.equal(fallback.cached, true);
    assert.equal(fallback.sales.running.total, 9905);
    assert.equal(fxRequests, 3);
    const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'observatory_%'").all();
    assert.deepEqual(results, [], 'The sales feature does not create or modify Observatory history tables.');
  } finally { await runtime.dispose(); }
});
