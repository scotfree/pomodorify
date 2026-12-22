// Juggler's track page: a copy of the track app (frontend/track/track.js, which has
// the layout notes) with its own data. It differs in what a session is logged to:
//   - The page is for one space (bottom of the page, or ?space=). Project lists that
//     space's projects from Juggler's settings, and Issue shows titles only.
//   - Sessions go to Juggler's session log (../session-log.js), not to running totals.
//   - Timing an issue that isn't in Juggler adds it there. So does creating one, whose
//     form also has a description and a When.

import { formatDuration, selectTracksForDuration } from '../../utils.js';
import { createAuth, STORAGE_KEYS } from './auth.js';
import { createSpotifyApi } from './spotify-api.js';
import { createSpotifyPlayback } from './playback/spotify.js';
import { createSession, formatClock, remainingMs } from '../../track/session.js';
import { partitionPlaylists, orderReplays, SAVED_PREFIX } from './playlists.js';
import { createGithubSettings } from '../../track/github/settings.js';
import { createGithubApi } from '../../track/github/api.js';
import { describeTarget } from '../../track/github/hours-target.js';
import { createGithubLogger } from '../../track/loggers/github.js';
import { NEW_ISSUE, DEFAULT_ISSUE_TYPE, defaultRepoId } from '../../track/github/picker.js';
import { createPlaylistStore } from './store.js';
import { filterTracks, rejection, searchQuery, describeSearchOptions, describeShared, SONG_RANGE } from './search.js';
import { buildPlaylist, parseLines, fetchSpotifyTitle, FILLER_QUERY } from './build.js';
import { parseLabels, fetchIssueLabels, formatLabelCounts } from './labels.js';
import { createKeepAwake } from './keep-awake.js';
import { issueNames, splitIssues } from './picker.js';
import { enhanceSelect } from '../combo.js';
import { createJugglerStorage } from '../storage.js';
import { createSessionLog, totalsByTask, describeSessions, sessionsToCsv, sessionsToJson } from '../session-log.js';
import { createSettingsStore, projectKey } from '../settings.js';
import { SPACE_KEY, chooseSpace, projectsIn } from '../space.js';
import { createPlanApi, issueDeadline } from '../plan-api.js';
import { createItemStore } from '../store.js';
import { SOMEDAY, localDay } from '../when.js';
import { createWhenPicker } from '../when-picker.js';
import { takeStart, choosePlaylist, LAST_PLAYLIST_KEY, LAST_PROJECT_KEY } from '../handoff.js';

const REPLAY_ORDER_KEY = 'juggler_track_replay_order';

const CLIENT_ID = 'bac207f49dc041e0a2e8a92691c7a23a';
const REDIRECT_URI = window.location.hostname === '127.0.0.1'
    ? `http://${window.location.host}/juggler/track/index.html`
    : 'https://pomodorifi.es/juggler/track/index.html';

const BACKGROUNDS = [
    '../../assets/tta_icetroid.jpg',
    '../../assets/robots.jpeg',
    '../../assets/ringscape.jpeg',
    '../../assets/suits.jpeg',
    '../../assets/redcity.jpeg',
    '../../assets/tta_city.jpg',
    '../../assets/tta_city2.jpg',
];

const SCREENS = ['login-screen', 'home-screen', 'playlist-screen'];

// U+FE0E asks for the plain glyph, not a colour emoji.
const CONTROLS = [
    { action: 'prev', label: '⏮︎', title: 'Previous track' },
    { action: 'toggle', label: '⏸︎', title: 'Pause' },
    { action: 'stop', label: '⏹︎', title: 'Stop' },
    { action: 'next', label: '⏭︎', title: 'Next track' },
];

// Spotify playlists in the Pomodoro dropdown have this value prefix.
const SPOTIFY_VALUE = 'spotify:';

const $ = (id) => document.getElementById(id);

const auth = createAuth({ clientId: CLIENT_ID, redirectUri: REDIRECT_URI });
const api = createSpotifyApi(auth.getToken);
const playback = createSpotifyPlayback({ getToken: auth.getToken, name: 'Pomodorify' });
const playlists = createPlaylistStore();
const keepAwake = createKeepAwake();
const sessionLog = createSessionLog();
const settings = createSettingsStore().load();
const jugglerStorage = createJugglerStorage();

const CREATED_LABEL = { name: 'pomodorify created', color: 'e4572e', description: 'Created from Pomodorify' };
const githubSettings = createGithubSettings(jugglerStorage);
const githubApi = createGithubApi(githubSettings.getToken);
const githubLogger = createGithubLogger({ api: githubApi, getFieldNames: githubSettings.getFieldNames, storage: jugglerStorage });
const planApi = createPlanApi(githubApi);

let space = '';            // the current space's name

// GitHub data, loaded once a token is set. issues and ids: keyed by projectKey.
// plan, items: Juggler's to-dos; plan is null until they're loaded.
let github = { viewer: null, issues: new Map(), ids: new Map(), plan: null, items: [] };
let createInfo = null;     // getRepoCreateInfo() for the new-issue form's repo
let newIssueWhen = SOMEDAY;
const joining = new Set();  // ids of issues being added to Juggler, so starting at once can't reset When
let pageHiding = false;    // set on pagehide so the GitHub write uses keepalive

let me = null;             // GET /me
let spotifySources = [];   // the user's own playlists (FROM PLAYLIST)
let spotifySaved = [];     // POMO_ playlists in Spotify, in replay order
let selectedId = null;     // the local playlist chosen in the Pomodoro panel
let viewedId = null;       // the playlist on the playlist screen
let playerReady = false;
let playerStarting = false;

let session = null;
let sessionLabel = '';     // what the session logs to (title or issue label)
let sessionTracks = [];
let runningId = null;      // the playlist being played
let current = { index: -1, startedAtMs: 0 };  // track position, in session-clock time
let playing = false;
let ticker = null;

// Labels: an issue's labels, fetched when it's chosen, and the session's.
const issueLabels = new Map();  // issue id -> label names
let sessionPlaylistId = null;
let sessionLabels = null;       // names, or a promise while an issue's are loading

// --- screens ---

function showScreen(id) {
    for (const screen of SCREENS) $(screen).hidden = screen !== id;
    $('space-row').hidden = id === 'login-screen' || spaceNames().length === 0;
    $('space-note').hidden = id === 'login-screen' || settings.spaces.length > 0;
    window.scrollTo(0, 0);
}

const isRunning = () => Boolean(session && !session.isFinished());

function setRandomBackground() {
    const bg = BACKGROUNDS[Math.floor(Math.random() * BACKGROUNDS.length)];
    $('bg').style.backgroundImage =
        `linear-gradient(rgba(25, 25, 35, 0.4), rgba(25, 25, 35, 0.4)), url('${bg}')`;
}

