const api = location.pathname.replace(/\/?$/, '/') + 'api/';
const byId = id => document.getElementById(id);
const to = byId('snapshot'), from = byId('baseline'), refresh = byId('refresh');
const status = byId('status'), errorMessage = byId('error'), csv = byId('csv');
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const display = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : '—';
const timeLabel = snapshot => new Date(snapshot.fetchedAt).toLocaleString();
let catalog;
let snapshots = [];

async function request(path, options) {
  const response = await fetch(api + path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not load Observatory data.');
  return data;
}

function showError(error) {
  errorMessage.textContent = error.message;
  errorMessage.hidden = false;
}

function renderTable(field, definitions, latest, baseline) {
  const rows = definitions.map(({ key, label, group, unit }) => {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    heading.title = [group, key, latest?.unavailable?.[key]].filter(Boolean).join(' · ');
    row.append(heading);
    const now = latest?.[field]?.[key], then = baseline?.[field]?.[key];
    const change = Number.isFinite(now) && Number.isFinite(then) ? now - then : null;
    for (const value of [unit ?? '%', display(then), display(now), display(change, signed)]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  });
  byId(field).replaceChildren(...rows);
}

function renderComparison() {
  const latest = snapshots.find(snapshot => snapshot.id === to.value);
  const earlier = latest ? snapshots.filter(snapshot => Date.parse(snapshot.fetchedAt) < Date.parse(latest.fetchedAt)) : [];
  const previous = from.value;
  from.replaceChildren(new Option('No comparison', ''), ...earlier.map(snapshot => new Option(timeLabel(snapshot), snapshot.id)));
  if (earlier.some(snapshot => snapshot.id === previous)) from.value = previous;
  from.disabled = earlier.length === 0;
  const baseline = earlier.find(snapshot => snapshot.id === from.value);
  renderTable('totals', catalog.stats, latest, baseline);
  renderTable('achievements', catalog.achievements, latest, baseline);
  csv.hidden = !latest;
  if (latest) {
    const query = new URLSearchParams({ snapshot: latest.id });
    if (baseline) query.set('baseline', baseline.id);
    csv.href = api + 'snapshot.csv?' + query;
  }
}

function renderHistory(history) {
  snapshots = [...history.snapshots].sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
  to.replaceChildren(...snapshots.map(snapshot => new Option(timeLabel(snapshot), snapshot.id)));
  to.disabled = snapshots.length === 0;
  renderComparison();
}

to.addEventListener('change', renderComparison);
from.addEventListener('change', renderComparison);
refresh.addEventListener('click', async () => {
  refresh.disabled = true;
  errorMessage.hidden = true;
  status.textContent = 'Downloading Steam data…';
  try {
    const history = await request('refresh', { method: 'POST' });
    renderHistory(history);
    status.textContent = history.cached ? 'Using the latest saved snapshot. Wait one minute between downloads.' : 'Steam snapshot saved.';
  } catch (error) {
    status.textContent = '';
    showError(error);
  } finally { refresh.disabled = false; }
});

try {
  const [definitions, history] = await Promise.all([request('catalog'), request('history')]);
  catalog = definitions;
  byId('game-source').textContent = 'Full game · Steam ' + catalog.appId + ' · ' + catalog.platforms;
  byId('game-description').textContent = catalog.description;
  byId('archive').href = api + 'archive.json';
  renderHistory(history);
  status.textContent = snapshots.length ? snapshots.length + ' saved snapshots' : 'Download Steam data to save the first snapshot.';
  refresh.disabled = false;
} catch (error) { showError(error); }
