const spots = document.querySelector('#spots');
const template = document.querySelector('#spot-template');
const form = document.querySelector('#report');
const spotSelect = document.querySelector('#spot-id');
const submit = form.querySelector('button');
const formMessage = document.querySelector('#form-message');
const boardMessage = document.querySelector('#board-message');
const seatFilter = document.querySelector('#seat-filter');
const seatsOnly = document.querySelector('#seats-only');
const filterMessage = document.querySelector('#filter-message');
const toggleUpdates = document.querySelector('#toggle-updates');
const connection = document.querySelector('#connection-state');
const replica = document.querySelector('#replica');
const lastRefresh = document.querySelector('#last-refresh');
const failedRefreshes = document.querySelector('#failed-refreshes');
const occupancy = { quiet: 'Quiet', 'some-seats': 'Some seats', full: 'Full' };
const reportDate = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const relativeTime = new Intl.RelativeTimeFormat(document.documentElement.lang, { style: 'short' });
const minute = 60_000;
const freshFor = 60 * minute;
const historyWindow = 24 * freshFor;
let spotViews = new Map();
let lastCatalog;
let live = true;
let refreshTimer;
let refreshInProgress;
let failures = 0;

async function requestJSON(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);
    try {
        const response = await fetch(url, { cache: 'no-store', ...options, signal: controller.signal });
        if (!response.ok) throw new Error(`Request failed (${response.status})`);
        return await response.json();
    } finally {
        clearTimeout(timeout);
    }
}

function createSpotView() {
    const card = template.content.firstElementChild.cloneNode(true);
    const view = {
        card,
        status: card.querySelector('.occupancy'),
        time: card.querySelector('.report-time time'),
        stale: card.querySelector('.stale-note'),
        details: card.querySelector('.history'),
        historyList: card.querySelector('.history-list'),
        historyMessage: card.querySelector('.history-message'),
        more: card.querySelector('.history-more'),
        reports: [],
        nextBefore: null,
    };
    view.details.addEventListener('toggle', () => {
        if (view.details.open) void loadHistory(view);
    });
    view.more.addEventListener('click', () => {
        void loadHistory(view, view.historyError ? null : view.nextBefore);
    });
    return view;
}

function updateCatalog(data) {
    const catalog = JSON.stringify(data.map(({ id, name, location }) => [id, name, location]));
    if (lastCatalog === catalog) return;
    lastCatalog = catalog;
    const selected = spotSelect.value;
    spotViews = new Map(data.map((spot) => {
        const view = spotViews.get(spot.id) ?? createSpotView();
        view.card.querySelector('h3').textContent = spot.name;
        view.card.querySelector('.location').textContent = spot.location;
        view.details.querySelector('summary').setAttribute('aria-label', `24-hour history for ${spot.name}`);
        return [spot.id, view];
    }));
    spots.replaceChildren(...Array.from(spotViews.values(), (view) => view.card));
    spotSelect.replaceChildren(new Option('Choose a spot', ''), ...data.map((spot) => new Option(spot.name, spot.id)));
    if (spotViews.has(selected)) spotSelect.value = selected;
    spots.hidden = false;
    seatFilter.hidden = false;
    form.hidden = false;
}

function formatAge(age) {
    if (age < minute) return 'just now';
    if (age < freshFor) return relativeTime.format(-Math.floor(age / minute), 'minute');
    if (age < historyWindow) return relativeTime.format(-Math.floor(age / freshFor), 'hour');
    return relativeTime.format(-Math.floor(age / historyWindow), 'day');
}

function updatePresentation() {
    const now = Date.now();
    let visible = 0;
    for (const view of spotViews.values()) {
        const { reported_at, status } = view.spot;
        const age = reported_at ? Math.max(0, now - Date.parse(reported_at)) : Infinity;
        const fresh = age < freshFor;
        if (reported_at) {
            const label = formatAge(age);
            if (view.time.textContent !== label) view.time.textContent = label;
            view.stale.hidden = fresh;
        }

        const hide = seatsOnly.checked && !(fresh && (status === 'quiet' || status === 'some-seats'));
        if (hide && view.card.contains(document.activeElement)) seatsOnly.focus({ preventScroll: true });
        view.card.hidden = hide;
        if (!hide) visible += 1;

        const oldest = view.reports.at(-1);
        if (oldest && Date.parse(oldest.reported_at) < now - historyWindow) {
            view.reports = view.reports.filter((report) => Date.parse(report.reported_at) >= now - historyWindow);
            view.nextBefore = null;
            renderHistory(view);
        }
    }

    const message = seatsOnly.checked && visible === 0 ? 'No spots have a recent report of available seats.' : '';
    if (filterMessage.textContent !== message) filterMessage.textContent = message;
}

