import * as gsc from './vendor/gsc/shared/catalog.mjs';
import { validSnapshot as validGscSnapshot, normalizeLegacySnapshot } from './vendor/gsc/server/store.mjs';
import { sameProductsSold, validateReport as validateGscReport, snapshotCsv as gscCsv } from './vendor/gsc/shared/analysis.mjs';
import { downloadSnapshot as downloadGsc } from './vendor/gsc/server/steam.mjs';
import * as noemaDemo from './vendor/noema/shared/stats.mjs';
import * as photon from './vendor/photoncytosis/shared/catalog.mjs';
import { validSnapshot as validPhotonSnapshot } from './vendor/photoncytosis/server/store.mjs';
import { validateReport as validatePhotonReport, snapshotCsv as photonCsv } from './vendor/photoncytosis/shared/analysis.mjs';
import { downloadSnapshot as downloadPhoton } from './vendor/photoncytosis/server/steam.mjs';
import * as muchi from './vendor/muchi/shared/catalog.mjs';
import { validateReport as validateMuchiReport, snapshotCsv as muchiCsv } from './vendor/muchi/shared/analysis.mjs';
import { validSnapshot as validMuchiSnapshot } from './vendor/muchi/server/store.mjs';
import { downloadSnapshot as downloadMuchi } from './vendor/muchi/server/steam.mjs';
import { noema, veilOfShadows } from './gameplay/catalogs.mjs';
import { steamGameplayCatalog } from './gameplay/steam.mjs';

function photonCatalog(appId) {
  const app = photon.appFor(appId);
  const stream = 'photoncytosis-' + app.edition;
  return {
    slug: 'photoncytosis', appId, stream, filename: stream, initialize: app.edition === 'full',
    stats: photon.statsFor(appId), achievements: photon.achievementsFor(appId), normalize: snapshot => snapshot,
    validSnapshot: snapshot => validPhotonSnapshot(snapshot, appId),
    validateReport: raw => validatePhotonReport(raw, appId),
    download: fetchImpl => downloadPhoton(appId, fetchImpl), csv: photonCsv,
  };
}

const muchiAppId = muchi.MANIFEST.appId;
const active = [
  { slug: 'gsc', appId: gsc.APP_ID, stream: 'gsc', filename: 'gsc', stats: gsc.STATS, achievements: gsc.ACHIEVEMENTS,
    normalize: normalizeLegacySnapshot, validSnapshot: validGscSnapshot, validateReport: validateGscReport,
    download: downloadGsc, csv: gscCsv, unchanged: sameProductsSold },
  photonCatalog(photon.MANIFEST.apps.full),
  steamGameplayCatalog(noema),
  { slug: 'muchi', name: 'Muchi', appId: muchiAppId, stream: 'muchi', filename: 'muchi', initialize: true,
    stats: muchi.statsFor(muchiAppId), achievements: muchi.achievementsFor(muchiAppId),
    normalize: snapshot => snapshot, validSnapshot: snapshot => validMuchiSnapshot(snapshot, muchiAppId),
    validateReport: raw => validateMuchiReport(raw, muchiAppId),
    download: fetchImpl => downloadMuchi(muchiAppId, fetchImpl), csv: muchiCsv },
  steamGameplayCatalog(veilOfShadows),
];

export function catalogFor(slug, requestedAppId) {
  const catalog = active.find(entry => entry.slug === slug);
  if (!catalog || (requestedAppId != null && Number(requestedAppId) !== catalog.appId)) {
    throw new Error('Choose a valid full-game Steam App ID.');
  }
  return catalog;
}

export const allCatalogs = () => [...active];

// Used only by the local history tools to verify existing archived captures.
export function archivedCatalogs() {
  return [
    { slug: 'noema', appId: noemaDemo.APP_ID, stream: 'noema', stats: noemaDemo.STATS, legacyHistory: true,
      normalize(snapshot) {
        const totals = { ...snapshot.totals };
        for (const key of noemaDemo.LEGACY_OPTIONAL_KEYS) if (totals[key] === undefined) totals[key] = null;
        return { ...snapshot, totals, missing: noemaDemo.STATS.filter(({ key }) => totals[key] === null).map(({ key }) => key) };
      },
      validSnapshot: snapshot => snapshot?.appId === noemaDemo.APP_ID && typeof snapshot.id === 'string'
        && Number.isFinite(Date.parse(snapshot.fetchedAt)) && Array.isArray(snapshot.missing) && snapshot.totals
        && noemaDemo.STATS.every(({ key }) => snapshot.totals[key] === null || (Number.isSafeInteger(snapshot.totals[key]) && snapshot.totals[key] >= 0)) },
    photonCatalog(photon.MANIFEST.apps.demo),
  ];
}

export function validateHistory(raw, catalog) {
  if (raw?.version !== 1 || !Array.isArray(raw.snapshots)
    || (!catalog.legacyHistory && (raw.appId !== catalog.appId || !Array.isArray(raw.reports)))) throw new Error('Invalid history; saved data was preserved.');
  const history = { ...raw, snapshots: raw.snapshots.map(catalog.normalize) };
  const ids = new Set();
  for (const snapshot of history.snapshots) {
    if (!catalog.validSnapshot(snapshot) || ids.has(snapshot.id)) throw new Error('Invalid snapshot history; saved data was preserved.');
    ids.add(snapshot.id);
  }
  for (const report of history.reports || []) {
    if (!catalog.validateReport || report.appId !== catalog.appId || typeof report.id !== 'string' || ids.has(report.id) || !Number.isFinite(Date.parse(report.savedAt))) throw new Error('Invalid report history; saved data was preserved.');
    catalog.validateReport(report); ids.add(report.id);
  }
  return history;
}