function setNote(id, text) {
    $(id).textContent = text || '';
    $(id).hidden = !text;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Options of `.end-first` selects show the end of their text when cut off
// (CSS direction: rtl). The LRM marks keep punctuation like "(25:00)" in place.
const endFirst = (text, value) => new Option(`\u200E${text}\u200E`, value);

function totalMs(tracks) {
    return tracks.reduce((sum, t) => sum + t.duration_ms, 0);
}

function minutesSetting() {
    return parseInt($('duration').value, 10) || 25;
}

function today() {
    return new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// --- Pomodoro panel: playlist choice and Start ---

// Local playlists (newest first), then POMO_ playlists in Spotify that aren't
// copied in yet. Choosing one of those copies it in (loadSpotifySaved), so it
// can be started inside the click with nothing left to load.
function renderPlaylists() {
    const list = playlists.list();
    if (!list.some(p => p.id === selectedId)) selectedId = null;
    const select = $('replay-select');
    const spotifyOnly = spotifySaved.filter(p => !playlists.findBySpotifyId(p.id));
    const group = document.createElement('optgroup');
    group.label = 'Saved in Spotify';
    group.append(...spotifyOnly.map(p => endFirst(p.name, SPOTIFY_VALUE + p.id)));
    select.replaceChildren(
        new Option(list.length || spotifyOnly.length ? 'Playlist' : 'Playlist (none yet: create one below)', ''),
        ...list.map(p => endFirst(`${p.name} (${formatDuration(totalMs(p.tracks))})`, p.id)),
        ...(spotifyOnly.length ? [group] : []));
    select.value = selectedId ?? '';
    renderStartButtons();
}

function renderStartButtons() {
    $('view-button').disabled = !selectedId;
    $('start-button').disabled = !(playerReady && selectedId && !isRunning());
    $('playlist-start-button').disabled = !(playerReady && viewedId && !isRunning());
}

async function onPlaylistChoice() {
    const value = $('replay-select').value;
    if (!value.startsWith(SPOTIFY_VALUE)) {
        selectedId = value || null;
        renderStartButtons();
        return;
    }
    selectedId = null;
    renderStartButtons();
    const spotifyId = value.slice(SPOTIFY_VALUE.length);
    const saved = spotifySaved.find(p => p.id === spotifyId);
    setNote('player-note', 'Loading the playlist from Spotify…');
    try {
        const tracks = await api.getPlaylistTracks(spotifyId);
        if (tracks.length === 0) throw new Error('it has no tracks');
        const copy = playlists.findBySpotifyId(spotifyId) ?? playlists.save({
            name: saved?.name ?? 'Spotify playlist',
            tracks,
            source: { kind: 'spotify' },
            spotifyId,
        });
        selectedId = copy.id;
        setNote('player-note', '');
    } catch (error) {
        console.error(error);
        setNote('player-note', `Couldn't load that playlist: ${error.message}`);
    }
    renderPlaylists();
}

// The user's playlists: their own (FROM PLAYLIST) and the POMO_ ones.
async function loadSpotifyPlaylists() {
    try {
        const { sources, saved } = partitionPlaylists(await api.getPlaylists());
        spotifySources = sources;
        const { ordered, order } = orderReplays(saved, readReplayOrder());
        localStorage.setItem(REPLAY_ORDER_KEY, JSON.stringify(order));
        spotifySaved = ordered;
    } catch (error) {
        console.error(error);
        setNote('player-note', `Couldn't load your Spotify playlists: ${error.message}`);
    }
    renderPlaylists();
}

function readReplayOrder() {
    try {
        const stored = JSON.parse(localStorage.getItem(REPLAY_ORDER_KEY));
        return Array.isArray(stored) ? stored : [];
    } catch {
        return [];
    }
}

// --- playlist screen ---

function sourceText(p) {
    if (p.source?.kind === 'search') return `Search “${p.source.query}” · ${describeSearchOptions(p.source.options)}`;
    if (p.source?.kind === 'playlist') return [`Playlist “${p.source.name}”`, ...describeShared(p.source.options)].join(' · ');
    if (p.source?.kind === 'list') return ['List', ...describeShared(p.source.options)].join(' · ');
    if (p.source?.kind === 'spotify') return 'Saved in Spotify';
    return '—';
}

const spotifyUrl = (uri) => `https://open.spotify.com/${uri.split(':').slice(1).join('/')}`;

function trackLink(track) {
    const a = el('a', '', track.name);
    a.href = spotifyUrl(track.uri);
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
}

function trackRow(track, index) {
    const row = el('div', 'track-item');
    if (viewedId === runningId && isRunning() && index === current.index) row.classList.add('current');
    const info = el('div', 'track-info');
    const name = el('div', 'track-name');
    name.append(trackLink(track));
    info.append(name, el('div', 'track-artist', track.artist));
    row.append(info, el('div', 'track-duration', formatDuration(track.duration_ms)));
    return row;
}

function openPlaylist(id) {
    viewedId = id;
    renderPlaylistScreen();
    showScreen('playlist-screen');
}

function renderPlaylistScreen() {
    const p = playlists.get(viewedId);
    if (!p) return;
    $('playlist-name').value = p.name;
    $('playlist-source').textContent = sourceText(p);
    $('playlist-length').textContent = formatDuration(totalMs(p.tracks));
    $('playlist-count').textContent = String(p.tracks.length);
    const labels = formatLabelCounts(p.labels);
    $('playlist-labels-list').textContent = labels;
    $('playlist-labels').hidden = !labels;
    $('playlist-tracks').replaceChildren(...p.tracks.map(trackRow));
    $('save-spotify-button').hidden = Boolean(p.spotifyId);
    $('open-spotify-link').hidden = !p.spotifyId;
    if (p.spotifyId) $('open-spotify-link').href = `https://open.spotify.com/playlist/${p.spotifyId}`;

    const playingThis = isRunning() && runningId === p.id;
    $('playlist-task').textContent = playingThis ? `Playing now. ${loggingText(sessionTarget)}`
        : isRunning() ? 'Another playlist is playing.'
            : loggingText(chooseLogTarget(), true);
    renderStartButtons();
}

// Export mode: writes the playlist to the user's Spotify account (POMO_ name,
// so the root app's dropdown leaves it out).
async function saveToSpotify() {
    const p = playlists.get(viewedId);
    if (!p || p.spotifyId) return;
    const button = $('save-spotify-button');
    button.disabled = true;
    try {
        const name = p.name.startsWith(SAVED_PREFIX) ? p.name : `${SAVED_PREFIX}${p.name}`;
        const { id } = await api.savePlaylistWithId(name, p.tracks.map(t => t.uri));
        if (id) playlists.setSpotifyId(p.id, id);
        renderPlaylistScreen();
    } catch (error) {
        console.error(error);
        alert(`Couldn't save to Spotify: ${error.message}`);
    } finally {
        button.disabled = false;
    }
}

function renamePlaylist() {
    const name = $('playlist-name').value.trim();
    if (!name) return;
    playlists.rename(viewedId, name);
    renderPlaylists();
    renderPlaylistScreen();
}

function deletePlaylist() {
    const p = playlists.get(viewedId);
    if (!p) return;
    if (isRunning() && runningId === p.id) {
        alert('Stop the session first.');
        return;
    }
    if (!confirm(`Delete the playlist "${p.name}"? Logged time isn't affected.${p.spotifyId ? ' It stays in Spotify.' : ''}`)) return;
    playlists.remove(p.id);
    viewedId = null;
    renderPlaylists();
    showScreen('home-screen');
}

// --- the three sources: Search, Playlist, List ---

// The Live / Covers row in the Create panel: all three sources use it.
function sharedOptions() {
    return {
        live: $('opt-live').checked,
        covers: $('opt-covers').checked,
    };
}

function sharedSummary() {
    const o = sharedOptions();
    return [`${minutesSetting()} min`, o.live ? 'with live' : 'no live', o.covers ? 'with covers' : 'no covers'].join(' · ');
}

function readSearchOptions() {
    return {
        minMinutes: parseFloat($('search-min').value),
        maxMinutes: parseFloat($('search-max').value),
        instrumental: $('opt-instrumental').checked,
        explicit: $('opt-explicit').checked,
        ...sharedOptions(),
    };
}

// Saves a new playlist, selects it, and opens it.
function savedAndOpened(fields, dialog) {
    const saved = playlists.save(fields);
    $(dialog).close();
    selectedId = saved.id;
    renderPlaylists();
    openPlaylist(saved.id);
}

// Searches Spotify (up to 50 results), keeps those that fit the options,
// fits them to the Minutes setting, saves the playlist and opens it.
async function createSearch() {
    const query = $('search-input').value.trim();
    if (!query) {
        setNote('search-status', 'Please enter a search.');
        return;
    }
    const minutes = minutesSetting();
    const options = readSearchOptions();
    const button = $('search-create-button');
    button.disabled = true;
    setNote('search-status', 'Searching…');
    try {
        const found = filterTracks(await api.searchTracks(searchQuery(query, options)), query, options);
        if (found.length === 0) {
            setNote('search-status', 'No tracks fit. Try another search or a wider length range.');
            return;
        }
        savedAndOpened({
            name: $('search-name').value.trim() || `${query} · ${minutes} min · ${today()}`,
            query,
            minutes,
            tracks: selectTracksForDuration(found, minutes),
            source: { kind: 'search', query, options },
        }, 'search-dialog');
        $('search-name').value = '';
    } catch (error) {
        console.error(error);
        setNote('search-status', `Spotify search failed: ${error.message}`);
    } finally {
        button.disabled = false;
    }
}

// FROM PLAYLIST: one of the user's own Spotify playlists as the pool.
function openSource() {
    const select = $('source-select');
    const previous = select.value;
    select.replaceChildren(
        new Option(spotifySources.length ? 'Your Spotify playlist' : 'Your Spotify playlist (none found)', ''),
        ...spotifySources.map(p => endFirst(p.name, p.id)));
    select.value = spotifySources.some(p => p.id === previous) ? previous : '';
    $('source-shared').textContent = `${sharedSummary()}. Shuffled and fitted to the length.`;
    setNote('source-status', '');
    $('source-create-button').disabled = false;
    $('source-dialog').showModal();
}

async function createFromSource() {
    const select = $('source-select');
    const playlist = spotifySources.find(p => p.id === select.value);
    if (!playlist) {
        setNote('source-status', 'Please choose a playlist.');
        return;
    }
    const minutes = minutesSetting();
    const options = sharedOptions();
    const button = $('source-create-button');
    button.disabled = true;
    setNote('source-status', 'Loading…');
    try {
        // Only length limits that a playlist the user chose would never hit.
        const range = { minMinutes: 0, maxMinutes: 600, explicit: true, ...options };
        const found = filterTracks(await api.getPlaylistTracks(playlist.id), '', range);
        if (found.length === 0) {
            setNote('source-status', 'No tracks fit. Try allowing live versions or covers.');
            return;
        }
        savedAndOpened({
            name: $('source-name').value.trim() || `${playlist.name} · ${minutes} min · ${today()}`,
            minutes,
            tracks: selectTracksForDuration(found, minutes),
            source: { kind: 'playlist', name: playlist.name, options },
        }, 'source-dialog');
        $('source-name').value = '';
    } catch (error) {
        console.error(error);
        setNote('source-status', `Couldn't read that playlist: ${error.message}`);
    } finally {
        button.disabled = false;
    }
}

// FROM LIST: each line is searched on Spotify (one page of 10) and the first
// track that fits is taken. See build.js.
async function searchSong(query) {
    const tracks = await api.searchTracks(query, { pages: 1 });
    const options = { ...SONG_RANGE, explicit: true, ...sharedOptions() };
    // The bluegrass filler is any instrumental bluegrass, not one song.
    const text = query === FILLER_QUERY ? '' : query;
    return {
        results: tracks.map((track) => {
            const reason = rejection(track, text, options);
            return reason ? { id: track.uri, name: track.name, reason } : { track };
        }),
    };
}

let built = null;  // the playlist the last build saved

function openBuild() {
    $('build-input').hidden = false;
    $('build-output').hidden = true;
    $('build-duration-note').textContent = `${sharedSummary()}. Lines are picked at random; only the ones needed are searched.`;
    $('build-dialog').showModal();
    $('build-title').focus();
}

function syncSliders(changed) {
    const min = $('search-min');
    const max = $('search-max');
    if (parseFloat(min.value) > parseFloat(max.value)) {
        if (changed === min) max.value = min.value;
        else min.value = max.value;
    }
    $('search-min-value').textContent = min.value;
    $('search-max-value').textContent = max.value;
}

function openSearch() {
    syncSliders();
    $('search-shared').textContent = sharedSummary();
    setNote('search-status', '');
    $('search-create-button').disabled = false;
    $('search-dialog').showModal();
    $('search-input').focus();
}

function trackItem(track, prefix = '') {
    const li = el('li');
    if (prefix) li.append(prefix);
    li.append(trackLink(track), ` — ${track.artist} (${formatDuration(track.duration_ms)})`);
    return li;
}

function renderLogEntry(entry) {
    const li = el('li');
    const steps = el('ul');
    if (entry.kind === 'line') {
        li.append(el('div', 'line', entry.line));
        if (entry.spotify) steps.append(el('li', '', `Spotify link → “${entry.spotify}”`));
        if (entry.query) {
            const searched = el('li', '', 'Searched ');
            searched.append(el('code', '', entry.query));
            steps.append(searched);
        }
        for (const r of entry.rejected) steps.append(el('li', 'skip', `Skipped “${r.name}”: ${r.reason}`));
        if (entry.pick) steps.append(trackItem(entry.pick, 'Picked '));
        else if (entry.error) steps.append(el('li', 'fail', `Failed: ${entry.error}. Line skipped.`));
        else steps.append(el('li', 'fail', 'Nothing usable found. Line skipped.'));
    } else if (entry.kind === 'unused') {
        const details = el('details', 'muted');
        details.append(el('summary', '', `${entry.count} line${entry.count === 1 ? '' : 's'} not needed this time`));
        const list = el('ul');
        for (const line of entry.lines) list.append(el('li', '', line));
        details.append(list);
        li.append(details);
    } else if (entry.source === 'results') {
        li.append(el('div', 'line', 'Not long enough yet: filled from the other results of these searches'));
        for (const t of entry.picks) steps.append(trackItem(t));
        if (entry.picks.length === 0) steps.append(el('li', 'muted', 'None left to use.'));
    } else {
        li.append(el('div', 'line', 'Still not long enough: random instrumental bluegrass'));
        const searched = el('li', '', 'Searched ');
        searched.append(el('code', '', entry.query));
        steps.append(searched);
        for (const t of entry.picks) steps.append(trackItem(t));
        if (entry.error) steps.append(el('li', 'fail', `Failed: ${entry.error}`));
        else if (entry.picks.length === 0) steps.append(el('li', 'fail', 'Nothing usable found.'));
    }
    li.append(steps);
    return li;
}

async function createBuild() {
    const lines = parseLines($('build-lines').value);
    if (lines.length === 0) {
        alert('Please enter at least one song.');
        return;
    }
    const minutes = minutesSetting();
    const title = $('build-title').value.trim() || `List · ${minutes} min · ${today()}`;

    $('build-input').hidden = true;
    $('build-output').hidden = false;
    $('build-log').replaceChildren();
    $('build-result').hidden = true;
    $('build-show-button').hidden = true;
    $('build-close-button').disabled = true;
    $('build-status').textContent = `Building “${title}” (${minutes} min) from ${lines.length} line${lines.length === 1 ? '' : 's'}…`;
    built = null;

    try {
        const { tracks, totalMs: length } = await buildPlaylist({
            lines,
            minutes,
            searchSong,
            spotifyTitle: (id) => fetchSpotifyTitle(id),
            onLog: (entry) => $('build-log').append(renderLogEntry(entry)),
        });
        const result = $('build-result');
        result.replaceChildren();
        if (tracks.length === 0) {
            result.append(el('p', 'fail', 'Nothing usable was found, so nothing was saved.'));
        } else {
            built = playlists.save({ name: title, minutes, tracks, source: { kind: 'list', options: sharedOptions() } });
            selectedId = built.id;
            renderPlaylists();
            const saved = el('p');
            saved.append('Saved ', el('strong', '', `“${built.name}”`),
                ` · ${tracks.length} tracks · ${formatDuration(length)}`);
            result.append(saved);
            $('build-show-button').hidden = false;
        }
        result.hidden = false;
        $('build-status').textContent = 'Done. Here\'s what happened:';
    } catch (error) {
        console.error(error);
        $('build-status').textContent = `Stopped: ${error.message}. Nothing was saved.`;
    } finally {
        $('build-close-button').disabled = false;
    }
}

function showBuilt() {
    $('build-dialog').close();
    if (built) openPlaylist(built.id);
}

// --- Tasks panel: logged time, Export, Clear ---

// "internal · Fix the map", or just the task if it has no project.
const taskLabel = ({ project, task }) => (project ? `${project} · ${task}` : task);

const spaceSessions = () => sessionLog.inSpace(space);

function renderTotals() {
    const totals = totalsByTask(spaceSessions());
    $('totals-empty').hidden = totals.length > 0;
    $('totals-body').replaceChildren(...totals.map((total) => {
        const row = el('tr');
        row.append(el('td', '', taskLabel(total)), el('td', '', total.hours.toFixed(2)));
        return row;
    }));
    // Earlier tasks that aren't issues, offered when typing one.
    $('project-list').replaceChildren(...totals.filter(t => !t.project && !t.issue).map(t => new Option(t.task)));
}

function download(filename, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

const describeSpace = () => `${space ? `${space}: ` : ''}${describeSessions(spaceSessions())}`;

function openExport() {
    const any = spaceSessions().length > 0;
    $('export-summary').textContent = any ? `${describeSpace()}.` : 'Nothing logged yet.';
    $('export-download-button').disabled = !any;
    $('export-dialog').showModal();
}

function exportTotals() {
    const format = document.querySelector('input[name="export-format"]:checked').value;
    const name = `juggler-sessions${space ? `-${space.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`;
    if (format === 'json') download(`${name}.json`, sessionsToJson(spaceSessions()), 'application/json');
    else download(`${name}.csv`, sessionsToCsv(spaceSessions()), 'text/csv');
    $('export-dialog').close();
}

function openClear() {
    const any = spaceSessions().length > 0;
    $('clear-summary').textContent = any ? `Delete ${describeSpace()}?` : 'Nothing logged yet.';
    $('clear-confirm-button').disabled = !any;
    $('clear-dialog').showModal();
}

function clearTotals() {
    sessionLog.clearSpace(space);
    renderTotals();
    $('clear-dialog').close();
}

// --- playlists file ---

function exportPlaylists() {
    download('juggler-playlists.json', playlists.exportJson(), 'application/json');
}

async function importPlaylists(event) {
    const file = event.target.files[0];
    event.target.value = '';  // so picking the same file again still fires `change`
    if (!file) return;
    try {
        const added = playlists.importJson(await file.text());
        setNote('playlists-status', `Loaded ${added} playlist${added === 1 ? '' : 's'}.`);
        renderPlaylists();
    } catch (error) {
        console.error(error);
        setNote('playlists-status', `Couldn't load that file: ${error.message}`);
    }
}

// --- GitHub: settings, Project/issue pickers, new issue ---

function renderGithubSettings() {
    $('github-fields').value = githubSettings.getFieldNames().join(', ');
    $('github-token').value = '';
    $('github-status').textContent = !githubSettings.getToken() ? 'No token set.'
        : github.viewer ? `Connected as ${github.viewer.login}.` : 'Token set.';
}

async function loadGithub() {
    github = { viewer: null, issues: new Map(), ids: new Map(), plan: null, items: [] };
    setNote('github-note', '');
    if (githubSettings.getToken()) {
        try {
            github.viewer = await githubApi.getViewer();
            await loadPlan();
        } catch (error) {
            console.error(error);
            setNote('github-note', `GitHub unavailable: ${error.message}`);
        }
        retryGithubPending();
    } else {
        setNote('github-note', 'Add a GitHub token in Settings to pick issues.');
    }
    renderProjectOptions();
    renderGithubSettings();
}

// Juggler's to-dos, to list them first and to know which issues it already has.
async function loadPlan() {
    const plan = await planApi.getPlan();
    if (!plan) return;  // Juggler hasn't been set up; nothing to add issues to
    const startedAt = Date.now();
    const loaded = await planApi.loadItems(plan);
    const store = createItemStore();
    store.setLoaded(loaded, startedAt);
    github.items = store.items();
    github.plan = plan;
}

// Timing an issue that isn't in Juggler adds it, on its own deadline or to Someday.
// A new issue comes with the When chosen in its form.
async function addToJuggler(issue, when = '') {
    if (!github.plan || joining.has(issue.id) || github.items.some(i => i.issueId === issue.id)) return;
    joining.add(issue.id);
    try {
        const full = await planApi.getIssue(issue);
        const item = await planApi.pullIn(github.plan, full, when || issueDeadline(full) || SOMEDAY);
        createItemStore().put(item);
        github.items = [...github.items, item];
    } catch (error) {
        console.error('Adding to Juggler failed:', error);
        setNote('github-note', `Couldn't add the issue to Juggler: ${error.message}`);
    } finally {
        joining.delete(issue.id);
    }
}

async function retryGithubPending() {
    if (githubLogger.pendingCount() === 0) return;
    const done = await githubLogger.retryPending();
    const left = githubLogger.pendingCount();
    if (done > 0 || left > 0) {
        setNote('github-note', `Sent ${done} earlier GitHub update(s)${left ? `; ${left} still waiting` : ''}.`);
    }
}

function saveGithubSettings() {
    const token = $('github-token').value.trim();
    if (token) githubSettings.setToken(token);
    githubSettings.setFieldNames($('github-fields').value);
    loadGithub();
}

function removeGithubToken() {
    githubSettings.clearToken();
    loadGithub();
}

// --- space ---

// The settings' spaces, plus any that only logged work still uses (a renamed space,
// or '' for a repo that's in none), so that work can always be seen and exported.
function spaceNames() {
    return [...new Set([...settings.spaces.map(s => s.name), ...sessionLog.list().map(s => s.space)])];
}

function renderSpaces() {
    $('space-select').replaceChildren(...spaceNames().map(name => new Option(name || 'Other', name)));
    $('space-select').value = space;
}

// Remembered, and kept in the URL if it was given there, so a reload agrees.
function setSpace(name) {
    space = name;
    if (name) localStorage.setItem(SPACE_KEY, name);
    const url = new URL(window.location.href);
    if (url.searchParams.has('space')) {
        url.searchParams.set('space', name);
        window.history.replaceState({}, document.title, url);
    }
}

function onSpaceChange() {
    setSpace($('space-select').value);
    $('project-input').value = '';
    renderProjectOptions();
    renderTotals();
}

// --- project and issue pickers ---

function renderProjectOptions() {
    const select = $('project-select');
    const previous = select.value;
    const usable = githubSettings.getToken() ? projectsIn(settings, space) : [];
    select.replaceChildren(new Option('No project', ''), ...usable.map(p => new Option(p.name, projectKey(p))));
    select.value = usable.some(p => projectKey(p) === previous) ? previous : '';
    onProjectChange();
}

// The settings entry chosen, or null for No project.
function selectedProject() {
    const value = $('project-select').value;
    return value ? projectsIn(settings, space).find(p => projectKey(p) === value) ?? null : null;
}

function selectedIssues() {
    return github.issues.get($('project-select').value) ?? [];
}

// GitHub's id for an entry: its project if it has one, else its repo.
async function entryId(entry) {
    const key = projectKey(entry);
    if (!github.ids.has(key)) {
        github.ids.set(key, entry.project ? await planApi.projectId(entry.project) : await planApi.repoId(entry.repo));
    }
    return github.ids.get(key);
}

async function onProjectChange() {
    const entry = selectedProject();
    const value = $('project-select').value;
    $('project-input').hidden = Boolean(entry);
    $('issue-select').hidden = !entry;
    setNote('issue-note', '');
    renderTaskView();
    if (!entry) return;

    const select = $('issue-select');
    const lists = github.issues;  // replaced if GitHub is reloaded meanwhile
    if (!lists.has(value)) {
        select.replaceChildren(new Option('Issue (loading…)', ''));
        try {
            const id = await entryId(entry);
            lists.set(value, entry.project ? await githubApi.listProjectIssues(id) : await githubApi.listRepoIssues(id));
        } catch (error) {
            console.error(error);
            if ($('project-select').value === value) select.replaceChildren(new Option('Issue (failed to load)', ''));
            return;
        }
        if ($('project-select').value !== value || lists !== github.issues) return;  // changed while loading
    }
    renderIssueOptions();
}

function renderIssueOptions(selectedId = '') {
    const issues = selectedIssues();
    const names = issueNames(issues);
    const { mine, others } = splitIssues(issues, github.items, { today: localDay(), windowDays: settings.windowDays });
    const group = (label, list) => {
        const node = el('optgroup');
        node.label = label;
        node.append(...list.map(i => new Option(names.get(i.id), i.id)));
        return node;
    };
    $('issue-select').replaceChildren(
        new Option(issues.length ? 'Issue' : 'Issue (none open)', ''),
        new Option('+ New issue', NEW_ISSUE),
        ...(mine.length ? [group('In Juggler', mine)] : []),
        ...(others.length ? [group(mine.length ? 'Other issues' : 'Issues', others)] : []),
    );
    $('issue-select').value = selectedId;
    onIssueChange();
}

function selectedIssue() {
    const id = $('issue-select').value;
    return selectedIssues().find(i => i.id === id) ?? null;
}

async function onIssueChange() {
    const value = $('issue-select').value;
    setNote('issue-note', '');
    renderTaskView();
    if (value === NEW_ISSUE) {
        showNewIssueForm();
        return;
    }
    const issue = selectedIssue();
    if (!issue) return;
    setNote('issue-note', 'Checking hours fields…');
    try {
        const [target, labels] = await Promise.all([githubLogger.prepare(issue.id), labelsForIssue(issue.id)]);
        const labelText = labels.length ? ` Labels: ${labels.join(', ')}.` : ' No labels.';
        if ($('issue-select').value === issue.id) setNote('issue-note', describeTarget(target) + labelText);
    } catch (error) {
        console.error(error);
        setNote('issue-note', `Couldn't read the issue: ${error.message}`);
    }
}

// Cached per issue for the page's lifetime.
async function labelsForIssue(issueId) {
    if (!issueLabels.has(issueId)) issueLabels.set(issueId, await fetchIssueLabels(githubApi, issueId));
    return issueLabels.get(issueId);
}

const shortRepo = (name) => name.split('/')[1];

const newIssueWhenPicker = createWhenPicker($('new-issue-when'), setNewIssueWhen);

function setNewIssueWhen(when) {
    newIssueWhen = when;
    newIssueWhenPicker.set(when);
}

async function showNewIssueForm() {
    const entry = selectedProject();
    $('new-issue-title').value = '';
    $('new-issue-description').value = '';
    setNewIssueWhen(SOMEDAY);
    $('new-issue-estimate').value = '';
    setNote('new-issue-status', '');
    $('new-issue-repo').hidden = true;
    createInfo = null;
    $('new-issue-dialog').showModal();
    $('new-issue-title').focus();
    try {
        if (!entry.project) {
            await loadCreateInfo(await entryId(entry));
            return;
        }
        // Issues must live in a repo: the project's repo in the settings, else where
        // most of its issues are.
        const issues = selectedIssues();
        const repos = new Map(issues.map(i => [i.repoId, i.repo]));
        const preferred = entry.repo ? await planApi.repoId(entry.repo) : defaultRepoId(issues, []);
        if (entry.repo) repos.set(preferred, entry.repo);
        if (repos.size === 0) for (const r of await githubApi.listRepos()) repos.set(r.id, r.name);
        if (selectedProject() !== entry) return;
        $('new-issue-repo').replaceChildren(...[...repos].map(([id, name]) => new Option(shortRepo(name), id)));
        $('new-issue-repo').value = preferred ?? [...repos.keys()][0] ?? '';
        $('new-issue-repo').hidden = false;
        await loadCreateInfo($('new-issue-repo').value);
    } catch (error) {
        console.error(error);
        setNote('new-issue-status', `Couldn't load repo details: ${error.message}`);
    }
}

// Fills type, epic and estimate for the chosen repo. Personal repos have none of them.
async function loadCreateInfo(repoId) {
    createInfo = null;
    for (const id of ['new-issue-type', 'new-issue-epic', 'new-issue-estimate']) {
        $(id).hidden = true;
    }
    if (!repoId) return;
    try {
        const info = await githubApi.getRepoCreateInfo(repoId, CREATED_LABEL.name);
        const epics = info.org ? await githubApi.listOrgEpics(info.org) : [];
        if ($('new-issue-dialog').open && currentNewIssueRepo() !== repoId) return;  // repo changed meanwhile
        createInfo = { ...info, epics };

        if (info.issueTypes.length) {
            $('new-issue-type').replaceChildren(...info.issueTypes.map(t => new Option(t.name, t.id)));
            const task = info.issueTypes.find(t => t.name === DEFAULT_ISSUE_TYPE);
            if (task) $('new-issue-type').value = task.id;
            $('new-issue-type').hidden = false;
        }
        if (info.org) {
            $('new-issue-epic').replaceChildren(new Option('No epic', ''),
                ...epics.map(e => new Option(e.title, e.id)));
            $('new-issue-epic').hidden = false;
        }
        $('new-issue-estimate').hidden = !estimateField();
    } catch (error) {
        console.error(error);
        setNote('new-issue-status', `Couldn't load repo details: ${error.message}`);
    }
}

function currentNewIssueRepo() {
    const entry = selectedProject();
    return entry?.project ? $('new-issue-repo').value : github.ids.get(projectKey(entry));
}

function estimateField() {
    return createInfo?.numberFields.find(f => f.name.toLowerCase() === 'estimated hours') ?? null;
}

async function ensureCreatedLabel() {
    if (createInfo.labelId) return createInfo.labelId;
    createInfo.labelId = await githubApi.createLabel(
        createInfo.repoId, CREATED_LABEL.name, CREATED_LABEL.color, CREATED_LABEL.description);
    return createInfo.labelId;
}

async function createIssue() {
    const title = $('new-issue-title').value.trim();
    if (!title) {
        alert('Please enter an issue title.');
        return;
    }
    if (!createInfo) {
        alert('Still loading the repo details. Try again in a moment.');
        return;
    }
    const entry = selectedProject();
    const button = $('create-issue-button');
    button.disabled = true;
    setNote('new-issue-status', 'Creating…');
    try {
        const estimate = parseFloat($('new-issue-estimate').value);
        const field = estimateField();
        const when = newIssueWhen;
        const issue = await planApi.createIssue({
            repoId: createInfo.repoId,
            repo: createInfo.repo,
            title,
            body: $('new-issue-description').value.trim(),
            when,
            issueTypeId: $('new-issue-type').hidden ? null : $('new-issue-type').value,
            parentIssueId: $('new-issue-epic').hidden ? null : ($('new-issue-epic').value || null),
            projectId: entry.project ? await entryId(entry) : null,
            labelIds: [await ensureCreatedLabel()],
            assigneeIds: github.viewer ? [github.viewer.id] : [],
            issueFields: field && estimate > 0 ? [{ fieldId: field.id, numberValue: estimate }] : [],
        });
        const key = $('project-select').value;
        localStorage.setItem(LAST_PROJECT_KEY, key);
        github.issues.set(key, [issue, ...(github.issues.get(key) ?? [])]);
        renderIssueOptions(issue.id);
        $('new-issue-dialog').close();
        await addToJuggler(issue, when);
    } catch (error) {
        console.error(error);
        setNote('new-issue-status', `Couldn't create the issue: ${error.message}`);
    } finally {
        button.disabled = false;
    }
}

// What the session logs to: { label, space, project, task, issue }, where issue is
// null for No project. Returns null if an issue is required but not chosen yet.
function chooseLogTarget() {
    const entry = selectedProject();
    if (!entry) {
        const task = $('project-input').value.trim();
        return { label: task, space, project: '', task, issue: null };
    }
    const issue = selectedIssue();
    if (!issue) return null;
    const parts = { space, project: entry.name, task: issue.title };
    return { ...parts, label: taskLabel(parts), issue };
}

// The session log always gets the time. An issue also gets the hours on GitHub.
function sessionLogger({ space, project, task, issue }) {
    const startMs = Date.now();
    return {
        addHours(label, hours) {
            sessionLog.add({ space, project, task, issue: issue ? `${issue.repo}#${issue.number}` : '', startMs, endMs: Date.now(), hours });
            if (issue) logToGithub(issue, hours);
        },
    };
}

async function logToGithub(issue, hours) {
    const show = (text) => { $('session-github').textContent = text; };
    show('Updating GitHub…');
    try {
        const result = await githubLogger.log(issue.id, hours, { fresh: !pageHiding });
        if (result.kind === 'comment') show('Posted an hours-worked comment on the issue.');
        else if (result.kind === 'queued') show('GitHub update queued for next time.');
        else show(`${result.fieldName} is now ${result.value} h.`);
    } catch (error) {
        console.error(error);
        show(`GitHub update failed (${error.message}). It will be retried next time.`);
    }
}

// --- task VIEW: the GitHub issue, or the local task's details ---

function issueUrl(issue) {
    return `https://github.com/${issue.repo}/issues/${issue.number}`;
}

function renderTaskView() {
    $('task-view-button').disabled = Boolean(selectedProject()) && !selectedIssue();
}

function viewTask() {
    if (selectedProject()) {
        const issue = selectedIssue();
        if (issue) window.open(issueUrl(issue), '_blank', 'noopener');
        return;
    }
    $('task-title').value = $('project-input').value;
    $('task-dialog').showModal();
    $('task-title').focus();
}

// Closes on Esc (built in) and on a click outside the dialog's box. A click
// on the backdrop has the dialog itself as its target.
function lightDismiss(dialog, canClose = () => true) {
    dialog.addEventListener('click', (e) => {
        if (e.target !== dialog || !canClose()) return;
        const r = dialog.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) dialog.close();
    });
}

// --- tracked session ---

let sessionTarget = null;  // chooseLogTarget() at start, plus the labels typed

// "Logging to: X · labels: a, b" (#20). `before` words it for a session not started yet.
function loggingText(target, before = false) {
    if (!target) return 'Choose an issue on the home screen, or No Project.';
    if (!target.label) return before ? 'Not logging: no task title set.' : 'Not logging (no task title).';
    const labels = target.issue ? (issueLabels.get(target.issue.id) ?? []) : (target.labels ?? []);
    return `${before ? 'Will log to' : 'Logging to'}: ${target.label}${labels.length ? ` · labels: ${labels.join(', ')}` : ''}`;
}

function buildControls() {
    for (const container of document.querySelectorAll('[data-controls]')) {
        container.replaceChildren(...CONTROLS.map(({ action, label, title }) => {
            const button = el('button', '', label);
            button.dataset.action = action;
            button.title = title;
            button.setAttribute('aria-label', title);
            button.addEventListener('click', () => control(action));
            return button;
        }));
    }
}

function renderControls() {
    for (const button of document.querySelectorAll('[data-action="toggle"]')) {
        button.textContent = playing ? '⏸︎' : '▶︎';
        button.title = playing ? 'Pause' : 'Resume';
        button.setAttribute('aria-label', button.title);
    }
    if (mediaSession) mediaSession.playbackState = isRunning() ? (playing ? 'playing' : 'paused') : 'none';
}

// --- system media controls (media keys, Now Playing, headphones) ---

const mediaSession = 'mediaSession' in navigator ? navigator.mediaSession : null;

function setUpMediaSession() {
    if (!mediaSession) return;
    const handlers = {
        play: () => { if (!playing) control('toggle'); },
        pause: () => { if (playing) control('toggle'); },
        nexttrack: () => control('next'),
        previoustrack: () => control('prev'),
        stop: () => control('stop'),
    };
    for (const [action, handler] of Object.entries(handlers)) {
        try {
            mediaSession.setActionHandler(action, handler);
        } catch {
            // Not every browser supports every action.
        }
    }
}

function showNowPlaying(track) {
    if (!mediaSession || typeof MediaMetadata === 'undefined') return;
    mediaSession.metadata = track
        ? new MediaMetadata({ title: track.name, artist: track.artist, album: sessionLabel || 'Pomodorify', artwork: [{ src: 'icons/tomato.png', sizes: '192x192', type: 'image/png' }] })
        : null;
}

function control(action) {
    if (!isRunning()) return;
    if (action === 'toggle') (playing ? playback.pause() : playback.resume()).catch(console.error);
    else if (action === 'stop') stopSession();
    else if (action === 'next') playback.next().catch(console.error);
    else if (action === 'prev') playback.previous().catch(console.error);
}

// Runs inside the click handler with nothing awaited before playback.play(),
// so the browser counts the audio as user-initiated.
function startSession(playlistId) {
    const playlist = playlists.get(playlistId);
    if (!playlist || !playerReady || isRunning()) return;
    const target = chooseLogTarget();
    if (!target) {
        alert('Choose an issue (or create one) first, or pick No Project.');
        return;
    }
    if (!target.issue) target.labels = parseLabels($('labels-input').value);
    session = createSession({ project: target.label, logger: sessionLogger(target) });
    sessionTarget = target;
    sessionLabel = target.label;
    sessionPlaylistId = playlist.id;
    sessionLabels = target.issue
        ? (issueLabels.get(target.issue.id) ?? null)  // fetched below if not loaded yet
        : target.labels;
    sessionTracks = playlist.tracks;
    runningId = playlist.id;
    localStorage.setItem(LAST_PLAYLIST_KEY, playlist.id);
    current = { index: -1, startedAtMs: 0 };
    playing = false;

    $('running-task').textContent = loggingText(target);
    $('running-playlist').textContent = playlist.name;
    $('session-github').textContent = '';
    for (const id of ['session-track-name', 'now-track-name']) $(id).textContent = 'Starting…';
    for (const id of ['session-track-artist', 'now-track-artist']) $(id).textContent = '';
    // Keep the panel the same height while it swaps setup for the summary.
    $('pomo-running').style.minHeight = `${$('pomo-setup').offsetHeight}px`;
    $('pomo-setup').hidden = true;
    $('pomo-running').hidden = false;
    $('running-info').hidden = false;
    $('session-done').hidden = true;
    $('now-playing').classList.remove('parked');
    renderControls();
    renderSession();
    if (viewedId) renderPlaylistScreen();
    ticker = setInterval(renderSession, 500);

    playback.play(sessionTracks).catch((error) => {
        console.error(error);
        alert('Failed to start playback. Please try again.');
        endSession();
    });
    // Also in this click: keeps Safari from pausing the page between tracks
    // when it's in the background (see keep-awake.js).
    keepAwake.start();
    // After play(), so nothing is awaited before it. Readies a one-write log for pagehide.
    if (target.issue) {
        githubLogger.prepare(target.issue.id).catch(console.error);
        addToJuggler(target.issue);
    }
    $('space-select').disabled = true;
    if (sessionLabels === null) {
        sessionLabels = labelsForIssue(target.issue.id).catch((error) => {
            console.error(error);
            return [];
        });
    }
}

// Counts the session's labels against its playlist, if anything played.
// Synchronous when the labels are already known, so it works on pagehide.
function recordSessionLabels() {
    const playlistId = sessionPlaylistId;
    const labels = sessionLabels;
    sessionPlaylistId = null;
    if (!playlistId || !(session.elapsedMs() > 0)) return;
    const record = (names) => {
        if (names.length === 0) return;
        playlists.addLabels(playlistId, names);
        $('session-labels').textContent = `Playlist labels +1: ${names.join(', ')}`;
        $('session-labels').hidden = false;
        if (viewedId === playlistId) renderPlaylistScreen();
    };
    if (Array.isArray(labels)) record(labels);
    else labels?.then(record);
}

function finishSession() {
    const hours = session.finish();
    recordSessionLabels();
    return hours;
}

function onPlaybackChange(change) {
    if (!isRunning()) return;
    session.setPlaying(change.playing);
    playing = change.playing;
    renderControls();

    if (change.trackIndex !== current.index && change.trackIndex >= 0) {
        current = { index: change.trackIndex, startedAtMs: session.elapsedMs() };
        const track = sessionTracks[change.trackIndex];
        for (const id of ['session-track-name', 'now-track-name']) $(id).textContent = track.name;
        for (const id of ['session-track-artist', 'now-track-artist']) $(id).textContent = track.artist;
        showNowPlaying(track);
        if (viewedId === runningId) renderPlaylistScreen();
    }

    if (change.ended) endSession();
    else renderSession();
}

function renderSession() {
    if (!session) return;
    const elapsed = session.elapsedMs();
    if (current.index >= 0) {
        const total = totalMs(sessionTracks);
        const left = remainingMs(sessionTracks, current.index, elapsed - current.startedAtMs);
        $('session-progress').textContent =
            `Track ${current.index + 1} of ${sessionTracks.length} · ${formatClock(total - left)} / ${formatClock(total)}`;
    } else {
        $('session-progress').textContent = '';
    }
}

// Safe to call more than once: session.finish() only logs the first time.
function endSession() {
    if (!isRunning()) return;
    renderSession();
    const project = sessionLabel;
    $('session-labels').hidden = true;
    const hours = finishSession();
    clearInterval(ticker);
    ticker = null;
    keepAwake.stop();
    showNowPlaying(null);
    renderControls();

    $('space-select').disabled = false;
    $('running-info').hidden = true;
    $('session-done').hidden = false;
    $('now-playing').classList.add('parked');
    $('session-summary').textContent = hours > 0
        ? `Logged ${hours.toFixed(2)} h to ${project}.`
        : project ? 'Nothing played, so nothing was logged.' : 'No task title, so nothing was logged.';
    renderTotals();
    renderStartButtons();
    if (viewedId) renderPlaylistScreen();
}

function stopSession() {
    endSession();
    playback.stop().catch(console.error);
}

function closeSession() {
    $('pomo-running').hidden = true;
    $('pomo-setup').hidden = false;
}

// --- Settings popup ---

function openSettings() {
    renderGithubSettings();
    $('spotify-status').textContent = me ? `Logged in as ${me.display_name || me.id}.` : 'Logged in.';
    setNote('playlists-status', '');
    $('settings-dialog').showModal();
}

function logout() {
    auth.logout();
    window.location.reload();
}

// --- setup ---

// Connects the Web Playback SDK once, before any click, so Start can play
// inside the click handler. Premium only.
async function setUpPlayer() {
    if (playerReady || playerStarting) return;
    playerStarting = true;
    try {
        me = await api.getMe();
    } catch (error) {
        console.error(error);
    }
    // #7: Spotify is removing `product` from /me; until the check moves to
    // handling PREMIUM_REQUIRED, a missing field still counts as not Premium.
    if (me?.product !== 'premium') {
        setNote('player-note', 'Tracked sessions need Spotify Premium.');
        playerStarting = false;
        return;
    }
    setNote('player-note', 'Connecting to Spotify…');
    try {
        await playback.init();
        playerReady = true;
        setNote('player-note', '');
    } catch (error) {
        console.error('Spotify player failed to start:', error);
        setNote('player-note', `Playback unavailable: ${error.message}`);
    } finally {
        playerStarting = false;
        renderStartButtons();
    }
}

function wireEvents() {
    const on = (id, event, fn) => $(id).addEventListener(event, fn);
    const click = (id, fn) => on(id, 'click', fn);
    const enter = (id, fn) => on(id, 'keydown', (e) => { if (e.key === 'Enter') fn(); });

    click('login-button', () => auth.login());

    // Pomodoro
    on('replay-select', 'change', onPlaylistChoice);
    click('view-button', () => { if (selectedId) openPlaylist(selectedId); });
    click('start-button', () => startSession(selectedId));
    click('new-session-button', closeSession);
    click('running-playlist', () => { if (runningId) openPlaylist(runningId); });
    click('running-stop-button', stopSession);
    on('space-select', 'change', onSpaceChange);
    on('project-select', 'change', onProjectChange);
    on('issue-select', 'change', onIssueChange);
    on('new-issue-repo', 'change', () => loadCreateInfo($('new-issue-repo').value));
    click('create-issue-button', createIssue);
    click('new-issue-cancel-button', () => $('new-issue-dialog').close());
    // Closing without creating leaves "+ New issue" unselected again.
    on('new-issue-dialog', 'close', () => {
        if ($('issue-select').value === NEW_ISSUE) {
            $('issue-select').value = '';
            onIssueChange();
        }
    });
    click('task-view-button', viewTask);
    click('task-done-button', () => $('task-dialog').close());
    on('task-dialog', 'close', () => { $('project-input').value = $('task-title').value.trim(); });
    enter('task-title', () => $('task-dialog').close());
    enter('labels-input', () => $('task-dialog').close());

    // Playlist screen
    click('playlist-back-button', () => {
        viewedId = null;
        showScreen('home-screen');
    });
    click('rename-button', renamePlaylist);
    enter('playlist-name', renamePlaylist);
    click('playlist-start-button', () => startSession(viewedId));
    click('delete-button', deletePlaylist);
    click('save-spotify-button', saveToSpotify);

    // Create panel and its popups
    click('search-open-button', openSearch);
    click('search-cancel-button', () => $('search-dialog').close());
    click('search-create-button', createSearch);
    enter('search-input', createSearch);
    on('search-min', 'input', () => syncSliders($('search-min')));
    on('search-max', 'input', () => syncSliders($('search-max')));
    click('source-open-button', openSource);
    click('source-cancel-button', () => $('source-dialog').close());
    click('source-create-button', createFromSource);
    click('build-open-button', openBuild);
    click('build-cancel-button', () => $('build-dialog').close());
    click('build-create-button', createBuild);
    click('build-close-button', () => $('build-dialog').close());
    click('build-show-button', showBuilt);
    // Esc closes a dialog; don't let it while a build is running.
    on('build-dialog', 'cancel', (e) => { if ($('build-close-button').disabled && !$('build-output').hidden) e.preventDefault(); });

    // Tasks panel and its popups
    click('export-open-button', openExport);
    click('export-cancel-button', () => $('export-dialog').close());
    click('export-download-button', exportTotals);
    click('clear-open-button', openClear);
    click('clear-cancel-button', () => $('clear-dialog').close());
    click('clear-confirm-button', clearTotals);

    // Settings
    click('settings-open-button', openSettings);
    click('settings-close-button', () => $('settings-dialog').close());
    click('github-save-button', saveGithubSettings);
    click('github-clear-button', removeGithubToken);
    click('logout-button', logout);
    click('export-playlists-button', exportPlaylists);
    click('import-playlists-button', () => $('import-playlists-file').click());
    on('import-playlists-file', 'change', importPlaylists);

    for (const dialog of document.querySelectorAll('dialog')) {
        lightDismiss(dialog, dialog.id === 'build-dialog' ? () => !$('build-close-button').disabled || $('build-output').hidden : undefined);
    }

    playback.onStateChange(onPlaybackChange);
    // Closing the tab mid-session still logs the time played so far.
    window.addEventListener('pagehide', () => {
        pageHiding = true;
        if (isRunning()) finishSession();
    });
}

async function boot() {
    setRandomBackground();
    buildControls();
    setUpMediaSession();
    // Type to filter: there can be a lot of projects, repos and issues.
    enhanceSelect($('project-select'));
    enhanceSelect($('issue-select'));
    wireEvents();
    // Before the login callback, which clears the URL.
    setSpace(chooseSpace(settings, new URLSearchParams(window.location.search).get('space'), localStorage.getItem(SPACE_KEY)));
    renderSpaces();

    try {
        if (await auth.handleCallback(window.location.search)) {
            window.history.replaceState({}, document.title, window.location.pathname);
        }
    } catch (error) {
        console.error('Authentication failed:', error);
        alert('Authentication failed. Please try again.');
    }

    if (!auth.isLoggedIn()) {
        // A token without the needed scopes (e.g. from before `streaming` was added).
        if (localStorage.getItem(STORAGE_KEYS.access)) $('login-note').hidden = false;
        showScreen('login-screen');
        return;
    }

    // Juggler's tomato: an issue to work on, set up before the lists are drawn.
    const start = takeStart();
    if (start) {
        setSpace(start.space);
        renderSpaces();
        selectedId = choosePlaylist(playlists.list().map(p => p.id), localStorage.getItem(LAST_PLAYLIST_KEY));
    }
    showScreen('home-screen');
    renderTotals();
    renderPlaylists();
    loadSpotifyPlaylists();
    setUpPlayer();
    loadGithub().then(() => start && chooseStartIssue(start));
}

// Selects the tomato's issue under its project. A new issue may not be listed by
// GitHub yet, so it's added to the list. An issue in no listed project is timed
// under its title with No project (hours then stay in the session log).
async function chooseStartIssue({ projectKey: key, issue }) {
    const entry = projectsIn(settings, space).find(p => projectKey(p) === key);
    if (!entry || !githubSettings.getToken()) {
        $('project-select').value = '';
        $('project-input').value = issue.title;
        onProjectChange();
        setNote('issue-note', `${issue.repo}#${issue.number} isn't in a project in this space's settings, so the hours stay here.`);
        return;
    }
    $('project-select').value = key;
    await onProjectChange();
    if ($('project-select').value !== key || !github.issues.has(key)) return;  // changed meanwhile, or failed to load
    if (!selectedIssues().some(i => i.id === issue.id)) {
        let repoId = null;
        try {
            repoId = await planApi.repoId(issue.repo);
        } catch (error) {
            console.error(error);
        }
        github.issues.set(key, [{ ...issue, updatedAt: '', repoId }, ...github.issues.get(key)]);
    }
    renderIssueOptions(issue.id);
}

boot();
