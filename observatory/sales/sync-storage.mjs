import { createDailySalesTable, createSalesTable } from './handler.mjs';
import { validateReport } from './model.mjs';

const createTable = `CREATE TABLE IF NOT EXISTS sales_sync_state (
  store TEXT PRIMARY KEY,
  payload TEXT NOT NULL DEFAULT '{}',
  credential TEXT,
  state TEXT,
  last_success TEXT,
  next_at INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
)`;

export async function syncRows(db) {
  try {
    return (await db.prepare(`SELECT store, state, last_success, next_at, credential IS NOT NULL AS authorized,
      CASE WHEN store='microsoft-gifts' THEN json_extract(payload, '$.days') END AS gift_days
      FROM sales_sync_state`).all()).results;
  } catch (error) {
    if (/no such table: (?:main\.)?sales_sync_state\b/i.test(error.message)) return [];
    throw error;
  }
}

export async function wishlistSyncRows(db) {
  try {
    const { results } = await db.prepare(`SELECT store, state, last_success, payload FROM sales_sync_state
      WHERE store IN ('steam-wishlist', 'microsoft-wishlist', 'microsoft-wishlist-balance')`).all();
    return results;
  } catch (error) {
    if (/no such table: (?:main\.)?sales_sync_state\b/i.test(error.message)) return [];
    throw error;
  }
}

export async function readDailyMonths(db, store, months) {
  if (!months.length) return {};
  try {
    const { results } = await db.prepare(`SELECT body FROM sales_daily_reports
      WHERE store=? AND month IN (SELECT value FROM json_each(?))`).bind(store, JSON.stringify(months)).all();
    return Object.assign({}, ...results.map(row => JSON.parse(row.body)));
  } catch (error) {
    if (/no such table:\s*(?:main\.)?sales_daily_reports\b/i.test(error.message)) return {};
    throw error;
  }
}

export async function acquire(db, store, now, force = false) {
  await db.prepare(createTable).run();
  await db.prepare('INSERT OR IGNORE INTO sales_sync_state (store) VALUES (?)').bind(store).run();
  const lease = crypto.randomUUID();
  // Start the initial balance backfill without waiting for tomorrow's additions run.
  const row = await db.prepare(`UPDATE sales_sync_state SET lease=?, lease_until=?
    WHERE store=? AND lease_until<=? AND (next_at<=? OR ?=1
      OR (store='steam-wishlist' AND state='ready' AND json_type(payload, '$.history') IS NULL)) RETURNING *`)
    .bind(lease, now + 240_000, store, now, now, Number(force)).first();
  return row && { ...row, payload: JSON.parse(row.payload) };
}

export async function release(db, row) {
  await db.prepare('UPDATE sales_sync_state SET lease=NULL, lease_until=0 WHERE store=? AND lease=?')
    .bind(row.store, row.lease).run();
}

export async function authorizeStore(db, row, credential) {
  const result = await db.prepare(`UPDATE sales_sync_state SET credential=?, state=NULL, next_at=0, payload='{}' WHERE store=? AND lease=?`)
    .bind(credential, row.store, row.lease).run();
  if (result.meta.changes !== 1) throw new Error('sync-lease');
}

export async function rotateCredential(db, row, credential) {
  const result = await db.prepare('UPDATE sales_sync_state SET credential=? WHERE store=? AND lease=?')
    .bind(credential, row.store, row.lease).run();
  if (result.meta.changes !== 1) throw new Error('sync-lease');
}

export async function finishSync(db, row, result, now) {
  const statements = [];
  const insights = row.store === 'microsoft-insights';
  const store = insights ? 'microsoft' : row.store;
  if (result.reports) {
    await db.prepare(createSalesTable).run();
    const kind = insights ? row.store : store + '-api';
    const savedAt = new Date(now).toISOString();
    for (const [month, rows] of Object.entries(result.reports)) {
      if (!rows.length) {
        statements.push(db.prepare(`DELETE FROM sales_monthly_reports WHERE kind=? AND store=? AND month=?
          AND EXISTS (SELECT 1 FROM sales_sync_state WHERE store=? AND lease=?)`)
          .bind(kind, store, month, row.store, row.lease));
        continue;
      }
      const report = validateReport({ kind, store, month, revision: 0, rows }, { automatic: true });
      statements.push(db.prepare(`INSERT INTO sales_monthly_reports (kind, store, month, revision, imported_at, body)
        SELECT ?, ?, ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM sales_sync_state WHERE store=? AND lease=?)
        ON CONFLICT (kind, store, month) DO UPDATE SET revision=sales_monthly_reports.revision+1,
        imported_at=excluded.imported_at, body=excluded.body WHERE sales_monthly_reports.body<>excluded.body`)
        .bind(kind, store, month, savedAt, JSON.stringify({ rows: report.rows }), row.store, row.lease));
    }
  }
  if (result.daily) {
    await db.prepare(createDailySalesTable).run();
    const months = new Map();
    for (const [day, rows] of Object.entries(result.daily)) {
      const month = day.slice(0, 7);
      if (!months.has(month)) months.set(month, {});
      months.get(month)[day] = rows;
    }
    for (const [month, days] of months) {
      statements.push(db.prepare(`INSERT INTO sales_daily_reports (store, month, body)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM sales_sync_state WHERE store=? AND lease=?)
        ON CONFLICT (store, month) DO UPDATE SET body=excluded.body WHERE sales_daily_reports.body<>excluded.body`)
        .bind(store, month, JSON.stringify(days), row.store, row.lease));
    }
  }
  statements.push(db.prepare(`UPDATE sales_sync_state SET payload=?, state=?, next_at=?,
    last_success=coalesce(?, last_success) WHERE store=? AND lease=?`)
    .bind(JSON.stringify(result.payload ?? row.payload), result.state, result.nextAt,
      result.complete ? new Date(now).toISOString() : null, row.store, row.lease));
  await db.batch(statements);
}
