// The to-dos held in this browser: the last loaded list, shown at once on the
// next visit, plus this browser's own recent changes. GitHub takes a few seconds
// to list a new or changed item (3-6 s measured), so a reload soon after a change
// would undo it on screen. Recent changes therefore win over the loaded list for a while.

const CACHE_KEY = 'juggler_cache';
export const RECENT_MS = 60000;

export function createItemStore({ storage = globalThis.localStorage, now = () => Date.now() } = {}) {
    let items = [];
    let recent = {};  // item id -> { item (null = gone), at }
    let order = null;  // { ids, at }: the order after this browser's last move
    try {
        const saved = JSON.parse(storage.getItem(CACHE_KEY));
        if (Array.isArray(saved?.items)) ({ items, recent = {}, order = null } = saved);
    } catch {
        // start empty
    }

    const save = () => storage.setItem(CACHE_KEY, JSON.stringify({ items, recent, order }));

    // One item in place: replaced, removed (null), or added at the end.
    function overlay(list, id, item) {
        if (!item) return list.filter(i => i.id !== id);
        return list.some(i => i.id === id) ? list.map(i => (i.id === id ? item : i)) : [...list, item];
    }

    // Items the order doesn't know are new, and go last.
    function inOrder(list) {
        if (!order) return list;
        const rank = new Map(order.ids.map((id, i) => [id, i]));
        return [...list].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
    }

    return {
        items: () => items,
        get: (id) => items.find(i => i.id === id) ?? null,

        // startedAt: when the load began. Changes made since, or shortly before, stay.
        setLoaded(loaded, startedAt = now()) {
            recent = Object.fromEntries(Object.entries(recent).filter(([, r]) => r.at > startedAt - RECENT_MS));
            if (order && order.at <= startedAt - RECENT_MS) order = null;
            items = inOrder(Object.entries(recent).reduce((list, [id, r]) => overlay(list, id, r.item), loaded));
            save();
        },

        put(item) {
            recent[item.id] = { item, at: now() };
            items = overlay(items, item.id, item);
            save();
        },

        // Puts an item right after another (null: first).
        move(id, afterId) {
            const ids = items.map(i => i.id).filter(i => i !== id);
            ids.splice(afterId === null ? 0 : ids.indexOf(afterId) + 1, 0, id);
            this.setOrder(ids);
        },

        setOrder(ids) {
            order = { ids, at: now() };
            items = inOrder(items);
            save();
        },

        remove(id) {
            recent[id] = { item: null, at: now() };
            items = overlay(items, id, null);
            save();
        },
    };
}
