import { countMetric, games, mergeSalesReports, metricKeys, metrics, moneyScale, nameKey, stores, summarizeReportedMetrics, sumMetrics } from './model.mjs';
import { parseReport, reportWithMapping } from './report.mjs';

const $ = id => document.getElementById(id);
const api = '/observatory/sales/api/reports';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const copies = new Intl.NumberFormat('en-US');
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const monthLabel = value => monthFormat.format(new Date(value + '-01T00:00:00Z'));
const formatted = (key, value) => value == null ? '—' : countMetric(key) ? copies.format(value) : money.format(value / moneyScale);
const storeKeys = Object.keys(stores);
const syncKeys = [...storeKeys, 'microsoft-insights'];
const dialog = $('import-dialog');
const gameOptions = document.createElement('datalist');
gameOptions.id = 'known-games';
dialog.append(gameOptions);

let reports = [];
let draft = null;
let gameInputs = new Map();
let reading = 0;
let saving = false;

function el(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function isPartial(metric) {
  return metric.reported > 0 && metric.reported < metric.total;
}

function renderMetric(element, key, metric) {
  element.textContent = formatted(key, metric?.value);
  if (metric && isPartial(metric)) {
    const coverage = el('span', 'Partial', 'partial-amount');
    coverage.title = `Reported in ${metric.reported} of ${metric.total} entries`;
    coverage.setAttribute('aria-label', `Partial. ${coverage.title}.`);
    element.append(coverage);
  }
  return element;
}

function status(id, value = '', error = false) {
  $(id).textContent = value;
  $(id).classList.toggle('error', error);
}

function emptyTable(container, cellCount, message) {
  const tr = el('tr');
  const cell = el('td', message, 'empty');
  cell.colSpan = cellCount;
  tr.append(cell);
  container.replaceChildren(tr);
}

function knownGames() {
  const names = new Map(games.map(({ name }) => [nameKey(name), name]));
  for (const report of reports) {
    for (const row of report.rows ?? []) {
      const key = nameKey(row.game);
      if (!names.has(key)) names.set(key, row.game);
    }
  }
  return [...names].sort((a, b) => a[1].localeCompare(b[1]));
}

function populateFilters() {
  const period = $('period'), game = $('game');
  const chosenMonth = period.value, chosenGame = game.value;
  const months = [...new Set(reports.map(report => report.month))].sort().reverse();
  const catalog = knownGames();
  period.replaceChildren(new Option('All imported months', ''), ...months.map(month => new Option(monthLabel(month), month)));
  game.replaceChildren(new Option('All games', ''), ...catalog.map(([key, title]) => new Option(title, key)));
  gameOptions.replaceChildren(...catalog.map(([, title]) => new Option(title, title)));
  period.value = months.includes(chosenMonth) ? chosenMonth : '';
  game.value = catalog.some(([key]) => key === chosenGame) ? chosenGame : '';
}

function renderTrend(sales, selectedStore) {
  const trend = $('trend');
  const metric = $('trend-metric').value;
  $('trend-description').textContent = metric === 'gross' ? 'Reported sales before refunds, in USD.' : 'Store-reported net sales in USD.';
  const months = [...new Set(sales.map(report => report.month))].sort().slice(-12);
  if (!months.length) {
    trend.replaceChildren(el('p', 'No sales reports for this selection.', 'empty'));
    return;
  }
  const values = new Map(sales.map(report => [report.month + report.store, summarizeReportedMetrics(report.rows)[metric]]));
  let largest = 1;
  for (const summary of values.values()) largest = Math.max(Math.abs(summary.value ?? 0), largest);
  trend.replaceChildren(...months.map(month => {
    const row = el('div', undefined, 'trend-row');
    const date = el('time', monthLabel(month));
    date.dateTime = month;
    const bars = el('div');
    for (const store of selectedStore ? [selectedStore] : storeKeys) {
      const summary = values.get(month + store);
      const value = summary?.value ?? null;
      const bar = el('div', undefined, 'bar-row ' + store);
      const track = el('div', undefined, 'bar-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = el('div', undefined, value < 0 ? 'bar-fill negative' : 'bar-fill');
      fill.style.width = (Math.abs(value ?? 0) / largest * 100).toFixed(2) + '%';
      track.append(fill);
      const amount = renderMetric(el('output'), metric, summary);
      const description = value === null ? 'unavailable' : formatted(metric, value);
      const coverage = summary && isPartial(summary) ? ', partial' : '';
      amount.setAttribute('aria-label', stores[store] + ', ' + description + coverage);
      bar.title = amount.getAttribute('aria-label');
      bar.append(track, amount);
      bars.append(bar);
    }
    row.append(date, bars);
    return row;
  }));
}

function renderBreakdown(rows, title, selectedGame) {
  const breakdown = $('breakdown');
  $('breakdown-title').textContent = title || 'Sales by game';
  $('breakdown-label').textContent = selectedGame ? 'Storefront' : 'Game';
  $('breakdown-title').nextElementSibling.textContent = selectedGame
    ? 'Sales by storefront for the selected game.'
    : 'Select a game to see its storefront breakdown.';
  const groups = new Map();
  for (const row of rows) {
    const key = selectedGame ? row.store : nameKey(row.game);
    if (!groups.has(key)) groups.set(key, { title: selectedGame ? stores[row.store] : row.game, rows: [] });
    groups.get(key).rows.push(row);
  }
  if (!groups.size) {
    emptyTable(breakdown, 1 + metricKeys.length, 'No sales reports for this selection.');
    return;
  }
  const totals = [...groups].map(([key, group]) => ({ key, title: group.title, metrics: summarizeReportedMetrics(group.rows) }));
  totals.sort((a, b) => (b.metrics.gross.value ?? -1) - (a.metrics.gross.value ?? -1) || a.title.localeCompare(b.title));
  breakdown.replaceChildren(...totals.map(row => {
    const tr = el('tr'), label = el('th');
    label.scope = 'row';
    if (selectedGame) label.textContent = row.title;
    else {
      const button = el('button', row.title, 'game-link');
      button.type = 'button';
      button.addEventListener('click', () => {
        $('game').value = row.key;
        render();
        $('game').focus();
      });
      label.append(button);
    }
    tr.append(label, ...metricKeys.map(key => renderMetric(el('td'), key, row.metrics[key])));
    return tr;
  }));
}

function renderPayouts(payouts) {
  const container = $('payouts');
  if (!payouts.length) {
    emptyTable(container, 3, 'No payout reports for this period.');
    return;
  }
  container.replaceChildren(...payouts.map(report => {
    const row = el('tr'), label = el('th', monthLabel(report.month));
    label.scope = 'row';
    row.append(label, el('td', stores[report.store]), el('td', formatted('payout', report.payout)));
    return row;
  }));
}

function renderSources(selectedMonth) {
  $('sources').replaceChildren(...storeKeys.map(store => {
    const source = el('section', undefined, 'source');
    const sales = reports.filter(report => report.kind !== 'payout' && report.store === store);
    const payouts = reports.filter(report => report.kind === 'payout' && report.store === store);
    const recent = [...sales, ...payouts].map(report => report.importedAt).sort().at(-1);
    const month = selectedMonth ? sales.find(report => report.month === selectedMonth) : null;
    const count = new Set(sales.map(report => report.month)).size;
    let label = count ? count + ' sales month' + (count === 1 ? '' : 's') : 'No sales reports imported';
    if (selectedMonth) label = month ? 'Sales report imported for ' + monthLabel(selectedMonth) : 'No sales report for ' + monthLabel(selectedMonth);
    source.append(el('h3', stores[store]), el('p', label + ' · ' + payouts.length + ' payout report' + (payouts.length === 1 ? '' : 's')));
    if (recent) source.append(el('p', 'Last saved ' + dateFormat.format(new Date(recent))));
    return source;
  }));
}

function render() {
  const month = $('period').value, store = $('store').value, game = $('game').value;
  const matching = reports.filter(report => (!month || report.month === month) && (!store || report.store === store));
  const sales = mergeSalesReports(matching)
    .map(report => ({ ...report, rows: report.rows.filter(row => !game || nameKey(row.game) === game) }))
    .filter(report => report.rows.length);
  const rows = sales.flatMap(report => report.rows.map(row => ({ ...row, store: report.store })));
  const totals = summarizeReportedMetrics(rows);
  for (const key of metricKeys) renderMetric($(key), key, totals[key]);
  const coverage = sales.length ? 'Partial totals include only the reports that supplied a figure. A dash means no figure is available.' : 'Import a monthly sales report or connect a storefront to get started.';
  status('notice', rows.length || !reports.length ? coverage : 'No sales reports match the selected filters.');
  renderTrend(sales, store);
  renderBreakdown(rows, game ? $('game').selectedOptions[0].textContent : '', game);
  renderPayouts(matching.filter(report => report.kind === 'payout'));
  renderSources(month);
}

async function request(init, path = api) {
  const response = await fetch(path, init);
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('Your session may have expired. Reload to sign in again.');
  }
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'The reports could not be loaded.');
    error.status = response.status;
    throw error;
  }
  return data;
}

