const spots = document.querySelector('#spots');
const template = document.querySelector('#spot-template');
const form = document.querySelector('#report');
const spotSelect = document.querySelector('#spot-id');
const submit = form.querySelector('button');
const formMessage = document.querySelector('#form-message');
const boardMessage = document.querySelector('#board-message');
const toggleUpdates = document.querySelector('#toggle-updates');
const connection = document.querySelector('#connection-state');
const replica = document.querySelector('#replica');
const lastRefresh = document.querySelector('#last-refresh');
const failedRefreshes = document.querySelector('#failed-refreshes');
const occupancy = { quiet: 'Quiet', 'some-seats': 'Some seats', full: 'Full' };
const reportDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
let live = true;
let refreshTimer;
let refreshInProgress;
let failures = 0;
let lastBoard;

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

function renderSpots(data) {
    const cards = data.map((spot) => {
        const card = template.content.firstElementChild.cloneNode(true);
        card.querySelector('h3').textContent = spot.name;
        card.querySelector('.location').textContent = spot.location;
        const status = card.querySelector('.occupancy');
        status.textContent = occupancy[spot.status] ?? 'No reports yet';
        if (spot.reported_at) {
            status.dataset.status = spot.status;
            const time = card.querySelector('time');
            time.dateTime = spot.reported_at;
            time.textContent = reportDate.format(new Date(spot.reported_at));
            time.parentElement.hidden = false;
        }
        return card;
    });
    spots.replaceChildren(...cards);

    if (form.hidden) {
        spotSelect.append(...data.map((spot) => new Option(spot.name, spot.id)));
        spots.hidden = false;
        form.hidden = false;
    }
}

async function refreshBoard() {
    try {
        const data = await requestJSON('/api/spots');
        const board = JSON.stringify(data.spots);
        if (board !== lastBoard) {
            renderSpots(data.spots);
            lastBoard = board;
        }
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
