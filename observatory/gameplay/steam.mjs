import { validTotal, validPercent } from '../vendor/photoncytosis/shared/analysis.mjs';

const statsUrl = 'https://api.steampowered.com/ISteamUserStats/GetGlobalStatsForGame/v1/';
const achievementsUrl = 'https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/';

async function requestJson(endpoint, params, fetchImpl) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params);
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(8000), redirect: 'error', headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Steam returned HTTP ' + response.status + '.');
  return response.json();
}

async function downloadSnapshot(game, fetchImpl) {
  const totals = Object.fromEntries(game.stats.map(({ key }) => [key, null]));
  const achievements = Object.fromEntries(game.achievements.map(({ key }) => [key, null]));
  const unavailable = {};
  const warnings = [];
  let next = 0;

  async function downloadStats() {
    while (next < game.stats.length) {
      const { key } = game.stats[next++];
      try {
        const body = await requestJson(statsUrl, { appid: game.appId, count: 1, 'name[0]': key }, fetchImpl);
        const reply = body?.response;
        const total = reply?.result === 1 ? validTotal(reply.globalstats?.[key]?.total) : null;
        if (total === null) throw new Error('Steam did not return a usable total.');
        totals[key] = total;
      } catch (error) { unavailable[key] = error.message; }
    }
  }

  async function downloadAchievements() {
    try {
      const body = await requestJson(achievementsUrl, { gameid: game.appId }, fetchImpl);
      const rows = body?.achievementpercentages?.achievements;
      if (!Array.isArray(rows)) throw new Error('Steam did not return an achievement list.');
      for (const row of rows) if (Object.hasOwn(achievements, row?.name)) achievements[row.name] = validPercent(row.percent);
      for (const [key, value] of Object.entries(achievements)) {
        if (value === null) unavailable[key] = 'Steam did not return a usable percentage.';
      }
    } catch (error) { warnings.push('Achievement download: ' + error.message); }
  }

  await Promise.all([downloadStats(), downloadStats(), downloadStats(), downloadAchievements()]);
  if (![...Object.values(totals), ...Object.values(achievements)].some(value => value !== null)) {
    throw new Error('Steam returned no usable measurements. Saved history was preserved.');
  }
  return {
    id: crypto.randomUUID(), appId: game.appId, catalogVersion: 1, fetchedAt: new Date().toISOString(),
    sources: [statsUrl, achievementsUrl], totals, achievements, unavailable, warnings,
  };
}

function snapshotCsv(game, snapshot, baseline) {
  const rows = [['Measurement', 'Steam API key', 'Unit', 'From snapshot', 'To snapshot', 'From value', 'To value', 'Change']];
  for (const [definitions, field] of [[game.stats, 'totals'], [game.achievements, 'achievements']]) {
    for (const { key, label, unit } of definitions) {
      const from = baseline?.[field]?.[key], to = snapshot[field]?.[key];
      const change = Number.isFinite(from) && Number.isFinite(to) ? to - from : null;
      rows.push([label, key, unit ?? 'percent', baseline?.fetchedAt, snapshot.fetchedAt, from, to, change]);
    }
  }
  const cell = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function steamGameplayCatalog(game) {
  return {
    ...game, filename: game.stream, initialize: true,
    normalize: snapshot => snapshot,
    validSnapshot(snapshot) {
      return snapshot?.appId === game.appId && snapshot.catalogVersion === 1
        && typeof snapshot.id === 'string' && snapshot.id.length > 0 && Number.isFinite(Date.parse(snapshot.fetchedAt))
        && Array.isArray(snapshot.warnings) && snapshot.warnings.every(warning => typeof warning === 'string')
        && snapshot.unavailable && Object.values(snapshot.unavailable).every(reason => typeof reason === 'string')
        && snapshot.totals && Object.values(snapshot.totals).every(value => value === null || (typeof value === 'number' && validTotal(value) !== null))
        && snapshot.achievements && Object.values(snapshot.achievements).every(value => value === null || validPercent(value) !== null);
    },
    download: fetchImpl => downloadSnapshot(game, fetchImpl),
    csv: (snapshot, baseline) => snapshotCsv(game, snapshot, baseline),
  };
}
