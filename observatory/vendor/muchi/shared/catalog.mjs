import manifest from '../external/catalog.json' with { type: 'json' };
export const MANIFEST = manifest;
export const APPS = [{ id: manifest.appId, edition: 'full', label: 'Muchi' }];
export function appFor(raw) {
  const app = APPS.find(a => a.id === Number(raw));
  if (!app) throw new Error('This Observatory belongs to Muchi (5473030).');
  return app;
}
export function statsFor(appId, version = manifest.version) {
  appFor(appId);
  if (version !== manifest.version) throw new Error('Unsupported Muchi catalog version.');
  return manifest.stats.map(s => ({ ...s, unit: s.kind === 'flag' ? 'accounts' : s.kind === 'seconds' ? 'seconds' : s.kind === 'maximum' ? 'sum of account counts/maxima' : 'actions' }));
}
export const ACHIEVEMENTS = manifest.achievements;
export function achievementsFor(appId) { appFor(appId); return ACHIEVEMENTS; }
export const STATS_URL = 'https://api.steampowered.com/ISteamUserStats/GetGlobalStatsForGame/v1/';
export const ACHIEVEMENTS_URL = 'https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/';
