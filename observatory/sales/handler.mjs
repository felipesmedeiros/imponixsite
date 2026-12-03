import { isSalesDay, nameKey, validateReport } from './model.mjs';

// One authoritative snapshot per storefront and period. This table is
// independent of player histories and is created on the first valid save.
export const createSalesTable = `CREATE TABLE IF NOT EXISTS sales_monthly_reports (
  kind TEXT NOT NULL,
  store TEXT NOT NULL,
  month TEXT NOT NULL,
  revision INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (kind, store, month)
)`;

export const createDailySalesTable = `CREATE TABLE IF NOT EXISTS sales_daily_reports (
  store TEXT NOT NULL,
  month TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (store, month)
)`;

export const createSalesTaxSamplesTable = `CREATE TABLE IF NOT EXISTS sales_tax_samples (
  game_key TEXT PRIMARY KEY,
  sample_day TEXT NOT NULL,
  sample_count INTEGER NOT NULL CHECK (sample_count > 0),
  sample_gross INTEGER NOT NULL CHECK (sample_gross > 0),
  sample_tax INTEGER NOT NULL CHECK (sample_tax BETWEEN 0 AND sample_gross),
  publisher_share_bps INTEGER NOT NULL CHECK (publisher_share_bps BETWEEN 0 AND 10000)
)`;

const selection = 'SELECT kind, store, month, revision, imported_at, body FROM sales_monthly_reports';
const isMissingTable = error => /no such table:\s*(?:main\.)?sales_monthly_reports\b/i.test(error.message);
const unpack = ({ imported_at: importedAt, body, ...row }) => ({ ...row, importedAt, ...JSON.parse(body) });

async function applyMicrosoftTaxSamples(db, reports) {
  if (!reports.some(report => report.store === 'microsoft' && (!report.kind || report.kind === 'microsoft-insights'))) return reports;
  let rows;
  try {
    ({ results: rows } = await db.prepare('SELECT game_key, sample_gross, sample_tax, publisher_share_bps FROM sales_tax_samples').all());
  } catch (error) {
    if (/no such table:\s*(?:main\.)?sales_tax_samples\b/i.test(error.message)) return reports;
    throw error;
  }
  const samples = new Map(rows.map(row => [row.game_key, row]));
  return reports.map(report => {
    if (report.store !== 'microsoft' || (report.kind && report.kind !== 'microsoft-insights')) return report;
    return { ...report, rows: report.rows.map(row => {
      const sample = samples.get(nameKey(row.game));
      if (!sample || row.gross == null || row.estimatedEarnings != null) return row;
      // The acquisition price may already exclude some of the reported taxes.
      // Using the full sampled tax share gives a conservative estimate.
      const estimatedNet = row.estimatedNet ?? Math.round(row.gross * (1 - sample.sample_tax / sample.sample_gross));
      return { ...row, estimatedNet, estimatedEarnings: Math.round(estimatedNet * sample.publisher_share_bps / 10_000) };
    }) };
  });
}

export async function handleSalesReports(request, db, json, readJson) {
  if (!db) return json({ error: 'Sales storage is unavailable.' }, 503);
  if (request.method === 'GET' || request.method === 'HEAD') {
    const search = new URL(request.url).searchParams;
    if (search.has('from') || search.has('to')) {
      const from = search.get('from'), to = search.get('to');
      if (!isSalesDay(from) || !isSalesDay(to) || from > to) return json({ error: 'Choose a valid start and end date.' }, 400);
      if (request.method === 'HEAD') return json({ daily: [] });
      try {
        const { results } = await db.prepare('SELECT store, month, body FROM sales_daily_reports WHERE month BETWEEN ? AND ? ORDER BY month, store')
          .bind(from.slice(0, 7), to.slice(0, 7)).all();
        const daily = results.flatMap(({ store, month, body }) => Object.entries(JSON.parse(body))
          .filter(([day]) => day >= from && day <= to).map(([day, rows]) => ({ store, month, day, rows })));
        return json({ daily: await applyMicrosoftTaxSamples(db, daily) });
      } catch (error) {
        if (/no such table:\s*(?:main\.)?sales_daily_reports\b/i.test(error.message)) return json({ daily: [] });
        return json({ error: 'Daily sales could not be loaded.' }, 502);
      }
    }
    try {
      const { results } = await db.prepare(`${selection} ORDER BY month DESC, store, kind`).all();
      return json({ reports: request.method === 'HEAD' ? [] : await applyMicrosoftTaxSamples(db, results.map(unpack)) });
    } catch (error) {
      if (isMissingTable(error)) return json({ reports: [] });
      return json({ error: 'Sales reports could not be loaded.' }, 502);
    }
  }

  let report;
  try { report = validateReport(await readJson(request)); }
  catch (error) { return json({ error: error.message }, 400); }
  const { kind, store, month, revision, ...numbers } = report;
  const body = JSON.stringify(numbers);
  const now = new Date().toISOString();
  const existing = () => db.prepare(`${selection} WHERE kind=? AND store=? AND month=?`).bind(kind, store, month).first();
  try {
    let current;
    try { current = await existing(); }
    catch (error) {
      if (!isMissingTable(error)) throw error;
      await db.prepare(createSalesTable).run();
    }
    if (current?.body === body) return json({ report: unpack(current), unchanged: true });
    if ((current?.revision ?? 0) !== revision) return json({ error: 'This report changed. Reload and review it before replacing it.' }, 409);
    const saved = await db.prepare(`INSERT INTO sales_monthly_reports (kind, store, month, revision, imported_at, body)
      VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT (kind, store, month) DO UPDATE
      SET revision=sales_monthly_reports.revision+1, imported_at=excluded.imported_at, body=excluded.body
      WHERE sales_monthly_reports.revision=? RETURNING kind, store, month, revision, imported_at, body`)
      .bind(kind, store, month, now, body, revision).first();
    if (saved) return json({ report: unpack(saved) }, current ? 200 : 201);
    current = await existing();
    if (current?.body === body) return json({ report: unpack(current), unchanged: true });
    return json({ error: 'This report changed. Reload and review it before replacing it.' }, 409);
  } catch {
    return json({ error: 'The report could not be saved. Try again.' }, 502);
  }
}
