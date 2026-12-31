import { firstSalesDay, games, isSalesDay, mergeSalesReports, moneyScale, nameKey, onlyPrepaidCodes,
  salesMonthEnd, salesWithEarnings } from './model.mjs';
import { oneDay, upstream, upstreamJson } from './sync-provider.mjs';

const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
});
const iso = time => new Date(time).toISOString().slice(0, 10);
const shift = (day, n) => iso(Date.parse(day) + n * oneDay);
const start = shift(firstSalesDay, -7);
const limit = 3_000_000; // CAD cents
const quoteScale = 10_000;
const daysToPay = { steam: 30, microsoft: 45 };
const msStart = games.flatMap(game => game.releases).filter(r => r.store === 'microsoft').map(r => r.day).sort()[0];

// Only the public USD/CAD series and dates leave the Worker. Keep the last
// good observations across deployments and provider outages.
export async function exchangeRates(db, today, now, fetcher = fetch) {
  let saved;
  try {
    saved = await db.prepare("SELECT checked, body FROM sales_fx WHERE series='FXUSDCAD'").first();
  } catch (error) {
    if (!/no such table: (?:main\.)?sales_fx\b/i.test(error.message)) throw error;
    await db.prepare('CREATE TABLE IF NOT EXISTS sales_fx (series TEXT PRIMARY KEY, checked INTEGER, body TEXT)').run();
  }
  const previous = saved ? JSON.parse(saved.body) : {};
  if (saved && now - saved.checked < 3_600_000) return { rates: previous, cached: false };
  const last = Object.keys(previous).sort().at(-1);
  const from = last && shift(last, -7) > start ? shift(last, -7) : start;
  const url = new URL('https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json');
  url.search = new URLSearchParams({ start_date: from, end_date: today });
  let rates;
  try {
    const response = await upstream(fetcher, url, {});
    if (!response.ok) throw new Error('exchange-rate-provider');
    const { observations } = await upstreamJson(response);
    if (!Array.isArray(observations) || !observations.length) throw new Error('exchange-rate-format');
    rates = { ...previous };
    for (const { d, FXUSDCAD } of observations) {
      const rate = Number(FXUSDCAD?.v);
      if (!isSalesDay(d) || d < from || d > today || !(rate > 0 && rate < 10)) throw new Error('exchange-rate-format');
      rates[d] = Math.round(rate * quoteScale);
    }
  } catch {
    if (!last) throw new Error('exchange-rates-unavailable');
    return { rates: previous, cached: true };
  }
  await db.prepare(`INSERT INTO sales_fx(series, checked, body) VALUES ('FXUSDCAD', ?, ?)
    ON CONFLICT(series) DO UPDATE SET checked=excluded.checked, body=excluded.body
    WHERE excluded.checked > sales_fx.checked`).bind(now, JSON.stringify(rates)).run();
  return { rates, cached: false };
}

function quarter(day, offset = 0) {
  const date = new Date(day);
  return iso(Date.UTC(date.getUTCFullYear(), 3 * (Math.floor(date.getUTCMonth() / 3) + offset), 1));
}

// Daily provider rows give us FX dates. A posted monthly royalty replaces
// acquisition estimates for that game, never a second copy of those sales.
function royalties(monthly, daily, today) {
  const key = (report, row) => report.store + report.month + '/' + nameKey(row.game);
  const groups = new Map();
  for (const day of salesWithEarnings(daily)) {
    if (day.day > today) continue;
    for (const row of day.rows) {
      const id = key(day, row);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push({ ...row, day: day.day, store: day.store });
    }
  }
  const entries = [];
  const automatic = monthly.filter(r => ['steam-api', 'microsoft-api', 'microsoft-insights'].includes(r.kind));
  for (const report of salesWithEarnings(mergeSalesReports(automatic))) {
    const { month, store } = report;
    if (month > today.slice(0, 7)) continue;
    for (const row of report.rows) {
      const id = key(report, row);
      const rows = groups.get(id) ?? [];
      const dailyAmount = rows.reduce((sum, item) => sum + (item.earnings ?? 0), 0);
      // Steam rounds the studio share to 1/10000 USD per row.
      const matches = row.estimated.earnings && rows.length && (store === 'steam'
        ? rows.reduce((sum, item) => sum + item.net, 0) === row.net
        : dailyAmount === row.earnings);
      if (matches || (row.earnings == null && rows.length)) continue;
      groups.delete(id);
      entries.push({ ...row, store, day: month === today.slice(0, 7) ? today : salesMonthEnd(month), monthly: true });
    }
  }
  return entries.concat(...groups.values()).filter(row => !onlyPrepaidCodes(row) || row.earnings != null);
}

function warning(cents) {
  if (cents > limit) return 'over';
  if (cents === limit) return 'at';
  if (cents >= 2_800_000) return 'near';
  if (cents >= 2_500_000) return 'watch';
  return 'normal';
}