async function load() {
  const result = await request();
  reports = result.reports;
  populateFilters();
  render();
  $('import-open').disabled = false;
}

const syncApi = '/observatory/sales/api/sync';
const syncMessages = {
  queued: 'Sync queued. Scheduled checks run every five minutes.',
  running: 'Sync is in progress.',
  ready: 'Automatic sync is active.',
  empty: 'Connected. Microsoft returned no game earnings in the latest check.',
  permission: 'The storefront denied access. Check its reporting permissions.',
  format: 'The storefront returned an unsupported report.',
  'too-large': 'The export exceeded the sync size limit.',
  'export-expired': 'The export expired. Sync will request a new one.',
  provider: 'The storefront could not be reached or returned an error.',
};
let syncTimer;
const pending = state => ['queued', 'running', 'export-expired'].includes(state);

async function loadSync() {
  clearTimeout(syncTimer);
  try {
    const connections = await request(undefined, syncApi);
    for (const [store, { state, lastSuccess }] of Object.entries(connections)) {
      let message = syncMessages[state];
      if (state === 'not-configured') message = store === 'steam'
        ? 'Add the Steam Financial API secret in Cloudflare to connect.'
        : 'Add the Microsoft Entra application settings in Cloudflare to connect.';
      if (state === 'authorization') message = 'Sign in to Microsoft with a Partner Center Financial contributor account.';
      if (store === 'microsoft-insights' && state === 'empty') message = 'Connected. Microsoft returned no paid game sales in the latest check.';
      if (lastSuccess) message += ' Last successful check ' + dateFormat.format(new Date(lastSuccess)) + '.';
      $(store + '-sync-status').textContent = message;
      $(store + '-sync-run').hidden = ['authorization', 'not-configured'].includes(state);
      $(store + '-sync-run').disabled = pending(state);
    }
    $('microsoft-connect').hidden = !['authorization', 'permission'].includes(connections.microsoft.state);
    if (Object.values(connections).some(connection => pending(connection.state))) {
      syncTimer = setTimeout(checkSync, 30_000);
      return true;
    }
    return false;
  } catch (error) {
    status('sync-notice', error.message, true);
    return false;
  }
}

