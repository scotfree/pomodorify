// Copied from frontend/track/store.js (Juggler's track page keeps its own copy).
// Track app playlists, kept in browser storage as JSON (adapted from
// ../spotless/playlists.js). A playlist is a name plus an ordered list of
// Spotify tracks, optional `labels` counts ({ label: sessions }, see labels.js)
// and, once saved to Spotify or copied from a POMO_ playlist there, its
// `spotifyId`.

import { addLabelCounts } from './labels.js';

export const PLAYLISTS_KEY = 'juggler_track_playlists';
export const EXPORT_VERSION = 1;

function isTrack(t) {
    return t && typeof t.uri === 'string' && t.uri.startsWith('spotify:')
        && typeof t.duration_ms === 'number' && t.duration_ms > 0;
}

function isPlaylist(p) {
    return p && typeof p.id === 'string' && p.id
        && typeof p.name === 'string'
        && Array.isArray(p.tracks) && p.tracks.length > 0 && p.tracks.every(isTrack);
}

function cleanTrack(t) {
    return { uri: t.uri, name: String(t.name ?? t.uri), artist: String(t.artist ?? ''), duration_ms: t.duration_ms };
}

// `storage` is anything with getItem/setItem. Tests pass a fake.
export function createPlaylistStore({
    storage = globalThis.localStorage,
    now = () => Date.now(),
    newId = () => `${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
} = {}) {
    function read() {
        try {
            const list = JSON.parse(storage.getItem(PLAYLISTS_KEY));
            return Array.isArray(list) ? list.filter(isPlaylist) : [];
        } catch {
            return [];
        }
    }

    function write(list) {
        storage.setItem(PLAYLISTS_KEY, JSON.stringify(list));
    }

    return {
        // Newest first.
        list: () => read().sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),

        get: (id) => read().find(p => p.id === id) ?? null,

        // source: how it was made, e.g. { kind: 'search', query, options },
        // { kind: 'playlist', name }, { kind: 'list' } or { kind: 'spotify' }
        // (a POMO_ playlist copied from Spotify).
        save({ name, query = '', minutes = null, tracks, source = null, spotifyId = null }) {
            const playlist = {
                id: newId(),
                name: String(name ?? '').trim() || query || 'Untitled',
                query,
                minutes,
                ...(source ? { source } : {}),
                ...(spotifyId ? { spotifyId } : {}),
                createdAt: now(),
                tracks: tracks.map(cleanTrack),
            };
            if (!isPlaylist(playlist)) throw new Error('A playlist needs at least one track.');
            write([...read(), playlist]);
            return playlist;
        },

        rename(id, name) {
            const trimmed = String(name ?? '').trim();
            if (!trimmed) return;
            write(read().map(p => (p.id === id ? { ...p, name: trimmed } : p)));
        },

        // Counts one session's labels against the playlist. Returns the new counts.
        addLabels(id, names) {
            let counts = null;
            write(read().map((p) => {
                if (p.id !== id) return p;
                counts = addLabelCounts(p.labels, names);
                return { ...p, labels: counts };
            }));
            return counts;
        },

        findBySpotifyId: (spotifyId) => read().find(p => p.spotifyId === spotifyId) ?? null,

        // After SAVE TO SPOTIFY.
        setSpotifyId(id, spotifyId) {
            write(read().map(p => (p.id === id ? { ...p, spotifyId } : p)));
        },

        remove(id) {
            write(read().filter(p => p.id !== id));
        },

        exportJson() {
            return JSON.stringify({ version: EXPORT_VERSION, playlists: read() }, null, 2) + '\n';
        },

        // Adds playlists from an export (or a bare array of playlists). Ones
        // already here (same id) are skipped. Returns how many were added.
        importJson(text) {
            const parsed = JSON.parse(text);
            const incoming = Array.isArray(parsed) ? parsed : parsed?.playlists;
            if (!Array.isArray(incoming)) throw new Error('No playlists in that file.');
            const list = read();
            const ids = new Set(list.map(p => p.id));
            let added = 0;
            for (const p of incoming) {
                if (!isPlaylist(p) || ids.has(p.id)) continue;
                list.push({ ...p, tracks: p.tracks.map(cleanTrack) });
                ids.add(p.id);
                added++;
            }
            write(list);
            return added;
        },
    };
}
