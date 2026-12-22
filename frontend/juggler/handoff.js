// Starting a Pomodoro session from Juggler. The tomato on a to-do leaves a note
// here and opens the track page, which reads it, picks the issue and a playlist,
// and waits for START (browsers only start audio from a click on the page itself).
// localStorage rather than the URL, so the note survives a Spotify login redirect.

export const START_KEY = 'juggler_track_start';
export const LAST_PLAYLIST_KEY = 'juggler_track_last_playlist';
export const LAST_PROJECT_KEY = 'juggler_last_project';  // projectKey of the last project an issue was created in
export const START_MAX_AGE_MS = 15 * 60000;  // enough for a Spotify login on the way

// start: { space, projectKey, issue: { id, number, title, repo } }
export function leaveStart(start, { storage = globalThis.localStorage, now = Date.now() } = {}) {
    storage.setItem(START_KEY, JSON.stringify({ ...start, at: now }));
}

// The note, removed so it's used once. null if there's none, or it's too old to be meant.
export function takeStart({ storage = globalThis.localStorage, now = Date.now() } = {}) {
    const raw = storage.getItem(START_KEY);
    if (raw === null) return null;
    storage.removeItem(START_KEY);
    try {
        const start = JSON.parse(raw);
        if (!start?.issue?.id || !(now - start.at <= START_MAX_AGE_MS)) return null;
        return start;
    } catch {
        return null;
    }
}

// The playlist to offer: the last one played if it's still here, else a random one. null if none.
export function choosePlaylist(ids, lastId, random = Math.random) {
    if (ids.includes(lastId)) return lastId;
    return ids.length ? ids[Math.floor(random() * ids.length)] : null;
}