async function checkSync() {
  if (!(await loadSync())) await load().catch(error => status('notice', error.message, true));
}

async function queueSync(store) {
  const button = $(store + '-sync-run');
  button.disabled = true;
  status('sync-notice');
  try {
    await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store }) }, syncApi);
    await loadSync();
  } catch (error) {
    status('sync-notice', error.message, true);
    button.disabled = false;
  }
}

async function connectMicrosoft() {
  $('microsoft-connect').disabled = true;
  try {
    const connection = await request({ method: 'POST' }, '/observatory/sales/api/connect-microsoft');
    window.location.assign(connection.url);
  } catch (error) {
    status('sync-notice', error.message, true);
    $('microsoft-connect').disabled = false;
  }
}

function resetReview() {
  reading++;
  draft = null;
  gameInputs = new Map();
  $('import-preview').hidden = true;
  $('preview-body').replaceChildren();
  status('import-status');
}

function updateImportHelp() {
  const payout = $('import-kind').value === 'payout';
  const microsoft = $('import-store').value === 'microsoft';
  const text = payout ? 'Enter the total actually paid in USD for this storefront and payment month.'
    : microsoft ? 'Open Download report → Earnings - Store in Partner Center. The import uses rows for the selected month. You can also use the template.'
      : 'Open Reports in Steamworks and choose the month. The Steam Sales by Country CSV supplies net figures. The template adds paid copies, gross sales, refunds and earnings from the All platforms statement.';
  const csv = payout ? 'report_month,payout_usd'
    : 'report_month,product_id,product_name,paid_units,gross_sales_usd,refunds_usd,publisher_earnings_usd';
  $('template').download = payout ? 'imponix-payout-template.csv' : 'imponix-sales-template.csv';
  $('template').href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv + '\r\n');
  $('store-reports').href = microsoft
    ? 'https://partner.microsoft.com/dashboard/v2/earnings/earnings'
    : 'https://partner.steampowered.com/';
  $('import-help').textContent = text;
}

function previewProducts(products, columns) {
  const table = el('table');
  table.setAttribute('aria-label', 'Imported products and game matches');
  const head = table.createTHead().insertRow();
  for (const title of ['Store product', 'Imponix game', ...columns.map(key => metrics[key])]) {
    const label = el('th', title);
    label.scope = 'col';
    head.append(label);
  }
  const body = table.createTBody();
  for (const product of products) {
    const row = body.insertRow(), cell = el('td');
    const game = el('input');
    game.type = 'text';
    game.required = true;
    game.maxLength = 120;
    game.setAttribute('list', gameOptions.id);
    game.setAttribute('aria-label', 'Game for ' + product.name);
    game.value = product.game;
    gameInputs.set(product.key, game);
    cell.append(game);
    row.append(el('td', product.name), cell, ...columns.map(key => el('td', formatted(key, product[key]))));
  }
  return table;
}

