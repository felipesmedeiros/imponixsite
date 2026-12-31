import { groupByGame, isMonth, isSalesDay, matchingGame, moneyScale, nameKey, sumMetrics, validateReport } from './model.mjs';

const normalize = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function csvRows(input) {
  const source = input.replace(/^\uFEFF/, '').replace(/^(?:[ ]*\r?\n)+/, '');
  const header = source.split(/[\r\n]/, 1)[0];
  const separator = header.includes('\t') ? '\t' : ',';
  const rows = [];
  let fields = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else field += char;
    } else if (char === separator || ['\r', '\n'].includes(char)) {
      fields.push(field.trim());
      field = '';
      closed = false;
      if (char !== separator) {
        if (char === '\r' && source[i + 1] === '\n') i++;
        rows.push(fields);
        fields = [];
      }
    } else if (char === '"' && !closed && !field.trim()) {
      field = '';
      quoted = true;
    } else {
      if (char === '"' || (closed && char.trim())) throw new Error('The file contains an incorrectly quoted field.');
      field += char;
    }
  }
  if (quoted) throw new Error('The file contains an unclosed quote.');
  rows.push([...fields, field.trim()]);
  return rows.filter(row => row.some(Boolean));
}

function columnsFrom(input, { allowEmpty = false } = {}) {
  const [row = [], ...data] = csvRows(input);
  const columns = row.map(normalize);
  const meaningful = columns.filter(Boolean);
  if (new Set(meaningful).size !== meaningful.length) throw new Error('The file contains repeated column names.');
  if (!allowEmpty && !data.length) throw new Error('The file contains no report rows.');
  const find = (...names) => names.map(normalize).find(name => columns.includes(name));
  return {
    find,
    data: data.map((row, index) => {
      if (row.length !== columns.length) throw new Error('CSV row ' + (index + 2) + ' has the wrong number of columns.');
      return Object.fromEntries(columns.map((name, i) => [name, row[i]]));
    }),
  };
}

function microsoftDay(value) {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|\s)/.exec(value);
  const date = us
    ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
    : value.slice(0, 10);
  if (!isSalesDay(date)) throw new Error('Invalid Microsoft report date.');
  return date;
}

export function microsoftWishlistDays(text, productIds, from, through) {
  const { find, data } = columnsFrom(text, { allowEmpty: true });
  if (!['ProductId', 'HashedOwner', 'AddedDate'].every(field => find(field))) {
    throw new Error('Unrecognized Microsoft Wishlist report.');
  }
  const known = new Set(productIds);
  const days = {};
  const seen = new Set();
  for (const { productid, hashedowner, addeddate } of data) {
    const id = productid.toUpperCase();
    if (!known.has(id)) continue;
    const date = microsoftDay(addeddate);
    if (!hashedowner) throw new Error('Incomplete Microsoft Wishlist row.');
    const counts = days[id] ??= {};
    if (date < from || date > through) continue;
    // A license can appear under several markets, clients, SKUs or transactions.
    const key = JSON.stringify([id, date, hashedowner]);
    if (seen.has(key)) continue;
    seen.add(key);
    counts[date] = (counts[date] ?? 0) + 1;
  }
  return days;
}

export function microsoftWishlistBalances(text, productIds, through) {
  const { find, data } = columnsFrom(text, { allowEmpty: true });
  if (!['ProductId', 'HashedOwner', 'AddedDate', 'PurchasedDate'].every(field => find(field))) {
    throw new Error('Missing Microsoft Wishlist purchase information.');
  }
  const removed = find('RemovedDate', 'DeletedDate');
  const owners = new Map();
  for (const row of data) {
    const id = row.productid.toUpperCase();
    if (!productIds.includes(id)) continue;
    const added = microsoftDay(row.addeddate);
    if (added > through) continue;
    if (!row.hashedowner) throw new Error('Missing Microsoft Wishlist owner.');
    if (!owners.has(id)) owners.set(id, new Map());
    const product = owners.get(id);
    const activity = product.get(row.hashedowner) ?? { added, ended: '' };
    if (added > activity.added) activity.added = added;
    for (const raw of [row.purchaseddate, row[removed]]) {
      if (!raw || /^(?:null|n\/a|0001-01-01.*)$/i.test(raw)) continue;
      const date = microsoftDay(raw);
      if (date <= through && date > activity.ended) activity.ended = date;
    }
    product.set(row.hashedowner, activity);
  }
  // Deduplicate across SKUs and markets in memory. Persist only product counts.
  return Object.fromEntries([...owners].map(([id, product]) =>
    [id, [...product.values()].filter(({ added, ended }) => added > ended).length]));
}

