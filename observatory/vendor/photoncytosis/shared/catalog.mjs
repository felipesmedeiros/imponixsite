import achievementManifest from '../external/achievements.json' with { type: 'json' };
import manifest from '../external/catalog.json' with { type: 'json' };
import achievementCatalog from '../external/achievements.json' with { type: 'json' };

export const MANIFEST = manifest;
const editions = [
  { id: manifest.apps.demo, edition: 'demo', label: 'Demo' },
  { id: manifest.apps.full, edition: 'full', label: 'Full game' },
];
export const APPS = editions.filter(app => app.edition === 'full');
export function appFor(raw) {
  const id = Number(raw);
  const app = editions.find(a => a.id === id);
  if (!app) throw new Error('Choose the Photoncytosis Demo or Full game App ID.');
  return app;
}
export function statsFor(appId, catalogVersion = manifest.version) {
  const app = appFor(appId);
  if (![1, manifest.version].includes(catalogVersion)) throw new Error('Unsupported Observatory catalog version.');
  // v2 appends DNA entries after the original 39; historical snapshots stay intact.
  const definitions = catalogVersion === 1 ? manifest.stats.slice(0,39) : manifest.stats;
  return definitions.filter(s => s.scope === 'shared' || app.edition === 'demo')
    .map(s => ({ ...s, unit: s.kind === 'flag' ? 'accounts' : s.kind === 'seconds' ? 'seconds' : s.kind === 'maximum' ? 'sum of account maxima' : 'actions', max: s.kind === 'flag' ? 1 : 2147483647 }));
}
export const STATS_URL = 'https://api.steampowered.com/ISteamUserStats/GetGlobalStatsForGame/v1/';
export const ACHIEVEMENTS_URL = 'https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/';
export const ACHIEVEMENTS = achievementCatalog.achievements.map(a => ({ key: a.id, label: a.name }));
export function achievementsFor(appId) { return appFor(appId).edition === 'full' ? ACHIEVEMENTS : []; }