function renderHistory(view) {
    const items = view.reports.map((report) => {
        const item = document.createElement('li');
        item.className = 'history-entry';
        const time = document.createElement('time');
        time.dateTime = report.reported_at;
        time.textContent = reportDate.format(new Date(report.reported_at));
        const status = document.createElement('span');
        status.className = 'occupancy';
        status.dataset.status = report.status;
        status.textContent = occupancy[report.status];
        item.append(time, status);
        return item;
    });
    view.historyList.replaceChildren(...items);
    view.historyList.hidden = items.length === 0;
    const emptyMessage = items.length === 0 ? 'No reports in the past 24 hours.' : '';
    const message = view.historyError ? 'History could not be loaded.' : emptyMessage;
    if (view.historyMessage.textContent !== message) view.historyMessage.textContent = message;
    const showMore = view.historyError || view.nextBefore !== null;
    if (!showMore && document.activeElement === view.more) {
        view.details.querySelector('summary').focus({ preventScroll: true });
    }
    view.more.hidden = !showMore;
    view.more.textContent = view.historyError ? 'Retry history' : 'Load earlier reports';
}

async function loadHistory(view, before = null) {
    if (view.historyLoading) return;
    view.historyLoading = true;
    view.more.setAttribute('aria-disabled', 'true');
    const latestReport = view.spot.report_id ?? view.spot.reported_at;
    const query = before ? `?before=${encodeURIComponent(before)}` : '';
    const path = `/api/spots/${encodeURIComponent(view.spot.id)}/history${query}`;

    if (view.historyFor === undefined && !view.historyError) view.historyMessage.textContent = 'Loading history…';
    try {
        const { reports, next_before } = await requestJSON(path);
        if (before) {
            view.reports.push(...reports);
            view.nextBefore = next_before;
        } else {
            const oldest = reports.at(-1)?.id;
            const overlap = view.reports.findIndex((report) => report.id === oldest);
            if (overlap >= 0) {
                // Keep older pages already loaded when the latest page still overlaps them.
                view.reports = reports.concat(view.reports.slice(overlap + 1));
            } else {
                view.reports = reports;
                view.nextBefore = next_before;
            }
            view.historyFor = latestReport;
        }
        view.historyError = false;
    } catch {
        view.historyError = true;
    } finally {
        view.historyLoading = false;
        view.more.removeAttribute('aria-disabled');
        renderHistory(view);
    }
}

function syncOpenHistories() {
    for (const view of spotViews.values()) {
        const latestReport = view.spot.report_id ?? view.spot.reported_at;
        if (view.details.open && !view.card.hidden && view.historyFor !== latestReport) {
            void loadHistory(view);
        }
    }
}

function renderSpots(data) {
    updateCatalog(data);
    for (const spot of data) {
        const view = spotViews.get(spot.id);
        if (!view.spot || view.spot.report_id !== spot.report_id || view.spot.reported_at !== spot.reported_at) {
            view.status.textContent = occupancy[spot.status] ?? 'No reports yet';
            view.status.dataset.status = spot.status ?? '';
            view.time.dateTime = spot.reported_at ?? '';
            view.time.title = spot.reported_at ? reportDate.format(new Date(spot.reported_at)) : '';
            view.time.parentElement.hidden = !spot.reported_at;
        }
        view.spot = spot;
    }
    updatePresentation();
    syncOpenHistories();
}

async function refreshBoard() {
    try {
        const data = await requestJSON('/api/spots');
        renderSpots(data.spots);
        connection.textContent = 'Connected';
        replica.textContent = data.replica;
        const now = new Date();
        lastRefresh.dateTime = now.toISOString();
        lastRefresh.textContent = now.toLocaleTimeString();
        boardMessage.textContent = '';
    } catch {
        connection.textContent = 'Refresh failed';
        failedRefreshes.textContent = ++failures;
        if (!boardMessage.textContent.startsWith('Refresh failed')) {
            boardMessage.textContent = spots.hidden
                ? 'Refresh failed. The study spots are temporarily unavailable.'
                : 'Refresh failed. Showing the last loaded reports.';
        }
    }
}

async function refresh() {
    if (!refreshInProgress) {
        refreshInProgress = refreshBoard().finally(() => { refreshInProgress = undefined; });
    }
    await refreshInProgress;
}

function poll() {
    if (!document.hidden && !submit.disabled) void refresh();
}

function startPolling() {
    poll();
    refreshTimer = setInterval(poll, 2500);
}

toggleUpdates.addEventListener('click', () => {
    live = !live;
    toggleUpdates.setAttribute('aria-pressed', String(live));
    clearInterval(refreshTimer);
    if (live) startPolling();
});

seatsOnly.addEventListener('change', () => {
    updatePresentation();
    syncOpenHistories();
});

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const fields = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    formMessage.textContent = '';
    try {
        await refreshInProgress;
        await requestJSON('/api/reports', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fields),
        });
        formMessage.textContent = 'Report saved. Thank you!';
        form.reset();
    } catch {
        formMessage.textContent = 'Could not confirm your report. Check the board before trying again.';
    } finally {
        await refresh();
        submit.disabled = false;
    }
});

toggleUpdates.hidden = false;
startPolling();
setInterval(updatePresentation, 1000);