function number(value, label, integer = false, { extendedPrecision = false } = {}) {
  if (value == null || value === '') return null;
  const clean = value.replace(/(^[-+]?)(?:US\$|\$)/i, '$1')
    .replace(/^\(([^()]+)\)$/, '-$1')
    .replace(/(^[-+]?)(?:US\$|\$)/i, '$1');
  const pattern = integer ? /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/ : /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
  if (!extendedPrecision && /\.\d{5}/.test(clean)) throw new Error('Invalid number in ' + label + '.');
  if (!pattern.test(clean)) throw new Error('Invalid number in ' + label + '.');
  const result = Math.round(Number(clean.replaceAll(',', '')) * (integer ? 1 : moneyScale));
  if (!Number.isSafeInteger(result) || Math.abs(result) > (integer ? 1e9 : 1e12)) throw new Error('Number is too large in ' + label + '.');
  return result === 0 ? 0 : result;
}

function dateMonth(raw) {
  const iso = /^(\d{4})[-/](\d{1,2})(?:$|[-/])/.exec(raw);
  const us = /^(\d{1,2})\/\d{1,2}\/(\d{4})(?:$|\s)/.exec(raw);
  const month = iso ? iso[1] + '-' + iso[2].padStart(2, '0') : us && us[2] + '-' + us[1].padStart(2, '0');
  if (!isMonth(month)) throw new Error('Use ISO dates or U.S. month/day/year dates in the report.');
  return month;
}

function checkMonth(raw, month) {
  if (raw && dateMonth(raw) !== month) throw new Error('A row has a date outside ' + month + '. Export one full month at a time.');
}

