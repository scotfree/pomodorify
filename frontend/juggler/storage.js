// Juggler's own GitHub settings and retry queue. The track app's modules that keep
// them use `track_github_*` keys; through this storage they use `juggler_github_*`
// instead, so nothing here ever writes the track app's data. The token and field
// names saved in the track app are still used until Juggler has its own.

const SHARED = ['track_github_token', 'track_github_hours_fields'];
const own = (key) => key.replace(/^track_/, 'juggler_');

export function createJugglerStorage(storage = globalThis.localStorage) {
    return {
        getItem: (key) => storage.getItem(own(key)) ?? (SHARED.includes(key) ? storage.getItem(key) : null),
        setItem: (key, value) => storage.setItem(own(key), value),
        // Empty rather than gone, so a removed token doesn't fall back to the shared one.
        removeItem: (key) => (SHARED.includes(key) ? storage.setItem(own(key), '') : storage.removeItem(own(key))),
    };
}
