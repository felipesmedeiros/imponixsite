export const stores = { steam: 'Steam', microsoft: 'Xbox / Microsoft Store' };

export const games = [
  { name: 'Game Store Chronicle', steam: ['3463400'], microsoft: ['9NPNG9SC6W4W'],
    releases: [{ store: 'steam', day: '2026-07-13' }] },
  { name: 'NOEMA', steam: ['5253880', '5254450'], microsoft: ['9P8B0VS2RP9N'],
    releases: [{ store: 'microsoft', day: '2026-12-01' }, { store: 'steam', day: '2026-12-14' }] },
  { name: 'Photoncytosis', steam: ['5372120', '5372510'],
    releases: [{ store: 'steam', day: '2026-12-14' }] },
  { name: 'Veil of Shadows', steam: ['2613120'], microsoft: ['9NHT5H6MSQT0'],
    releases: [{ store: 'steam', day: '2024-09-12' }] },
  { name: 'Muchi', steam: ['5473030'], freeToPlay: true, releases: [{ store: 'steam', day: '2026-12-03' }] },
];

export const firstSalesDay = games.flatMap(game => game.releases.filter(release => !release.planned).map(release => release.day)).sort()[0];
export const firstSalesMonth = firstSalesDay.slice(0, 7);

export const metrics = {
  units: 'Paid copies',
  prepaid: 'Prepaid codes',
  gross: 'Gross sales',
  refunds: 'Refunds & chargebacks',
  earnings: 'Imponix earnings',
  netUnits: 'Net copies',
  net: 'Net sales before fees',
};

export const metricKeys = Object.keys(metrics);
const salesMetricKeys = metricKeys.filter(key => key !== 'prepaid');
const estimateKeys = ['estimatedNet', 'estimatedEarnings'];
const steamShare = 0.70;
export const countMetric = key => key === 'units' || key === 'netUnits' || key === 'prepaid';
export const moneyScale = 10_000;
export const nameKey = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
export const isMonth = value => typeof value === 'string' && /^(?:20\d{2})-(?:0[1-9]|1[0-2])$/.test(value);
export const isSalesDay = value => typeof value === 'string' && isMonth(value.slice(0, 7))
  && /^\d{4}-\d{2}-(?:0[1-9]|[12]\d|3[01])$/.test(value)
  && new Date(value).toISOString().slice(0, 10) === value;
export const isSelectableSalesDay = value => isSalesDay(value) && value >= firstSalesDay;

export function salesMonthEnd(month) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

export function currentSalesMonth(today = new Date()) {
  const month = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0');
  return { from: month + '-01', to: salesMonthEnd(month) };
}

export function includesMonth(month, from, to) {
  return from <= month + '-01' && to >= salesMonthEnd(month);
}

export function salesInRange(monthly, daily, from, to) {
  // At the launch boundary the first statement is available only as a whole month.
  const statementStart = from === firstSalesDay ? firstSalesMonth + '-01' : from;
  const complete = monthly.filter(({ month }) => includesMonth(month, statementStart, to));
  const covered = new Set(complete.map(({ store, month }) => store + month));
  return complete.concat(daily.filter(({ store, month, day }) => day >= from && day <= to && !covered.has(store + month)));
}