async function review(event) {
  event.preventDefault();
  resetReview();
  const id = reading;
  const file = $('import-file').files[0];
  if (!file || file.size > 20 * 1024 * 1024) {
    status('import-status', 'Choose a CSV or TSV file up to 20 MB.', true);
    return;
  }
  const kind = $('import-kind').value, store = $('import-store').value, month = $('import-month').value;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (id !== reading) return;
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    const parsed = parseReport(source, store, month, kind);
    const reportKind = parsed.kind ?? kind;
    const existing = reports.find(report => report.kind === reportKind && report.store === store && report.month === month);
    const reportType = reportKind === 'steam-net' ? 'net sales' : kind;
    draft = { ...parsed, kind: reportKind, store, month, revision: existing?.revision ?? 0 };
    $('replace-notice').hidden = !existing;
    $('replace-notice').textContent = existing ? 'Saving will replace the current ' + stores[store] + ' ' + reportType + ' report for ' + monthLabel(month) + '.' : '';
    $('import-save').textContent = existing ? 'Replace report' : 'Save report';
    if (kind === 'payout') {
      $('preview-body').replaceChildren();
      $('preview-total').textContent = monthLabel(month) + ' payout · ' + formatted('payout', parsed.payout);
    } else {
      const totals = sumMetrics(parsed.products);
      const columns = reportKind === 'steam-net' ? ['netUnits', 'net'] : ['units', 'gross', 'refunds', 'earnings'];
      $('preview-body').replaceChildren(previewProducts(parsed.products, columns));
      $('preview-total').textContent = columns.map(key => metrics[key] + ' ' + formatted(key, totals[key])).join(' · ');
    }
    $('import-preview').hidden = false;
    $('preview-title').tabIndex = -1;
    $('preview-title').focus();
  } catch (error) { status('import-status', error.message, true); }
}

async function save() {
  if (!draft || saving) return;
  try {
    const report = reportWithMapping(draft, product => gameInputs.get(product.key).value);
    saving = true;
    $('import-save').disabled = true;
    $('import-close').disabled = true;
    $('import-form').inert = true;
    status('import-status', 'Saving report…');
    const result = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
    reports = reports.filter(item => item.kind !== report.kind || item.store !== report.store || item.month !== report.month);
    reports.push(result.report);
    reports.sort((a, b) => b.month.localeCompare(a.month) || a.store.localeCompare(b.store));
    populateFilters();
    $('period').value = report.month;
    $('store').value = '';
    $('game').value = '';
    if (report.kind === 'steam-net') $('trend-metric').value = 'net';
    render();
    dialog.close();
    status('notice', result.unchanged ? 'This report was already saved.' : stores[report.store] + ' report saved for ' + monthLabel(report.month) + '.');
  } catch (error) {
    if (error.status === 409) {
      resetReview();
      await load().catch(() => {});
    }
    status('import-status', error.message, true);
  } finally {
    saving = false;
    $('import-save').disabled = false;
    $('import-close').disabled = false;
    $('import-form').inert = false;
  }
}

for (const id of ['period', 'store', 'game', 'trend-metric']) $(id).addEventListener('change', render);
$('import-open').addEventListener('click', () => {
  $('import-form').reset();
  if ($('store').value) $('import-store').value = $('store').value;
  if ($('period').value) $('import-month').value = $('period').value;
  resetReview();
  updateImportHelp();
  dialog.showModal();
});
$('import-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
dialog.addEventListener('close', resetReview);
$('import-form').addEventListener('change', () => { resetReview(); updateImportHelp(); });
$('import-form').addEventListener('submit', review);
$('import-save').addEventListener('click', save);
for (const store of syncKeys) $(store + '-sync-run').addEventListener('click', () => queueSync(store));
$('microsoft-connect').addEventListener('click', connectMicrosoft);
const returned = new URLSearchParams(window.location.search).get('microsoft');
if (returned) {
  status('sync-notice', returned === 'connected'
    ? 'Microsoft authorization saved. The first report is queued.'
    : 'Microsoft authorization did not finish. Try connecting again.', returned !== 'connected');
  window.history.replaceState(null, '', window.location.pathname + '#sync-title');
  $('sync-title').scrollIntoView();
}
load().catch(error => status('notice', error.message, true));
loadSync();
