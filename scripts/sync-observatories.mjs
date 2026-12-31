import { readFile, writeFile, mkdir, readdir, copyFile, rm } from 'node:fs/promises';
import { resolve, dirname, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sources = JSON.parse(await readFile(resolve(root, 'observatory/sources.json')));
const selected = process.argv[2] || 'all';
if (selected !== 'all' && !sources[selected]) throw new Error('Choose all or a game in observatory/sources.json.');
const provenance = JSON.parse(await readFile(resolve(root, 'observatory/provenance.json'), 'utf8').catch(() => '{}'));
function photoncytosisSource(input, source) {
  if (input === 'shared/catalog.mjs') {
    return "import achievementManifest from '../external/achievements.json' with { type: 'json' };\n" + source
      .replace('export const APPS = [', 'const editions = [')
      .replace('export function appFor(raw)', "export const APPS = editions.filter(app => app.edition === 'full');\nexport function appFor(raw)")
      .replace('const app = APPS.find', 'const app = editions.find')
      .replace(/export const ACHIEVEMENTS = \[[\s\S]*?\];/, 'export const ACHIEVEMENTS = achievementManifest.achievements.map(({ id, name, description }) => ({ key: id, label: name, description }));');
  }
  if (input === 'server/store.mjs') {
    // Older full-game captures may omit achievements added after their capture.
    return source.replace('s.achievements[key] === null || validPercent', 's.achievements[key] == null || validPercent');
  }
  if (input === 'src/main.jsx') {
    return source
      .replace(/^const initialApp = .*;\r?\n/m, '')
      .replace(/^  const \[appId,setAppId\] = .*;\r?\n/m, '  const appId = APPS[0].id;\n')
      .replace(/^    setPage\(p => p === 'Demo goals'.*\r?\n/m, '')
      .replace(/<div className="edition">[^\n]*?<\/div>/, '<span>Full game · Steam {appId}</span>')
      .replace(",...(app.edition === 'demo' ? ['Demo goals'] : [])", '')
      .replace("[app.edition === 'demo' ? 'PH_O1_DEMO_COMPLETE' : 'PH_O1_GROWN_32',app.edition === 'demo' ? 'Completed required demo goals' : 'Reached 32 healthy cells']", "['PH_O1_GROWN_32','Reached 32 healthy cells']")
      .replace("'Discovery','Demo goals'", "'Discovery'")
      .replace("page === 'Discovery' ? d.group === 'Discovery' : d.group === 'Demo'", "d.group === 'Discovery'")
      .replace(/^      \{page === 'Demo goals'.*\r?\n/m, '')
      .replace("{app.edition === 'demo' ? 'Demo limits: 4 sequenced, 3 expressed.' : 'Full game limits: 20 sequenced, 10 expressed.'}", 'Full game limits: 20 sequenced, 10 expressed.')
      .replace('Tracking and reporting are ready. Steam definitions and an instrumented Release build must be published before custom totals are available.', 'Download Steam data to save the first full-game snapshot.')
      .replace('Shared definitions have the same meaning in both editions, but their accounts, totals and histories remain separate.', 'This dashboard reads the full game’s Steam totals.');
  }
  return source;
}
async function files(folder) {
  const result = [];
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const path = resolve(folder, item.name);
    if (item.isDirectory()) result.push(...await files(path));
    else if (item.isFile()) result.push(path);
  }
  return result;
}
for (const [slug, config] of Object.entries(sources)) {
  if (selected !== 'all' && slug !== selected) continue;
  const appRoot = resolve(process.env[`OBSERVATORY_${slug.toUpperCase()}_ROOT`] || config.root);
  const pkg = JSON.parse(await readFile(resolve(appRoot, 'package.json')));
  if (pkg.name !== config.package) throw new Error(`Wrong source for ${slug}.`);
  const parent = resolve(root, 'observatory/vendor');
  const target = resolve(parent, slug);
  if (!target.startsWith(parent + sep)) throw new Error('Unsafe vendor path.');
  // Only the generated source copy is replaced. Never traverse or copy .data.
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const inputs = ['index.html', 'server/steam.mjs', 'server/store.mjs'];
  for (const folder of ['src', 'shared']) {
    inputs.push(...(await files(resolve(appRoot, folder))).map(path => relative(appRoot, path)));
  }
  if (slug === 'muchi') {
    const catalogPath = Object.keys(config.dependencies).find(path => config.dependencies[path] === 'catalog.json');
    const catalog = JSON.parse(await readFile(resolve(appRoot, 'shared', catalogPath), 'utf8'));
    inputs.push('public/muchi.jpg');
    for (const { key } of catalog.achievements) {
      if (!/^ACH_MUCHI_[A-Z_]+$/.test(key)) throw new Error('Invalid Muchi achievement image name.');
      inputs.push('public/art/' + key + '.png');
    }
  }
  const hashes = {};
  for (const input of inputs) {
    const bytes = await readFile(resolve(appRoot, input));
    hashes[input.replaceAll('\\', '/')] = createHash('sha256').update(bytes).digest('hex');
    let content = bytes;
    if (/\.(mjs|jsx|css|html|json)$/.test(input)) {
      let source = bytes.toString('utf8');
      for (const [external, local] of Object.entries(config.dependencies)) source = source.replaceAll(external, `../external/${local}`);
      if (input.replaceAll('\\', '/') === 'src/main.jsx') {
        source = source.replaceAll('/api/', `/observatory/${slug}/api/`);
        source = source.replaceAll('Save local report', 'Save report');
        source = source.replaceAll('Save report locally', 'Save report');
        source = source.replaceAll('Report saved locally with its source', 'Report saved with its source');
        source = source.replaceAll('LOCAL RESEARCH TOOL', 'PRIVATE RESEARCH TOOL');
        source = source.replaceAll('LOCAL DASHBOARD', 'PRIVATE DASHBOARD');
        source = source.replaceAll('History saved on this computer', 'History saved in the private database');
        source = source.replaceAll('Stored on this computer', 'Stored in the private database');
        source = source.replaceAll('Local history, manual downloads', 'Private history, manual downloads');
        source = source.replaceAll('Tracking and reporting are ready locally.', 'Tracking and reporting are ready.');
      }
      // Reuse the source validators without changing the source game's files.
      if (slug === 'gsc' && input.replaceAll('\\', '/') === 'server/store.mjs') source += '\nexport { validSnapshot, normalizeLegacySnapshot };\n';
      if (slug === 'photoncytosis') source = photoncytosisSource(input.replaceAll('\\', '/'), source);
      if (slug === 'muchi' && input.replaceAll('\\', '/') === 'src/main.jsx') {
        source = source.replaceAll('/muchi.jpg', '/observatory/muchi/muchi.jpg')
          .replaceAll('/art/', '/observatory/muchi/art/')
          .replace('The catalog and dashboard are available locally. Published Steamworks definitions and an instrumented Release build are required for live totals.', 'Download Steam data to save the first snapshot.')
          .replace('setHistory(await request(\'history\'));setSelected(data.snapshot?.id??\'\');', 'setHistory(data);setSelected(\'\');setBaseline(\'\');')
          .replace("setNotice('Steam download finished. Missing definitions remain unavailable.');", "setNotice(data.cached ? 'Showing the latest saved snapshot. Wait one minute between downloads.' : 'Steam snapshot saved.');");
      }
      content = source;
    }
    await mkdir(dirname(resolve(target, input)), { recursive: true });
    await writeFile(resolve(target, input), content);
  }
  for (const [folder, dependencies] of [['external', config.dependencies], ['public', config.publicDependencies ?? {}]]) {
    for (const [external, local] of Object.entries(dependencies)) {
      const bytes = await readFile(resolve(appRoot, 'shared', external));
      hashes[external] = createHash('sha256').update(bytes).digest('hex');
      await mkdir(resolve(target, folder), { recursive: true });
      await copyFile(resolve(appRoot, 'shared', external), resolve(target, folder, local));
    }
  }
  provenance[slug] = { package: pkg.name, files: hashes };
  console.log(`Synchronized ${slug}: ${Object.keys(hashes).length} source files; history excluded.`);
}
await writeFile(resolve(root, 'observatory/provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
