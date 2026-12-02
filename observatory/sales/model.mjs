export const stores = { steam: 'Steam', microsoft: 'Xbox / Microsoft Store' };

export const games = [
  { name: 'Game Store Chronicle', steam: ['3463400'], microsoft: ['9NPNG9SC6W4W'] },
  { name: 'NOEMA', steam: ['5253880', '5254450'] },
  { name: 'Photoncytosis', steam: ['5372120', '5372510'] },
  { name: 'Veil of Shadows', steam: ['2613120'], microsoft: ['9NHT5H6MSQT0'] },
  { name: 'Muchi', steam: ['5473030'] },
];

export const metrics = {
  units: 'Paid copies',
  gross: 'Gross sales',
  refunds: 'Refunds & chargebacks',
  earnings: 'Publisher earnings',
};

export const metricKeys = Object.keys(metrics);
export const moneyScale = 10_000;
export const nameKey = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
export const isMonth = value => typeof value === 'string' && /^(?:20\d{2})-(?:0[1-9]|1[0-2])$/.test(value);

export function matchingGame(store, productId, productName) {
  const name = nameKey(productName);
  return games.find(game => game[store]?.includes(productId?.toUpperCase()))
    ?.name ?? games.find(game => [nameKey(game.name), nameKey(game.name) + 'demo'].includes(name))?.name;
}

export function sumMetrics(rows) {
  return Object.fromEntries(metricKeys.map(key => {
    const values = rows.map(row => row[key]);
    return [key, values.length && values.every(value => value !== null)
      ? values.reduce((sum, value) => sum + value, 0) : null];
  }));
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

const validNumber = (value, limit) => Number.isSafeInteger(value) && Math.abs(value) <= limit;

export function validateReport(value) {
  const { kind, store, month, revision } = value ?? {};
  if (!['sales', 'payout'].includes(kind) || !Object.hasOwn(stores, store) || !isMonth(month)) {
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
    const metrics = Object.fromEntries(metricKeys.map(metric => {
      const number = row[metric];
      if (number !== null && (!validNumber(number, metric === 'units' ? 1e9 : 1e12)
        || (metric !== 'earnings' && number < 0))) throw new Error(`Check the amounts or units for ${game}.`);
      return [metric, number];
    }));
    if (Object.values(metrics).every(number => number === null)) throw new Error(`Enter a sales figure for ${game}.`);
    return { game, ...metrics };
  });
  rows.sort((a, b) => a.game.localeCompare(b.game));
  return { kind, store, month, revision, rows };
}
