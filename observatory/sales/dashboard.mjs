import { countMetric, currentSalesMonth, firstSalesDay, firstSalesMonth, games, includesMonth, isSelectableSalesDay, mergeSalesReports, microsoftGiftCounts, moneyScale, nameKey, refundShare, salesInRange, salesTrendPeriods, salesWithEarnings, stores, summarizeReportedMetrics, sumPrepaidSplit, wishlistSum } from './model.mjs';
import { parseReport } from './report.mjs';
import { initReleaseCalendar } from './calendar.mjs';

const $ = id => document.getElementById(id);
const api = '/observatory/sales/api/reports';
const wishlistApi = '/observatory/sales/api/wishlists';
const thresholdApi = '/observatory/sales/api/threshold';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const copies = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const syncDateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthLabel = value => monthFormat.format(new Date(value + '-01T00:00:00Z'));
const formatted = (key, value) => value == null ? '—' : countMetric(key) ? copies.format(value) : money.format(value / moneyScale);
const dashboardMetrics = ['net', 'earnings', 'units', 'prepaid', 'netUnits', 'refunds'];
const trendMeasures = {
  net: { title: 'Sales', description: 'Net sales before storefront fees, in USD.' },
  earnings: { title: 'Earnings', description: 'Imponix’s share after storefront fees, in USD.' },
  units: { title: 'Paid copies', description: 'Paid copies reported by each storefront.' },
  prepaid: { title: 'Prepaid codes', description: 'Codes redeemed on Microsoft, grouped by the price at redemption.' },
};
const trendCountLabels = { units: ['paid copy', 'paid copies'], prepaid: ['prepaid code', 'prepaid codes'] };
const storeKeys = Object.keys(stores);
const syncKeys = [...storeKeys, 'microsoft-insights'];
const dialog = $('import-dialog');

let reports = [];
let giftReport;
let wishlists;
let dateRange = { ...currentSalesMonth(), daily: [] };
let dateRequest = 0;
let draft = null;
let reading = 0;
let saving = false;

