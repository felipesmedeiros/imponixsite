import { firstSalesDay, firstSalesMonth, games, isSelectableSalesDay, nameKey, stores } from './model.mjs';

const maxYear = 2099;
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const date = (year, month, day = 1) => new Date(Date.UTC(year, month, day));
const dayKey = value => value.toISOString().slice(0, 10);
const fromKey = value => new Date(value + 'T00:00:00Z');
const launch = fromKey(firstSalesDay);
const minYear = launch.getUTCFullYear(), minMonth = launch.getUTCMonth();
const releaseLabel = release => `${release.game} · ${stores[release.store]}${release.planned ? ' · Planned' : ''}`;

function releaseDot(store) {
  const dot = document.createElement('span');
  dot.className = 'calendar-dot ' + store;
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

export function initReleaseCalendar() {
  const dialog = document.getElementById('release-calendar');
  if (typeof dialog?.showModal !== 'function') return;

  const days = document.getElementById('calendar-days');
  const month = document.getElementById('calendar-month');
  const year = document.getElementById('calendar-year');
  const previous = document.getElementById('calendar-back');
  const next = document.getElementById('calendar-next');
  const releaseList = document.getElementById('calendar-release-list');
  const releasesSection = document.getElementById('calendar-releases');
  let opener, input, cursor;
  let releases = [];

  for (let index = 0; index < 12; index++) month.add(new Option(monthName.format(date(minYear, index)), index));
  for (let value = minYear; value <= maxYear; value++) year.add(new Option(value, value));

  function renderCalendar() {
    const displayYear = cursor.getUTCFullYear(), displayMonth = cursor.getUTCMonth();
    const first = date(displayYear, displayMonth);
    const last = date(displayYear, displayMonth + 1, 0).getUTCDate();
    const monthKey = dayKey(first).slice(0, 7);
    const cursorKey = dayKey(cursor);
    const monthReleases = releases.filter(release => release.day.startsWith(monthKey));
    const table = document.createDocumentFragment();
    const today = new Date();
    const todayKey = dayKey(date(today.getFullYear(), today.getMonth(), today.getDate()));
    month.value = displayMonth;
    year.value = displayYear;
    for (const option of month.options) option.disabled = displayYear === minYear && Number(option.value) < minMonth;
    previous.disabled = monthKey === firstSalesMonth;
    next.disabled = displayYear === maxYear && displayMonth === 11;

    for (let start = 1 - first.getUTCDay(); start <= last; start += 7) {
      const row = document.createElement('tr');
      for (let number = start; number < start + 7; number++) {
        const cell = row.insertCell();
        if (number < 1 || number > last) continue;
        const current = date(displayYear, displayMonth, number);
        const key = dayKey(current);
        if (key < firstSalesDay) continue;
        const launches = monthReleases.filter(release => release.day === key);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'calendar-day';
        button.dataset.day = key;
        button.textContent = number;
        button.tabIndex = key === cursorKey ? 0 : -1;
        button.setAttribute('aria-pressed', String(key === input.value));
        button.setAttribute('aria-label', [dayName.format(current), ...launches.map(releaseLabel)].join(', '));
        if (key === todayKey) button.setAttribute('aria-current', 'date');
        if (launches.length) {
          button.title = launches.map(releaseLabel).join('\n');
          const dots = document.createElement('span');
          dots.className = 'calendar-dots';
          for (const store of new Set(launches.map(release => release.store))) dots.append(releaseDot(store));
          button.append(dots);
        }
        cell.append(button);
      }
      table.append(row);
    }
    days.replaceChildren(table);

    releaseList.replaceChildren(...monthReleases.map(release => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const dateLabel = document.createElement('time');
      button.type = 'button';
      button.dataset.day = release.day;
      dateLabel.dateTime = release.day;
      dateLabel.textContent = shortDay.format(fromKey(release.day));
      button.append(dateLabel, releaseDot(release.store), releaseLabel(release));
      item.append(button);
      return item;
    }));
    releasesSection.hidden = monthReleases.length === 0;
  }

  function setMonth(displayYear, displayMonth) {
    const first = date(displayYear, displayMonth);
    if (first.getUTCFullYear() > maxYear) return;
    const last = date(displayYear, displayMonth + 1, 0).getUTCDate();
    const preferred = date(displayYear, displayMonth, Math.min(cursor.getUTCDate(), last));
    cursor = preferred < launch ? launch : preferred;
    renderCalendar();
  }

  function focusDay() {
    days.querySelector('[tabindex="0"]').focus();
  }

  for (const trigger of document.querySelectorAll('[data-calendar-for]')) {
    trigger.hidden = false;
    trigger.parentElement.classList.add('calendar-enabled');
    trigger.addEventListener('click', () => {
      opener = trigger;
      input = document.getElementById(trigger.dataset.calendarFor);
      const selectedGame = document.getElementById('game').value;
      const selectedStore = document.getElementById('store').value;
      releases = games.filter(game => !selectedGame || nameKey(game.name) === selectedGame)
        .flatMap(game => (game.releases ?? []).filter(release => !selectedStore || release.store === selectedStore)
          .map(release => ({ ...release, game: game.name })))
        .sort((a, b) => a.day.localeCompare(b.day));
      const other = document.getElementById(input.id === 'date-from' ? 'date-to' : 'date-from').value;
      const initial = [input.value, other].find(isSelectableSalesDay) || (selectedGame &&
        (releases.findLast(release => !release.planned)?.day ?? releases[0]?.day));
      const now = new Date();
      cursor = initial ? fromKey(initial) : date(now.getFullYear(), now.getMonth(), now.getDate());
      document.getElementById('calendar-title').textContent = input.id === 'date-from' ? 'Choose start date' : 'Choose end date';
      renderCalendar();
      dialog.showModal();
      focusDay();
    });
  }

  month.addEventListener('change', () => setMonth(Number(year.value), Number(month.value)));
  year.addEventListener('change', () => setMonth(Number(year.value), Number(month.value)));
  previous.addEventListener('click', () => setMonth(Number(year.value), Number(month.value) - 1));
  next.addEventListener('click', () => setMonth(Number(year.value), Number(month.value) + 1));
  document.getElementById('calendar-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => opener?.focus());
  dialog.addEventListener('click', event => {
    const button = event.target.closest('[data-day]');
    if (!button) return;
    input.value = button.dataset.day;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    dialog.close();
  });

  days.addEventListener('keydown', event => {
    const button = event.target.closest('.calendar-day');
    if (!button) return;
    const current = fromKey(button.dataset.day);
    const weekDay = current.getUTCDay();
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekDay, End: 6 - weekDay };
    if (Object.hasOwn(offsets, event.key)) {
      event.preventDefault();
      current.setUTCDate(current.getUTCDate() + offsets[event.key]);
      if (!isSelectableSalesDay(dayKey(current))) return;
      cursor = current;
      renderCalendar();
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      cursor = current;
      const offset = (event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1);
      setMonth(current.getUTCFullYear(), current.getUTCMonth() + offset);
    } else return;
    focusDay();
  });
}