function summarize(entries, rates, today) {
  const dates = Object.keys(rates).sort();
  const converted = [];
  const missing = [];
  let index = -1;
  for (const { store, day, earnings, partial } of entries.sort((a, b) => a.day.localeCompare(b.day))) {
    if (day > today) continue;
    while (dates[index + 1] <= day) index++;
    const rateDay = dates[index];
    const unavailable = earnings == null || (earnings !== 0 && (!rateDay || rateDay < shift(day, -7)));
    if (unavailable || partial) missing.push(day);
    if (unavailable) continue;
    converted.push({ day, store, amount: earnings * (rates[rateDay] ?? 0) });
  }
  const cents = amount => Math.round(amount / (moneyScale * quoteScale / 100));
  function window(from, to) {
    const rows = converted.filter(row => row.day >= from && row.day <= to);
    const sum = source => source.length ? cents(source.reduce((n, row) => n + row.amount, 0)) : null;
    const total = sum(rows);
    const partial = missing.some(day => day >= from && day <= to);
    return { from, to, steam: sum(rows.filter(row => row.store === 'steam')),
      microsoft: sum(rows.filter(row => row.store === 'microsoft')),
      total, partial, level: total == null ? 'unknown' : warning(total) };
  }
  const current = quarter(today);
  const completed = window(quarter(today, -4), shift(current, -1));
  const running = window(quarter(today, -3), today);
  const quarters = [];
  // Keep past crossings visible after rollover, even if a refund reduces
  // the final quarter total. The multi-quarter test is only at quarter end.
  let crossing;
  for (let from = quarter(firstSalesDay); from <= today; from = quarter(from, 1)) {
    const end = shift(quarter(from, 1), -1);
    const to = end < today ? end : today;
    const q = window(from, to);
    if (from >= completed.from) quarters.push(q);
    if (crossing) continue;
    let accumulated = 0;
    for (const [i, row] of converted.entries()) {
      if (row.day < from || row.day > to) continue;
      accumulated += row.amount;
      if (converted[i + 1]?.day === row.day) continue;
      if (cents(accumulated) > limit) {
        crossing = { kind: 'single', day: row.day };
        break;
      }
    }
    if (!crossing && end < today && window(quarter(from, -3), end).total > limit) {
      crossing = { kind: 'four', day: end };
    }
  }
  return { running, completed, quarters, crossing };
}

export function thresholdSummary(monthly, daily, rates, today) {
  const rows = royalties(monthly, daily, today);
  const sales = rows.map(row => ({ store: row.store, day: row.day, earnings: row.earnings,
    partial: !!row.partialEstimate?.earnings || !!row.earningsPartial }));
  const due = sales.map(row => ({ ...row,
    day: shift(salesMonthEnd(row.day.slice(0, 7)), daysToPay[row.store]) }));
  const latest = Object.keys(rates).sort().at(-1);
  return { today, limit, latest, rate: rates[latest] / quoteScale,
    monthlyRate: rows.some(r => r.monthly && r.earnings && r.day >= quarter(today, -4)),
    sales: summarize(sales, rates, today), due: summarize(due, rates, today) };
}

export async function handleThreshold(request, db, json) {
  if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
  if (!db) return json({ error: 'Sales storage is unavailable.' }, 503);
  if (request.method === 'HEAD') return json({});
  const now = Date.now();
  const today = localDay.format(new Date(now));
  const read = async sql => {
    try { return (await db.prepare(sql).all()).results; }
    catch (error) {
      if (/no such table: (?:main\.)?sales_(monthly_reports|daily_reports|sync_state)\b/i.test(error.message)) return [];
      throw error;
    }
  };
  try {
    const [months, days, statuses] = await Promise.all([
      read(`SELECT kind, store, month, body FROM sales_monthly_reports WHERE kind IN ('steam-api','microsoft-api','microsoft-insights')`),
      read('SELECT store, month, body FROM sales_daily_reports'),
      read("SELECT store, last_success FROM sales_sync_state WHERE store IN ('steam','microsoft-insights')"),
    ]);
    if (!months.length && !days.length) return json({ empty: true });
    const { rates, cached } = await exchangeRates(db, today, now);
    const result = thresholdSummary(months.map(r => ({ ...r, rows: JSON.parse(r.body).rows })),
      days.flatMap(({ store, month, body }) => Object.entries(JSON.parse(body))
        .map(([day, rows]) => ({ store, month, day, rows }))), rates, today);
    const stale = Object.keys(daysToPay).filter(store => {
      if (store === 'microsoft' && today < msStart) return false;
      const status = statuses.find(s => s.store === (store === 'steam' ? store : 'microsoft-insights'));
      return !status?.last_success || now - Date.parse(status.last_success) > 2 * oneDay;
    });
    return json({ ...result, cached, stale });
  } catch (error) {
    return json({ error: error.message === 'exchange-rates-unavailable'
      ? 'Bank of Canada exchange rates are unavailable. No CAD total was calculated.'
      : 'The GST/QST estimate could not be loaded.' }, 502);
  }
}