function el(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function isPartial(metric) {
  return metric.partial || (metric.reported > 0 && metric.reported < metric.total);
}

function codeLabels(metric) {
  if (!metric?.value) return [];
  // Stored names predate the distinction between purchase and redemption.
  const { paid: positive = 0, free: zero = 0 } = metric.prepaidSplit ?? {};
  const unknown = metric.value - positive - zero;
  const labels = [];
  if (positive) labels.push(copies.format(positive) + ' above $0');
  if (zero) labels.push(copies.format(zero) + ' at $0');
  if (unknown) labels.push(copies.format(unknown) + ' price unknown');
  return labels;
}

function renderCodeSplit(metric, container = el('span', undefined, 'code-split')) {
  container.title = 'Microsoft redemption price. A code bought as a gift can cost $0 to redeem.';
  container.replaceChildren(...codeLabels(metric).map(label => el('span', label)));
  return container;
}

function renderMetric(element, key, metric) {
  const value = (metric?.estimated ? '≈' : '') + formatted(key, metric?.value);
  const partial = metric && isPartial(metric);
  element.textContent = value;
  if (element.matches('.metric output')) element.style.setProperty('--amount-length', value.length + (partial ? 1 : 0));
  if (partial) {
    const coverage = el('sup', '*', 'partial-amount');
    coverage.title = `Reported in ${metric.reported} of ${metric.total} entries`;
    if (metric.partial) coverage.title = key === 'prepaid'
      ? 'Code redemption counts are missing for some dates' : 'Tax or pricing data is missing for some sales';
    coverage.setAttribute('aria-label', `Partial. ${coverage.title}.`);
    element.append(coverage);
  }
  if (key === 'prepaid' && metric?.value && element.matches('td')) element.append(renderCodeSplit(metric));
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
  const game = $('game'), chosenGame = game.value;
  const catalog = knownGames();
  game.replaceChildren(new Option('All games', ''), ...catalog.map(([key, title]) => new Option(title, key)));
  game.value = catalog.some(([key]) => key === chosenGame) ? chosenGame : '';
}

function trendTotal(summaries) {
  const total = { value: null, reported: 0, total: 0, estimated: false, partial: false };
  const available = summaries.filter(Boolean);
  for (const summary of available) {
    if (summary.value != null) total.value = (total.value ?? 0) + summary.value;
    total.reported += summary.reported;
    total.total += summary.total;
    total.estimated ||= Boolean(summary.estimated);
    total.partial ||= Boolean(summary.partial);
  }
  if (available.some(summary => summary.prepaidSplit)) total.prepaidSplit = sumPrepaidSplit(available);
  return total;
}

function trendCountLabel(key, value) {
  return trendCountLabels[key][value === 1 ? 0 : 1];
}

function secondaryTrendCounts(metric, totals) {
  return Object.keys(trendCountLabels).filter(key => key !== metric && totals?.[key]?.value != null
    && (key !== 'prepaid' || totals[key].value > 0));
}

function renderTrendAmounts(metric, totals, tooltip = false) {
  const amounts = el('span', undefined, 'trend-values');
  amounts.append(renderMetric(el('span'), metric, totals?.[metric]));
  if (metric === 'prepaid' && totals?.prepaid?.value) amounts.append(renderCodeSplit(totals.prepaid));
  for (const key of secondaryTrendCounts(metric, totals)) {
    const count = totals[key];
    const countLine = renderMetric(el('span', undefined, 'trend-copies'), key, count);
    countLine.append(' ' + trendCountLabel(key, count.value));
    amounts.append(countLine);
    if (tooltip && key === 'prepaid') amounts.append(renderCodeSplit(count));
  }
  return amounts;
}

function trendValueLabel(key, summary) {
  const isCount = Boolean(trendCountLabels[key]);
  if (summary.value == null) return isCount ? trendCountLabel(key, 0) + ' unavailable' : 'total unavailable';
  const value = formatted(key, summary.value);
  const label = isCount ? `${value} ${trendCountLabel(key, summary.value)}`
    : `${summary.estimated ? 'estimated ' : ''}total ${value}`;
  return label + (isPartial(summary) ? ', partial' : '');
}

function renderTrend(sales, selectedStore, range, grouping) {
  const trend = $('trend');
  const metric = $('trend-metric').value;
  const { byDay, periods } = salesTrendPeriods(sales, range, grouping);
  const measure = trendMeasures[metric];
  $('trend-title').textContent = `${measure.title} by ${byDay ? 'day' : 'month'}`;
  $('trend-description').textContent = measure.description;
  const periodFor = report => byDay ? report.day : report.month;
  const activeStores = selectedStore ? [selectedStore] : storeKeys;
  for (const item of $('trend-legend').children) item.hidden = !activeStores.includes(item.dataset.store);
  if (!periods.length) {
    trend.replaceChildren(el('p', byDay ? 'No daily sales reports for this selection.' : 'No sales reports for this selection.', 'empty'));
    return;
  }
  const groups = new Map();
  for (const report of sales) {
    const key = periodFor(report) + report.store;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(...report.rows.map(row => ({ ...row, store: report.store })));
  }
  const values = new Map([...groups].map(([key, rows]) => [key, summarizeReportedMetrics(rows)]));
  const points = periods.map(period => {
    const storefronts = activeStores.map(store => {
      const totals = values.get(period + store);
      return { store, summary: totals?.[metric], totals };
    });
    const positive = storefronts.reduce((sum, { summary }) => sum + Math.max(0, summary?.value ?? 0), 0);
    const negative = storefronts.reduce((sum, { summary }) => sum - Math.min(0, summary?.value ?? 0), 0);
    return { period, storefronts, positive, negative };
  });
  const negativeMax = Math.max(...points.map(point => point.negative));
  const positiveMax = Math.max(...points.map(point => point.positive));
  const scale = Math.max(1, negativeMax + positiveMax);
  const percentage = value => (value / scale * 100) + '%';
  trend.replaceChildren(...points.map(({ period, storefronts, negative }) => {
    const row = el('div', undefined, 'trend-row');
    const date = el('time', byDay ? dayFormat.format(new Date(period + 'T00:00:00Z')) : monthLabel(period));
    date.dateTime = period;
    const track = el('span', undefined, 'bar-track');
    track.setAttribute('aria-hidden', 'true');
    if (negativeMax && positiveMax) {
      track.classList.add('diverging');
      track.style.setProperty('--zero', percentage(negativeMax));
    }
    const fills = storefronts.filter(({ summary }) => summary?.value < 0)
      .concat(storefronts.filter(({ summary }) => summary?.value > 0));
    let offset = negativeMax - negative;
    for (const { store, summary } of fills) {
      const fill = el('span', undefined, 'bar-fill ' + store);
      fill.classList.toggle('negative', summary.value < 0);
      fill.style.insetInlineStart = percentage(offset);
      fill.style.width = percentage(Math.abs(summary.value));
      offset += Math.abs(summary.value);
      track.append(fill);
    }

    const totals = Object.fromEntries([...new Set([metric, 'units', 'prepaid'])].map(key =>
      [key, trendTotal(storefronts.map(({ totals }) => totals?.[key]))]));
    const amount = renderTrendAmounts(metric, totals);
    amount.classList.add('trend-total');
    const button = el('button', undefined, 'trend-bar');
    button.type = 'button';
    const labels = [metric, ...secondaryTrendCounts(metric, totals)].map(key => trendValueLabel(key, totals[key]));
    const label = [...labels, ...codeLabels(totals.prepaid)].join(', ');
    button.setAttribute('aria-label', `${date.textContent}, ${label}`);
    button.append(date, track, amount);

    const detail = el('div', undefined, 'trend-tooltip');
    detail.id = 'trend-tooltip-' + period;
    detail.setAttribute('role', 'tooltip');
    button.setAttribute('aria-describedby', detail.id);
    for (const { store, totals } of storefronts) {
      const line = el('div', undefined, 'trend-tooltip-line ' + store);
      line.append(el('span', stores[store], 'trend-tooltip-store'), renderTrendAmounts(metric, totals, true));
      detail.append(line);
    }
    row.addEventListener('pointerleave', () => row.removeAttribute('data-dismissed'));
    button.addEventListener('blur', () => row.removeAttribute('data-dismissed'));
    row.append(button, detail);
    return row;
  }));
}

function filterSales(sales, store, game) {
  const filtered = sales.filter(report => !store || report.store === store)
    .map(report => ({ ...report, rows: report.rows.filter(row => !game || nameKey(row.game) === game) }))
    .filter(report => report.rows.length);
  return salesWithEarnings(filtered);
}

function renderBreakdown(rows, { game, store, through }) {
  const breakdown = $('breakdown');
  const selected = games.find(entry => nameKey(entry.name) === game);
  const heading = $('breakdown-title');
  heading.textContent = game ? $('game').selectedOptions[0].textContent : 'Sales by game';
  $('breakdown-label').textContent = game ? 'Storefront' : 'Game';
  const description = heading.nextElementSibling;
  description.textContent = game ? 'Sales by storefront for the selected game.' : 'Select a game to see its storefront breakdown.';
  if (selected?.freeToPlay && (!store || store === 'steam')) {
    const link = el('a', 'View Steamworks activity', 'game-link');
    link.href = `https://partner.steampowered.com/app/details/${selected.steam[0]}/`;
    link.target = '_blank';
    link.rel = 'noreferrer';
    description.replaceChildren('Free-to-play activity requires a separate Steamworks report. ', link);
  }
  const groups = new Map();
  for (const entry of game ? (selected ? [selected] : []) : games) {
    const key = nameKey(entry.name);
    for (const release of entry.releases) {
      if (release.planned || release.day > through || (store && release.store !== store)) continue;
      groups.set(game ? release.store : key, { title: game ? stores[release.store] : entry.name, rows: [], freeToPlay: entry.freeToPlay });
    }
  }
  for (const row of rows) {
    const key = game ? row.store : nameKey(row.game);
    if (!groups.has(key)) groups.set(key, { title: game ? stores[row.store] : row.game, rows: [] });
    groups.get(key).rows.push(row);
  }
  if (!groups.size) {
    emptyTable(breakdown, 1 + dashboardMetrics.length, 'No sales reports for this selection.');
    return;
  }
  const totals = [...groups].map(([key, group]) => ({ key, ...group, metrics: summarizeReportedMetrics(group.rows) }));
  const salesValue = ({ metrics }) => metrics.net.value ?? metrics.earnings.value ?? -Infinity;
  totals.sort((a, b) => salesValue(b) - salesValue(a) || a.title.localeCompare(b.title));
  breakdown.replaceChildren(...totals.map(row => {
    const tr = el('tr'), label = el('th');
    label.scope = 'row';
    if (game) label.textContent = row.title;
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
    if (row.freeToPlay || !row.rows.length) {
      label.append(el('small', row.freeToPlay ? 'Free to play' : 'No sales data for this period', 'breakdown-status'));
    }
    const gifts = microsoftGiftCounts(row.rows, giftReport?.days, dateRange);
    tr.append(label, ...dashboardMetrics.map(key => {
      const cell = renderMetric(el('td'), key, row.metrics[key]);
      if (gifts[key]) {
        const detail = el('span', undefined, 'code-split');
        detail.append(el('span', copies.format(gifts[key]) + (gifts[key] === 1 ? ' marked as a gift' : ' marked as gifts')));
        detail.title = 'Microsoft flagged these transactions as gifts. They are already included in the count.';
        cell.append(detail);
      }
      return cell;
    }));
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

function wishlistCell(metric, balance) {
  const cell = el('td', '—', balance ? undefined : 'wish-start');
  if (metric?.count == null) {
    if (metric?.pending || metric?.totalDays) {
      cell.classList.add('wish-pending');
      cell.textContent = metric.totalDays ? `${Math.floor(100 * metric.checked / metric.totalDays)}% loaded` : 'Syncing…';
      if (metric.totalDays) cell.title = `${metric.checked} of ${metric.totalDays} days checked`;
    }
    return cell;
  }
  cell.textContent = (balance ? '≈' : '') + copies.format(metric.count);
  if (metric.partial) {
    const marker = el('sup', '*', 'partial-amount');
    marker.title = metric.days != null ? `Figures available for ${metric.days} of 30 days` : 'Some dates or games are missing';
    marker.setAttribute('aria-label', marker.title);
    cell.append(marker);
  }
  return cell;
}

function renderWishlistTable(rows, storefronts) {
  const columns = storefronts.map(store => ({ label: stores[store], keys: [store] }));
  if (storefronts.length > 1) columns.push({ label: 'Combined', keys: storefronts });
  const groups = el('tr'), measures = el('tr'), gameHeading = el('th', 'Game');
  gameHeading.rowSpan = 2;
  gameHeading.scope = 'col';
  groups.append(gameHeading);
  for (const { label } of columns) {
    const heading = el('th', label);
    heading.scope = 'colgroup';
    heading.colSpan = 2;
    groups.append(heading);
    const adds = el('th', 'Added (30d)', 'wish-start'), balance = el('th', 'Balance');
    adds.scope = balance.scope = 'col';
    measures.append(adds, balance);
  }
  $('wishlist-head').replaceChildren(groups, measures);
  const breakdown = $('wishlist-breakdown'), footer = $('wishlist-total');
  footer.replaceChildren();
  if (!rows.length) return emptyTable(breakdown, columns.length * 2 + 1, 'Wishlist data is unavailable for this selection.');

  function makeRow(title, games) {
    const row = el('tr'), name = el('th', title);
    name.scope = 'row';
    row.append(name);
    for (const { keys } of columns) {
      const entries = games.flatMap(game => keys.filter(store => game[store]?.length).map(store => {
        const data = wishlists.stores[store];
        const balance = data.balances?.[game.name];
        return { added: data.games[game.name], balance: { ...balance,
          pending: balance?.count == null && pending(data.balanceState) } };
      }));
      for (const measure of ['added', 'balance']) {
        const values = entries.map(entry => entry[measure]);
        const value = values.length === 1 ? values[0] : wishlistSum(values);
        const cell = wishlistCell(value, measure === 'balance');
        if (keys.length > 1 && measure === 'balance' && value?.count != null) cell.classList.add('wish-combined');
        row.append(cell);
      }
    }
    return row;
  }
  breakdown.replaceChildren(...rows.map(game => makeRow(game.name, [game])));
  if (rows.length > 1) footer.append(makeRow('Total', rows));
}

function renderWishlists() {
  if (!wishlists) return;
  const selectedStore = $('store').value;
  const selectedGame = $('game').value;
  const storefronts = selectedStore ? [selectedStore] : storeKeys;
  const start = dayFormat.format(new Date(wishlists.from));
  const end = dayFormat.format(new Date(wishlists.through));
  $('wishlists-period').textContent = `Additions from ${start} to ${end} (UTC) and estimated outstanding wishlists through ${end}. * indicates incomplete coverage.`;
  const rows = games.filter(game => (!selectedGame || nameKey(game.name) === selectedGame)
    && storefronts.some(store => game[store]?.length));
  const steam = wishlists.stores.steam;
  const canResume = steam.state === 'provider' && Object.values(steam.balances ?? {}).some(entry => entry?.checked < entry?.totalDays)
    && Date.now() - Date.parse(steam.lastSuccess) >= 5 * 60_000;
  $('wishlist-history').hidden = !storefronts.includes('steam') || (steam.state !== 'running' && !canResume);
  $('wishlist-history').textContent = canResume ? 'Resume Steam history' : 'Load Steam history faster';
  renderWishlistTable(rows, storefronts);
  const notes = [];
  if (storefronts.includes('steam')) notes.push('Steam balance uses reported additions since tracking began, minus deletions, purchases and gifts.');
  if (storefronts.includes('microsoft')) {
    const range = wishlists.stores.microsoft.balanceRange?.replace('LAST_', '').replaceAll('_', ' ').toLowerCase();
    notes.push(`Microsoft counts distinct owners without a matched purchase${range ? ' in the last ' + range : ''}. Removals may be missing.`);
  }
  if (storefronts.length > 1) notes.push('Combined totals count each store separately.');
  $('wishlist-basis').textContent = notes.join(' ');
  $('wishlist-sources').replaceChildren(...storefronts.map(store => {
    const source = el('section', undefined, 'source');
    const { state, lastSuccess, balanceState, balanceThrough } = wishlists.stores[store];
    const message = wishlistMessages[state] ?? 'Wishlist sync is unavailable.';
    source.append(el('h3', stores[store]), el('p', lastSuccess
      ? `${message} Last synced ${syncDateFormat.format(new Date(lastSuccess))}.` : message));
    if (store === 'microsoft' && balanceState !== 'ready') {
      source.append(el('p', pending(balanceState) ? 'Refreshing balances…' : 'Microsoft wishlist balances are unavailable.'));
    }
    if (balanceThrough && balanceThrough < wishlists.through) source.append(el('p', 'Balances last updated through ' + balanceThrough + '.'));
    return source;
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
    let label = count ? count + ' sales month' + (count === 1 ? '' : 's') : 'No synced sales reports';
    if (selectedMonth) label = month ? 'Sales synced for ' + monthLabel(selectedMonth) : 'No synced sales for ' + monthLabel(selectedMonth);
    source.append(el('h3', stores[store]), el('p', label + ' · ' + payouts.length + ' payout report' + (payouts.length === 1 ? '' : 's')));
    if (recent) source.append(el('p', 'Last saved ' + dateFormat.format(new Date(recent))));
    return source;
  }));
}

function render() {
  const store = $('store').value, game = $('game').value;
  const { from, to, daily } = dateRange;
  const startMonth = from.slice(0, 7), endMonth = to.slice(0, 7);
  const matching = reports.filter(report => report.month >= startMonth && report.month <= endMonth
    && (!store || report.store === store));
  const monthly = mergeSalesReports(matching);
  const selected = salesInRange(monthly, daily, from, to);
  const sales = filterSales(selected, store, game);
  const rows = sales.flatMap(report => report.rows.map(row => ({ ...row, store: report.store })));
  const totals = summarizeReportedMetrics(rows);
  for (const key of dashboardMetrics) renderMetric($(key), key, totals[key]);
  $('prepaid-detail').hidden = $('code-note').hidden = !totals.prepaid.value;
  renderCodeSplit(totals.prepaid, $('prepaid-split'));
  const shareLine = $('refund-share');
  if (shareLine) {
    const share = refundShare(rows);
    shareLine.hidden = !share;
    if (share) {
      const scope = share.partial ? 'of covered gross sales' : 'of gross sales';
      shareLine.replaceChildren(el('strong', percent.format(share.value)), ' ' + scope);
      shareLine.title = `${formatted('refunds', share.refunds)} in refunds and chargebacks divided by ${formatted('gross', share.gross)} in gross sales from entries with both figures.`;
    }
  }
  const coverage = '≈ includes estimates. * indicates incomplete coverage. A dash means no figure is available.';
  const usedLaunchStatement = from === firstSalesDay && sales.some(report => !report.day && report.month === firstSalesMonth);
  const rangeCoverage = usedLaunchStatement
    ? `${monthLabel(firstSalesMonth)} uses the full launch-month totals. Other partial months use daily figures.`
    : 'Date ranges use daily figures for partial months.';
  status('notice', rows.length ? rangeCoverage + ' ' + coverage : 'No sales reports match the selected dates and filters.');
  const grouping = $('trend-group').value;
  renderTrend(grouping === 'day' ? filterSales(daily, store, game) : sales, store, dateRange, grouping);
  renderBreakdown(rows, { game, store, through: to });
  renderWishlists();
  renderPayouts(matching.filter(report => report.kind === 'payout' && includesMonth(report.month, from, to)));
  renderSources(startMonth === endMonth ? startMonth : '');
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

function requestDaily(from, to) {
  return request(undefined, api + '?' + new URLSearchParams({ from, to }));
}

const cadFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cad = cents => cents == null ? '—' : (cents < 0 ? '−' : '') + 'C$' + cadFormat.format(Math.abs(cents) / 100);
const thresholdDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const dayLabel = day => thresholdDate.format(new Date(day));
const quarterLabel = day => 'Q' + Math.ceil(Number(day.slice(5, 7)) / 3) + ' ' + day.slice(0, 4);
const thresholdBands = {
  unknown: 'Awaiting data', normal: 'Below C$25,000', watch: 'C$25,000 warning', near: 'C$28,000 warning',
  at: 'At C$30,000', over: 'Over C$30,000',
};

function thresholdMeter(label, data, limit) {
  const { total, level, from, to, partial } = data;
  const card = el('div', undefined, 'threshold-meter');
  card.dataset.level = level;
  const title = el('h3', label);
  const amount = el('strong', cad(total) + (partial ? '*' : ''));
  const dates = el('span', dayLabel(from) + ' – ' + dayLabel(to));
  const bar = el('div', undefined, 'threshold-bar');
  const fill = el('div');
  fill.style.width = Math.max(0, Math.min(100, total / limit * 100)) + '%';
  bar.append(fill);
  const gap = total == null ? (partial ? 'Incomplete data' : 'No reported earnings') : total === limit ? 'At the limit' :
    cad(Math.abs(limit - total)) + (total > limit ? ' above limit' : ' to limit');
  card.append(title, amount, dates, bar, el('span', gap));
  return card;
}

function renderThreshold({ sales, due, limit, latest, rate, cached, stale, monthlyRate, today }) {
  const periods = [['Four quarters to date', 'running'], ['This quarter', 'current'], ['Last four completed', 'completed']];
  const windows = data => periods.map(([label, key]) => [label, key === 'current' ? data.quarters.at(-1) : data[key]]);
  const estimates = [sales, due].flatMap((data, i) => windows(data).map(([label, entry]) =>
    ({ ...entry, label: label + (i ? ' by estimated due date' : ' by sale date') })));
  const highest = estimates.filter(item => item.total != null).sort((a, b) => b.total - a.total)[0];
  const messages = [];
  const crossing = due.crossing || sales.crossing;
  if (crossing) {
    messages.push((due.crossing ? 'Estimated due dates' : 'Sale dates') + ' indicate a possible ' +
      (crossing.kind === 'single' ? 'single-quarter crossing on ' : 'four-quarter crossing at ') +
      dayLabel(crossing.day) + '. Verify royalty dates and registration timing now.');
  } else if (highest && highest.level !== 'normal') {
    const action = {
      watch: 'Review other taxable revenue.', near: 'Prepare registration details.',
      at: 'Exactly at the limit. Check the next royalty.',
      over: 'Check registration timing. The four-quarter test uses completed quarters.',
    };
    messages.push(highest.label + ' reached ' + cad(highest.total) + '. ' + action[highest.level]);
  }
  const partial = estimates.some(item => item.partial);
  if (partial) messages.push('* Some earnings or exchange rates are missing. Totals are incomplete.');
  if (stale.length) messages.push('Sync needs review for ' + stale.map(key => stores[key]).join(' and ') + '.');
  if (cached || Date.parse(today) - Date.parse(latest) > 7 * 86400000) {
    messages.push('Using saved rates through ' + dayLabel(latest) + '.');
  }
  const level = crossing ? 'over' : highest?.level ?? 'unknown';
  $('threshold').dataset.level = level;
  $('threshold-badge').hidden = false;
  $('threshold-badge').textContent = messages.length && ['normal', 'unknown'].includes(level)
    ? 'Check coverage' : thresholdBands[level];
  $('threshold-notice').textContent = messages.join(' ');
  $('threshold-meters').replaceChildren(...windows(sales).map(([label, data]) => thresholdMeter(label, data, limit)));
  $('threshold-method').textContent = 'The first bar combines this quarter with the previous three for early warning. The last column moves royalties to estimated payment deadlines, 30 days after month-end for Steam and 45 for Microsoft. Earlier payments and minimum payout holds can change the dates.';
  const breakdown = sales.quarters.map((q, i) => [quarterLabel(q.from), q, due.quarters[i]]);
  breakdown.push(['Last four completed', sales.completed, due.completed], ['Four quarters to date', sales.running, due.running]);
  $('threshold-rows').replaceChildren(...breakdown.map(([label, sale, payment]) => {
    const row = el('tr');
    const name = el('th', label);
    name.scope = 'row';
    row.append(name, el('td', cad(sale.steam)), el('td', cad(sale.microsoft)));
    for (const amount of [sale, payment]) {
      const cell = el('td', cad(amount.total) + (amount.partial ? '*' : ''));
      cell.dataset.level = amount.level;
      row.append(cell);
    }
    return row;
  }));
  $('threshold-fx').textContent = 'Each USD amount uses the Bank of Canada rate on or before its date. Latest rate on ' +
    dayLabel(latest) + ' · US$1 = C$' + rate.toFixed(4) + '.' +
    (monthlyRate ? ' Monthly earnings without matching daily amounts use month-end or today for the open month.' : '');
  $('threshold-body').hidden = false;
}

let thresholdRequest = 0;
let nextThresholdCheck = 0;
async function loadThreshold() {
  const id = ++thresholdRequest;
  nextThresholdCheck = Date.now() + 3_600_000;
  $('threshold-retry').hidden = true;
  try {
    const result = await request(undefined, thresholdApi);
    if (id !== thresholdRequest) return;
    if (!result.empty) return renderThreshold(result);
    $('threshold-notice').textContent = 'Waiting for synced Steam or Microsoft sales.';
  } catch (error) {
    if (id !== thresholdRequest) return;
    $('threshold-notice').textContent = error.message;
    $('threshold-retry').hidden = false;
    nextThresholdCheck = Date.now() + 300_000;
  }
  $('threshold-body').hidden = $('threshold-badge').hidden = true;
}

async function load() {
  const range = dateRange;
  const requestId = dateRequest;
  const [result, dated] = await Promise.all([request(), requestDaily(range.from, range.to)]);
  reports = result.reports.filter(report => !['sales', 'steam-net'].includes(report.kind));
  if (range === dateRange && requestId === dateRequest) dateRange = { ...range, daily: dated.daily };
  populateFilters();
  render();
  void loadThreshold();
  $('import-open').disabled = false;
}

async function applyDates(event) {
  event.preventDefault();
  const from = $('date-from').value, to = $('date-to').value;
  if (!isSelectableSalesDay(from) || !isSelectableSalesDay(to) || from > to) {
    status('notice', 'Choose a start date on or before the end date.', true);
    return;
  }
  const requestId = ++dateRequest;
  $('date-apply').disabled = true;
  status('notice', 'Loading daily sales…');
  try {
    const { daily } = await requestDaily(from, to);
    if (requestId !== dateRequest) return;
    dateRange = { from, to, daily };
    populateFilters();
    render();
  } catch (error) {
    if (requestId === dateRequest) status('notice', error.message, true);
  } finally {
    if (requestId === dateRequest) $('date-apply').disabled = false;
  }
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
  'rate-limit': 'Steam requested a pause. Scheduled sync will retry automatically.',
};
const wishlistMessages = {
  ...syncMessages,
  queued: 'Waiting for the first wishlist sync.',
  running: 'Wishlist sync is in progress.',
  ready: 'Wishlist sync is active.',
  'not-configured': 'Connect this storefront to sync wishlists.',
  dataset: 'Wishlist reports are unavailable to the Microsoft connection.',
};
let syncTimer;
let syncRequest = 0;
const lastSyncSuccess = new Map();
const pending = state => ['queued', 'running', 'export-expired'].includes(state);

async function continueWishlistHistory() {
  const button = $('wishlist-history');
  button.disabled = true;
  status('wishlist-history-notice', 'Loading Steam history while this tab is open. Scheduled sync will continue if you close it.');
  try {
    let running = true;
    while (running) {
      const { state } = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store: 'steam-wishlist', continueHistory: true }) }, syncApi);
      running = state === 'running';
      if (running) await new Promise(resolve => setTimeout(resolve, 15500));
    }
    status('wishlist-history-notice');
  } catch {
    status('wishlist-history-notice', 'Faster loading paused. Scheduled sync will continue automatically.');
  } finally {
    button.disabled = false;
    await loadSync();
  }
}

async function loadSync() {
  clearTimeout(syncTimer);
  const requestId = ++syncRequest;
  let delay = 5 * 60_000;
  try {
    const [connections, wishlistResult] = await Promise.all([
      request(undefined, syncApi),
      request(undefined, wishlistApi).catch(() => null),
    ]);
    if (requestId !== syncRequest) return;
    const gifts = connections['microsoft-insights']?.gifts;
    if (pending(gifts?.state)) delay = 30_000;
    if (gifts?.lastSuccess !== giftReport?.lastSuccess) {
      giftReport = gifts;
      if (reports.length) render();
    }
    if (wishlistResult) {
      wishlists = wishlistResult;
      renderWishlists();
      if (Object.values(wishlists.stores).some(({ state, balanceState }) => pending(state) || pending(balanceState))) delay = 30_000;
    } else if (!wishlists) {
      emptyTable($('wishlist-breakdown'), 3, 'Wishlist figures could not be loaded.');
    }
    for (const [store, { state, lastSuccess }] of Object.entries(connections)) {
      let message = syncMessages[state];
      if (state === 'not-configured') message = store === 'steam'
        ? 'Add the Steam Financial API secret in Cloudflare to connect.'
        : 'Add the Microsoft Entra application settings in Cloudflare to connect.';
      if (state === 'authorization') message = 'Sign in to Microsoft with a Partner Center Financial contributor account.';
      if (store === 'microsoft-insights' && state === 'empty') message = 'Connected. Microsoft returned no paid game sales in the latest check.';
      if (lastSuccess) message += ' Last successful check ' + syncDateFormat.format(new Date(lastSuccess)) + '.';
      $(store + '-sync-status').textContent = message;
      $(store + '-sync-run').hidden = ['authorization', 'not-configured'].includes(state);
      $(store + '-sync-run').disabled = pending(state);
    }
    $('microsoft-connect').hidden = !['authorization', 'permission'].includes(connections.microsoft.state);
    if (Object.values(connections).some(connection => pending(connection.state))) {
      delay = 30_000;
    }
    if (Object.entries(connections).some(([store, { lastSuccess }]) =>
      lastSyncSuccess.has(store) && lastSyncSuccess.get(store) !== lastSuccess)) {
      await load();
      if (requestId !== syncRequest) return;
    } else if (nextThresholdCheck && Date.now() >= nextThresholdCheck) {
      void loadThreshold();
    }
    for (const [store, { lastSuccess }] of Object.entries(connections)) lastSyncSuccess.set(store, lastSuccess);
  } catch (error) {
    if (requestId === syncRequest) status('sync-notice', error.message, true);
  } finally {
    if (requestId === syncRequest) syncTimer = setTimeout(loadSync, delay);
  }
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
  $('import-preview').hidden = true;
  status('import-status');
}

function updateImportHelp() {
  const microsoft = $('import-store').value === 'microsoft';
  $('store-reports').href = microsoft
    ? 'https://partner.microsoft.com/dashboard/v2/earnings/earnings'
    : 'https://partner.steampowered.com/';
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
  const kind = 'payout', store = $('import-store').value, month = $('import-month').value;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (id !== reading) return;
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    const parsed = parseReport(source, store, month, kind);
    const existing = reports.find(report => report.kind === kind && report.store === store && report.month === month);
    draft = { ...parsed, kind, store, month, revision: existing?.revision ?? 0 };
    $('replace-notice').hidden = !existing;
    $('replace-notice').textContent = existing ? 'Saving will replace the current ' + stores[store] + ' payout for ' + monthLabel(month) + '.' : '';
    $('import-save').textContent = existing ? 'Replace report' : 'Save report';
    $('preview-total').textContent = monthLabel(month) + ' payout · ' + formatted('payout', parsed.payout);
    $('import-preview').hidden = false;
    $('preview-title').tabIndex = -1;
    $('preview-title').focus();
  } catch (error) { status('import-status', error.message, true); }
}

async function save() {
  if (!draft || saving) return;
  try {
    const report = draft;
    saving = true;
    $('import-save').disabled = true;
    $('import-close').disabled = true;
    $('import-form').inert = true;
    status('import-status', 'Saving report…');
    const result = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
    reports = reports.filter(item => item.kind !== report.kind || item.store !== report.store || item.month !== report.month);
    reports.push(result.report);
    reports.sort((a, b) => b.month.localeCompare(a.month) || a.store.localeCompare(b.store));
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

for (const id of ['store', 'game', 'trend-metric', 'trend-group']) $(id).addEventListener('change', render);
document.addEventListener('click', event => {
  const row = event.target.closest('.trend-bar')?.parentElement;
  const open = $('trend').querySelector('[data-open]');
  open?.removeAttribute('data-open');
  if (!row) return;
  row.toggleAttribute('data-open', row !== open);
  row.toggleAttribute('data-dismissed', row === open);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  for (const row of $('trend').querySelectorAll('.trend-row:is(:hover, :focus-within, [data-open])')) {
    row.removeAttribute('data-open');
    row.setAttribute('data-dismissed', '');
  }
});
$('date-range').addEventListener('submit', applyDates);
$('threshold-retry').addEventListener('click', loadThreshold);
$('date-from').min = $('date-to').min = firstSalesDay;
$('date-from').value = dateRange.from;
$('date-to').value = dateRange.to;
initReleaseCalendar();
$('import-open').addEventListener('click', () => {
  $('import-form').reset();
  if ($('store').value) $('import-store').value = $('store').value;
  $('import-month').value = dateRange.to.slice(0, 7);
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
$('wishlist-history').addEventListener('click', continueWishlistHistory);
$('microsoft-connect').addEventListener('click', connectMicrosoft);
const returned = new URLSearchParams(window.location.search).get('microsoft');
if (returned) {
  status('sync-notice', returned === 'connected'
    ? 'Microsoft authorization saved. The first report is queued.'
    : 'Microsoft authorization did not finish. Try connecting again.', returned !== 'connected');
  window.history.replaceState(null, '', window.location.pathname + '#sync-title');
  $('sync-title').scrollIntoView();
}
load().catch(error => {
  status('notice', error.message, true);
  void loadThreshold();
});
loadSync();