function safeName(name) {
  return name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function product(store, id, name, amounts) {
  name = safeName(name || id);
  if (!nameKey(name)) throw new Error('Every sales row needs a game title or product ID.');
  const key = id || nameKey(name);
  return { key, name, game: matchingGame(store, id, name) || name, ...amounts };
}

function summarizeProducts(products) {
  const groups = new Map();
  for (const product of products) {
    if (!groups.has(product.key)) groups.set(product.key, []);
    groups.get(product.key).push(product);
  }
  return [...groups.values()].map(rows => ({
    key: rows[0].key, name: rows[0].name, game: rows[0].game, ...sumMetrics(rows),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

function monthlyProducts(columns, store, month) {
  const { find, data } = columns;
  const id = find('primary_appid', 'appid', 'product_id');
  const name = find('product_name', 'app_name', 'game');
  const date = find('report_month', 'month', 'date');
  const fields = {
    units: find('paid_units', 'gross_units_sold'),
    gross: find('gross_sales_usd', 'gross_steam_sales_usd'),
    refunds: find('refunds_usd', 'gross_returns_usd', 'gross_steam_returns_usd'),
    earnings: find('publisher_earnings_usd', 'revenue_share_usd'),
  };
  if ((!id && !name) || !Object.values(fields).some(Boolean)) {
    throw new Error('The file does not match the monthly sales template. Use the template to copy in figures from the storefront report.');
  }
  return data.flatMap(row => {
    checkMonth(row[date], month);
    if (normalize(row.packagesaletype || '') === 'retail') return [];
    const amounts = Object.fromEntries(Object.entries(fields).map(([key, column]) => [key, number(row[column], column, key === 'units')]));
    if (amounts.refunds !== null) amounts.refunds = Math.abs(amounts.refunds);
    if (fields.units === 'grossunitssold') {
      if (amounts.gross === null) amounts.units = null;
      if (amounts.gross === 0 || normalize(row.lineitemtype || '') === 'microtxn') amounts.units = 0;
    }
    return [product(store, row[id], row[name], amounts)];
  });
}

const transactionColumns = ['productId', 'productName', 'productType', 'transactionDate',
  'transactionId', 'transactionType', 'transactionAmountUSD', 'quantity'];

function microsoftNetReceipts(row, usdAmount) {
  // Tax remitted is in the transaction currency. Use the conversion on the
  // transaction itself to put both amounts on the same USD basis.
  const tax = number(row.taxremitted, 'taxRemitted', false, { extendedPrecision: true });
  if (tax === null) return null;
  const amount = Math.abs(usdAmount);
  if (tax === 0) return amount;
  const original = row.transactioncurrency?.toUpperCase() === 'USD'
    ? amount : Math.abs(number(row.transactionamount, 'transactionAmount', false, { extendedPrecision: true }) ?? 0);
  if (!original || Math.abs(tax) > original) return null;
  return amount - Math.round(amount * (Math.abs(tax) / original));
}

function microsoftProducts(columns, month, { earningsOnly = false } = {}) {
  const { find, data } = columns;
  const required = earningsOnly ? ['earningId', 'earningAmountUSD'] : ['earningId', 'earningAmountUSD', ...transactionColumns];
  if (required.some(column => !find(column))) throw new Error('This file is missing fields from Microsoft Earnings → Store.');
  const earnings = new Map(), transactions = new Map();
  const rows = [];
  for (const row of data) {
    if (!row.earningid) throw new Error('Every Microsoft earning row needs an earningId.');
    const id = row.parentproductid || row.productid;
    const name = row.parentproductname || row.productname;
    const date = row.transactiondate || row.earningdate;
    if (!date) throw new Error('Every Microsoft row needs a transaction or earning date.');
    if (dateMonth(date) !== month) continue;
    const earningsAmount = number(row.earningamountusd, 'earningAmountUSD');
    if (earningsAmount === null) throw new Error('An earningAmountUSD is missing.');
    const txAmount = earningsOnly ? null : number(row.transactionamountusd, 'transactionAmountUSD');
    const transaction = normalize(row.transactiontype || '');
    const isGame = normalize(row.producttype || '') === 'game';
    const isSubscription = /game\s*pass/i.test(row.programname || '');
    const sale = !isSubscription && ['purchase', 'refund', 'chargeback', 'reversal'].includes(transaction);
    const receipts = sale && txAmount !== null ? microsoftNetReceipts(row, txAmount) : null;
    const earningMatch = JSON.stringify([id, name, earningsAmount, row.transactionid, transaction, txAmount, row.quantity, isGame, isSubscription, receipts]);
    if (earnings.has(row.earningid)) {
      if (earnings.get(row.earningid) !== earningMatch) throw new Error('The report contains conflicting rows for an earning ID.');
      continue;
    }
    earnings.set(row.earningid, earningMatch);
    if (earningsOnly) {
      rows.push(product('microsoft', id, name, { earnings: earningsAmount }));
      continue;
    }
    const amounts = { units: 0, gross: 0, refunds: 0, earnings: earningsAmount, net: 0 };
    if (sale && transaction === 'reversal' && (!row.transactionid || txAmount === null)) {
      amounts.net = null;
    } else if (sale) {
      if (!row.transactionid || txAmount === null) throw new Error('A purchase or refund is missing its transaction ID or USD amount.');
      const quantity = number(row.quantity, 'quantity', true);
      const txKey = JSON.stringify([row.transactionid, row.productid, transaction]);
      const txMatch = JSON.stringify([id, txAmount, quantity, isGame, receipts]);
      if (transactions.has(txKey)) {
        if (transactions.get(txKey) !== txMatch) throw new Error('The report contains conflicting amounts for a transaction.');
      } else {
        transactions.set(txKey, txMatch);
        if (transaction === 'purchase') {
          if (txAmount < 0 || quantity < 0) throw new Error('A purchase contains a negative amount or quantity.');
          amounts.gross = txAmount;
          amounts.net = receipts;
          if (isGame && txAmount > 0) amounts.units = quantity;
        } else if (transaction === 'reversal') {
          amounts.net = receipts === null ? null : Math.sign(txAmount) * receipts;
        } else {
          amounts.refunds = Math.abs(txAmount);
          amounts.net = receipts ? -receipts : receipts;
        }
      }
    } else if (!isSubscription && txAmount && transaction !== 'adjustment') {
      throw new Error('The report contains an unrecognized transaction type. Use the monthly sales template for this export.');
    }
    rows.push(product('microsoft', id, name, amounts));
  }
  return rows;
}

export function microsoftApiReports(text, months) {
  const columns = columnsFrom(text, { allowEmpty: true });
  if (!columns.find('earningId') || !columns.find('earningAmountUSD')
    || !columns.find('transactionDate', 'earningDate')
    || !columns.find('productId', 'productName', 'parentProductId', 'parentProductName')) {
    throw new Error('Unrecognized Microsoft earnings export.');
  }
  const data = columns.data.filter(row => {
    const id = row.parentproductid || row.productid;
    const name = row.parentproductname || row.productname || '';
    if (matchingGame('microsoft', id, name)) return true;
    const program = normalize((row.programname || '') + (row.workload || ''));
    return Boolean(name) && /microsoftstore|windowsstore|xbox|gamepass/.test(program)
      && ['game', 'addon'].includes(normalize(row.producttype || ''));
  });
  const reports = {};
  for (const month of months) {
    const rows = data.filter(row => dateMonth(row.transactiondate || row.earningdate || '') === month);
    if (!rows.length) continue;
    const detailed = transactionColumns.every(column => columns.find(column)) && rows.every(row =>
      !row.transactionamountusd || ['purchase', 'refund', 'chargeback', 'reversal', 'adjustment'].includes(normalize(row.transactiontype || ''))
      || /game\s*pass/i.test(row.programname || ''));
    reports[month] = groupByGame(microsoftProducts({ ...columns, data: rows }, month, { earningsOnly: !detailed }));
  }
  return reports;
}

function microsoftAcquisitionEstimate(row, gross) {
  if (gross === null || gross < 0) return {};
  const tax = number(row.purchasetaxusdamount, 'Purchase tax (USD)', false, { extendedPrecision: true });
  const taxType = normalize(row.purchasetaxtype || '');
  let net;
  if (tax === 0 || taxType === 'taxesnotincluded') net = gross;
  else if (tax !== null && tax >= 0 && tax <= gross) net = gross - tax;
  if (net === undefined) return {};

  const platform = row.supportedplatform || '';
  const xboxDevice = /xbox|console/i.test(row.devicetype || '');
  const xbox = /xbox|console/i.test(platform);
  const pc = /\bpc\b|windows|desktop/i.test(platform);
  const noemaXbox = row.productid.toUpperCase() === '9P8B0VS2RP9N';
  const share = noemaXbox || xboxDevice || (xbox && !pc) ? 0.70 : pc && !xbox ? 0.88 : null;
  return { estimatedNet: net, estimatedEarnings: share === null ? null : Math.round(net * share) };
}

// This is an independent cross-check. Never pass transaction counts into sales
// totals or assume that a gift purchase and a redemption belong to one order.
export function microsoftGiftDays(text, products) {
  const { find, data } = columnsFrom(text, { allowEmpty: true });
  if (!['ProductId', 'DateStamp', 'SandboxId', 'AcquisitionType', 'IsGiftPurchase', 'PurchaseQuantity'].every(field => find(field))) {
    throw new Error('Missing Microsoft gift purchase details.');
  }
  const days = {};
  for (const row of data) {
    const product = row.productid.toUpperCase();
    if (!products.includes(product) || normalize(row.sandboxid) !== 'retail') continue;
    const type = normalize(row.acquisitiontype);
    if (!['paid', 'prepaidcode'].includes(type)) continue;
    const date = microsoftDay(row.datestamp);
    const quantity = number(row.purchasequantity, 'Purchase quantity', true);
    if (!quantity || quantity < 0) throw new Error('Invalid Microsoft transaction quantity.');
    const day = days[date] ??= {};
    const counts = day[product] ??= {};
    const group = counts[type === 'paid' ? 'paid' : 'codes'] ??= { total: 0, flagged: 0, unknown: 0 };
    group.total += quantity;
    const flag = row.isgiftpurchase.toLowerCase();
    if (flag === 'true' || flag === '1') group.flagged += quantity;
    else if (flag !== 'false' && flag !== '0') group.unknown += quantity;
  }
  return days;
}

export function microsoftInsightsReports(text, months, { daily = false } = {}) {
  const { find, data } = columnsFrom(text, { allowEmpty: true });
  const date = find('DateStamp', 'Date');
  const name = find('TitleName', 'ProductName');
  if (!date || !name || !['ProductId', 'AcquisitionType', 'PurchaseQuantity', 'PurchasePriceUSDAmount'].every(field => find(field))) {
    throw new Error('Unrecognized Microsoft Store acquisitions report.');
  }
  return acquisitionReports(data, months, { date, name, daily, includePrepaid: true });
}

export function microsoftXboxAcquisitionReports(data, productId, game, months) {
  const amount = value => typeof value === 'number' ? value.toFixed(8) : value;
  return acquisitionReports(data.map(row => ({
    productid: productId, titlename: game, producttypename: row.productTypeName,
    acquisitiontype: row.acquisitionType ?? '', sandboxid: row.sandboxId,
    datestamp: row.date, purchasequantity: String(row.acquisitionQuantity ?? ''),
    purchasepriceusdamount: amount(row.purchasePriceUSDAmount), purchasetaxusdamount: amount(row.purchaseTaxUSDAmount),
    purchasetaxtype: row.purchaseTaxType, devicetype: row.deviceType,
  })), months, { date: 'datestamp', name: 'titlename', daily: true });
}

function prepaidSplit(row, units) {
  // Keep the existing storage keys. Neither price identifies a gift or giveaway.
  // Do not round a small positive amount to zero or coerce a blank to zero.
  const raw = row.purchasepriceusdamount;
  const price = /^\+?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null;
  // A positive total across several orders can include zero-price codes.
  const paid = price > 0 && (units === 1 || row.orderid) ? units : 0;
  return { paid, free: price === 0 ? units : 0 };
}

function acquisitionReports(data, months, { date, name, daily, includePrepaid = false }) {
  const byMonth = new Map();
  for (const row of data) {
    const type = normalize(row.acquisitiontype);
    const prepaid = includePrepaid && type === 'prepaidcode';
    if ((!prepaid && type !== 'paid') || (row.sandboxid && normalize(row.sandboxid) !== 'retail')) continue;
    const title = row[name];
    if (row.producttypename && normalize(row.producttypename) !== 'game') continue;
    if (!row.producttypename && !matchingGame('microsoft', row.productid, title)) continue;
    const month = dateMonth(row[date]);
    if (!months.includes(month)) continue;
    const key = daily ? row[date].slice(0, 10) : month;
    if (daily && !isSalesDay(key)) throw new Error('Unrecognized Microsoft Store sales date.');
    const units = number(row.purchasequantity, 'Purchase quantity', true);
    let amounts;
    if (prepaid) {
      if (!units) continue;
      amounts = { units: 0, gross: 0, prepaid: units, prepaidSplit: prepaidSplit(row, units) };
    } else {
      const gross = number(row.purchasepriceusdamount, 'Purchase price (USD)', false, { extendedPrecision: true });
      if (units === null && gross === null) continue;
      amounts = { units, gross, ...microsoftAcquisitionEstimate(row, gross), ...(includePrepaid && { prepaid: 0 }) };
    }
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(product('microsoft', row.productid, title, amounts));
  }
  return Object.fromEntries([...byMonth].map(([month, products]) => [month, groupByGame(products)]));
}

export function parseReport(text, store, month, kind) {
  if (!isMonth(month)) throw new Error('Choose the month covered by the report.');
  const countryReport = /^Steam Sales by Country for (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})[ \t]*(?:\r?\n|$)/i;
  const steamText = text.replace(/^\uFEFF/, '').replace(/^sep=,[ \t]*\r?\n/i, '');
  const dateRange = countryReport.exec(steamText);
  if (dateRange && kind === 'sales' && store === 'steam') {
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
    if (dateRange[1] !== month + '-01' || dateRange[2] !== month + '-' + lastDay) {
      throw new Error('Choose the complete month shown in the Steam Sales by Country export.');
    }
    const { find, data } = columnsFrom(steamText.slice(dateRange[0].length));
    const fields = ['country', 'sku', 'platform', 'netunitssold', 'netsteamsalesusd'];
    if (fields.some(field => !find(field))) throw new Error('The Steam Sales by Country export is missing required columns.');
    const products = summarizeProducts(data.map(row => {
      const [, name, id] = /^(.*) \((\d+)\)$/.exec(row.sku) ?? [null, row.sku, ''];
      const netUnits = number(row.netunitssold, 'Net Units Sold', true);
      const net = number(row.netsteamsalesusd, 'Net Steam Sales (USD)');
      if (netUnits === null || net === null) throw new Error('A Steam country row is missing its net units or sales.');
      return product('steam', id, name, { netUnits, net });
    }));
    if (products.length > 250) throw new Error('The Steam report has more than 250 products.');
    return { kind: 'steam-net', products };
  }
  const columns = columnsFrom(text);
  if (kind === 'payout') {
    const amount = columns.find('payout_usd');
    if (!amount || columns.data.length !== 1) throw new Error('The payout CSV needs one row with a payout_usd column.');
    const row = columns.data[0];
    checkMonth(row[columns.find('report_month', 'month')], month);
    const payout = number(row[amount], 'payout_usd');
    if (payout === null) throw new Error('Enter a payout amount in USD.');
    return { payout };
  }
  const rows = store === 'microsoft' && columns.find('earningId')
    ? microsoftProducts(columns, month)
    : monthlyProducts(columns, store, month);
  if (!rows.length) throw new Error('The report contains no sales rows for ' + month + '.');
  const products = summarizeProducts(rows);
  if (products.length > 250) throw new Error('The report has more than 250 products. Summarize it by game in the template first.');
  return { products };
}

export function reportWithMapping(draft, gameFor) {
  const { products, ...report } = draft;
  if (products) report.rows = groupByGame(products, gameFor);
  return validateReport(report);
}