export function salesTrendPeriods(sales, range, grouping = 'auto') {
  if (!sales.length) return { byDay: grouping === 'day', periods: [] };
  const months = sales.map(report => report.month).sort();
  const from = range?.from ?? months[0] + '-01';
  const to = range?.to ?? months.at(-1) + '-01';
  const byDay = grouping === 'day' || Boolean(grouping === 'auto' && range
    && sales.every(report => report.day) && Date.parse(to) - Date.parse(from) < 366 * 86_400_000);
  const cursor = new Date(byDay ? from : from.slice(0, 7) + '-01');
  const end = Date.parse(to);
  const periods = [];
  while (cursor.getTime() <= end) {
    periods.push(cursor.toISOString().slice(0, byDay ? 10 : 7));
    if (byDay) cursor.setUTCDate(cursor.getUTCDate() + 1);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return { byDay, periods };
}

export function matchingGame(store, productId, productName) {
  const name = nameKey(productName);
  return games.find(game => game[store]?.includes(productId?.toUpperCase()))
    ?.name ?? games.find(game => [nameKey(game.name), nameKey(game.name) + 'demo'].includes(name))?.name;
}

export const onlyPrepaidCodes = row => row.prepaid > 0 && row.units === 0 && row.gross === 0;

// Older snapshots only have a total. Any remainder stays unclassified.
export function sumPrepaidSplit(rows) {
  let paid = 0, free = 0;
  for (const row of rows) {
    paid += row.prepaidSplit?.paid ?? 0;
    free += row.prepaidSplit?.free ?? 0;
  }
  return { paid, free };
}

// Gift flags cover a shorter window than sales. Only annotate a game's
// Microsoft counts when the transaction report accounts for that whole count.
export function microsoftGiftCounts(rows, days, { from, to }) {
  const microsoft = rows.filter(row => row.store === 'microsoft');
  if (!days || !microsoft.length) return {};
  const products = games.find(game => nameKey(game.name) === nameKey(microsoft[0].game))?.microsoft;
  if (!products?.length) return {};
  const transactions = Object.entries(days).filter(([day]) => day >= from && day <= to)
    .flatMap(([, entries]) => products.map(id => entries[id]).filter(Boolean));
  const gifts = {};
  for (const [key, group] of [['units', 'paid'], ['prepaid', 'codes']]) {
    if (microsoft.some(row => row[key] == null || row[key + 'Partial'])) continue;
    const total = microsoft.reduce((sum, row) => sum + row[key], 0);
    const counts = transactions.map(item => item[group]).filter(Boolean);
    if (!total || counts.some(entry => entry.unknown) || counts.reduce((sum, entry) => sum + entry.total, 0) !== total) continue;
    gifts[key] = counts.reduce((sum, entry) => sum + entry.flagged, 0);
  }
  return gifts;
}

export function wishlistSum(entries) {
  const known = entries.filter(item => item?.count != null);
  const count = known.length ? known.reduce((sum, entry) => sum + entry.count, 0) : null;
  return { count, partial: count != null && (known.length < entries.length || known.some(entry => entry.partial)),
    pending: entries.some(entry => entry?.pending) };
}

function rowsForMetric(rows, key) {
  if (key === 'prepaid') return rows.filter(row => row.store !== 'steam');
  if (key === 'units' || key === 'gross') return rows;
  return rows.filter(row => row[key] != null || !onlyPrepaidCodes(row));
}

export function sumMetrics(rows) {
  const totals = Object.fromEntries(salesMetricKeys.map(key => {
    const values = rowsForMetric(rows, key).map(row => row[key] ?? null);
    return [key, values.length && values.every(value => value !== null)
      ? values.reduce((sum, value) => sum + value, 0) : null];
  }));
  for (const key of [...estimateKeys, 'prepaid']) {
    const applicable = rowsForMetric(rows, key);
    const covered = applicable.filter(row => row[key] != null);
    if (!covered.length) continue;
    totals[key] = covered.reduce((sum, row) => sum + row[key], 0);
    if (key === 'prepaid' && totals[key]) totals.prepaidSplit = sumPrepaidSplit(covered);
    const partial = key + 'Partial';
    if (covered.length !== applicable.length || covered.some(row => row[partial])) totals[partial] = true;
  }
  return totals;
}

export function salesWithEarnings(reports) {
  return reports.map(report => ({ ...report, rows: report.rows.map(row => {
    const estimatedNet = (row.net == null || row.acquisitionsAhead) && row.estimatedNet != null;
    const estimate = report.store === 'steam' && row.net != null
      ? Math.round(row.net * steamShare) : row.estimatedEarnings;
    const estimatedEarnings = (row.earnings == null || row.acquisitionsAhead) && estimate != null;
    return { ...row, net: estimatedNet ? row.estimatedNet : row.net, earnings: estimatedEarnings ? estimate : row.earnings,
      estimated: { net: estimatedNet, earnings: estimatedEarnings },
      partialEstimate: { net: estimatedNet && row.estimatedNetPartial, earnings: estimatedEarnings && row.estimatedEarningsPartial } };
  }) }));
}

export function summarizeReportedMetrics(rows) {
  return Object.fromEntries(metricKeys.map(key => {
    const applicable = rowsForMetric(rows, key);
    const values = applicable.map(row => row[key]).filter(value => value != null);
    return [key, {
      value: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
      reported: values.length,
      total: applicable.length,
      ...(key === 'prepaid' && values.some(value => value > 0) && { prepaidSplit: sumPrepaidSplit(applicable) }),
      ...(applicable.some(row => row.estimated?.[key]) && { estimated: true }),
      ...(applicable.some(row => row[key + 'Partial'] || row.partialEstimate?.[key]) && { partial: true }),
    }];
  }));
}

export function refundShare(rows) {
  const applicable = rowsForMetric(rows, 'refunds');
  const paired = applicable.filter(row => row.gross != null && row.refunds != null);
  const gross = paired.reduce((sum, row) => sum + row.gross, 0);
  if (gross === 0) return null;
  const refunds = paired.reduce((sum, row) => sum + row.refunds, 0);
  return { value: refunds / gross, gross, refunds, partial: paired.length < applicable.length };
}

export function groupByGame(products, gameFor = product => product.game) {
  const groups = new Map();
  for (const product of products) {
    const game = gameFor(product).trim();
    const key = nameKey(game);
    if (!key) throw new Error('Enter a game name for every product.');
    if (!groups.has(key)) groups.set(key, { game, products: [] });
    groups.get(key).products.push(product);
  }
  return [...groups.values()].map(({ game, products }) => ({ game, ...sumMetrics(products) }));
}

export function mergeSalesReports(reports) {
  const periods = new Map();
  for (const report of reports) {
    if (report.kind === 'payout') continue;
    const periodKey = report.month + '/' + report.store;
    if (!periods.has(periodKey)) periods.set(periodKey, { store: report.store, month: report.month, sources: {} });
    periods.get(periodKey).sources[report.kind] = report.rows;
  }
  return [...periods.values()].map(({ sources, ...period }) => {
    const automatic = sources[period.store + '-api'] ?? [];
    const netReport = sources['steam-net'] ?? [];
    const rows = new Map((sources.sales ?? automatic).map(row => [nameKey(row.game), { ...row }]));
    const statement = new Map(sources.sales?.map(row => [nameKey(row.game), row]));
    for (const insight of sources['microsoft-insights'] ?? []) {
      const key = nameKey(insight.game);
      const row = rows.get(key) ?? { game: insight.game };
      const paid = onlyPrepaidCodes(insight) ? row : insight;
      rows.set(key, { ...row, units: statement.get(key)?.units ?? paid.units ?? row.units ?? insight.units,
        gross: statement.get(key)?.gross ?? paid.gross ?? row.gross ?? insight.gross,
        ...(insight.prepaid != null && { prepaid: insight.prepaid }),
        ...(insight.prepaidSplit && { prepaidSplit: insight.prepaidSplit }),
        ...(insight.prepaidPartial && { prepaidPartial: true }),
        ...(insight.estimatedNet != null && { estimatedNet: insight.estimatedNet }),
        ...(insight.estimatedEarnings != null && { estimatedEarnings: insight.estimatedEarnings }),
        ...(insight.estimatedNetPartial && { estimatedNetPartial: true }),
        ...(insight.estimatedEarningsPartial && { estimatedEarningsPartial: true }),
        ...(row.units != null && insight.units > row.units && { acquisitionsAhead: true }) });
    }
    if (sources.sales && period.store === 'steam') {
      for (const row of automatic) {
        const manual = rows.get(nameKey(row.game));
        if (manual) Object.assign(manual, { netUnits: row.netUnits, net: row.net });
      }
    }
    for (const row of netReport) {
      const key = nameKey(row.game);
      const existing = rows.get(key) ?? { game: row.game };
      rows.set(key, { ...existing, netUnits: row.netUnits ?? existing.netUnits ?? null, net: row.net ?? existing.net ?? null });
    }
    return { ...period, rows: [...rows.values()] };
  });
}

const validNumber = (value, limit) => Number.isSafeInteger(value) && Math.abs(value) <= limit;

export function validateReport(value, { automatic = false } = {}) {
  const { kind, store, month, revision } = value ?? {};
  const apiReport = automatic && (kind === store + '-api' || (kind === 'microsoft-insights' && store === 'microsoft'));
  if ((!['sales', 'payout', 'steam-net'].includes(kind) && !apiReport) || !Object.hasOwn(stores, store) || !isMonth(month)
    || (kind === 'steam-net' && store !== 'steam')) {
    throw new Error('Choose a storefront, report type and month.');
  }
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Reload before saving this report.');
  if (kind === 'payout') {
    if (!validNumber(value.payout, 1e12)) throw new Error('Enter a valid USD payout.');
    return { kind, store, month, revision, payout: value.payout };
  }
  if (!Array.isArray(value.rows) || value.rows.length < 1 || value.rows.length > 250) {
    throw new Error('A monthly report must contain between 1 and 250 games.');
  }
  const seen = new Set();
  const rows = value.rows.map(row => {
    const game = typeof row?.game === 'string' ? row.game.trim() : '';
    const key = nameKey(game);
    if (!key || game.length > 120 || /[\u0000-\u001f\u007f]/.test(game)) throw new Error('Use a valid game name of up to 120 characters.');
    if (seen.has(key)) throw new Error(`Merge duplicate rows for ${game}.`);
    seen.add(key);
    const metrics = Object.fromEntries(salesMetricKeys.map(metric => {
      const number = row[metric] ?? null;
      const signed = ['earnings', 'netUnits', 'net'].includes(metric) || (apiReport && metric === 'refunds');
      if (number !== null && (!validNumber(number, countMetric(metric) ? 1e9 : 1e12) || (!signed && number < 0))) {
        throw new Error('Check the amounts or units for ' + game + '.');
      }
      if (kind === 'steam-net' && !['netUnits', 'net'].includes(metric) && number !== null) {
        throw new Error('A Steam Sales by Country report contains net figures only.');
      }
      if (kind === 'sales' && (metric === 'netUnits' || (store === 'steam' && metric === 'net')) && number !== null) {
        throw new Error('Import Steam net figures with the source country report.');
      }
      return [metric, number];
    }));
    if (Object.values(metrics).every(number => number === null)) throw new Error(`Enter a sales figure for ${game}.`);
    if (apiReport && kind === 'microsoft-insights') {
      if (row.prepaid != null) {
        if (!validNumber(row.prepaid, 1e9) || row.prepaid < 0) throw new Error('Check the prepaid codes for ' + game + '.');
        metrics.prepaid = row.prepaid;
        if (row.prepaidSplit != null) {
          const { paid, free } = row.prepaidSplit;
          if (![paid, free].every(count => validNumber(count, 1e9) && count >= 0) || paid + free > row.prepaid) {
            throw new Error('Check the redemption price counts for ' + game + '.');
          }
          metrics.prepaidSplit = { paid, free };
        }
        if (row.prepaidPartial === true) metrics.prepaidPartial = true;
      }
      for (const key of estimateKeys) {
        const amount = row[key];
        if (amount == null) continue;
        if (!validNumber(amount, 1e12) || amount < 0) throw new Error('Check the estimated amount for ' + game + '.');
        metrics[key] = amount;
        const partial = key + 'Partial';
        if (row[partial] === true) metrics[partial] = true;
      }
    }
    return { game, ...metrics };
  });
  rows.sort((a, b) => a.game.localeCompare(b.game));
  return { kind, store, month, revision, rows };
}
